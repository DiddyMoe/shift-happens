//! Repeating availability. Preview and save use the same ordered membership.
use super::{
    AvailabilityData, AvailabilityEntry, availability_row, read_availability,
    require_entry_employee, verify_availability,
};
use crate::{
    entry_intervals::EntryShape,
    error::{AppError, AppResult, ErrorCode},
    metadata::{MetadataClock, check_revision, clock_timestamp},
    records::{Change, RevisionRequest, require_not_archived},
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};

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

pub(super) async fn update_following(
    tx: &mut Transaction<'_, Sqlite>,
    clock: &dyn MetadataClock,
    row: AvailabilityEntry,
    data: &AvailabilityData,
    expected: Vec<Occurrence>,
) -> AppResult<Change<AvailabilityEntry>> {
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
    let dates = following_dates(tx, &row).await?;
    if dates != expected {
        return Err(changed_series());
    }
    if row.data == *data {
        return Ok(Change::Unchanged(row));
    }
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
    if changed.rows_affected() != dates.len() as u64 {
        return Err(changed_series());
    }
    read_availability(tx, &row.id).await.map(Change::Saved)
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
