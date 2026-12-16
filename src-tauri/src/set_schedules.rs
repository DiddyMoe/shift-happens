//! An employee's standing weekly or two-week pattern of shifts. Generation and
//! the editor rank the employee first for these shifts; work rules still apply.
use crate::{
    employees::read_employee,
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{PlannedSlot, Policy},
    local_values::{LocalDate, SourceRowBudget},
    records::{ActiveStatus, require_not_archived},
    settings,
    shift_templates::read_template,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, QueryBuilder, Sqlite, SqlitePool, Transaction};
use std::collections::{BTreeMap, BTreeSet};

/// `days[week * 7 + weekday]`, with Sunday as weekday 0. Revision 0 means the
/// employee has never had a set schedule. A cleared one keeps counting, so a
/// copy read before it was cleared can't be saved over what came after.
#[derive(Serialize)]
pub struct SetSchedule {
    repeat_weeks: i64,
    days: Vec<Option<String>>,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Get {
    employee_id: String,
}

/// All days empty clears the set schedule.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    employee_id: String,
    expected_revision: i64,
    repeat_weeks: i64,
    days: Vec<Option<String>>,
}

#[derive(FromRow)]
pub(crate) struct SetShiftRow {
    employee_id: String,
    repeat_weeks: i64,
    day: i64,
    shift_template_id: String,
}

async fn read(tx: &mut Transaction<'_, Sqlite>, employee_id: &str) -> AppResult<SetSchedule> {
    let header: Option<(i64, i64)> =
        sqlx::query_as("SELECT repeat_weeks, revision FROM set_schedules WHERE employee_id=?")
            .bind(employee_id)
            .fetch_optional(&mut **tx)
            .await?;
    let Some((repeat_weeks, revision)) = header else {
        return Ok(SetSchedule {
            repeat_weeks: 1,
            days: vec![None; 7],
            revision: 0,
        });
    };
    let mut days = vec![None; usize::try_from(repeat_weeks * 7).map_err(|_| corrupt())?];
    let rows: Vec<(i64, String)> = sqlx::query_as(
        "SELECT day, shift_template_id FROM set_schedule_shifts WHERE employee_id=? ORDER BY day",
    )
    .bind(employee_id)
    .fetch_all(&mut **tx)
    .await?;
    for (day, template) in rows {
        *usize::try_from(day)
            .ok()
            .and_then(|day| days.get_mut(day))
            .ok_or_else(corrupt)? = Some(template);
    }
    Ok(SetSchedule {
        repeat_weeks,
        days,
        revision,
    })
}

fn corrupt() -> AppError {
    AppError::new(
        ErrorCode::ConfigurationInvalid,
        "A stored set schedule requires investigation; it has not been changed.",
    )
}

pub async fn get(pool: &SqlitePool, request: Get) -> AppResult<SetSchedule> {
    let mut tx = pool.begin().await?;
    read_employee(&mut tx, &request.employee_id).await?;
    let result = read(&mut tx, &request.employee_id).await?;
    tx.rollback().await?;
    Ok(result)
}

pub async fn update(pool: &SqlitePool, request: Update) -> AppResult<SetSchedule> {
    let length = match request.repeat_weeks {
        1 => 7,
        2 => 14,
        _ => {
            return Err(AppError::new(
                ErrorCode::OutOfRange,
                "Choose a set schedule that repeats every week or every two weeks.",
            ));
        }
    };
    if request.days.len() != length {
        return Err(AppError::new(
            ErrorCode::OutOfRange,
            "Choose a shift or no set shift for each day.",
        ));
    }
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let employee = read_employee(&mut tx, &request.employee_id).await?;
    require_not_archived(&employee.archived_at)?;
    let current = read(&mut tx, &employee.id).await?;
    if current.revision != request.expected_revision {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "This set schedule changed. Reload the employee before saving.",
        ));
    }
    // A cleared set schedule is stored as an empty weekly one.
    let (repeat_weeks, days) = if request.days.iter().all(Option::is_none) {
        (1, vec![None; 7])
    } else {
        (request.repeat_weeks, request.days)
    };
    if current.repeat_weeks == repeat_weeks && current.days == days {
        tx.rollback().await?;
        return Ok(current);
    }
    if repeat_weeks == 2 {
        let settings = settings::read_in_transaction(&mut tx).await?;
        if Policy::from_settings(&settings)?.anchor.is_none() {
            return Err(AppError::new(
                ErrorCode::TwoWeekAnchorRequired,
                "Set the two-week pay period start in Settings before using a two-week set schedule.",
            ));
        }
    }
    // A shift already in the pattern may stay after it is made inactive.
    let mut checked: BTreeSet<&str> = current.days.iter().flatten().map(String::as_str).collect();
    for id in days.iter().flatten() {
        if checked.insert(id.as_str()) {
            let template = read_template(&mut tx, id).await?;
            if template.archived_at.is_some() || template.data.active_status != ActiveStatus::Active
            {
                return Err(AppError::new(
                    ErrorCode::InvalidShiftTemplate,
                    "Choose active shifts for the set schedule.",
                ));
            }
        }
    }
    delete(&mut tx, &employee.id).await?;
    let revision = current.revision + 1;
    sqlx::query("INSERT INTO set_schedules (employee_id, repeat_weeks, revision) VALUES (?,?,?)")
        .bind(&employee.id)
        .bind(repeat_weeks)
        .bind(revision)
        .execute(&mut *tx)
        .await?;
    // One statement for every set shift; at most 14 rows × 3 binds.
    if days.iter().any(Option::is_some) {
        let shifts = days
            .iter()
            .enumerate()
            .filter_map(|(day, id)| Some((day as i64, id.as_ref()?)));
        QueryBuilder::<Sqlite>::new(
            "INSERT INTO set_schedule_shifts (employee_id, day, shift_template_id) ",
        )
        .push_values(shifts, |mut row, (day, id)| {
            row.push_bind(&employee.id).push_bind(day).push_bind(id);
        })
        .build()
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(SetSchedule {
        repeat_weeks,
        days,
        revision,
    })
}

async fn delete(tx: &mut Transaction<'_, Sqlite>, employee_id: &str) -> AppResult<()> {
    for sql in [
        "DELETE FROM set_schedule_shifts WHERE employee_id=?",
        "DELETE FROM set_schedules WHERE employee_id=?",
    ] {
        sqlx::query(sql)
            .bind(employee_id)
            .execute(&mut **tx)
            .await?;
    }
    Ok(())
}

/// Set shifts for the given active employees, within the shared row budget.
pub(crate) async fn load(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    employee_ids: &str,
) -> AppResult<Vec<SetShiftRow>> {
    let rows = sqlx::query_as::<_, SetShiftRow>(
        "SELECT d.employee_id, s.repeat_weeks, d.day, d.shift_template_id
         FROM set_schedule_shifts d JOIN set_schedules s ON s.employee_id=d.employee_id
         WHERE d.employee_id IN (SELECT value FROM json_each(?1))
         ORDER BY d.employee_id, d.day LIMIT ?2",
    )
    .bind(employee_ids)
    .bind((budget.limit - budget.count + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    budget.reserve(rows.len() as i64)?;
    Ok(rows)
}

/// Whether any active employee has a two-week set schedule.
pub(crate) async fn uses_two_week(tx: &mut Transaction<'_, Sqlite>) -> AppResult<bool> {
    Ok(sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM set_schedules s JOIN employees e ON e.id=s.employee_id
         WHERE s.repeat_weeks=2 AND e.active_status='active' AND e.archived_at IS NULL)",
    )
    .fetch_one(&mut **tx)
    .await?)
}

struct Pattern {
    repeat_weeks: i64,
    days: [Option<String>; 14],
}

/// Set shifts by employee, plus the shifts each date actually needs, so a set
/// shift that isn't scheduled that day doesn't hold the employee back.
#[derive(Default)]
pub(crate) struct SetShifts {
    patterns: BTreeMap<String, Pattern>,
    planned: BTreeMap<LocalDate, BTreeSet<String>>,
}

impl SetShifts {
    pub fn new(rows: Vec<SetShiftRow>) -> AppResult<Self> {
        let mut patterns = BTreeMap::<String, Pattern>::new();
        for row in rows {
            let pattern = patterns.entry(row.employee_id).or_insert_with(|| Pattern {
                repeat_weeks: row.repeat_weeks,
                days: Default::default(),
            });
            let day = usize::try_from(row.day).map_err(|_| corrupt())?;
            if !(1..=2).contains(&row.repeat_weeks) || day >= (row.repeat_weeks * 7) as usize {
                return Err(corrupt());
            }
            pattern.days[day] = Some(row.shift_template_id);
        }
        Ok(Self {
            patterns,
            planned: BTreeMap::new(),
        })
    }

    pub fn plan(&mut self, slots: &[PlannedSlot]) {
        if self.patterns.is_empty() {
            return;
        }
        for slot in slots {
            let id = &slot.slot.structure().shift_template_id;
            let shifts = self.planned.entry(slot.date).or_default();
            if !shifts.contains(id) {
                shifts.insert(id.clone());
            }
        }
    }

    /// `Some(true)` when the employee's set shift that date is this shift,
    /// `Some(false)` when it is another shift scheduled that date.
    pub fn matches(
        &self,
        employee_id: &str,
        date: LocalDate,
        shift_id: &str,
        anchor: Option<LocalDate>,
    ) -> Option<bool> {
        let pattern = self.patterns.get(employee_id)?;
        // Weeks run Sunday to Saturday, as the editor shows them. Week 1 is
        // the week that holds the pay period start.
        let week = if pattern.repeat_weeks == 2 {
            let anchor = anchor?;
            (date.days_since(anchor) + anchor.weekday() as i64)
                .div_euclid(7)
                .rem_euclid(2)
        } else {
            0
        };
        let day = usize::try_from(week * 7 + date.weekday() as i64).ok()?;
        let set = pattern.days.get(day)?.as_deref()?;
        if set == shift_id {
            Some(true)
        } else {
            self.planned
                .get(&date)
                .is_some_and(|shifts| shifts.contains(set))
                .then_some(false)
        }
    }
}
