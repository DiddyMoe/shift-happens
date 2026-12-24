//! Bounded, note-free source reads and complete structural preflight.
use crate::{
    coverage::{self, CoverageItem, CoverageTemplate},
    employees::{self, Employee, RulePeriod},
    entry_intervals::touched_days,
    error::{AppError, AppResult, ErrorCode},
    generation::{Ingredients, Surroundings},
    generation_snapshot::{
        ASSIGNMENT_LIMIT, CapturedSetting, GENERATOR_VERSION, GenerationSettingsSnapshot,
        SelectedCoverage,
    },
    holidays::{self, CoverageBehavior, Holiday},
    local_values::{
        ExpandedIntervalBudget, GENERATION_CANDIDATE_LIMIT, LocalDate, LocalDateRange,
        LocalDateTime, LocalInterval, SourceRowBudget, Weekday, anchored_two_week_range,
        input_limit_error, workweek_range,
    },
    positions::Position,
    schedule_assignments::ValidatedCoverageSlot,
    schedule_sources::{
        RuleSourceIds, analysis_employee_rows, json_ids, load_counted, load_rule_sources,
        verify_employee_row,
    },
    scheduling_rules::RuleIndexes,
    settings::{self, SettingValue, SettingView},
    shift_templates::ShiftTemplate,
};
use serde::Serialize;
use sqlx::{FromRow, Sqlite, Transaction};
use std::collections::{BTreeMap, BTreeSet};

pub(crate) fn generation_error(mut error: AppError) -> AppError {
    if matches!(error.code, ErrorCode::InputLimitExceeded) {
        error.code = ErrorCode::GenerationInputLimitExceeded;
    }
    error
}
pub(crate) fn arithmetic_error() -> AppError {
    AppError::new(
        ErrorCode::OutOfRange,
        "Generation arithmetic exceeds the supported range; nothing was created.",
    )
}
pub(crate) fn add(a: i64, b: i64) -> AppResult<i64> {
    a.checked_add(b).ok_or_else(arithmetic_error)
}
pub(crate) fn fatal(
    code: ErrorCode,
    message: &'static str,
    date: Option<LocalDate>,
    id: Option<&str>,
) -> AppError {
    let mut error = AppError::new(code, message);
    error.context.key = date.map(LocalDate::format);
    error.context.id = id.map(str::to_owned);
    error
}

pub(crate) struct Policy {
    pub workweek: Weekday,
    pub anchor: Option<LocalDate>,
    pub holiday_year: i64,
    pub consecutive: i64,
    pub quick: bool,
    pub rest: i64,
    pub overtime: i64,
}
impl Policy {
    pub fn from_settings(settings: &[SettingView]) -> AppResult<Self> {
        let value = |key: &str| {
            settings
                .iter()
                .find(|s| s.key == key)
                .map(|s| s.value.as_ref())
                .ok_or_else(|| {
                    AppError::new(
                        ErrorCode::InvalidSetting,
                        "A generation setting is missing.",
                    )
                    .setting(key)
                })
        };
        let wrong_type = |key: &str| {
            AppError::new(
                ErrorCode::InvalidSetting,
                "A generation setting has the wrong type.",
            )
            .setting(key)
        };
        let integer = |key: &str| match value(key)? {
            Some(SettingValue::Integer(v)) => Ok(*v),
            _ => Err(wrong_type(key)),
        };
        Ok(Self {
            workweek: match value("workweek_start_weekday")? {
                Some(SettingValue::Weekday(w)) => *w,
                _ => return Err(wrong_type("workweek_start_weekday")),
            },
            anchor: match value("two_week_period_anchor_date")? {
                None => None,
                Some(SettingValue::Date(d)) => Some(LocalDate::parse(d)?),
                _ => return Err(wrong_type("two_week_period_anchor_date")),
            },
            holiday_year: integer("holiday_rotation_start_year")?,
            consecutive: integer("max_consecutive_workdays")?,
            quick: match value("quick_turnaround_rule_enabled")? {
                Some(SettingValue::Boolean(v)) => *v,
                _ => return Err(wrong_type("quick_turnaround_rule_enabled")),
            },
            rest: integer("minimum_rest_minutes_between_shifts")?,
            overtime: integer("weekly_overtime_threshold_minutes")?,
        })
    }
    pub fn period(&self, date: LocalDate, period: RulePeriod) -> AppResult<LocalDateRange> {
        match period {
            RulePeriod::Week => workweek_range(date, self.workweek),
            RulePeriod::TwoWeek => anchored_two_week_range(
                date,
                self.anchor.ok_or_else(|| {
                    AppError::new(
                        ErrorCode::TwoWeekAnchorRequired,
                        "Set the two-week pay period start in Rules before generating schedules for employees with two-week rules.",
                    )
                })?,
            ),
            RulePeriod::None => Err(arithmetic_error()),
        }
    }
}

const COVERAGE_COLUMNS: &str = "id,seed_key,name,day_type,is_default,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const ITEM_COLUMNS: &str = "id,seed_key,coverage_template_id,shift_position_id,shift_template_id,display_label,sort_order,required_count,actual_start_day_offset,actual_end_day_offset,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const POSITION_COLUMNS: &str = "id,seed_key,name,display_label,sort_order,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const SHIFT_COLUMNS: &str = "id,seed_key,name,display_label,start_time,end_time,time_of_day,unpaid_lunch_minutes,paid_minutes,requires_recovery_after_shift,is_night_shift,color_hex,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const HOLIDAY_COLUMNS: &str = "id,seed_key,name,holiday_set,date_kind,month,day_of_month,weekday,nth,exact_date,coverage_behavior,custom_coverage_template_id,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) struct PlannedSlot {
    pub slot: ValidatedCoverageSlot,
    pub date: LocalDate,
    pub interval: LocalInterval,
    pub week: LocalDateRange,
    pub two_week: Option<LocalDateRange>,
    pub holiday_group: Option<employees::HolidayGroup>,
}
impl PlannedSlot {
    pub(crate) fn period(&self, rule: RulePeriod) -> AppResult<&LocalDateRange> {
        match rule {
            RulePeriod::Week => Ok(&self.week),
            RulePeriod::TwoWeek => self.two_week.as_ref().ok_or_else(arithmetic_error),
            RulePeriod::None => Err(arithmetic_error()),
        }
    }
}
#[derive(Serialize)]
pub struct PartialMinimumPeriod {
    pub period: RulePeriod,
    pub start_date: String,
    pub end_exclusive: String,
    pub employee_count: i64,
}
#[derive(Serialize)]
pub struct CapacityGap {
    at: String,
    required: i64,
    coverage_dates: Vec<String>,
}

#[derive(Serialize)]
pub struct DailyShortfall {
    date: String,
    open: usize,
}

#[derive(Serialize)]
pub struct Capacity {
    paid_minutes: i64,
    peak: i64,
    gaps: Vec<CapacityGap>,
    daily_shortfalls: Vec<DailyShortfall>,
}

// Sweep actual intervals, grouping all changes at the same instant. A shift
// ending at 07:00 frees a person for a 07:00 start. Keep the operational
// dates contributing to each peak so overnight shifts link to the right day.
fn capacity(lines: &[PlannedSlot], staff: usize) -> AppResult<Capacity> {
    let mut events = BTreeMap::<LocalDateTime, BTreeMap<LocalDate, i64>>::new();
    let mut paid_minutes = 0;
    let mut daily_shortfalls = Vec::new();
    // Each line represents all of its openings. Generation assigns a person
    // at most once per operational date, even for non-overlapping shifts.
    for day in lines.chunk_by(|a, b| a.date == b.date) {
        let date = day[0].date;
        let mut demand = 0;
        for slot in day {
            let count = slot.slot.structure().coverage_required_count_snapshot;
            demand += count as usize;
            let paid = slot.slot.structure().shift_paid_minutes_snapshot;
            paid_minutes = add(
                paid_minutes,
                paid.checked_mul(count).ok_or_else(arithmetic_error)?,
            )?;
            let start = slot.interval.start();
            let end = slot.interval.end();
            *events.entry(start).or_default().entry(date).or_default() += count;
            *events.entry(end).or_default().entry(date).or_default() -= count;
            if start.date() != end.date() {
                events.entry(end.date().midnight()).or_default();
            }
        }
        if demand > staff {
            daily_shortfalls.push(DailyShortfall {
                date: date.format(),
                open: demand - staff,
            });
        }
    }
    let mut active = BTreeMap::<LocalDate, i64>::new();
    let mut peak = 0;
    let mut daily = BTreeMap::<LocalDate, CapacityGap>::new();
    for (at, changes) in events {
        for (date, delta) in changes {
            *active.entry(date).or_default() += delta;
        }
        active.retain(|_, count| *count > 0);
        let required: i64 = active.values().sum();
        peak = peak.max(required);
        if required > staff as i64
            && daily
                .get(&at.date())
                .is_none_or(|gap| gap.required < required)
        {
            daily.insert(
                at.date(),
                CapacityGap {
                    at: at.format(),
                    required,
                    coverage_dates: active.keys().map(|date| date.format()).collect(),
                },
            );
        }
    }
    Ok(Capacity {
        paid_minutes,
        peak,
        gaps: daily.into_values().collect(),
        daily_shortfalls,
    })
}

#[derive(Serialize)]
pub struct GenerationReadiness {
    pub capacity: Capacity,
    #[serde(flatten)]
    summary: PreflightSummary,
    #[serde(flatten)]
    ingredients: Ingredients,
}

#[derive(Serialize)]
pub(crate) struct PreflightSummary {
    pub adjusted_dates: Vec<String>,
    pub active_employee_count: usize,
    pub planned_slot_count: usize,
    pub candidate_evaluation_count: usize,
    pub current_setting_revision: i64,
    pub two_week_anchor_required: bool,
    pub two_week_anchor_date: Option<String>,
    pub partial_minimum_periods: Vec<PartialMinimumPeriod>,
}
pub(crate) struct RuleInputs {
    pub employees: Vec<Employee>,
    pub slots: Vec<PlannedSlot>,
    pub policy: Policy,
    pub indexes: RuleIndexes,
}
pub(crate) struct Inputs {
    pub rules: RuleInputs,
    pub snapshot: GenerationSettingsSnapshot,
    pub summary: PreflightSummary,
    pub source_count: usize,
    pub sql_read_count: i64,
    pub expanded_count: usize,
}
impl std::ops::Deref for Inputs {
    type Target = RuleInputs;
    fn deref(&self) -> &Self::Target {
        &self.rules
    }
}

// The readiness screen needs validated lines and full counts, but no individual
// openings. Keep compact inputs private until a generator or week copy expands
// them on its worker thread.
pub(crate) struct Preflight(Inputs);

impl Preflight {
    // Only the readiness screen displays capacity and what goes in. Sweep
    // compact lines before expansion and keep this work out of generation and
    // week-copy writes.
    pub(crate) fn into_readiness(
        self,
        start: LocalDate,
        end: LocalDate,
        surroundings: Surroundings,
    ) -> AppResult<GenerationReadiness> {
        Ok(GenerationReadiness {
            capacity: capacity(&self.0.slots, self.0.employees.len())?,
            ingredients: Ingredients::count(
                &self.0.slots,
                &self.0.employees,
                &self.0.policy,
                start,
                end,
                surroundings,
            )?,
            summary: self.0.summary,
        })
    }

    pub(crate) fn expand(self) -> AppResult<Inputs> {
        let mut inputs = self.0;
        let slots = &mut inputs.rules.slots;
        let count = inputs.summary.planned_slot_count;
        if slots.len() != count {
            // Append each opening's successor in place. Each line starts at
            // index one and stops at its validated (possibly adjusted) count.
            slots.reserve_exact(count - slots.len());
            let mut i = 0;
            while i < slots.len() {
                let line = &slots[i];
                if let Some(slot) = line.slot.next_slot() {
                    slots.push(PlannedSlot { slot, ..*line });
                }
                i += 1;
            }
            if slots.len() != count {
                return Err(arithmetic_error());
            }
        }
        slots.sort_unstable_by(|a, b| {
            let a = a.slot.structure();
            let b = b.slot.structure();
            (
                &a.schedule_date,
                a.coverage_template_seed_key_snapshot
                    .as_deref()
                    .unwrap_or(&a.coverage_template_id),
                a.coverage_sort_order_snapshot,
                a.coverage_item_seed_key_snapshot
                    .as_deref()
                    .or(a.coverage_item_id.as_deref()),
                a.coverage_slot_index_snapshot,
                &a.actual_start_datetime,
                &a.coverage_item_id,
            )
                .cmp(&(
                    &b.schedule_date,
                    b.coverage_template_seed_key_snapshot
                        .as_deref()
                        .unwrap_or(&b.coverage_template_id),
                    b.coverage_sort_order_snapshot,
                    b.coverage_item_seed_key_snapshot
                        .as_deref()
                        .or(b.coverage_item_id.as_deref()),
                    b.coverage_slot_index_snapshot,
                    &b.actual_start_datetime,
                    &b.coverage_item_id,
                ))
        });
        Ok(inputs)
    }
}

// Keep overrides with the selected template. Bounds and expansion must skip
// exactly the same zero-count lines, including on overnight boundary dates.
struct CoverageDay {
    date: LocalDate,
    template_id: String,
    holiday_id: Option<String>,
    overrides: BTreeMap<String, i64>,
}

struct CoveragePlan {
    holidays: Vec<Holiday>,
    templates: BTreeMap<String, CoverageTemplate>,
    template_ids: String,
    days: Vec<CoverageDay>,
    selected: BTreeMap<String, SelectedCoverage>,
    adjusted_dates: Vec<String>,
    planned_count: i64,
}

async fn select_coverage(
    tx: &mut Transaction<'_, Sqlite>,
    start: LocalDate,
    end: LocalDate,
    budget: &mut SourceRowBudget,
    sql_reads: &mut i64,
) -> AppResult<CoveragePlan> {
    let mut dates = Vec::new();
    let mut months = BTreeSet::new();
    let mut date = start;
    loop {
        dates.push(date);
        months.insert(date.month());
        if date == end {
            break;
        }
        date = date.add_days(1)?;
    }
    let first = start.format();
    let last = end.format();
    let months = serde_json::to_string(&months).map_err(|_| arithmetic_error())?;
    let holidays: Vec<Holiday> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "holidays",
            HOLIDAY_COLUMNS,
            "active_status='active' AND archived_at IS NULL AND
         ((date_kind='exact_date' AND exact_date BETWEEN ?1 AND ?2) OR
          (date_kind<>'exact_date' AND month IN (SELECT value FROM json_each(?3))))",
        ),
        (&first, &last, &months),
    )
    .await?;
    let resolved = holidays::resolve_active_holidays(&holidays, start, end)?;
    holidays::require_no_collisions(&holidays::collision_preview(&resolved, start, end)?)?;
    let holidays_by_date: BTreeMap<_, _> = resolved
        .iter()
        .map(|h| (h.date.as_str(), h.id.as_str()))
        .collect();
    let holiday_rows: BTreeMap<_, _> = holidays.iter().map(|h| (h.id.as_str(), h)).collect();
    let mut coverage_ids = BTreeSet::new();
    let mut defaults = BTreeMap::new();
    // Custom holidays don't require a normal default for their weekday.
    let weekdays: BTreeSet<_> = dates
        .iter()
        .filter(|d| {
            holidays_by_date
                .get(d.format().as_str())
                .and_then(|id| holiday_rows.get(id))
                .is_none_or(|h| h.data.coverage_behavior == CoverageBehavior::Normal)
        })
        .map(|d| d.weekday().as_str())
        .collect();
    *sql_reads = add(*sql_reads, 1)?;
    let choices = sqlx::query_as::<_, (String, String, i64)>(
        "SELECT day_type, min(id), count(*) FROM coverage_templates
         WHERE is_default=1 AND active_status='active' AND archived_at IS NULL
         AND day_type <> 'holiday_custom' GROUP BY day_type",
    )
    .fetch_all(&mut **tx)
    .await?;
    for weekday in weekdays {
        let Some((_, id, count)) = choices.iter().find(|(day, _, _)| day == weekday) else {
            return Err(fatal(
                ErrorCode::CoverageMissing,
                "Select one active normal default for this weekday in Weekly needs, under Coverage plans and holidays.",
                None,
                Some(weekday),
            ));
        };
        if *count != 1 {
            return Err(fatal(
                ErrorCode::CoverageAmbiguous,
                "More than one normal default is selected for a weekday. Resolve coverage selection before generation.",
                None,
                Some(weekday),
            ));
        }
        defaults.insert(weekday, id.clone());
        coverage_ids.insert(id.clone());
    }
    for holiday in &resolved {
        if holiday.coverage_behavior == CoverageBehavior::Custom {
            coverage_ids.insert(
                holiday
                    .custom_coverage_template_id
                    .clone()
                    .ok_or_else(arithmetic_error)?,
            );
        }
    }
    let ids = json_ids(coverage_ids.iter().map(String::as_str))?;
    let templates: Vec<CoverageTemplate> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "coverage_templates",
            COVERAGE_COLUMNS,
            "id IN (SELECT value FROM json_each(?3))",
        ),
        (&first, &last, &ids),
    )
    .await?;
    let templates: BTreeMap<_, _> = templates.into_iter().map(|t| (t.id.clone(), t)).collect();
    let mut selections = Vec::new();
    let mut selected = BTreeMap::new();
    let mut planned_count = 0i64;
    // One bounded aggregate for all selected templates. Invalid counts never
    // enter the sum, and an absent group represents empty coverage.
    *sql_reads = add(*sql_reads, 1)?;
    let template_counts: BTreeMap<_, _> = sqlx::query_as::<_, (String, Option<i64>)>(
        "WITH items AS (
            SELECT coverage_template_id, CASE WHEN typeof(required_count)='integer'
                   AND required_count BETWEEN 1 AND 100 THEN required_count END AS valid_count
            FROM coverage_template_items
            WHERE coverage_template_id IN (SELECT value FROM json_each(?))
              AND active_status='active' AND archived_at IS NULL
         )
         SELECT coverage_template_id, CASE WHEN count(*)=count(valid_count) THEN sum(valid_count) END
         FROM items
         GROUP BY coverage_template_id",
    ).bind(&ids).fetch_all(&mut **tx).await?.into_iter().collect();
    for id in &coverage_ids {
        let template = templates.get(id).ok_or_else(|| {
            fatal(
                ErrorCode::CoverageSourceInvalid,
                "A selected coverage source is missing.",
                None,
                Some(id),
            )
        })?;
        coverage::verify_template(template)?;
        if template.archived_at.is_some()
            || template.data.active_status != employees::ActiveStatus::Active
        {
            return Err(fatal(
                ErrorCode::CoverageSourceInvalid,
                "Selected coverage must be active and non-archived.",
                None,
                Some(id),
            ));
        }
        if template_counts.get(id) == Some(&None) {
            return Err(fatal(
                ErrorCode::InvalidRequiredCount,
                "Repair invalid required counts in the selected coverage.",
                None,
                Some(id),
            ));
        }
    }
    let mut adjustments = crate::date_coverage::range(tx, &first, &last, budget).await?;
    *sql_reads = add(*sql_reads, 1)?;
    let adjusted_dates = adjustments.keys().cloned().collect();
    for date in dates {
        let date_text = date.format();
        let holiday = holidays_by_date
            .get(date_text.as_str())
            .and_then(|id| holiday_rows.get(id))
            .copied();
        let id = match holiday {
            Some(h) if h.data.coverage_behavior == CoverageBehavior::Custom => h
                .data
                .custom_coverage_template_id
                .as_ref()
                .ok_or_else(arithmetic_error)?,
            _ => defaults
                .get(date.weekday().as_str())
                .ok_or_else(arithmetic_error)?,
        };
        let mut count = template_counts.get(id).copied().flatten().unwrap_or(0);
        let mut overrides = BTreeMap::new();
        if let Some(changes) = adjustments.remove(&date_text) {
            for change in changes {
                if !change.applies(id, holiday.map(|h| h.id.as_str())) {
                    return Err(fatal(
                        ErrorCode::CoverageSourceInvalid,
                        "The coverage plan, shift or holiday for a date exception changed. Review that date and clear outdated counts before generating.",
                        Some(date),
                        Some(id),
                    ));
                }
                count = add(count, change.required_count - change.base_count)?;
                overrides.insert(change.item_id, change.required_count);
            }
        }
        if count == 0 {
            return Err(fatal(
                ErrorCode::CoverageEmpty,
                if !overrides.is_empty() {
                    "This date's exception leaves no staffed shifts. Increase a count or restore the default coverage for this date."
                } else {
                    "Add active shifts to the selected coverage plan before generation."
                },
                Some(date),
                Some(id),
            ));
        }
        planned_count = add(planned_count, count)?;
        if planned_count > ASSIGNMENT_LIMIT as i64 {
            let mut error = fatal(
                ErrorCode::PlannedSlotLimitExceeded,
                "The complete plan exceeds 100,000 slots. Reduce the range or required counts.",
                Some(date),
                Some(id),
            );
            error.context.limit_kind = Some("planned_slots");
            error.context.limit = Some(ASSIGNMENT_LIMIT);
            error.context.observed_count = Some(planned_count as usize);
            return Err(error);
        }
        let template = templates.get(id).ok_or_else(arithmetic_error)?;
        selected.insert(
            date_text,
            SelectedCoverage {
                id: id.clone(),
                seed_key: template.seed_key.clone(),
                revision: template.revision,
            },
        );
        selections.push(CoverageDay {
            date,
            template_id: id.clone(),
            holiday_id: holiday.map(|h| h.id.clone()),
            overrides,
        });
    }
    Ok(CoveragePlan {
        holidays,
        templates,
        template_ids: ids,
        days: selections,
        selected,
        adjusted_dates,
        planned_count,
    })
}

fn coverage_bounds(
    start: LocalDate,
    end: LocalDate,
    selections: &[CoverageDay],
    items_by_template: &BTreeMap<String, Vec<CoverageItem>>,
    shifts: &[ShiftTemplate],
) -> AppResult<(usize, LocalDate, LocalDate)> {
    let shift_rows: BTreeMap<_, _> = shifts.iter().map(|s| (s.id.as_str(), s)).collect();
    let mut line_count = 0;
    let mut actual_first = None;
    let mut actual_last = None;
    for CoverageDay {
        date,
        template_id: id,
        overrides,
        ..
    } in selections
    {
        let lines = items_by_template
            .get(id.as_str())
            .ok_or_else(arithmetic_error)?;
        // Each day has coverage and shifts touch only that day or the next.
        // Only the boundary dates can extend the range of days to load. The
        // worker below still validates every dated interval, including offsets.
        if *date != start && *date != end {
            let skipped = overrides.values().filter(|&&n| n == 0).count();
            line_count += lines
                .len()
                .checked_sub(skipped)
                .ok_or_else(arithmetic_error)?;
            continue;
        }
        for item in lines {
            if overrides.get(&item.id) == Some(&0) {
                continue;
            }
            line_count += 1;
            let shift = shift_rows
                .get(item.data.shift_template_id.as_str())
                .ok_or_else(|| {
                    fatal(
                        ErrorCode::CoverageSourceInvalid,
                        "A coverage shift source is missing.",
                        Some(*date),
                        Some(&item.id),
                    )
                })?;
            let (interval, _) = coverage::shift_interval(
                *date,
                &shift.data.start_time,
                &shift.data.end_time,
                item.data.actual_start_day_offset,
                item.data.actual_end_day_offset,
            )?;
            let start = interval.start();
            let end = interval.end();
            actual_first = Some(actual_first.map_or(start, |old: LocalDateTime| old.min(start)));
            actual_last = Some(actual_last.map_or(end, |old: LocalDateTime| old.max(end)));
        }
    }
    let (actual_first, actual_last) = touched_days(LocalInterval::new(
        actual_first.ok_or_else(arithmetic_error)?,
        actual_last.ok_or_else(arithmetic_error)?,
    )?)?;
    Ok((line_count, actual_first, actual_last))
}

pub(crate) fn partial_minimum_periods(
    start: LocalDate,
    end: LocalDate,
    employees: &[Employee],
    slots: &[PlannedSlot],
) -> AppResult<Vec<PartialMinimumPeriod>> {
    // Period boundaries are shared across staff. Only the first and last
    // operational dates can belong to an incomplete period.
    let mut partial_minimum_periods = Vec::new();
    for rule in [RulePeriod::TwoWeek, RulePeriod::Week] {
        let employee_count = employees
            .iter()
            .filter(|e| e.data.minimum_period == rule)
            .count() as i64;
        if employee_count == 0 {
            continue;
        }
        let mut previous = None;
        for slot in [slots.first(), slots.last()].into_iter().flatten() {
            let period = slot.period(rule)?;
            if previous != Some(period.start) && !period.complete_in(start, end) {
                partial_minimum_periods.push(PartialMinimumPeriod {
                    period: rule,
                    start_date: period.start.format(),
                    end_exclusive: period.end_exclusive.format(),
                    employee_count,
                });
                previous = Some(period.start);
            }
        }
    }
    Ok(partial_minimum_periods)
}

pub(crate) async fn preflight(
    tx: &mut Transaction<'_, Sqlite>,
    start: LocalDate,
    end: LocalDate,
    expected_current: Option<i64>,
) -> AppResult<Preflight> {
    let settings = settings::read_in_transaction(tx).await?;
    // `read_in_transaction` reads every registry key with one SELECT.
    let mut sql_reads: i64 = 1;
    let policy = Policy::from_settings(&settings)?;
    let current_revision = settings
        .iter()
        .find(|s| s.key == "current_schedule_id")
        .ok_or_else(arithmetic_error)?
        .revision;
    if let Some(expected) = expected_current {
        crate::metadata::check_revision("current_schedule_id", current_revision, expected)?;
    }
    sql_reads = add(sql_reads, 1)?;
    let rows = analysis_employee_rows(tx, None).await?;
    let count = rows.len() as i64;
    let employees = rows
        .iter()
        .map(Employee::from_row)
        .collect::<Result<Vec<_>, _>>()?;
    for (employee, row) in employees.iter().zip(&rows) {
        verify_employee_row(employee, row)?;
    }
    let anchor_required = employees.iter().any(|e| e.data.uses_two_week_period());
    if policy.anchor.is_none() {
        let set_two_week = crate::set_schedules::uses_two_week(tx).await?;
        sql_reads = add(sql_reads, 1)?;
        if anchor_required || set_two_week {
            return Err(AppError::new(
                ErrorCode::TwoWeekAnchorRequired,
                "Some active employees have two-week rules or set schedules. Set the two-week pay period start in Rules, then try again.",
            ));
        }
    }
    // No date or source expansion occurs before the mandatory anchor check.
    let mut budget = SourceRowBudget::default();
    let CoveragePlan {
        holidays,
        templates,
        template_ids: ids,
        days: selections,
        selected,
        adjusted_dates,
        planned_count,
    } = select_coverage(tx, start, end, &mut budget, &mut sql_reads).await?;
    let first = start.format();
    let last = end.format();
    // Check the full product before allocating the per-slot plan or evaluating any candidate.
    let evaluations = planned_count.checked_mul(count).ok_or_else(|| {
        input_limit_error(
            "candidate_evaluations",
            GENERATION_CANDIDATE_LIMIT,
            usize::MAX,
        )
    })?;
    if evaluations > GENERATION_CANDIDATE_LIMIT as i64 {
        return Err(input_limit_error(
            "candidate_evaluations",
            GENERATION_CANDIDATE_LIMIT,
            evaluations as usize,
        ));
    }
    let items: Vec<CoverageItem> = load_counted(
        tx,
        &mut budget,
        &mut sql_reads,
        (
            "coverage_template_items",
            ITEM_COLUMNS,
            "active_status='active' AND archived_at IS NULL
             AND coverage_template_id IN (SELECT value FROM json_each(?3))",
        ),
        (&first, &last, &ids),
    )
    .await?;
    let position_ids = json_ids(items.iter().map(|i| i.data.shift_position_id.as_str()))?;
    let shift_ids = json_ids(items.iter().map(|i| i.data.shift_template_id.as_str()))?;
    let positions: Vec<Position> = load_counted(
        tx,
        &mut budget,
        &mut sql_reads,
        (
            "shift_positions",
            POSITION_COLUMNS,
            "id IN (SELECT value FROM json_each(?3))",
        ),
        (&first, &last, &position_ids),
    )
    .await?;
    let shifts: Vec<ShiftTemplate> = load_counted(
        tx,
        &mut budget,
        &mut sql_reads,
        (
            "shift_templates",
            SHIFT_COLUMNS,
            "id IN (SELECT value FROM json_each(?3))",
        ),
        (&first, &last, &shift_ids),
    )
    .await?;
    let employee_ids = json_ids(employees.iter().map(|e| e.id.as_str()))?;
    let mut items_by_template: BTreeMap<String, Vec<CoverageItem>> = BTreeMap::new();
    for item in items {
        coverage::verify_item(&item)?;
        items_by_template
            .entry(item.data.coverage_template_id.clone())
            .or_default()
            .push(item);
    }
    let (line_count, actual_first, actual_last) =
        coverage_bounds(start, end, &selections, &items_by_template, &shifts)?;
    let rule_sources = load_rule_sources(
        tx,
        &mut budget,
        &mut sql_reads,
        actual_first.subtract_days(1)?,
        actual_last,
        RuleSourceIds {
            employees: &employee_ids,
            templates: &shift_ids,
            positions: &position_ids,
        },
    )
    .await?;
    let captured = settings
        .into_iter()
        .filter(|s| crate::generation_snapshot::SNAPSHOT_SETTINGS.contains(&s.key))
        .map(|s| {
            (
                s.key.to_owned(),
                CapturedSetting {
                    value: s.value,
                    revision: s.revision,
                },
            )
        })
        .collect();
    let snapshot = GenerationSettingsSnapshot {
        version: 1,
        generator_version: GENERATOR_VERSION.to_owned(),
        expected_assignment_count: u32::try_from(planned_count).map_err(|_| arithmetic_error())?,
        settings: captured,
        selected_coverage_by_date: selected,
    };
    let source_count = budget.count;
    // CPU-only expansion/ranking work runs off the async executor. Generation
    // deliberately retains its immediate transaction until the complete commit.
    tauri::async_runtime::spawn_blocking(move || {
        let positions: BTreeMap<_, _> = positions.into_iter().map(|p| (p.id.clone(), p)).collect();
        let shifts: BTreeMap<_, _> = shifts.into_iter().map(|s| (s.id.clone(), s)).collect();
        let holidays: BTreeMap<_, _> = holidays.into_iter().map(|h| (h.id.clone(), h)).collect();
        let mut slots = Vec::with_capacity(line_count);
        let mut openings = 0;
        let mut windows = Vec::with_capacity(line_count);
        let mut identities = BTreeSet::new();
        for CoverageDay {
            date,
            template_id: id,
            holiday_id,
            overrides,
        } in selections
        {
            let template = templates.get(&id).ok_or_else(arithmetic_error)?;
            let holiday = holiday_id.as_ref().and_then(|id| holidays.get(id));
            let week = policy.period(date, RulePeriod::Week)?;
            let two_week = if anchor_required {
                Some(policy.period(date, RulePeriod::TwoWeek)?)
            } else {
                None
            };
            let holiday_group = if let Some(holiday) = holiday {
                holidays::match_holiday_group(
                    holiday,
                    employees::HolidayGroup::None,
                    date.year(),
                    policy.holiday_year,
                )?
                .required_group
            } else {
                None
            };
            for item in items_by_template.get(&id).ok_or_else(arithmetic_error)? {
                let mut adjusted;
                let item = match overrides.get(&item.id) {
                    Some(0) => continue,
                    Some(&count) => {
                        adjusted = item.clone();
                        adjusted.data.required_count = count;
                        &adjusted
                    }
                    None => item,
                };
                let position = positions.get(&item.data.shift_position_id).ok_or_else(|| {
                    fatal(
                        ErrorCode::CoverageSourceInvalid,
                        "A coverage position is missing.",
                        Some(date),
                        Some(&item.id),
                    )
                })?;
                let shift = shifts.get(&item.data.shift_template_id).ok_or_else(|| {
                    fatal(
                        ErrorCode::CoverageSourceInvalid,
                        "A coverage shift is missing.",
                        Some(date),
                        Some(&item.id),
                    )
                })?;
                let (line, interval) = ValidatedCoverageSlot::from_sources(
                    date, item, template, position, shift, holiday,
                )
                .map_err(|mut error| {
                    error.context.id = Some(item.id.clone());
                    error.context.key = Some(date.format());
                    error
                })?;
                // Each line expands to exactly 1..=required_count, so a repeated
                // line is the only way to produce a duplicate planned slot.
                if !identities.insert((date, item.id.clone())) {
                    return Err(fatal(
                        ErrorCode::DuplicatePlannedSlot,
                        "A duplicate structural slot was found; nothing was created.",
                        Some(date),
                        Some(&item.id),
                    ));
                }
                // The restriction and PTO indexes need the union of windows,
                // so include each line only once regardless of headcount.
                windows.push(interval);
                openings = add(openings, line.structure().coverage_required_count_snapshot)?;
                slots.push(PlannedSlot {
                    slot: line,
                    date,
                    interval,
                    week,
                    two_week,
                    holiday_group,
                });
            }
        }
        if openings != planned_count {
            return Err(arithmetic_error());
        }
        let mut expanded = ExpandedIntervalBudget::default();
        let mut indexes = rule_sources.into_indexes(&windows, &mut expanded)?;
        indexes.set_shifts.plan(&slots);
        let summary = PreflightSummary {
            adjusted_dates,
            active_employee_count: employees.len(),
            planned_slot_count: planned_count as usize,
            candidate_evaluation_count: evaluations as usize,
            current_setting_revision: current_revision,
            two_week_anchor_required: anchor_required,
            two_week_anchor_date: policy.anchor.map(LocalDate::format),
            partial_minimum_periods: partial_minimum_periods(start, end, &employees, &slots)?,
        };
        snapshot.validate()?;
        Ok(Preflight(Inputs {
            rules: RuleInputs {
                employees,
                slots,
                policy,
                indexes,
            },
            snapshot,
            summary,
            source_count,
            sql_read_count: sql_reads,
            expanded_count: expanded.count,
        }))
    })
    .await
    .map_err(|_| arithmetic_error())?
}
