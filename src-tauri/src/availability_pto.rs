mod series;
pub use series::{Occurrence, SeriesRequest, create_series, preview_series};

use crate::{
    employees::read_employee,
    entry_intervals::EntryShape,
    error::{AppError, AppResult, CommandResult, ErrorCode},
    local_values::LocalDateTime,
    metadata::{
        MetadataClock, advance_source_metadata, check_revision, clock_timestamp, verify_metadata,
    },
    records::{
        ActiveStatus, Change, IdRequest, RecordFilter, RevisionRequest, mutate_record,
        push_record_filter, require_not_archived,
    },
    schedule_sources::{AVAILABILITY_COLUMNS, PTO_COLUMNS},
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
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let row = insert_availability(&mut tx, clock, request.entry).await?;
    tx.commit().await?;
    Ok(row)
}
/// Saves one new entry inside the caller's transaction.
pub(crate) async fn insert_availability(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    data: AvailabilityData,
) -> AppResult<AvailabilityEntry> {
    let data = data.normalized()?;
    require_entry_employee(tx, &data.employee_id, data.active_status).await?;
    let row = availability_row(clock, data)?;
    write_availability(tx, &row, true).await?;
    Ok(row)
}
pub async fn update_availability(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdateAvailabilityRequest,
) -> CommandResult<AvailabilityEntry> {
    mutate_record(pool, request.entry.normalized(), async |tx, data| {
        let mut row = read_availability(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        require_not_archived(&row.archived_at)?;
        // Recheck on every write leaving an entry active, even a normalized no-op.
        require_entry_employee(tx, &data.employee_id, data.active_status).await?;
        if let Some(expected) = request.following {
            return series::update_following(tx, clock, row, &data, expected).await;
        }
        if row.data == data {
            return Ok(Change::Unchanged(row));
        }
        // Individual edits are exceptions, including moves to another date.
        row.series_id = None;
        row.data = data;
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        write_availability(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
}
pub async fn archive_availability(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<AvailabilityEntry> {
    mutate_record(pool, Ok(request), async |tx, request| {
        let mut row = read_availability(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        if row.archived_at.is_some() {
            return Ok(Change::Unchanged(row));
        }
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        row.archived_at = Some(row.updated_at.clone());
        row.data.active_status = ActiveStatus::Inactive;
        write_availability(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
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
/// A continuous civil interval, unlike the repeated daily hours in a PTO entry.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CallOff {
    pub employee_id: String,
    pub start: String,
    pub end: String,
}

impl CallOff {
    pub(crate) async fn record(
        self,
        tx: &mut Transaction<'_, Sqlite>,
        clock: &dyn MetadataClock,
        shift: &crate::schedule_assignments::Assignment,
    ) -> AppResult<()> {
        let start = LocalDateTime::parse(&self.start)?;
        let end = LocalDateTime::parse(&self.end)?;
        if start >= end
            || !self.start.ends_with(":00")
            || !self.end.ends_with(":00")
            || self.start >= shift.structure.actual_end_datetime
            || self.end <= shift.structure.actual_start_datetime
            || shift
                .editable
                .assigned_employee_id
                .as_ref()
                .is_some_and(|id| id != &self.employee_id)
        {
            return Err(AppError::new(
                ErrorCode::InvalidInterval,
                "Choose an absence that covers this employee's shift.",
            ));
        }
        let hhmm = |value: &str| value[11..16].replace(':', "");
        let from = hhmm(&self.start);
        let to = hhmm(&self.end);
        let mut first = start.date();
        let last = end.date();
        // A short overnight fits one entry. Longer absences need at most
        // two partial days and one inclusive run of full days.
        let mut spans = Vec::new();
        if first == last || (last.days_since(first) == 1 && to < from) {
            spans.push((first, first, Some(from), Some(to)));
        } else {
            if from != "0000" {
                spans.push((first, first, Some(from), Some("0000".into())));
                first = first.add_days(1)?;
            }
            if first < last {
                spans.push((first, last.subtract_days(1)?, None, None));
            }
            if to != "0000" {
                spans.push((last, last, Some("0000".into()), Some(to)));
            }
        }
        for (first, last, start_time, end_time) in spans {
            let entry = PtoData {
                employee_id: self.employee_id.clone(),
                start_date: first.format(),
                end_date: last.format(),
                is_full_day: start_time.is_none(),
                start_time,
                end_time,
                active_status: ActiveStatus::Active,
                status: PtoStatus::Approved,
                notes: Some("Sick leave recorded during call-off".into()),
            };
            // Covering another shift of the same absence reuses the approval.
            let exists: bool = sqlx::query_scalar(
                "SELECT EXISTS(SELECT 1 FROM pto_entries WHERE employee_id=? AND archived_at IS NULL
                 AND active_status='active' AND status='approved' AND start_date=? AND end_date=?
                 AND is_full_day=? AND start_time IS ? AND end_time IS ?)"
            ).bind(&entry.employee_id).bind(&entry.start_date).bind(&entry.end_date)
            .bind(entry.is_full_day).bind(&entry.start_time).bind(&entry.end_time)
            .fetch_one(&mut **tx).await?;
            if !exists {
                insert_pto(tx, clock, entry).await?;
            }
        }
        Ok(())
    }
}

pub async fn create_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: CreatePtoRequest,
) -> AppResult<PtoEntry> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let row = insert_pto(&mut tx, clock, request.entry).await?;
    tx.commit().await?;
    Ok(row)
}
/// Saves one new entry inside the caller's transaction.
pub(crate) async fn insert_pto(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    data: PtoData,
) -> AppResult<PtoEntry> {
    let data = data.normalized()?;
    require_entry_employee(tx, &data.employee_id, data.active_status).await?;
    let stamp = clock_timestamp(clock)?;
    let row = PtoEntry {
        id: uuid::Uuid::new_v4().to_string(),
        data,
        created_at: stamp.clone(),
        updated_at: stamp,
        archived_at: None,
        revision: 1,
    };
    write_pto(tx, &row, true).await?;
    Ok(row)
}
pub async fn update_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: UpdatePtoRequest,
) -> CommandResult<PtoEntry> {
    mutate_record(pool, request.entry.normalized(), async |tx, data| {
        let mut row = read_pto(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        require_not_archived(&row.archived_at)?;
        // Recheck on every write leaving an entry active, even a normalized no-op.
        require_entry_employee(tx, &data.employee_id, data.active_status).await?;
        if row.data == data {
            return Ok(Change::Unchanged(row));
        }
        row.data = data;
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        write_pto(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
}
pub async fn archive_pto(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RevisionRequest,
) -> CommandResult<PtoEntry> {
    mutate_record(pool, Ok(request), async |tx, request| {
        let mut row = read_pto(tx, &request.id).await?;
        check_revision(&row.id, row.revision, request.expected_revision)?;
        if row.archived_at.is_some() {
            return Ok(Change::Unchanged(row));
        }
        advance_source_metadata(&mut row.revision, &mut row.updated_at, clock)?;
        row.archived_at = Some(row.updated_at.clone());
        row.data.active_status = ActiveStatus::Inactive;
        write_pto(tx, &row, false).await?;
        Ok(Change::Saved(row))
    })
    .await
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
