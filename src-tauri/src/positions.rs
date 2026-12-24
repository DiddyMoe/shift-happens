use crate::{
    error::{AppError, AppResult, CommandResult, ErrorCode},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp,
        validate_sort_order, verify_metadata,
    },
    records::{
        ActiveStatus, Change, IdRequest, RecordFilter, RevisionRequest, mutate_record,
        push_record_filter, require_not_archived,
    },
    shift_templates::{DependencySource, require_can_deactivate_source},
    text::{
        normalize_optional_label, normalize_optional_notes, normalize_required_text,
        stable_text_order_key,
    },
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool, Transaction};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(deny_unknown_fields)]
pub struct PositionData {
    pub name: String,
    pub display_label: Option<String>,
    pub sort_order: i64,
    pub active_status: ActiveStatus,
    pub notes: Option<String>,
}
impl PositionData {
    fn normalized(mut self) -> AppResult<Self> {
        self.name = normalize_required_text(&self.name)?;
        self.display_label = normalize_optional_label(self.display_label)?;
        self.notes = normalize_optional_notes(self.notes)?;
        validate_sort_order(self.sort_order)?;
        Ok(self)
    }
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Position {
    pub id: String,
    pub seed_key: Option<String>,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub data: PositionData,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    pub revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePositionRequest {
    pub position: PositionData,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdatePositionRequest {
    pub id: String,
    pub expected_revision: i64,
    pub position: PositionData,
}
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListPositionsRequest {
    #[serde(default)]
    pub filter: RecordFilter,
}

pub(crate) fn configuration_error() -> AppError {
    AppError::new(
        ErrorCode::ConfigurationInvalid,
        "Stored positions or coverage require investigation; no data was changed.",
    )
}
pub(crate) fn verify_source_shape(
    seed_key: &Option<String>,
    active: ActiveStatus,
    created: &str,
    updated: &str,
    archived: &Option<String>,
    revision: i64,
) -> AppResult<()> {
    if (archived.is_some() && active != ActiveStatus::Inactive)
        || seed_key
            .as_ref()
            .is_some_and(|key| !normalize_required_text(key).is_ok_and(|v| v == *key))
    {
        return Err(configuration_error());
    }
    verify_metadata(created, updated, archived, revision)
}
pub(crate) fn verify_position(row: &Position) -> AppResult<()> {
    if row
        .data
        .clone()
        .normalized()
        .map_err(|_| configuration_error())?
        != row.data
    {
        return Err(configuration_error());
    }
    verify_source_shape(
        &row.seed_key,
        row.data.active_status,
        &row.created_at,
        &row.updated_at,
        &row.archived_at,
        row.revision,
    )
}
pub async fn read_position(tx: &mut Transaction<'_, Sqlite>, id: &str) -> AppResult<Position> {
    normalize_required_text(id)?;
    let row = sqlx::query_as::<_, Position>("SELECT * FROM shift_positions WHERE id=?")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "The position could not be found."))?;
    verify_position(&row)?;
    Ok(row)
}
pub async fn get_position(pool: &SqlitePool, request: IdRequest) -> AppResult<Position> {
    let mut tx = pool.begin().await?;
    let row = read_position(&mut tx, &request.id).await?;
    tx.rollback().await?;
    Ok(row)
}
pub async fn list_positions(
    pool: &SqlitePool,
    request: ListPositionsRequest,
) -> AppResult<Vec<Position>> {
    let mut query = QueryBuilder::<Sqlite>::new("SELECT * FROM shift_positions WHERE 1");
    push_record_filter(&mut query, request.filter);
    let rows = query
        .push(" ORDER BY sort_order,name_order_key,id")
        .build_query_as::<Position>()
        .fetch_all(pool)
        .await?;
    for row in &rows {
        verify_position(row)?;
    }
    Ok(rows)
}
async fn write_position(
    tx: &mut Transaction<'_, Sqlite>,
    row: &Position,
    create: bool,
) -> AppResult<()> {
    verify_position(row)?;
    let sql = if create {
        "INSERT INTO shift_positions (id,seed_key,name,name_order_key,display_label,sort_order,active_status,notes,created_at,updated_at,archived_at,revision) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12)"
    } else {
        "UPDATE shift_positions SET name=?3,name_order_key=?4,display_label=?5,sort_order=?6,active_status=?7,notes=?8,updated_at=?10,archived_at=?11,revision=?12 WHERE id=?1 AND revision=?12-1"
    };
    let d = &row.data;
    let result = sqlx::query(sql)
        .bind(&row.id)
        .bind(&row.seed_key)
        .bind(&d.name)
        .bind(stable_text_order_key(&d.name))
        .bind(&d.display_label)
        .bind(d.sort_order)
        .bind(d.active_status)
        .bind(&d.notes)
        .bind(&row.created_at)
        .bind(&row.updated_at)
        .bind(&row.archived_at)
        .bind(row.revision)
        .execute(&mut **tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the position before saving.",
        ));
    }
    Ok(())
}
pub async fn create_position(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreatePositionRequest,
) -> AppResult<Position> {
    let data = request.position.normalized()?;
    let timestamp = clock_timestamp(clock)?;
    let row = Position {
        id: uuid::Uuid::new_v4().to_string(),
        seed_key: None,
        data,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        archived_at: None,
        revision: 1,
    };
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    write_position(&mut tx, &row, true).await?;
    tx.commit().await?;
    Ok(row)
}
pub async fn update_position(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdatePositionRequest,
) -> CommandResult<Position> {
    mutate_record(pool, request.position.normalized(), async |tx, data| {
        let mut row = read_position(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        require_not_archived(&row.archived_at)?;
        if row.data == data {
            return Ok(Change::Unchanged(row));
        }
        if row.data.active_status == ActiveStatus::Active
            && data.active_status == ActiveStatus::Inactive
        {
            require_can_deactivate_source(tx, DependencySource::Position, &row.id).await?;
        }
        row.data = data;
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        write_position(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
}
/// Move two adjacent active rows together, including when positions share an
/// order number. Only extend the change into neighboring rows to break ties.
pub async fn swap_order(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    [first, second]: [RevisionRequest; 2],
) -> AppResult<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut rows = sqlx::query_as::<_, Position>(
        "SELECT * FROM shift_positions WHERE active_status='active' AND archived_at IS NULL ORDER BY sort_order,name_order_key,id"
    ).fetch_all(&mut *tx).await?;
    let i = rows
        .windows(2)
        .position(|pair| pair[0].id == first.id && pair[1].id == second.id)
        .ok_or_else(|| {
            AppError::new(
                ErrorCode::StaleRevision,
                "Position order changed. Reload before moving the position.",
            )
        })?;
    check_revision(&first.id, rows[i].revision, first.expected_revision)?;
    check_revision(&second.id, rows[i + 1].revision, second.expected_revision)?;
    let mut orders: Vec<_> = rows.iter().map(|p| p.data.sort_order).collect();
    rows.swap(i, i + 1);
    // Leave space for the swapped rows if either sits in a group of ties.
    for j in (1..=i).rev() {
        if orders[j - 1] < orders[j] {
            break;
        }
        orders[j - 1] = orders[j] - 1;
    }
    for j in i + 1..orders.len() {
        if orders[j] > orders[j - 1] && j >= i + 2 {
            break;
        }
        orders[j] = orders[j].max(orders[j - 1] + 1);
    }
    for (row, order) in rows.iter_mut().zip(orders) {
        if row.data.sort_order != order {
            verify_position(row)?;
            validate_sort_order(order)?;
            row.data.sort_order = order;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            write_position(&mut tx, row, false).await?;
        }
    }
    tx.commit().await?;
    Ok(())
}
pub async fn archive_position(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<Position> {
    mutate_record(pool, Ok(request), async |tx, request| {
        let mut row = read_position(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        if row.archived_at.is_some() {
            return Ok(Change::Unchanged(row));
        }
        require_can_deactivate_source(tx, DependencySource::Position, &row.id).await?;
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        row.archived_at = Some(row.updated_at.clone());
        row.data.active_status = ActiveStatus::Inactive;
        write_position(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
}
/// Seed key, name, and the code the department's schedule uses when the name
/// is longer. Migration 0018 gives existing installations the same codes.
const POSITION_SEEDS: &[(&str, &str, Option<&str>)] = &[
    ("position_t1", "T1", None),
    ("position_t2", "T2", None),
    ("position_t3", "T3", None),
    ("position_t4", "T4", None),
    ("position_t5", "T5", None),
    ("position_t8", "T8", None),
    ("position_t12", "T12", None),
    ("position_ortho_or", "ORTHO & OR", Some("OR")),
    ("position_midnight_night_shift", "Midnight", Some("M")),
    ("position_buyer", "Buyer", Some("B")),
    ("position_project", "Project", Some("P")),
];
/// The department's code for a built-in position that kept its built-in name.
/// Shifts saved before the positions had codes stored none.
pub(crate) fn built_in_code(seed_key: &str, name: &str) -> Option<&'static str> {
    // Earlier versions seeded this position under a longer name.
    let name = match (seed_key, name) {
        ("position_midnight_night_shift", "Midnight / Night Shift") => "Midnight",
        _ => name,
    };
    POSITION_SEEDS
        .iter()
        .find(|(key, built_in, _)| (*key, *built_in) == (seed_key, name))
        .and_then(|(_, _, code)| *code)
}
pub async fn seed_positions(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
) -> AppResult<()> {
    let timestamp = clock_timestamp(clock)?;
    let retained = crate::database::seed_ids(
        tx,
        "SELECT seed_key,id FROM shift_positions WHERE seed_key IS NOT NULL",
    )
    .await?;
    for (index, (key, name, label)) in POSITION_SEEDS.iter().enumerate() {
        if let Some(existing_id) = retained.get(*key) {
            if *key == "position_midnight_night_shift" {
                let mut row = read_position(tx, existing_id).await?;
                if row.archived_at.is_none() && row.data.name == "Midnight / Night Shift" {
                    row.data.name = (*name).to_owned();
                    if row.data.display_label.is_none() {
                        row.data.display_label = label.map(str::to_owned);
                    }
                    advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
                    write_position(tx, &row, false).await?;
                }
            }
            continue;
        }
        let row = Position {
            id: uuid::Uuid::new_v4().to_string(),
            seed_key: Some((*key).to_owned()),
            data: PositionData {
                name: (*name).to_owned(),
                display_label: label.map(str::to_owned),
                sort_order: (index as i64 + 1) * 10,
                active_status: ActiveStatus::Active,
                notes: None,
            },
            created_at: timestamp.clone(),
            updated_at: timestamp.clone(),
            archived_at: None,
            revision: 1,
        };
        write_position(tx, &row, true).await?;
    }
    Ok(())
}
pub async fn validate_positions(tx: &mut Transaction<'_, Sqlite>) -> AppResult<Vec<Position>> {
    let rows = sqlx::query_as::<_, Position>(
        "SELECT * FROM shift_positions ORDER BY sort_order,name_order_key,id",
    )
    .fetch_all(&mut **tx)
    .await?;
    for row in &rows {
        verify_position(row)?;
    }
    Ok(rows)
}
