//! Bounded, note-free source reads and complete structural preflight.
use crate::{
    availability_pto::{AvailabilityEntry, PtoEntry},
    coverage::{self, CoverageItem, CoverageTemplate},
    employee_restrictions::EmployeeRestriction,
    employees::{self, Employee, RulePeriod},
    entry_intervals::touched_days,
    error::{AppError, AppResult, ErrorCode},
    generation_snapshot::{
        ASSIGNMENT_LIMIT, CapturedSetting, GENERATOR_VERSION, GenerationSettingsSnapshot,
        SelectedCoverage,
    },
    holidays::{self, CoverageBehavior, Holiday},
    local_values::{
        ANALYSIS_EMPLOYEE_LIMIT, ExpandedIntervalBudget, GENERATION_CANDIDATE_LIMIT, LocalDate,
        LocalDateRange, LocalDateTime, LocalInterval, SourceRowBudget, Weekday,
        anchored_two_week_range, input_limit_error, workweek_range,
    },
    position_restrictions::PositionRestriction,
    positions::Position,
    schedule_assignments::ValidatedCoverageSlot,
    scheduling_rules::{RuleIndexes, RuleSources},
    settings::{self, SettingValue, SettingView},
    shift_templates::ShiftTemplate,
    template_restrictions::TemplateRestriction,
};
use futures_util::TryStreamExt;
use serde::Serialize;
use sqlx::{FromRow, QueryBuilder, Row, Sqlite, Transaction, sqlite::SqliteRow};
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
        let integer = |key: &str| match value(key)? {
            Some(SettingValue::Integer(v)) => Ok(*v),
            _ => Err(AppError::new(
                ErrorCode::InvalidSetting,
                "A generation setting has the wrong type.",
            )
            .setting(key)),
        };
        Ok(Self {
            workweek: match value("workweek_start_weekday")? {
                Some(SettingValue::Weekday(w)) => *w,
                _ => return Err(arithmetic_error()),
            },
            anchor: match value("two_week_period_anchor_date")? {
                None => None,
                Some(SettingValue::Date(d)) => Some(LocalDate::parse(d)?),
                _ => return Err(arithmetic_error()),
            },
            holiday_year: integer("holiday_rotation_start_year")?,
            consecutive: integer("max_consecutive_workdays")?,
            quick: match value("quick_turnaround_rule_enabled")? {
                Some(SettingValue::Boolean(v)) => *v,
                _ => return Err(arithmetic_error()),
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
                        "Set the two-week pay period start in Settings before generating schedules for employees with two-week rules.",
                    )
                })?,
            ),
            RulePeriod::None => Err(arithmetic_error()),
        }
    }
}

// Explicit projections never select notes. The service uses supported schema only;
// unknown enum/row shapes fail closed, rather than inventing legacy recurrence.
pub(crate) const EMPLOYEE_COLUMNS: &str = "id,first_name,last_name,display_name,employment_type,active_status,holiday_group,can_work_day_shift,can_work_evening_shift,can_work_night_shift,can_work_weekdays,can_work_weekends,can_work_holidays,can_work_ortho_or,preferred_time_of_day,requires_explicit_availability,minimum_paid_minutes,minimum_assignment_count,minimum_period,maximum_paid_minutes,maximum_period,weekend_rotation_pattern,weekend_rotation_anchor_date,NULL AS notes,created_at,updated_at,archived_at,revision";
const COVERAGE_COLUMNS: &str = "id,seed_key,name,day_type,is_default,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const ITEM_COLUMNS: &str = "id,seed_key,coverage_template_id,shift_position_id,shift_template_id,display_label,sort_order,required_count,actual_start_day_offset,actual_end_day_offset,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const POSITION_COLUMNS: &str = "id,seed_key,name,display_label,sort_order,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const SHIFT_COLUMNS: &str = "id,seed_key,name,display_label,start_time,end_time,time_of_day,unpaid_lunch_minutes,paid_minutes,requires_recovery_after_shift,is_night_shift,color_hex,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
const HOLIDAY_COLUMNS: &str = "id,seed_key,name,holiday_set,date_kind,month,day_of_month,weekday,nth,exact_date,coverage_behavior,custom_coverage_template_id,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const RESTRICTION_COLUMNS: &str = "id,employee_id,restriction_kind,time_of_day,weekday,start_time,end_time,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const AVAILABILITY_COLUMNS: &str = "id,employee_id,start_date,end_date,is_full_day,start_time,end_time,entry_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const PTO_COLUMNS: &str = "id,employee_id,start_date,end_date,is_full_day,start_time,end_time,status,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
// Include inactive staff still on the roster. Open shifts have no employee
// by schema constraint. The explicit predicate lets SQLite read the IDs
// directly from the schedule_assigned_staff partial index.
const SCHEDULE_EMPLOYEE_FILTER: &str = "(active_status='active' AND archived_at IS NULL)
    OR id IN (SELECT assigned_employee_id FROM schedule_assignments WHERE schedule_id=?1 AND open_shift=0)";
// Malformed active hard-rule rows must reach the authoritative shape validators;
// a lexical range/kind filter cannot silently make them appear irrelevant.
pub(crate) const RESTRICTION_FILTER: &str = "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL) AND (restriction_kind='time_of_day_block' OR weekday IN (SELECT value FROM json_each(?3)) OR restriction_kind IS NULL OR restriction_kind NOT IN ('time_of_day_block','recurring_day_time_block') OR weekday IS NULL OR weekday NOT IN ('sunday','monday','tuesday','wednesday','thursday','friday','saturday'))";
pub(crate) const AVAILABILITY_FILTER: &str = "active_status='active' AND archived_at IS NULL AND employee_id IN (SELECT value FROM json_each(?3)) AND (start_date<=?2 AND end_date>=?1 OR date(start_date,'+0 days') IS NULL OR date(end_date,'+0 days') IS NULL OR date(start_date,'+0 days')<>start_date OR date(end_date,'+0 days')<>end_date OR start_date>end_date)";
pub(crate) const PTO_FILTER: &str = "active_status='active' AND archived_at IS NULL AND (status IN ('requested','approved') OR status IS NULL OR status NOT IN ('denied','canceled')) AND employee_id IN (SELECT value FROM json_each(?3)) AND (start_date<=?2 AND end_date>=?1 OR date(start_date,'+0 days') IS NULL OR date(end_date,'+0 days') IS NULL OR date(start_date,'+0 days')<>start_date OR date(end_date,'+0 days')<>end_date OR start_date>end_date)";
// Generation and replacement analysis use the same source-activity boundary.
// Historical assignments keep their snapshots after a source is retired, while
// current source-specific restrictions stop applying until it is active again.
pub(crate) const TEMPLATE_BLOCK_FILTER: &str = "active_status='active' AND archived_at IS NULL AND shift_template_id IN (SELECT value FROM json_each(?3)) AND shift_template_id IN (SELECT id FROM shift_templates WHERE active_status='active' AND archived_at IS NULL) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL)";
pub(crate) const POSITION_BLOCK_FILTER: &str = "active_status='active' AND archived_at IS NULL AND shift_position_id IN (SELECT value FROM json_each(?3)) AND shift_position_id IN (SELECT id FROM shift_positions WHERE active_status='active' AND archived_at IS NULL) AND employee_id IN (SELECT id FROM employees WHERE active_status='active' AND archived_at IS NULL)";

/// Raw numeric shapes a typed read cannot see: sqlx decodes any SQLite integer as
/// `bool` with `!= 0`, so an externally stored 2 would read as `true`. Generation and
/// the editor reject a row they rely on that fails this; validation classifies it.
pub(crate) fn numeric_valid(table: &str) -> &'static str {
    match table {
        "employees" => {
            "typeof(can_work_day_shift)='integer' AND can_work_day_shift IN (0,1) AND typeof(can_work_evening_shift)='integer' AND can_work_evening_shift IN (0,1) AND typeof(can_work_weekdays)='integer' AND can_work_weekdays IN (0,1) AND typeof(can_work_weekends)='integer' AND can_work_weekends IN (0,1) AND typeof(can_work_holidays)='integer' AND can_work_holidays IN (0,1) AND typeof(can_work_night_shift)='integer' AND can_work_night_shift IN (0,1) AND typeof(can_work_ortho_or)='integer' AND can_work_ortho_or IN (0,1) AND typeof(requires_explicit_availability)='integer' AND requires_explicit_availability IN (0,1) AND (minimum_paid_minutes IS NULL OR typeof(minimum_paid_minutes)='integer') AND (minimum_assignment_count IS NULL OR typeof(minimum_assignment_count)='integer') AND (maximum_paid_minutes IS NULL OR typeof(maximum_paid_minutes)='integer')"
        }
        "availability_entries" | "pto_entries" => {
            "typeof(is_full_day)='integer' AND is_full_day IN (0,1)"
        }
        _ => "1",
    }
}
pub(crate) enum EmployeeRows {
    Loaded(Vec<SqliteRow>),
    OverLimit(usize),
}

/// A schedule includes former staff who still have shifts. Avoid scanning the
/// roster twice on each candidate read. Only an overflow needs an exact count.
pub(crate) async fn employee_rows(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: Option<&str>,
    columns: &str,
    limit: usize,
) -> AppResult<EmployeeRows> {
    let filter = match schedule_id {
        Some(_) => SCHEDULE_EMPLOYEE_FILTER,
        None => "active_status='active' AND archived_at IS NULL",
    };
    let mut sql = QueryBuilder::<Sqlite>::new("SELECT ");
    sql.push(columns)
        .push(",")
        .push(numeric_valid("employees"))
        .push(" AS numeric_valid FROM employees WHERE ")
        .push(filter)
        .push(" ORDER BY id LIMIT ")
        .push(limit.saturating_add(1).min(i64::MAX as usize));
    let mut query = sql.build();
    if let Some(id) = schedule_id {
        query = query.bind(id);
    }
    let rows = query.fetch_all(&mut **tx).await?;
    if rows.len() <= limit {
        return Ok(EmployeeRows::Loaded(rows));
    }
    let mut sql = QueryBuilder::<Sqlite>::new("SELECT count(*) FROM employees WHERE ");
    sql.push(filter);
    let mut query = sql.build_query_scalar::<i64>();
    if let Some(id) = schedule_id {
        query = query.bind(id);
    }
    let count = query.fetch_one(&mut **tx).await?;
    Ok(EmployeeRows::OverLimit(count as usize))
}

pub(crate) async fn analysis_employee_rows(
    tx: &mut Transaction<'_, Sqlite>,
    schedule_id: Option<&str>,
) -> AppResult<Vec<SqliteRow>> {
    match employee_rows(tx, schedule_id, EMPLOYEE_COLUMNS, ANALYSIS_EMPLOYEE_LIMIT).await? {
        EmployeeRows::Loaded(rows) => Ok(rows),
        EmployeeRows::OverLimit(count) => Err(input_limit_error(
            "employee_rows",
            ANALYSIS_EMPLOYEE_LIMIT,
            count,
        )),
    }
}

/// `verify_employee` for a row that also selected `numeric_valid("employees")`
/// AS numeric_valid.
pub(crate) fn verify_employee_row(employee: &Employee, row: &SqliteRow) -> AppResult<()> {
    if row.try_get::<i64, _>("numeric_valid").ok() != Some(1) {
        return Err(employees::stored_employee_error());
    }
    employees::verify_employee(employee)
}
pub(crate) fn json_ids<'a>(ids: impl IntoIterator<Item = &'a str>) -> AppResult<String> {
    serde_json::to_string(&ids.into_iter().collect::<BTreeSet<_>>()).map_err(|_| arithmetic_error())
}

// Seven consecutive dates cover every weekday, even for a multi-month
// schedule or an unusually wide envelope of actual assignment dates.
pub(crate) fn restriction_weekdays(first: LocalDate, last: LocalDate) -> AppResult<String> {
    let mut weekdays = Vec::with_capacity(7);
    for offset in 0..=last.days_since(first).min(6) {
        weekdays.push(first.add_days(offset)?.weekday().as_str());
    }
    json_ids(weekdays)
}
/// All callers pass repository-owned SQL fragments, never manager text.
/// Stream in stable ID order, allowing one extra row to detect overflow
/// without repeating the source filters in a separate count query.
async fn load_counted<T>(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    sql_reads: &mut i64,
    source: (&'static str, &'static str, &'static str),
    window: (&str, &str, &str),
) -> AppResult<Vec<T>>
where
    T: for<'r> FromRow<'r, SqliteRow> + Send + Unpin,
{
    *sql_reads = add(*sql_reads, 1)?;
    let (table, columns, filter) = source;
    let (first, last, ids) = window;
    let remaining = budget.limit - budget.count;
    let mut query = QueryBuilder::<Sqlite>::new("SELECT ");
    query
        .push(columns)
        .push(",")
        .push(numeric_valid(table))
        .push(" AS numeric_valid,length(cast(id AS BLOB)) AS id_bytes FROM ")
        .push(table)
        .push(" WHERE ")
        .push(filter)
        .push(" AND ?1<=?2 AND ?3 IS NOT NULL ORDER BY id LIMIT ?4");
    let mut rows = query
        .build()
        .bind(first)
        .bind(last)
        .bind(ids)
        .bind(remaining as i64 + 1)
        .fetch(&mut **tx);
    let invalid = || {
        AppError::new(
            ErrorCode::ConfigurationInvalid,
            "A generation source has unsupported or corrupt fields; nothing was created.",
        )
    };
    let mut result = Vec::new();
    while let Some(row) = rows.try_next().await? {
        budget.reserve(1)?;
        if row.try_get::<i64, _>("id_bytes")? > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES as i64 {
            return Err(AppError::new(
                ErrorCode::ConfigurationInvalid,
                "A generation source ID exceeds the supported diagnostic byte limit.",
            ));
        }
        if row.try_get::<i64, _>("numeric_valid").ok() != Some(1) {
            return Err(invalid());
        }
        result.push(T::from_row(&row).map_err(|_| invalid())?);
    }
    Ok(result)
}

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
pub(crate) const TEMPLATE_BLOCK_COLUMNS: &str = "id,employee_id,shift_template_id,restriction_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";
pub(crate) const POSITION_BLOCK_COLUMNS: &str = "id,employee_id,shift_position_id,restriction_type,active_status,NULL AS notes,created_at,updated_at,archived_at,revision";

/// JSON arrays bound to SQLite's json_each. Callers select the relevant roster
/// and slots, then read the same five kinds of evidence in the same order.
pub(crate) struct RuleSourceIds<'a> {
    pub employees: &'a str,
    pub templates: &'a str,
    pub positions: &'a str,
}

pub(crate) async fn load_rule_sources(
    tx: &mut Transaction<'_, Sqlite>,
    budget: &mut SourceRowBudget,
    sql_reads: &mut i64,
    actual_first: LocalDate,
    actual_last: LocalDate,
    ids: RuleSourceIds<'_>,
) -> AppResult<RuleSources> {
    let source_first = actual_first.format();
    let source_last = actual_last.format();
    let restriction_days = restriction_weekdays(actual_first, actual_last)?;
    let restrictions: Vec<EmployeeRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_restrictions",
            RESTRICTION_COLUMNS,
            RESTRICTION_FILTER,
        ),
        (&source_first, &source_last, &restriction_days),
    )
    .await?;
    let availability: Vec<AvailabilityEntry> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "availability_entries",
            AVAILABILITY_COLUMNS,
            AVAILABILITY_FILTER,
        ),
        (&source_first, &source_last, ids.employees),
    )
    .await?;
    let pto: Vec<PtoEntry> = load_counted(
        tx,
        budget,
        sql_reads,
        ("pto_entries", PTO_COLUMNS, PTO_FILTER),
        (&source_first, &source_last, ids.employees),
    )
    .await?;
    let template_restrictions: Vec<TemplateRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_shift_template_restrictions",
            TEMPLATE_BLOCK_COLUMNS,
            TEMPLATE_BLOCK_FILTER,
        ),
        (&source_first, &source_last, ids.templates),
    )
    .await?;
    let position_restrictions: Vec<PositionRestriction> = load_counted(
        tx,
        budget,
        sql_reads,
        (
            "employee_position_restrictions",
            POSITION_BLOCK_COLUMNS,
            POSITION_BLOCK_FILTER,
        ),
        (&source_first, &source_last, ids.positions),
    )
    .await?;
    Ok(RuleSources {
        restrictions,
        availability,
        pto,
        template_blocks: template_restrictions,
        position_blocks: position_restrictions,
    })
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
    // Only the readiness screen displays capacity. Sweep compact lines before
    // expansion and keep this work out of generation and week-copy writes.
    pub(crate) fn into_readiness(self) -> AppResult<GenerationReadiness> {
        Ok(GenerationReadiness {
            capacity: capacity(&self.0.slots, self.0.employees.len())?,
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
                    .unwrap_or(&a.coverage_item_id),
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
                        .unwrap_or(&b.coverage_item_id),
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
                "Select one active normal default for this weekday in Positions and Coverage.",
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
                        "The template, shift or holiday for a date exception changed. Review that date and clear outdated counts before generating.",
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
                    "Add active items to the selected coverage template before generation."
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

fn partial_minimum_periods(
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
    if anchor_required && policy.anchor.is_none() {
        return Err(AppError::new(
            ErrorCode::TwoWeekAnchorRequired,
            "Some active employees have two-week rules. Set the two-week pay period start in Settings, then try again.",
        ));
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
    let items: Vec<CoverageItem> = load_counted(tx, &mut budget, &mut sql_reads, ("coverage_template_items", ITEM_COLUMNS, "active_status='active' AND archived_at IS NULL AND coverage_template_id IN (SELECT value FROM json_each(?3))"), (&first, &last, &ids)).await?;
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
        let indexes = rule_sources.into_indexes(&windows, &mut expanded)?;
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
