//! Read-only review data. None of these operations modify assignments.
use crate::{
    availability_pto::PtoData,
    error::AppResult,
    local_values::{LocalDate, LocalDateTime, LocalInterval},
    schedules::ScheduleStatus,
};
use serde::Serialize;
use sqlx::{FromRow, SqlitePool};

#[derive(Serialize, FromRow)]
pub struct PreviousSlot {
    assignment_id: String,
    employee_id: Option<String>,
    employee_name: Option<String>,
    final_revision: i64,
}

pub async fn previous(pool: &SqlitePool, id: &str) -> AppResult<Vec<PreviousSlot>> {
    Ok(sqlx::query_as(
        "SELECT assignment_id,employee_id,employee_name,final_revision
        FROM reopened_roster WHERE schedule_id=?",
    )
    .bind(id)
    .fetch_all(pool)
    .await?)
}

#[derive(Serialize, FromRow)]
pub struct Impact {
    schedule_id: String,
    schedule_name: String,
    status: ScheduleStatus,
    id: String,
    position: String,
    actual_start_datetime: String,
    actual_end_datetime: String,
}

pub async fn impact(pool: &SqlitePool, entry: PtoData) -> AppResult<Vec<Impact>> {
    let shape = entry.shape()?;
    let first = LocalDate::parse(&entry.start_date)?;
    let last = LocalDate::parse(&entry.end_date)?;
    let start = shape.on_date(first)?.start();
    let end = shape.on_date(last)?.end();
    // The employee/actual-start index also covers prior-night assignments.
    // A shift is shorter than a civil day, so bound the scan on both sides.
    let rows = sqlx::query_as::<_, Impact>(
        "SELECT a.schedule_id,s.name AS schedule_name,s.status,a.id,
         coalesce(a.position_display_snapshot,a.position_name_snapshot) AS position,
         a.actual_start_datetime,a.actual_end_datetime
         FROM schedule_assignments a JOIN schedules s ON a.schedule_id=s.id
         WHERE a.assigned_employee_id=? AND s.archived_at IS NULL
         AND a.actual_start_datetime>=? AND a.actual_start_datetime<? AND a.actual_end_datetime>?
         ORDER BY a.actual_start_datetime,s.name,a.id",
    )
    .bind(entry.employee_id)
    .bind(first.subtract_days(1).unwrap_or(first).format())
    .bind(end.format())
    .bind(start.format())
    .fetch_all(pool)
    .await?;
    let mut hits = Vec::new();
    for row in rows {
        let from = LocalDateTime::parse(&row.actual_start_datetime)?;
        let to = LocalDateTime::parse(&row.actual_end_datetime)?;
        let shift = LocalInterval::new(from, to)?;
        let mut date = first.max(from.date().subtract_days(1).unwrap_or(from.date()));
        while date <= last && date <= to.date() {
            if shape.on_date(date)?.overlaps(shift) {
                hits.push(row);
                break;
            }
            if date == last || date == to.date() {
                break;
            }
            date = date.add_days(1)?;
        }
    }
    Ok(hits)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BoundaryRequest {
    schedule: crate::employees::RevisionRequest,
    previous: bool,
}
#[derive(Serialize, FromRow)]
pub struct BoundaryShift {
    schedule_id: String,
    assigned_employee_id: String,
    employee_display_name_snapshot: Option<String>,
    schedule_date: String,
    actual_start_datetime: String,
    actual_end_datetime: String,
    shift_paid_minutes_snapshot: i64,
    shift_recovery_snapshot: bool,
    assignment_source: String,
}

/// Only a workweek at the chosen edge can contribute. Also covers the
/// maximum 48-hour rest setting and the next-day coverage offsets.
pub async fn boundary(
    pool: &SqlitePool,
    request: BoundaryRequest,
) -> AppResult<Vec<BoundaryShift>> {
    let mut tx = pool.begin().await?;
    let row = crate::schedules::read_schedule(&mut tx, &request.schedule.id).await?;
    crate::employees::check_revision(&row.id, row.revision, request.schedule.expected_revision)?;
    if row.archived_at.is_some() || row.status != ScheduleStatus::Final {
        return Err(crate::error::AppError::new(
            crate::error::ErrorCode::StaleRevision,
            "Reopen the review to choose an active final schedule.",
        ));
    }
    let first = LocalDate::parse(&row.start_date)?;
    let last = LocalDate::parse(&row.end_date)?;
    let (a, b) = if request.previous {
        (last.subtract_days(6).unwrap_or(first), last)
    } else {
        (first, first.add_days(6).unwrap_or(last))
    };
    let shifts = sqlx::query_as(
        "SELECT schedule_id, assigned_employee_id, employee_display_name_snapshot,
      schedule_date, actual_start_datetime, actual_end_datetime, shift_paid_minutes_snapshot,
      shift_recovery_snapshot, assignment_source FROM schedule_assignments
      WHERE schedule_id=? AND schedule_date BETWEEN ? AND ? AND assigned_employee_id IS NOT NULL",
    )
    .bind(&row.id)
    .bind(a.format())
    .bind(b.format())
    .fetch_all(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(shifts)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HistoryRequest {
    schedules: Vec<crate::employees::RevisionRequest>,
    start: String,
    end: String,
}

#[derive(Serialize, FromRow)]
pub struct DailyWork {
    pub employee_id: String,
    pub name: Option<String>,
    pub date: String,
    pub minutes: i64,
    pub shifts: i64,
    pub nights: i64,
    pub holidays: i64,
}

/// Retain only daily totals, so reviewing a few weeks doesn't transfer whole
/// years of assignment details or notes. Never count competing finals together.
pub async fn history(pool: &SqlitePool, request: HistoryRequest) -> AppResult<Vec<DailyWork>> {
    use crate::error::{AppError, ErrorCode};
    let start = LocalDate::parse(&request.start)?;
    let end = LocalDate::parse(&request.end)?;
    if end < start
        || end.days_since(start) >= 56
        || request.schedules.is_empty()
        || request.schedules.len() > 56
    {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Choose final schedules within an eight-week window.",
        ));
    }
    let mut tx = pool.begin().await?;
    let mut dates = std::collections::BTreeSet::new();
    let mut days = Vec::new();
    for selected in request.schedules {
        let row = crate::schedules::read_schedule(&mut tx, &selected.id).await?;
        crate::employees::check_revision(&row.id, row.revision, selected.expected_revision)?;
        let first = start.max(LocalDate::parse(&row.start_date)?);
        let last = end.min(LocalDate::parse(&row.end_date)?);
        if row.status != ScheduleStatus::Final || last < first {
            return Err(AppError::new(
                ErrorCode::InvalidSchedule,
                "Choose final schedules covering the selected dates.",
            ));
        }
        for offset in 0..=last.days_since(first) {
            if !dates.insert(first.add_days(offset)?) {
                return Err(AppError::new(
                    ErrorCode::InvalidSchedule,
                    "Choose one final schedule for overlapping dates.",
                ));
            }
        }
        let totals=sqlx::query_as::<_,DailyWork>(
            "SELECT assigned_employee_id AS employee_id, max(employee_display_name_snapshot) AS name,
            schedule_date AS date, sum(shift_paid_minutes_snapshot) AS minutes, count(*) AS shifts,
            sum(shift_night_snapshot) AS nights, count(holiday_id) AS holidays
            FROM schedule_assignments WHERE schedule_id=? AND schedule_date BETWEEN ? AND ?
            AND assigned_employee_id IS NOT NULL AND open_shift=0
            GROUP BY schedule_date, assigned_employee_id LIMIT ?"
        ).bind(row.id).bind(first.format()).bind(last.format()).bind((100001-days.len()) as i64).fetch_all(&mut *tx).await?;
        days.extend(totals);
        if days.len() > 100000 {
            return Err(crate::local_values::input_limit_error(
                "daily_totals",
                100000,
                days.len(),
            ));
        }
    }
    tx.commit().await?;
    Ok(days)
}
