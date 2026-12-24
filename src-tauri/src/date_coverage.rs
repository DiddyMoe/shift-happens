//! Date-specific headcounts. Resolve holidays first and apply only the changed
//! items. Editing the underlying shift must never silently repurpose an exception.
use crate::{
    coverage,
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::arithmetic_error,
    holidays::{self, CoverageBehavior},
    local_values::{ANALYSIS_SOURCE_LIMIT, LocalDate, SourceRowBudget},
    rule_facts::MaterialFacts,
};
use serde::{Deserialize, Serialize};
use sqlx::{FromRow, Sqlite, SqlitePool, Transaction};
use std::collections::BTreeMap;

#[derive(Serialize, FromRow)]
pub(crate) struct Adjustment {
    date: String,
    pub item_id: String,
    pub required_count: i64,
    pub base_count: i64,
    template_id: String,
    holiday_id: Option<String>,
    current: bool,
}

impl Adjustment {
    pub fn applies(&self, template: &str, holiday: Option<&str>) -> bool {
        self.current && self.template_id == template && self.holiday_id.as_deref() == holiday
    }
}

pub(crate) async fn range(
    tx: &mut Transaction<'_, Sqlite>,
    first: &str,
    last: &str,
    budget: &mut SourceRowBudget,
) -> AppResult<BTreeMap<String, Vec<Adjustment>>> {
    let rows = sqlx::query_as::<_, Adjustment>(
        "SELECT d.operational_date AS date, d.item_id, d.required_count, d.holiday_id,
         i.coverage_template_id AS template_id, i.required_count AS base_count,
         (i.revision=d.item_revision AND s.revision=d.shift_revision
          AND i.active_status='active' AND i.archived_at IS NULL) AS current
         FROM date_coverage d JOIN coverage_template_items i ON i.id=d.item_id
         JOIN shift_templates s ON s.id=i.shift_template_id
         WHERE d.operational_date BETWEEN ? AND ? ORDER BY d.operational_date,d.item_id LIMIT ?",
    )
    .bind(first)
    .bind(last)
    .bind((budget.limit - budget.count + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    budget.reserve(rows.len() as i64)?;
    let mut result = BTreeMap::<String, Vec<Adjustment>>::new();
    for row in rows {
        result.entry(row.date.clone()).or_default().push(row);
    }
    Ok(result)
}

#[derive(Serialize, FromRow)]
struct Line {
    id: String,
    position: String,
    shift: String,
    start_time: String,
    end_time: String,
    start_offset: i64,
    end_offset: i64,
    paid_minutes: i64,
    base_count: i64,
    item_revision: i64,
    shift_revision: i64,
}

#[derive(Serialize)]
pub struct Day {
    date: String,
    template: String,
    holiday: Option<String>,
    #[serde(skip)]
    holiday_id: Option<String>,
    custom: bool,
    lines: Vec<Line>,
    changes: BTreeMap<String, i64>,
    stale_changes: BTreeMap<String, i64>,
    saved_dates: Vec<String>,
    version: String,
}

async fn read(tx: &mut Transaction<'_, Sqlite>, date: &str) -> AppResult<Day> {
    let day = LocalDate::parse(date)?;
    let holidays = holidays::load_active_holidays(tx, day, day).await?;
    let resolved = holidays::resolve_active_holidays(&holidays, day, day)?;
    holidays::require_no_collisions(&holidays::collision_preview(&resolved, day, day)?)?;
    let holiday = resolved.first();
    let custom = holiday.is_some_and(|h| h.coverage_behavior == CoverageBehavior::Custom);
    let template_id = if custom {
        holiday.and_then(|h| h.custom_coverage_template_id.clone())
    } else {
        sqlx::query_scalar::<_, String>(
            "SELECT id FROM coverage_templates WHERE day_type=? AND is_default=1
             AND archived_at IS NULL AND active_status='active'",
        )
        .bind(day.weekday().as_str())
        .fetch_optional(&mut **tx)
        .await?
    }
    .ok_or_else(|| {
        AppError::new(
            ErrorCode::CoverageMissing,
            "Choose an active default for this day in Weekly needs, under Coverage plans and holidays.",
        )
    })?;
    let template = coverage::read_coverage_template(tx, &template_id).await?;
    let lines = sqlx::query_as::<_, Line>(
        "SELECT i.id, coalesce(p.display_label,p.name) AS position, coalesce(i.display_label,s.display_label,s.name) AS shift,
         s.start_time,s.end_time,i.actual_start_day_offset AS start_offset,i.actual_end_day_offset AS end_offset,
         s.paid_minutes,i.required_count AS base_count,i.revision AS item_revision,s.revision AS shift_revision
         FROM coverage_template_items i JOIN shift_positions p ON p.id=i.shift_position_id
         JOIN shift_templates s ON s.id=i.shift_template_id
         WHERE i.coverage_template_id=? AND i.active_status='active' AND i.archived_at IS NULL
         ORDER BY i.sort_order,p.sort_order,s.start_time,i.id LIMIT ?",
    )
    .bind(&template_id)
    .bind((ANALYSIS_SOURCE_LIMIT + 1) as i64)
    .fetch_all(&mut **tx)
    .await?;
    let mut budget = SourceRowBudget::default();
    budget.reserve(lines.len() as i64)?;
    let saved = range(tx, date, date, &mut budget)
        .await?
        .remove(date)
        .unwrap_or_default();
    let mut facts = MaterialFacts::new("update_date_coverage", date);
    facts.text(&template_id);
    facts.text(&serde_json::to_string(&(&lines, &saved, holiday)).map_err(|_| arithmetic_error())?);
    let mut changes = BTreeMap::new();
    let mut stale_changes = BTreeMap::new();
    for row in saved {
        if row.applies(&template_id, holiday.map(|h| h.id.as_str())) {
            changes.insert(row.item_id, row.required_count);
        } else {
            stale_changes.insert(row.item_id, row.required_count);
        }
    }
    Ok(Day {
        date: date.to_owned(),
        template: template.data.name,
        holiday: holiday.map(|h| h.name.clone()),
        custom,
        lines,
        holiday_id: holiday.map(|h| h.id.clone()),
        changes,
        stale_changes,
        saved_dates: Vec::new(),
        version: facts.finish(),
    })
}

pub async fn get(pool: &SqlitePool, date: &str) -> AppResult<Day> {
    let mut tx = pool.begin().await?;
    let mut result = read(&mut tx, date).await?;
    result.saved_dates = sqlx::query_scalar(
        "SELECT DISTINCT operational_date FROM date_coverage ORDER BY operational_date",
    )
    .fetch_all(&mut *tx)
    .await?;
    tx.rollback().await?;
    Ok(result)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Update {
    date: String,
    version: String,
    changes: BTreeMap<String, i64>,
}

pub async fn update(pool: &SqlitePool, request: Update) -> AppResult<()> {
    let mut tx = pool.begin_with("BEGIN IMMEDIATE").await?;
    let day = read(&mut tx, &request.date).await?;
    // During reconciliation allow only a full reset or keeping exactly the
    // overrides still valid for the same item, shift, template and holiday.
    if day.version != request.version
        || (!day.stale_changes.is_empty()
            && !request.changes.is_empty()
            && request.changes != day.changes)
    {
        return Err(AppError::new(
            ErrorCode::StaleRevision,
            "Coverage changed. Reload this date before editing.",
        ));
    }
    let mut changes = request.changes;
    let mut total = 0;
    let mut overrides = Vec::new();
    for line in &day.lines {
        let count = changes.remove(&line.id).unwrap_or(line.base_count);
        if !(0..=100).contains(&count) {
            return Err(AppError::new(
                ErrorCode::InvalidRequiredCount,
                "Choose a whole number from 0 to 100.",
            ));
        }
        total += count;
        if count != line.base_count {
            overrides.push((&line.id, count, line.item_revision, line.shift_revision));
        }
    }
    if !changes.is_empty() || (total == 0 && !overrides.is_empty()) {
        return Err(AppError::new(
            ErrorCode::InvalidCoverageItem,
            "Use shifts from the selected coverage plan and keep at least one staffed shift.",
        ));
    }
    sqlx::query("DELETE FROM date_coverage WHERE operational_date=?")
        .bind(&day.date)
        .execute(&mut *tx)
        .await?;
    if !overrides.is_empty() {
        sqlx::query(
            "INSERT INTO date_coverage(operational_date,item_id,required_count,item_revision,shift_revision,holiday_id)
             SELECT ?1,value->>0,value->>1,value->>2,value->>3,?2 FROM json_each(?3)",
        )
        .bind(&day.date)
        .bind(&day.holiday_id)
        .bind(serde_json::to_string(&overrides).map_err(|_| arithmetic_error())?)
        .execute(&mut *tx)
        .await?;
    }
    tx.commit().await?;
    Ok(())
}
