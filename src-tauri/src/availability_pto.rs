use crate::{
    employees::{
        ActiveStatus, IdRequest, RecordFilter, RevisionRequest, push_record_filter, read_employee,
        require_not_archived,
    },
    entry_intervals::EntryShape,
    error::{AppError, AppResult, CommandResult, ErrorCode, mutation_result},
    generation_inputs::{AVAILABILITY_COLUMNS, PTO_COLUMNS},
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp, verify_metadata,
    },
    text::{canonical_notes, normalize_optional_notes, trimmed_required_text},
};
use futures_util::TryStreamExt;
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool, Transaction};
use std::collections::HashSet;

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, sqlx::Type,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum AvailabilityType {
    Available,
    Unavailable,
    Preferred,
    HardBlock,
}
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, sqlx::Type,
)]
#[serde(rename_all = "snake_case")]
#[sqlx(rename_all = "snake_case")]
pub enum PtoStatus {
    Requested,
    Approved,
    Denied,
    Canceled,
}

fn exact_id(id: &str) -> AppResult<()> {
    if trimmed_required_text(id)? != id {
        return Err(AppError::new(
            ErrorCode::InvalidText,
            "Choose a saved record ID.",
        ));
    }
    Ok(())
}
pub async fn require_entry_employee(
    tx: &mut Transaction<'_, Sqlite>,
    employee_id: &str,
    active: ActiveStatus,
) -> AppResult<()> {
    exact_id(employee_id)?;
    let employee = read_employee(tx, employee_id).await?;
    if active == ActiveStatus::Active
        && (employee.archived_at.is_some() || employee.data.active_status != ActiveStatus::Active)
    {
        let mut error = AppError::new(
            ErrorCode::InvalidEmployee,
            "An active entry requires an active, non-archived employee. You can still deactivate or archive existing entries.",
        );
        error.context.id = Some(employee.id);
        return Err(error);
    }
    Ok(())
}
fn date_filter(start: &Option<String>, end: &Option<String>) -> AppResult<()> {
    if let Some(v) = start {
        crate::local_values::LocalDate::parse(v)?;
    }
    if let Some(v) = end {
        crate::local_values::LocalDate::parse(v)?;
    }
    if let (Some(a), Some(b)) = (start, end)
        && a > b
    {
        return Err(AppError::new(
            ErrorCode::InvalidInterval,
            "The filter end date must be on or after its start date.",
        ));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(deny_unknown_fields)]
pub struct AvailabilityData {
    pub employee_id: String,
    pub start_date: String,
    pub end_date: String,
    pub is_full_day: bool,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub active_status: ActiveStatus,
    pub notes: Option<String>,
    pub entry_type: AvailabilityType,
}
impl AvailabilityData {
    fn normalized(mut self) -> AppResult<Self> {
        exact_id(&self.employee_id)?;
        self.shape()?;
        self.notes = normalize_optional_notes(self.notes)?;
        Ok(self)
    }
    pub fn shape(&self) -> AppResult<EntryShape> {
        EntryShape::parse(
            &self.start_date,
            &self.end_date,
            self.is_full_day,
            self.start_time.as_deref(),
            self.end_time.as_deref(),
        )
    }
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct AvailabilityEntry {
    // Scheduling projections intentionally omit editor-only membership.
    #[sqlx(default)]
    pub series_id: Option<String>,
    pub id: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub data: AvailabilityData,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    pub revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreateAvailabilityRequest {
    pub entry: AvailabilityData,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdateAvailabilityRequest {
    pub following: Option<Vec<Occurrence>>,
    pub id: String,
    pub expected_revision: i64,
    pub entry: AvailabilityData,
}
// Only the list editor pages results. Timeline and scheduling reads need all
// entries overlapping their date range.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EntryPage {
    offset: u32,
    limit: std::num::NonZeroU16,
}

fn apply_page(query: &mut QueryBuilder<Sqlite>, page: Option<EntryPage>) {
    if let Some(page) = page {
        query
            .push(" LIMIT ")
            .push_bind(i64::from(page.limit.get()))
            .push(" OFFSET ")
            .push_bind(i64::from(page.offset));
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListAvailabilityRequest {
    #[serde(default)]
    pub omit_notes: bool,
    pub page: Option<EntryPage>,
    pub employee_id: Option<String>,
    #[serde(default)]
    pub filter: RecordFilter,
    pub entry_type: Option<AvailabilityType>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}
fn verify_entry_data(
    employee_id: &str,
    shape: AppResult<EntryShape>,
    notes: Option<&str>,
    active: ActiveStatus,
    archived: bool,
    message: &'static str,
) -> AppResult<EntryShape> {
    let invalid = || AppError::new(ErrorCode::ConfigurationInvalid, message);
    exact_id(employee_id).map_err(|_| invalid())?;
    let shape = shape.map_err(|_| invalid())?;
    if !canonical_notes(notes).map_err(|_| invalid())?
        || (archived && active != ActiveStatus::Inactive)
    {
        return Err(invalid());
    }
    Ok(shape)
}

pub fn verify_availability(row: &AvailabilityEntry) -> AppResult<()> {
    verified_availability_shape(row).map(|_| ())
}

pub(crate) fn verified_availability_shape(row: &AvailabilityEntry) -> AppResult<EntryShape> {
    let shape = verify_entry_data(
        &row.data.employee_id,
        row.data.shape(),
        row.data.notes.as_deref(),
        row.data.active_status,
        row.archived_at.is_some(),
        "A stored availability entry requires investigation; it has not been changed.",
    )?;
    exact_id(&row.id)?;
    verify_metadata(
        &row.created_at,
        &row.updated_at,
        &row.archived_at,
        row.revision,
    )?;
    Ok(shape)
}
async fn read_availability(
    tx: &mut Transaction<'_, Sqlite>,
    id: &str,
) -> AppResult<AvailabilityEntry> {
    exact_id(id)?;
    let row =
        sqlx::query_as::<_, AvailabilityEntry>("SELECT * FROM availability_entries WHERE id=?")
            .bind(id)
            .fetch_optional(&mut **tx)
            .await?
            .ok_or_else(|| {
                AppError::new(
                    ErrorCode::NotFound,
                    "The availability entry could not be found.",
                )
            })?;
    verify_availability(&row)?;
    Ok(row)
}
pub async fn get_availability(
    pool: &SqlitePool,
    request: IdRequest,
) -> AppResult<AvailabilityEntry> {
    let mut tx = pool.begin().await?;
    let row = read_availability(&mut tx, &request.id).await?;
    tx.rollback().await?;
    Ok(row)
}
// Emit only the filters in use. Expressions such as (? IS NULL OR employee_id=?)
// prevent SQLite from seeking directly into the employee/date indexes.
fn entry_filters(
    query: &mut QueryBuilder<Sqlite>,
    employee_id: Option<String>,
    filter: RecordFilter,
    start_date: Option<String>,
    end_date: Option<String>,
) -> AppResult<()> {
    date_filter(&start_date, &end_date)?;
    if let Some(id) = employee_id {
        exact_id(&id)?;
        query.push(" AND employee_id=").push_bind(id);
    }
    push_record_filter(query, filter);
    if let Some(start) = start_date {
        // The last source date can spill into the filter's first morning.
        // Keep the date bound on the column and exclude exact midnight ends.
        query
            .push(" AND end_date>=date(")
            .push_bind(start.clone())
            .push(",'-1 day') AND (end_date>=")
            .push_bind(start)
            .push(" OR (end_time>'0000' AND end_time<start_time))");
    }
    if let Some(end) = end_date {
        query.push(" AND start_date<=").push_bind(end);
    }
    Ok(())
}

#[derive(Serialize, FromRow)]
pub struct UpcomingEntry {
    id: String,
    start_date: String,
    end_date: String,
    is_full_day: bool,
    start_time: Option<String>,
    end_time: Option<String>,
    entry_type: Option<AvailabilityType>,
    status: Option<PtoStatus>,
    total: i64,
}

/// Keep the count and preview in one read, without loading notes or series metadata.
pub async fn upcoming_entries(
    pool: &SqlitePool,
    employee_id: String,
    today: String,
) -> AppResult<Vec<UpcomingEntry>> {
    let mut query = QueryBuilder::<Sqlite>::new(
        "SELECT *, count(*) OVER () AS total FROM (
         SELECT id,start_date,end_date,is_full_day,start_time,end_time,entry_type,NULL AS status
         FROM availability_entries WHERE 1",
    );
    entry_filters(
        &mut query,
        Some(employee_id.clone()),
        RecordFilter::Active,
        Some(today.clone()),
        None,
    )?;
    query.push(
        " UNION ALL
         SELECT id,start_date,end_date,is_full_day,start_time,end_time,NULL AS entry_type,status
         FROM pto_entries WHERE status IN ('requested','approved')",
    );
    entry_filters(
        &mut query,
        Some(employee_id),
        RecordFilter::Active,
        Some(today),
        None,
    )?;
    // Retain the list order within each source and show availability first on ties.
    query.push(") ORDER BY start_date,status IS NOT NULL,end_date,start_time,end_time,entry_type,status,id LIMIT 4");
    let rows = query
        .build_query_as::<UpcomingEntry>()
        .fetch_all(pool)
        .await?;
    for row in &rows {
        EntryShape::parse(
            &row.start_date,
            &row.end_date,
            row.is_full_day,
            row.start_time.as_deref(),
            row.end_time.as_deref(),
        )?;
    }
    Ok(rows)
}

pub async fn list_availability(
    pool: &SqlitePool,
    request: ListAvailabilityRequest,
) -> AppResult<Vec<AvailabilityEntry>> {
    // The timeline opens the editor from its rows. Only read-only views
    // can skip loading notes into the sort and the desktop response.
    let mut query = QueryBuilder::<Sqlite>::new("SELECT ");
    if request.omit_notes {
        query.push(AVAILABILITY_COLUMNS).push(",series_id");
    } else {
        query.push("*");
    }
    query.push(" FROM availability_entries WHERE 1");
    entry_filters(
        &mut query,
        request.employee_id,
        request.filter,
        request.start_date,
        request.end_date,
    )?;
    if let Some(value) = request.entry_type {
        query.push(" AND entry_type=").push_bind(value);
    }
    query.push(" ORDER BY start_date,end_date,start_time,end_time,entry_type,employee_id,id");
    apply_page(&mut query, request.page);
    let rows = query
        .build_query_as::<AvailabilityEntry>()
        .fetch_all(pool)
        .await?;
    for row in &rows {
        verify_availability(row)?;
    }
    Ok(rows)
}
async fn write_availability(
    tx: &mut Transaction<'_, Sqlite>,
    row: &AvailabilityEntry,
    create: bool,
) -> AppResult<()> {
    verify_availability(row)?;
    let sql = if create {
        "INSERT INTO availability_entries (id,employee_id,start_date,end_date,is_full_day,start_time,end_time,active_status,notes,entry_type,created_at,updated_at,archived_at,revision,series_id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)"
    } else {
        "UPDATE availability_entries SET employee_id=?2,start_date=?3,end_date=?4,is_full_day=?5,start_time=?6,end_time=?7,active_status=?8,notes=?9,entry_type=?10,updated_at=?12,archived_at=?13,revision=?14,series_id=?15 WHERE id=?1 AND revision=?14-1"
    };
    let d = &row.data;
    let result = sqlx::query(sql)
        .bind(&row.id)
        .bind(&d.employee_id)
        .bind(&d.start_date)
        .bind(&d.end_date)
        .bind(d.is_full_day)
        .bind(&d.start_time)
        .bind(&d.end_time)
        .bind(d.active_status)
        .bind(&d.notes)
        .bind(d.entry_type)
        .bind(&row.created_at)
        .bind(&row.updated_at)
        .bind(&row.archived_at)
        .bind(row.revision)
        .bind(&row.series_id)
        .execute(&mut **tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the entry before saving.",
        ));
    }
    Ok(())
}
pub async fn create_availability(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreateAvailabilityRequest,
) -> AppResult<AvailabilityEntry> {
    let data = request.entry.normalized()?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    require_entry_employee(&mut tx, &data.employee_id, data.active_status).await?;
    let row = availability_row(clock, data)?;
    write_availability(&mut tx, &row, true).await?;
    tx.commit().await?;
    Ok(row)
}
#[derive(Serialize, Deserialize, FromRow, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Occurrence {
    id: String,
    start_date: String,
    revision: i64,
}

fn changed_series() -> AppError {
    AppError::new(
        ErrorCode::StaleRevision,
        "The repeating dates changed. Reload the entry and review the dates again.",
    )
}

async fn following_dates(
    tx: &mut Transaction<'_, Sqlite>,
    row: &AvailabilityEntry,
) -> AppResult<Vec<Occurrence>> {
    let series = row.series_id.as_ref().ok_or_else(changed_series)?;
    // Check the local day again on save in case the preview crossed midnight.
    let today: String = sqlx::query_scalar("SELECT date('now','localtime')")
        .fetch_one(&mut **tx)
        .await?;
    if row.data.start_date < today {
        return Err(AppError::new(
            ErrorCode::InvalidInterval,
            "Choose today or a future occurrence to change following dates.",
        ));
    }
    let dates = sqlx::query_as::<_, Occurrence>(
        "SELECT id,start_date,revision FROM availability_entries
         WHERE series_id=? AND employee_id=? AND start_date>=? AND archived_at IS NULL
         ORDER BY start_date LIMIT 371",
    )
    .bind(series)
    .bind(&row.data.employee_id)
    .bind(&row.data.start_date)
    .fetch_all(&mut **tx)
    .await?;
    if dates.len() > crate::local_values::SCHEDULE_DAY_LIMIT
        || dates.first().is_none_or(|d| d.id != row.id)
    {
        return Err(changed_series());
    }
    Ok(dates)
}

pub async fn preview_series(
    pool: &SqlitePool,
    request: RevisionRequest,
) -> AppResult<Vec<Occurrence>> {
    let mut tx = pool.begin().await?;
    let row = read_availability(&mut tx, &request.id).await?;
    check_revision(&row.id, row.revision, request.expected_revision)?;
    require_not_archived(&row.archived_at)?;
    let dates = following_dates(&mut tx, &row).await?;
    tx.rollback().await?;
    Ok(dates)
}

async fn update_following(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    row: &AvailabilityEntry,
    data: &AvailabilityData,
    expected_count: usize,
) -> AppResult<AvailabilityEntry> {
    // Split the tail so a subsequent edit to the earlier pattern cannot
    // overwrite the new pattern. Every occurrence keeps its own date.
    let new_series = uuid::Uuid::new_v4().to_string();
    // Verify each stored record and resulting interval before applying one
    // update. The write lock keeps the reviewed membership stable.
    let items = sqlx::query_as::<_, AvailabilityEntry>(
        "SELECT * FROM availability_entries
         WHERE series_id=? AND employee_id=? AND start_date>=? AND archived_at IS NULL",
    )
    .bind(&row.series_id)
    .bind(&data.employee_id)
    .bind(&data.start_date)
    .fetch_all(&mut **tx)
    .await?;
    for item in &items {
        verify_availability(item)?;
        let mut proposed = data.clone();
        proposed.start_date.clone_from(&item.data.start_date);
        proposed.end_date.clone_from(&item.data.end_date);
        proposed.shape()?;
        crate::metadata::next_revision(item.revision)?;
    }
    let changed = sqlx::query(
        "UPDATE availability_entries
         SET is_full_day=?, start_time=?, end_time=?, active_status=?, notes=?, entry_type=?,
             updated_at=?, revision=revision+1, series_id=?
         WHERE series_id=? AND employee_id=? AND start_date>=? AND archived_at IS NULL",
    )
    .bind(data.is_full_day)
    .bind(&data.start_time)
    .bind(&data.end_time)
    .bind(data.active_status)
    .bind(&data.notes)
    .bind(data.entry_type)
    .bind(clock_timestamp(clock)?)
    .bind(new_series)
    .bind(&row.series_id)
    .bind(&data.employee_id)
    .bind(&data.start_date)
    .execute(&mut **tx)
    .await?;
    if changed.rows_affected() != expected_count as u64 {
        return Err(changed_series());
    }
    read_availability(tx, &row.id).await
}

pub async fn update_availability(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdateAvailabilityRequest,
) -> CommandResult<AvailabilityEntry> {
    mutation_result(
        async {
            let data = request.entry.normalized()?;
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_availability(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            require_not_archived(&row.archived_at)?;
            // Recheck on every write leaving an entry active, even a normalized no-op.
            require_entry_employee(&mut tx, &data.employee_id, data.active_status).await?;
            if let Some(expected) = request.following {
                if data.employee_id != row.data.employee_id
                    || data.start_date != row.data.start_date
                    || data.end_date != row.data.end_date
                {
                    return Err(AppError::new(
                        ErrorCode::InvalidInterval,
                        "Keep the employee and date unchanged when editing following dates.",
                    ));
                }
                // Re-read the entire preview under the write lock, including exceptions
                // detached or archived since it was displayed.
                let dates = following_dates(&mut tx, &row).await?;
                if dates != expected {
                    return Err(changed_series());
                }
                if row.data == data {
                    tx.rollback().await?;
                    return Ok((row, false));
                }
                row = update_following(&mut tx, clock, &row, &data, dates.len()).await?;
                tx.commit().await?;
                return Ok((row, true));
            }
            if row.data == data {
                tx.rollback().await?;
                return Ok((row, false));
            }
            // Individual edits are exceptions, including moves to another date.
            row.series_id = None;
            row.data = data;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            write_availability(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}
pub async fn archive_availability(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<AvailabilityEntry> {
    mutation_result(
        async {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_availability(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            if row.archived_at.is_some() {
                tx.rollback().await?;
                return Ok((row, false));
            }
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            row.archived_at = Some(row.updated_at.clone());
            row.data.active_status = ActiveStatus::Inactive;
            write_availability(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, FromRow)]
#[serde(deny_unknown_fields)]
pub struct PtoData {
    pub employee_id: String,
    pub start_date: String,
    pub end_date: String,
    pub is_full_day: bool,
    pub start_time: Option<String>,
    pub end_time: Option<String>,
    pub active_status: ActiveStatus,
    pub notes: Option<String>,
    pub status: PtoStatus,
}
impl PtoData {
    fn normalized(mut self) -> AppResult<Self> {
        exact_id(&self.employee_id)?;
        self.shape()?;
        self.notes = normalize_optional_notes(self.notes)?;
        Ok(self)
    }
    pub fn shape(&self) -> AppResult<EntryShape> {
        EntryShape::parse(
            &self.start_date,
            &self.end_date,
            self.is_full_day,
            self.start_time.as_deref(),
            self.end_time.as_deref(),
        )
    }
}
#[derive(Debug, Clone, Serialize, FromRow)]
pub struct PtoEntry {
    pub id: String,
    #[serde(flatten)]
    #[sqlx(flatten)]
    pub data: PtoData,
    pub created_at: String,
    pub updated_at: String,
    pub archived_at: Option<String>,
    pub revision: i64,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CreatePtoRequest {
    pub entry: PtoData,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UpdatePtoRequest {
    pub id: String,
    pub expected_revision: i64,
    pub entry: PtoData,
}
#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ListPtoRequest {
    #[serde(default)]
    pub omit_notes: bool,
    #[serde(default)]
    pub scheduling_only: bool,
    pub page: Option<EntryPage>,
    pub employee_id: Option<String>,
    #[serde(default)]
    pub filter: RecordFilter,
    pub status: Option<PtoStatus>,
    pub start_date: Option<String>,
    pub end_date: Option<String>,
}
pub fn verify_pto(row: &PtoEntry) -> AppResult<()> {
    verified_pto_shape(row).map(|_| ())
}

pub(crate) fn verified_pto_shape(row: &PtoEntry) -> AppResult<EntryShape> {
    let shape = verify_entry_data(
        &row.data.employee_id,
        row.data.shape(),
        row.data.notes.as_deref(),
        row.data.active_status,
        row.archived_at.is_some(),
        "A stored pto entry requires investigation; it has not been changed.",
    )?;
    exact_id(&row.id)?;
    verify_metadata(
        &row.created_at,
        &row.updated_at,
        &row.archived_at,
        row.revision,
    )?;
    Ok(shape)
}
async fn read_pto(tx: &mut Transaction<'_, Sqlite>, id: &str) -> AppResult<PtoEntry> {
    exact_id(id)?;
    let row = sqlx::query_as::<_, PtoEntry>("SELECT * FROM pto_entries WHERE id=?")
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or_else(|| AppError::new(ErrorCode::NotFound, "The pto entry could not be found."))?;
    verify_pto(&row)?;
    Ok(row)
}
pub async fn get_pto(pool: &SqlitePool, request: IdRequest) -> AppResult<PtoEntry> {
    let mut tx = pool.begin().await?;
    let row = read_pto(&mut tx, &request.id).await?;
    tx.rollback().await?;
    Ok(row)
}
pub async fn list_pto(pool: &SqlitePool, request: ListPtoRequest) -> AppResult<Vec<PtoEntry>> {
    let mut query = QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(if request.omit_notes { PTO_COLUMNS } else { "*" })
        .push(" FROM pto_entries WHERE 1");
    entry_filters(
        &mut query,
        request.employee_id,
        request.filter,
        request.start_date,
        request.end_date,
    )?;
    if let Some(value) = request.status {
        query.push(" AND status=").push_bind(value);
    }
    if request.scheduling_only {
        query.push(" AND status IN ('requested','approved')");
    }
    query.push(" ORDER BY start_date,end_date,start_time,end_time,status,employee_id,id");
    apply_page(&mut query, request.page);
    let rows = query.build_query_as::<PtoEntry>().fetch_all(pool).await?;
    for row in &rows {
        verify_pto(row)?;
    }
    Ok(rows)
}
async fn write_pto(
    tx: &mut Transaction<'_, Sqlite>,
    row: &PtoEntry,
    create: bool,
) -> AppResult<()> {
    verify_pto(row)?;
    let sql = if create {
        "INSERT INTO pto_entries (id,employee_id,start_date,end_date,is_full_day,start_time,end_time,active_status,notes,status,created_at,updated_at,archived_at,revision) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)"
    } else {
        "UPDATE pto_entries SET employee_id=?2,start_date=?3,end_date=?4,is_full_day=?5,start_time=?6,end_time=?7,active_status=?8,notes=?9,status=?10,updated_at=?12,archived_at=?13,revision=?14 WHERE id=?1 AND revision=?14-1"
    };
    let d = &row.data;
    let result = sqlx::query(sql)
        .bind(&row.id)
        .bind(&d.employee_id)
        .bind(&d.start_date)
        .bind(&d.end_date)
        .bind(d.is_full_day)
        .bind(&d.start_time)
        .bind(&d.end_time)
        .bind(d.active_status)
        .bind(&d.notes)
        .bind(d.status)
        .bind(&row.created_at)
        .bind(&row.updated_at)
        .bind(&row.archived_at)
        .bind(row.revision)
        .execute(&mut **tx)
        .await?;
    if result.rows_affected() != 1 {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Reload the entry before saving.",
        ));
    }
    Ok(())
}
pub async fn create_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreatePtoRequest,
) -> AppResult<PtoEntry> {
    let data = request.entry.normalized()?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    require_entry_employee(&mut tx, &data.employee_id, data.active_status).await?;
    let stamp = clock_timestamp(clock)?;
    let row = PtoEntry {
        id: uuid::Uuid::new_v4().to_string(),
        data,
        created_at: stamp.clone(),
        updated_at: stamp,
        archived_at: None,
        revision: 1,
    };
    write_pto(&mut tx, &row, true).await?;
    tx.commit().await?;
    Ok(row)
}
pub async fn update_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdatePtoRequest,
) -> CommandResult<PtoEntry> {
    mutation_result(
        async {
            let data = request.entry.normalized()?;
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_pto(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            require_not_archived(&row.archived_at)?;
            // Recheck on every write leaving an entry active, even a normalized no-op.
            require_entry_employee(&mut tx, &data.employee_id, data.active_status).await?;
            if row.data == data {
                tx.rollback().await?;
                return Ok((row, false));
            }
            row.data = data;
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            write_pto(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}
pub async fn archive_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<PtoEntry> {
    mutation_result(
        async {
            let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
            let mut row = read_pto(&mut tx, &request.id).await?;
            check_revision(&row.id, row.revision, request.expected_revision)?;
            if row.archived_at.is_some() {
                tx.rollback().await?;
                return Ok((row, false));
            }
            advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
            row.archived_at = Some(row.updated_at.clone());
            row.data.active_status = ActiveStatus::Inactive;
            write_pto(&mut tx, &row, false).await?;
            tx.commit().await?;
            Ok((row, true))
        }
        .await,
    )
}

pub async fn validate_entries(tx: &mut Transaction<'_, Sqlite>) -> AppResult<()> {
    let mut employees = HashSet::new();
    let mut availability =
        sqlx::query_as::<_, AvailabilityEntry>("SELECT * FROM availability_entries ORDER BY id")
            .fetch(&mut **tx);
    while let Some(row) = availability.try_next().await? {
        verify_availability(&row)?;
        employees.insert(row.data.employee_id);
    }
    drop(availability);
    let mut pto =
        sqlx::query_as::<_, PtoEntry>("SELECT * FROM pto_entries ORDER BY id").fetch(&mut **tx);
    while let Some(row) = pto.try_next().await? {
        verify_pto(&row)?;
        employees.insert(row.data.employee_id);
    }
    drop(pto);
    crate::employees::validate_referenced_employees(tx, employees).await
}

fn availability_row(
    clock: &dyn MetadataClock,
    data: AvailabilityData,
) -> AppResult<AvailabilityEntry> {
    let stamp = clock_timestamp(clock)?;
    let row = AvailabilityEntry {
        series_id: None,
        id: uuid::Uuid::new_v4().to_string(),
        data,
        created_at: stamp.clone(),
        updated_at: stamp,
        archived_at: None,
        revision: 1,
    };
    Ok(row)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SeriesRequest {
    entry: AvailabilityData,
    dates: Vec<String>,
}

/// Individual source dates keep exceptions editable by the ordinary editor.
/// A series either commits in full or leaves no partial set of restrictions.
pub async fn create_series(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: SeriesRequest,
) -> AppResult<AvailabilityEntry> {
    let data = request.entry.normalized()?;
    if request.dates.is_empty()
        || request.dates.len() > crate::local_values::SCHEDULE_DAY_LIMIT
        || request.dates.windows(2).any(|w| w[0] >= w[1])
        || request
            .dates
            .iter()
            .any(|date| date < &data.start_date || date > &data.end_date)
    {
        return Err(AppError::new(
            ErrorCode::InvalidInterval,
            "Choose 1–370 distinct dates in order within this range.",
        ));
    }
    // Each occurrence differs only by date and ID. Bind the shared fields
    // once, including long notes, and keep a single creation time.
    let mut first = availability_row(clock, data)?;
    first.series_id = Some(uuid::Uuid::new_v4().to_string());
    first.data.start_date.clone_from(&request.dates[0]);
    first.data.end_date.clone_from(&request.dates[0]);
    let d = &first.data;
    let mut dates = Vec::with_capacity(request.dates.len());
    for (index, date) in request.dates.into_iter().enumerate() {
        EntryShape::parse(
            &date,
            &date,
            d.is_full_day,
            d.start_time.as_deref(),
            d.end_time.as_deref(),
        )?;
        let id = if index == 0 {
            first.id.clone()
        } else {
            uuid::Uuid::new_v4().to_string()
        };
        dates.push((id, date));
    }
    verify_availability(&first)?;
    let occurrences = serde_json::to_string(&dates).map_err(|_| changed_series())?;
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    require_entry_employee(&mut tx, &d.employee_id, d.active_status).await?;
    let inserted = sqlx::query(
        "INSERT INTO availability_entries
         (id,employee_id,start_date,end_date,is_full_day,start_time,end_time,active_status,
          notes,entry_type,created_at,updated_at,archived_at,revision,series_id)
         SELECT value->>0, ?1, value->>1, value->>1, ?2, ?3, ?4, ?5,
                ?6, ?7, ?8, ?8, NULL, 1, ?9 FROM json_each(?10)",
    )
    .bind(&d.employee_id)
    .bind(d.is_full_day)
    .bind(&d.start_time)
    .bind(&d.end_time)
    .bind(d.active_status)
    .bind(&d.notes)
    .bind(d.entry_type)
    .bind(&first.created_at)
    .bind(&first.series_id)
    .bind(occurrences)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() != dates.len() as u64 {
        return Err(changed_series());
    }
    tx.commit().await?;
    Ok(first)
}
