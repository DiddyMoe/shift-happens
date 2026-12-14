//! Shared lifecycle for employee links to shift templates and positions.
use crate::{
    employees::{
        ActiveStatus, IdRequest, RecordFilter, RevisionRequest, read_employee,
        record_filter_values, require_not_archived,
    },
    error::{AppError, AppResult, CommandResult, ErrorCode, mutation_result},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp, verify_metadata,
    },
    text::normalize_required_text,
};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum RestrictionType {
    CannotWork,
}

// SQLite cannot bind table and column names as parameters. Build the two
// sets of statements from literal identifiers at compile time.
macro_rules! restriction_sql {
    ($table:literal, $column:literal) => {
        const READ: &str = concat!("SELECT * FROM ", $table, " WHERE id = ?");
        const ALL: &str = concat!(
            "SELECT * FROM ",
            $table,
            " ORDER BY employee_id, ",
            $column,
            ", id"
        );
        const LIST: &str = concat!(
            "SELECT * FROM ",
            $table,
            " WHERE employee_id=?1 AND (?2 IS NULL OR (archived_at IS NOT NULL)=?2)",
            " AND (?3 IS NULL OR active_status=?3) ORDER BY ",
            $column,
            ", id"
        );
        const DUPLICATE: &str = concat!(
            "SELECT EXISTS(SELECT 1 FROM ",
            $table,
            " WHERE employee_id=? AND ",
            $column,
            "=? AND id<>?",
            " AND active_status='active' AND archived_at IS NULL)"
        );
        const INSERT: &str = concat!(
            "INSERT INTO ",
            $table,
            " (id,employee_id,",
            $column,
            ",restriction_type,active_status,notes,created_at,updated_at,archived_at,revision)",
            " VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)"
        );
        const UPDATE: &str = concat!(
            "UPDATE ",
            $table,
            " SET ",
            $column,
            "=?3,restriction_type=?4,active_status=?5,",
            "notes=?6,updated_at=?8,archived_at=?9,revision=?10 WHERE id=?1 AND revision=?10-1"
        );
    };
}
pub(crate) use restriction_sql;

/// Each target supplies fixed SQL and the persisted foreign key. Values
/// from a request are always bound parameters, including the target ID.
pub(crate) trait Target:
    Clone + Eq + Send + Unpin + for<'r> FromRow<'r, sqlx::sqlite::SqliteRow>
{
    const READ: &'static str;
    const LIST: &'static str;
    const ALL: &'static str;
    const DUPLICATE: &'static str;
    const INSERT: &'static str;
    const UPDATE: &'static str;
    const INVALID: &'static str;
    const NONCANONICAL: &'static str;
    const MISSING: &'static str;
    const MISSING_SOURCE: &'static str;
    const EXISTS: &'static str;
    const STALE: &'static str;

    fn normalized(self) -> AppResult<Self>;
    fn target_id(&self) -> &str;
    fn into_target_id(self) -> String;
    fn status(&self) -> ActiveStatus;
    fn deactivate(&mut self);
    fn notes(&self) -> Option<&str>;
    fn restriction_type(&self) -> RestrictionType;
    async fn require_active_sources(
        &self,
        tx: &mut Transaction<'_, Sqlite>,
        employee_id: &str,
    ) -> AppResult<()>;
}

#[derive(Debug, Clone, Serialize, FromRow)]
pub struct Restriction<D> {
    pub id: String,
    pub employee_id: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub data: D,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    pub revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateRequest<D> {
    pub employee_id: String,
    pub restriction: D,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateRequest<D> {
    pub id: String,
    pub expected_revision: i64,
    pub restriction: D,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListRequest {
    pub employee_id: String,
    #[serde(default)]
    pub filter: RecordFilter,
}

pub(crate) fn verify_restriction<D: Target>(row: &Restriction<D>) -> AppResult<()> {
    if row
        .data
        .clone()
        .normalized()
        .map_err(|_| AppError::new(ErrorCode::ConfigurationInvalid, D::INVALID))?
        != row.data
        || (row.archived_at.is_some() && row.data.status() != ActiveStatus::Inactive)
    {
        return Err(AppError::new(
            ErrorCode::ConfigurationInvalid,
            D::NONCANONICAL,
        ));
    }
    verify_metadata(
        &row.created_at,
        &row.updated_at,
        &row.archived_at,
        row.revision,
    )
}
async fn read_restriction<D: Target>(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
) -> AppResult<Restriction<D>> {
    normalize_required_text(id)?;
    let row = sqlx::query_as::<_, Restriction<D>>(D::READ)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, D::MISSING))?;
    verify_restriction(&row)?;
    Ok(row)
}
pub(crate) async fn get_restriction<D: Target>(
    pool: &SqlitePool,
    request: IdRequest,
) -> AppResult<Restriction<D>> {
    let mut tx = pool.begin().await?;
    let row = read_restriction::<D>(&mut tx, &request.id).await?;
    tx.rollback().await?;
    Ok(row)
}
pub(crate) async fn list_restrictions<D: Target>(
    pool: &SqlitePool,
    request: ListRequest,
) -> AppResult<Vec<Restriction<D>>> {
    let (archive, active) = record_filter_values(request.filter);
    let mut tx = pool.begin().await?;
    read_employee(&mut tx, &request.employee_id).await?;
    let rows = sqlx::query_as::<_, Restriction<D>>(D::LIST)
        .bind(request.employee_id)
        .bind(archive)
        .bind(active)
        .fetch_all(&mut *tx)
        .await?;
    tx.rollback().await?;
    for row in &rows {
        verify_restriction(row)?;
    }
    Ok(rows)
}

async fn write_restriction<D: Target>(
    tx: &mut Transaction<'_, Sqlite>,
    row: &Restriction<D>,
    create: bool,
) -> AppResult<()> {
    if row.data.status() == ActiveStatus::Active && row.archived_at.is_none() {
        let duplicate: bool = sqlx::query_scalar(D::DUPLICATE)
            .bind(&row.employee_id)
            .bind(row.data.target_id())
            .bind(&row.id)
            .fetch_one(&mut **tx)
            .await?;
        if duplicate {
            return Err(AppError::new(ErrorCode::DuplicateRestriction, D::EXISTS));
        }
    }
    let sql = if create { D::INSERT } else { D::UPDATE };
    let result = sqlx::query(sql)
        .bind(&row.id)
        .bind(&row.employee_id)
        .bind(row.data.target_id())
        .bind(row.data.restriction_type())
        .bind(row.data.status())
        .bind(row.data.notes())
        .bind(&row.created_at)
        .bind(&row.updated_at)
        .bind(&row.archived_at)
        .bind(row.revision)
        .execute(&mut **tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(ErrorCode::StaleRevision, D::STALE));
    }
    Ok(())
}
pub(crate) async fn create_restriction<D: Target>(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreateRequest<D>,
) -> AppResult<Restriction<D>> {
    let data = request.restriction.normalized()?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    data.require_active_sources(&mut tx, &request.employee_id)
        .await?;
    let timestamp = clock_timestamp(clock)?;
    let row = Restriction {
        id: uuid::Uuid::new_v4().to_string(),
        employee_id: request.employee_id,
        data,
        created_at: timestamp.clone(),
        updated_at: timestamp,
        archived_at: None,
        revision: 1,
    };
    write_restriction(&mut tx, &row, true).await?;
    tx.commit().await?;
    Ok(row)
}
pub(crate) async fn update_restriction<D: Target>(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdateRequest<D>,
) -> CommandResult<Restriction<D>> {
    mutation_result(
        async {
            let data = request.restriction.normalized()?;
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_restriction::<D>(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            require_not_archived(&row.archived_at)?;
            if row.data == data {
                tx.rollback().await?;
                return Ok((row, false));
            }
            // Retained links may keep notes/status edits after source retirement; only
            // moved or reactivated links need active sources (mirrors the SQL trigger).
            if row.data.target_id() != data.target_id()
                || (row.data.status() == ActiveStatus::Inactive
                    && data.status() == ActiveStatus::Active)
            {
                data.require_active_sources(&mut tx, &row.employee_id)
                    .await?;
            }
            row.data = data;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            write_restriction(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}
pub(crate) async fn archive_restriction<D: Target>(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<Restriction<D>> {
    mutation_result(
        async {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_restriction::<D>(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            if row.archived_at.is_some() {
                tx.rollback().await?;
                return Ok((row, false));
            }
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            row.archived_at = Some(row.updated_at.clone());
            row.data.deactivate();
            write_restriction(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}

pub(crate) async fn validate_restrictions<D: Target>(
    tx: &mut Transaction<'_, Sqlite>,
    sources: HashSet<&str>,
) -> AppResult<()> {
    let mut employees = HashSet::new();
    let mut rows = sqlx::query_as::<_, Restriction<D>>(D::ALL).fetch(&mut **tx);
    while let Some(row) = rows.try_next().await? {
        verify_restriction(&row)?;
        if !sources.contains(row.data.target_id()) {
            return Err(AppError::new(ErrorCode::NotFound, D::MISSING_SOURCE));
        }
        employees.insert(row.employee_id);
    }
    drop(rows);
    crate::employees::validate_referenced_employees(tx, employees).await
}
