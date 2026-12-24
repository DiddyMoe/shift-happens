//! Deterministic read-only validation. Emission passes: header/limits, rows and
//! structural slots, source/configuration hard errors, assignment hard rules,
//! period totals, then audit/overlap/assignment/workload/same-day/run/rest warnings.
//! Each pass uses stable employee/date/assignment-ID order and stops immediately
//! on output exhaustion. Presentation sorts errors first, then date, datetime,
//! code, assignment, counterpart and identity; nullable keys sort last.
pub use crate::validation_snapshot::{
    ValidationSnapshot, load_validation_snapshot, validate_schedule,
};
use crate::{
    availability_rules::RuleCode,
    error::{AppResult, DIAGNOSTIC_SOURCE_ID_LIMIT},
    generation_inputs::Policy,
    generation_snapshot::{ASSIGNMENT_LIMIT, GenerationSettingsSnapshot},
    local_values::LocalDateTime,
    local_values::{
        ANALYSIS_EMPLOYEE_LIMIT, ANALYSIS_SOURCE_LIMIT, ExpandedIntervalBudget, LocalDate,
    },
    rule_facts::MaterialFacts,
    schedule_assignments::Assignment,
};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

mod assignments;
mod rules;
mod workload;
use assignments::Checked;

pub const VALIDATION_OUTPUT_LIMIT: usize = 10_000;
#[derive(Clone, Copy)]
pub struct ValidationLimits {
    pub schedule_days: usize,
    pub assignments: usize,
    pub employees: usize,
    pub sources: usize,
    pub expanded_intervals: usize,
    pub findings: usize,
}
impl Default for ValidationLimits {
    fn default() -> Self {
        Self {
            schedule_days: crate::local_values::SCHEDULE_DAY_LIMIT,
            assignments: ASSIGNMENT_LIMIT,
            employees: ANALYSIS_EMPLOYEE_LIMIT,
            sources: ANALYSIS_SOURCE_LIMIT,
            expanded_intervals: ANALYSIS_SOURCE_LIMIT,
            findings: VALIDATION_OUTPUT_LIMIT,
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    Error,
    Warning,
}
// One authoritative code/severity/message table; frontend consumes this table.
macro_rules! codes {
    ($($variant:ident => ($wire:expr,$severity:ident,$message:literal)),+ $(,)?) => {
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
        pub enum ValidationCode { $($variant),+ }
        impl ValidationCode {
            pub fn as_str(self)->&'static str { match self { $(Self::$variant=>$wire),+ } }
            pub fn named(name: &str)->Option<Self> { [$(Self::$variant),+].into_iter().find(|code| code.as_str() == name) }
            pub fn severity(self)->Severity { match self { $(Self::$variant=>Severity::$severity),+ } }
            pub fn message(self)->&'static str { match self { $(Self::$variant=>$message),+ } }
            fn table()->Vec<CodeDescription> { vec![$(CodeDescription { code:Self::$variant,severity:Severity::$severity,message:$message }),+] }
        }
        impl Serialize for ValidationCode {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }
    }
}
codes! {
    InvalidScheduleState => ("invalid_schedule_state",Error,"The schedule dates or status are invalid."),
    CorruptAssignmentState => ("corrupt_assignment_state",Error,"An assignment has inconsistent state or required snapshots."),
    DuplicateScheduleSlot => ("duplicate_schedule_slot",Error,"Two shifts fill the same coverage slot."),
    IncompleteScheduleSlots => ("incomplete_schedule_slots",Error,"Some of this schedule's shifts are missing or inconsistent."),
    AssignmentOutsideScheduleRange => ("assignment_outside_schedule_range",Error,"This shift's date is outside the schedule's dates."),
    InvalidAssignmentInterval => ("invalid_assignment_interval",Error,"This shift's start and end times are inconsistent."),
    AssignmentPaidTimeMismatch => ("assignment_paid_time_mismatch",Error,"This shift's paid hours don't match its length minus lunch."),
    LunchPolicyViolation => ("lunch_policy_violation",Error,"Shifts of 8 hours or more need a 0.5 h unpaid lunch; shorter shifts have none."),
    MissingReference => ("missing_reference",Error,"A required employee or record can't be found."),
    HardRuleDataIncomplete => ("hard_rule_data_incomplete",Error,"An eligibility or maximum-hours rule can't be fully checked because some data is missing."),
    ApprovedPtoConflict => (RuleCode::ApprovedPtoConflict.as_str(),Error,"This shift overlaps approved PTO."),
    AvailabilityHardConflict => (RuleCode::AvailabilityHardConflict.as_str(),Error,"This shift overlaps time the employee is unavailable."),
    ExplicitAvailabilityMissing => (RuleCode::ExplicitAvailabilityMissing.as_str(),Error,"The employee's available time doesn't cover this whole shift."),
    EmployeeRestrictionConflict => ("employee_restriction_conflict",Error,"This shift breaks one of the employee's restrictions."),
    ShiftTemplateRestrictionConflict => ("shift_template_restriction_conflict",Error,"The employee can't work this shift."),
    PositionRestrictionConflict => ("position_restriction_conflict",Error,"The employee can't work this position."),
    DayShiftIneligible => ("day_shift_ineligible",Error,"This employee isn't set to be scheduled for day shifts."),
    EveningShiftIneligible => ("evening_shift_ineligible",Error,"This employee isn't set to be scheduled for evening shifts."),
    NightShiftIneligible => ("night_shift_ineligible",Error,"This employee isn't set to be scheduled for night shifts."),
    OrthoOrIneligible => ("ortho_or_ineligible",Error,"This employee isn't set to be scheduled for ORTHO & OR."),
    InactiveOrArchivedEmployeeAssigned => ("inactive_or_archived_employee_assigned",Error,"The assigned employee is inactive or archived."),
    WeekendIneligible => ("weekend_ineligible",Error,"This employee isn't set to be scheduled for weekends."),
    HolidayIneligible => ("holiday_ineligible",Error,"This employee isn't set to be scheduled for holidays."),
    ValidationInputLimitExceeded => ("validation_input_limit_exceeded",Error,"This schedule is too large to check completely."),
    ValidationOutputLimitExceeded => ("validation_output_limit_exceeded",Error,"There are too many issues to list. Fix some and check again; finalizing is blocked until then."),
    OpenShift => ("open_shift",Warning,"No one is assigned to this shift."),
    RequestedPtoOverlap => (RuleCode::RequestedPtoOverlap.as_str(),Warning,"This shift overlaps requested PTO."),
    PreferredTimeMismatch => ("preferred_time_mismatch",Warning,"This shift's time of day isn't the employee's preference."),
    PreferredAvailabilityNotMet => (RuleCode::PreferredAvailabilityNotMet.as_str(),Warning,"This shift is outside the employee's preferred availability."),
    WeekendRotationMismatch => ("weekend_rotation_mismatch",Warning,"This weekend is outside the employee's rotation."),
    HolidayGroupMismatch => ("holiday_group_mismatch",Warning,"The employee's holiday group isn't the one working this holiday."),
    WeekdayAvailabilityMissing => ("weekday_availability_missing",Warning,"This employee isn't set to be scheduled for weekdays, and their availability doesn't cover this whole shift."),
    OvertimeWeekExceeded => ("overtime_week_exceeded",Warning,"Planned weekly paid hours are over the overtime threshold."),
    MaximumPaidMinutesExceeded => ("maximum_paid_minutes_exceeded",Warning,"This puts the employee over their maximum paid hours."),
    FullTimeWeekMinimumNotMet => ("full_time_week_minimum_not_met",Warning,"Below the full-time weekly minimum hours."),
    PartTimeTwoWeekMinimumNotMet => ("part_time_two_week_minimum_not_met",Warning,"Below the part-time two-week minimum hours."),
    CustomEmployeeMinimumNotMet => ("custom_employee_minimum_not_met",Warning,"Below the employee's minimum for this period."),
    ConsecutiveWorkdaysExceeded => ("consecutive_workdays_exceeded",Warning,"More consecutive workdays than the limit allows."),
    MultipleShiftsSameDay => ("multiple_shifts_same_day",Warning,"This employee works more than one shift on this day."),
    AssignmentOverlapConflict => ("assignment_overlap_conflict",Warning,"This employee is booked on overlapping shifts, such as a double shift."),
    MinimumRestViolation => ("minimum_rest_violation",Warning,"Less than the minimum rest between shifts."),
    RecoveryRuleViolation => ("recovery_rule_violation",Warning,"Not enough recovery time after the previous shift."),
    TwoWeekAnchorMissing => ("two_week_anchor_missing",Warning,"A two-week rule needs the two-week pay period start, which isn't set."),
    IncompleteData => ("incomplete_data",Warning,"Some preferences can't be fully checked because data is missing."),
}
use ValidationCode as C;
#[derive(Serialize)]
pub struct CodeDescription {
    code: ValidationCode,
    severity: Severity,
    message: &'static str,
}
#[derive(Serialize)]
pub struct ValidationFinding {
    pub id: String,
    pub code: ValidationCode,
    pub severity: Severity,
    pub schedule_id: String,
    pub employee_id: Option<String>,
    pub assignment_id: Option<String>,
    pub counterpart_assignment_id: Option<String>,
    pub operational_date: Option<String>,
    pub actual_datetime: Option<String>,
    pub message: &'static str,
    pub context: Value,
}
#[derive(Serialize)]
pub struct ValidationResult {
    pub schedule_id: String,
    pub findings: Vec<ValidationFinding>,
    pub error_count: usize,
    pub warning_count: usize,
    pub truncated: bool,
    pub complete: bool,
    pub codes: Vec<CodeDescription>,
    /// Present only when no missing or damaged fact held back any check.
    pub checked: Option<CheckedFacts>,
}
/// What the checks covered. The review page states what is already fine from
/// these facts. They never enter a finding's identity.
#[derive(Default, Serialize)]
pub struct CheckedFacts {
    pub shifts: usize,
    pub assigned_shifts: usize,
    /// Assigned shifts checked against their employee's own rules.
    pub evaluated_shifts: usize,
    /// Those whose employee prefers a time of day.
    pub preference_shifts: usize,
    /// Assigned shifts added by hand, which the rest rule leaves out.
    pub rest_exempt_shifts: usize,
    pub rest_gaps: usize,
    pub workweeks: usize,
    pub minimum_periods: usize,
    pub overtime_minutes: i64,
    pub consecutive_days: i64,
    pub rest_minutes: i64,
    /// Whether rest is checked after every shift, or only after recovery shifts.
    pub rest_after_every_shift: bool,
    pub hours: Option<HoursBalance>,
    /// Minimum-hours findings that approved time off accounts for.
    pub time_off_findings: Vec<String>,
}
/// Every hour minimum checked in one run of whole periods, against all paid
/// hours of the shifts on the same days. A period that time off explains counts
/// with the hours it holds instead. When the minimums are larger, the
/// difference stays short no matter who works which shift.
#[derive(Serialize)]
pub struct HoursBalance {
    pub start_date: String,
    pub end_date_exclusive: String,
    pub days: i64,
    pub employees: usize,
    pub minimum_minutes: i64,
    pub shift_minutes: i64,
    pub open_minutes: i64,
}
#[derive(Default)]
struct Target {
    employee: Option<String>,
    assignment: Option<String>,
    counterpart: Option<String>,
    date: Option<String>,
    actual: Option<String>,
}
impl Target {
    fn employee(id: &str) -> Self {
        Self {
            employee: Some(id.to_owned()),
            ..Self::default()
        }
    }
    fn row(row: &Checked) -> Self {
        Self {
            employee: row.employee.clone(),
            assignment: Some(row.raw.id().to_owned()),
            date: row.date.map(LocalDate::format),
            actual: row.start.map(LocalDateTime::format),
            counterpart: None,
        }
    }
    fn pair(a: &Checked, b: &Checked) -> Self {
        let (first, second) = if a.raw.id() < b.raw.id() {
            (a, b)
        } else {
            (b, a)
        };
        Self {
            employee: a.employee.clone(),
            assignment: Some(first.raw.id().to_owned()),
            counterpart: Some(second.raw.id().to_owned()),
            date: a.date.zip(b.date).map(|(a, b)| a.min(b).format()),
            actual: a.start.zip(b.start).map(|(a, b)| a.min(b).format()),
        }
    }
}
/// What a finding's identity is made of.
fn material(code: C, schedule: &str, target: &Target, context: &Value) -> AppResult<MaterialFacts> {
    let mut facts = MaterialFacts::new("validate_schedule", code.as_str());
    facts.text(schedule);
    for value in [
        &target.employee,
        &target.assignment,
        &target.counterpart,
        &target.date,
        &target.actual,
    ] {
        facts.text(value.as_deref().unwrap_or(""));
    }
    let mut material = context.clone();
    if let Some(m) = material.as_object_mut() {
        m.remove("policy_revisions");
    }
    facts.text(
        &serde_json::to_string(&material)
            .map_err(|_| crate::generation_inputs::arithmetic_error())?,
    );
    Ok(facts)
}
fn open_shift_context(
    date: Option<String>,
    start: Option<&str>,
    end: Option<&str>,
    coverage_item: Option<&str>,
    slot: Option<i64>,
) -> Value {
    json!({
        "operational_date": date,
        "actual_start": start,
        "actual_end": end,
        "coverage_item_id": coverage_item,
        "slot_index": slot
    })
}
/// The identity of the warning that this shift has while it is open.
pub(crate) fn open_shift_finding(row: &Assignment) -> AppResult<String> {
    let shift = &row.structure;
    let context = open_shift_context(
        Some(shift.schedule_date.clone()),
        Some(&shift.actual_start_datetime),
        Some(&shift.actual_end_datetime),
        shift.coverage_item_id.as_deref(),
        Some(shift.coverage_slot_index_snapshot),
    );
    let target = Target {
        assignment: Some(row.id.clone()),
        date: Some(shift.schedule_date.clone()),
        actual: Some(shift.actual_start_datetime.clone()),
        ..Target::default()
    };
    Ok(material(C::OpenShift, &row.schedule_id, &target, &context)?.finish())
}
struct Output {
    schedule: String,
    findings: Vec<ValidationFinding>,
    seen: BTreeSet<String>,
    limit: usize,
    truncated: bool,
    incomplete: bool,
    checked: Option<CheckedFacts>,
    rest_gaps: usize,
    time_off_findings: Vec<String>,
}
impl Output {
    fn new(id: &str, limit: usize) -> Self {
        Self {
            schedule: id.to_owned(),
            findings: Vec::new(),
            seen: BTreeSet::new(),
            limit: limit.clamp(1, VALIDATION_OUTPUT_LIMIT),
            truncated: false,
            incomplete: false,
            checked: None,
            rest_gaps: 0,
            time_off_findings: Vec::new(),
        }
    }
    fn emit(
        &mut self,
        code: C,
        target: Target,
        context: Value,
        extra: impl FnOnce(&mut MaterialFacts) -> AppResult<()>,
    ) -> AppResult<bool> {
        if self.truncated {
            return Ok(false);
        }
        // A semantic emission key suppresses duplicates before material hashing.
        let key = serde_json::to_string(&json!([
            code.as_str(),
            target.employee,
            target.assignment,
            target.counterpart,
            target.date,
            context.get("period_start"),
            context.get("run_start"),
            context.get("slot_identity")
        ]))
        .map_err(|_| crate::generation_inputs::arithmetic_error())?;
        if !self.seen.insert(key) {
            return Ok(true);
        }
        if self.findings.len() >= self.limit {
            // Replace the last detail with a notice only on a real overflow.
            self.findings.pop();
            self.truncated = true;
            return Ok(false);
        }
        let mut facts = material(code, &self.schedule, &target, &context)?;
        extra(&mut facts)?;
        self.findings.push(ValidationFinding {
            id: facts.finish(),
            code,
            severity: code.severity(),
            schedule_id: self.schedule.clone(),
            employee_id: target.employee,
            assignment_id: target.assignment,
            counterpart_assignment_id: target.counterpart,
            operational_date: target.date,
            actual_datetime: target.actual,
            message: code.message(),
            context,
        });
        Ok(true)
    }
    fn plain(&mut self, code: C, target: Target, context: Value) -> AppResult<bool> {
        self.emit(code, target, context, |_| Ok(()))
    }
    fn finish(mut self) -> AppResult<ValidationResult> {
        self.findings.sort_unstable_by(|a, b| {
            (
                a.severity,
                (a.operational_date.is_none(), &a.operational_date),
                (a.actual_datetime.is_none(), &a.actual_datetime),
                a.code.as_str(),
                (a.assignment_id.is_none(), &a.assignment_id),
                (
                    a.counterpart_assignment_id.is_none(),
                    &a.counterpart_assignment_id,
                ),
                &a.id,
            )
                .cmp(&(
                    b.severity,
                    (b.operational_date.is_none(), &b.operational_date),
                    (b.actual_datetime.is_none(), &b.actual_datetime),
                    b.code.as_str(),
                    (b.assignment_id.is_none(), &b.assignment_id),
                    (
                        b.counterpart_assignment_id.is_none(),
                        &b.counterpart_assignment_id,
                    ),
                    &b.id,
                ))
        });
        if self.truncated {
            let context = json!({"limit":self.limit,"truncated":true});
            let mut facts = MaterialFacts::new(
                "validate_schedule",
                C::ValidationOutputLimitExceeded.as_str(),
            );
            facts.text(&self.schedule);
            facts.text(&context.to_string());
            self.findings.push(ValidationFinding {
                id: facts.finish(),
                code: C::ValidationOutputLimitExceeded,
                severity: Severity::Error,
                schedule_id: self.schedule.clone(),
                employee_id: None,
                assignment_id: None,
                counterpart_assignment_id: None,
                operational_date: None,
                actual_datetime: None,
                message: C::ValidationOutputLimitExceeded.message(),
                context,
            });
        }
        Ok(ValidationResult {
            schedule_id: self.schedule,
            error_count: self
                .findings
                .iter()
                .filter(|f| f.severity == Severity::Error)
                .count(),
            warning_count: self
                .findings
                .iter()
                .filter(|f| f.severity == Severity::Warning)
                .count(),
            truncated: self.truncated,
            complete: !self.truncated && !self.incomplete,
            checked: self.checked.filter(|_| !self.truncated && !self.incomplete),
            findings: self.findings,
            codes: C::table(),
        })
    }
}
fn revisions(snapshot: &ValidationSnapshot, keys: &[&str]) -> Value {
    json!(
        snapshot
            .settings
            .iter()
            .filter(|s| keys.contains(&s.key))
            .map(|s| (s.key, s.revision))
            .collect::<BTreeMap<_, _>>()
    )
}
fn limited<T: Serialize>(values: impl IntoIterator<Item = T>) -> Value {
    let mut kept = Vec::new();
    let mut omitted = 0;
    for v in values {
        if kept.len() < DIAGNOSTIC_SOURCE_ID_LIMIT {
            kept.push(v);
        } else {
            omitted += 1;
        }
    }
    json!({"items":kept,"omitted_source_id_count":omitted})
}
fn limited_ids<'a>(values: impl IntoIterator<Item = &'a str>) -> Value {
    let ids: BTreeSet<_> = values.into_iter().collect();
    let mut kept = Vec::new();
    let mut omitted = 0;
    for id in ids {
        if id.len() <= crate::error::DIAGNOSTIC_SOURCE_ID_BYTES
            && kept.len() < DIAGNOSTIC_SOURCE_ID_LIMIT
        {
            kept.push(id);
        } else {
            omitted += 1;
        }
    }
    json!({"items":kept,"omitted_source_id_count":omitted})
}

struct Audit {
    known: bool,
    expected: Option<u64>,
    damaged: bool,
}

fn read_audit(audit: Option<&str>) -> Audit {
    if let Some(valid) = audit.and_then(|s| GenerationSettingsSnapshot::parse(s).ok()) {
        return Audit {
            known: true,
            expected: Some(u64::from(valid.expected_assignment_count)),
            damaged: false,
        };
    }
    // Damaged metadata can still contain usable count evidence.
    // Only this path needs a second, permissive JSON parse.
    let raw = audit.and_then(|s| serde_json::from_str::<Value>(s).ok());
    let known = raw
        .as_ref()
        .and_then(|v| v.get("version"))
        .and_then(Value::as_u64)
        == Some(1);
    let expected = raw
        .as_ref()
        .filter(|_| known)
        .and_then(|v| v.get("expected_assignment_count"))
        .and_then(Value::as_u64)
        .filter(|n| (1..=ASSIGNMENT_LIMIT as u64).contains(n));
    Audit {
        known,
        expected,
        damaged: true,
    }
}

fn read_header(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
) -> AppResult<Option<(LocalDate, LocalDate, Audit)>> {
    let Some(header) = &snapshot.header else {
        out.incomplete = true;
        out.plain(
            C::MissingReference,
            Target::default(),
            json!({"missing_fact":"schedule"}),
        )?;
        return Ok(None);
    };
    let start = header
        .s("start_date")
        .and_then(|v| LocalDate::parse(v).ok());
    let end = header.s("end_date").and_then(|v| LocalDate::parse(v).ok());
    let (Some(start), Some(end)) = (start, end) else {
        out.incomplete = true;
        out.plain(
            C::InvalidScheduleState,
            Target::default(),
            json!({"missing_fact":"canonical_schedule_dates"}),
        )?;
        return Ok(None);
    };
    if start > end || !matches!(header.s("status"), Some("draft" | "final")) {
        out.incomplete = true;
        out.plain(
            C::InvalidScheduleState,
            Target::default(),
            json!({
                "start_date": start.format(),
                "end_date": end.format(),
                "status": header.0.get("status")
            }),
        )?;
        return Ok(None);
    }
    if let Some((kind, limit, observed)) = snapshot.stopped {
        out.incomplete = true;
        out.plain(
            C::ValidationInputLimitExceeded,
            Target::default(),
            json!({"limit_kind":kind,"limit":limit,"observed_count":observed}),
        )?;
        return Ok(None);
    }
    // Pure callers receive the same header/count boundaries before any expansion.
    // Failed source rows live only in source_problems; each selected physical
    // source is counted once, including sources used for legacy fallback.
    let source_count = [
        snapshot.rule_sources.restrictions.len(),
        snapshot.rule_sources.availability.len(),
        snapshot.rule_sources.pto.len(),
        snapshot.rule_sources.template_blocks.len(),
        snapshot.rule_sources.position_blocks.len(),
        snapshot.source_problems.len(),
    ]
    .into_iter()
    .chain(snapshot.fallback.values().map(BTreeMap::len))
    .try_fold(0usize, usize::checked_add)
    .unwrap_or(usize::MAX);
    for (kind, limit, observed) in [
        (
            "schedule_days",
            snapshot.limits.schedule_days,
            (end.days_since(start) + 1) as usize,
        ),
        (
            "assignments",
            snapshot.limits.assignments,
            snapshot.rows.len(),
        ),
        (
            "employee_rows",
            snapshot.limits.employees,
            snapshot.employee_states.len(),
        ),
        ("source_rows", snapshot.limits.sources, source_count),
    ] {
        if observed > limit {
            out.incomplete = true;
            out.plain(
                C::ValidationInputLimitExceeded,
                Target::default(),
                json!({"limit_kind":kind,"limit":limit,"observed_count":observed}),
            )?;
            return Ok(None);
        }
    }
    Ok(Some((
        start,
        end,
        read_audit(header.s("generation_settings_snapshot")),
    )))
}

fn audit_warnings(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    audit: &Audit,
    policy: Option<&Policy>,
) -> AppResult<bool> {
    if audit.damaged
        && !out.plain(
            C::IncompleteData,
            Target::default(),
            json!({
                "missing_fact": "generation_audit_metadata",
                "recognized_count_format": audit.known,
                "historical_count_evidence_available": audit.known && audit.expected.is_some(),
                "current_policy_used": true
            }),
        )?
    {
        return Ok(false);
    }
    if policy.is_some_and(|p| p.anchor.is_none())
        && snapshot
            .employees
            .values()
            .any(|e| e.data.uses_two_week_period())
    {
        return out.plain(
            C::TwoWeekAnchorMissing,
            Target::default(),
            json!({
                "anchor": null, "minimums_suppressed": true,
                "policy_revisions": revisions(snapshot,&["two_week_period_anchor_date"])
            }),
        );
    }
    Ok(true)
}

// A pass that exhausts the output budget returns None (or false for a
// warning-only pass). Finish immediately so no later pass can add findings.
pub fn validate_snapshot(mut snapshot: ValidationSnapshot) -> AppResult<ValidationResult> {
    let mut out = Output::new(&snapshot.schedule_id, snapshot.limits.findings);
    let Some((start, end, audit)) = read_header(&mut out, &snapshot)? else {
        return out.finish();
    };
    let mut rows: Vec<_> = std::mem::take(&mut snapshot.rows)
        .into_iter()
        .map(|r| assignments::check(r, &snapshot, start, end))
        .collect();
    rows.sort_unstable_by(|a, b| {
        (&a.raw.0["schedule_date"].as_str(), a.raw.id())
            .cmp(&(&b.raw.0["schedule_date"].as_str(), b.raw.id()))
    });
    let windows: Vec<_> = rows
        .iter()
        .filter(|r| r.employee.is_some() && r.membership)
        .filter_map(|r| r.interval)
        .collect();
    let mut expanded = ExpandedIntervalBudget {
        limit: snapshot.limits.expanded_intervals,
        count: 0,
    };
    let indexes = if windows.is_empty() {
        Ok(None)
    } else {
        std::mem::take(&mut snapshot.rule_sources)
            .into_indexes(&windows, &mut expanded)
            .map(Some)
    };
    let (indexes, index_failed) = match indexes {
        Ok(v) => (v, false),
        Err(e) if matches!(e.code, crate::error::ErrorCode::InputLimitExceeded) => {
            // Input-limit responses discard partial findings and make no validation claim.
            let mut limited = Output::new(&snapshot.schedule_id, snapshot.limits.findings);
            limited.incomplete = true;
            limited.plain(
                C::ValidationInputLimitExceeded,
                Target::default(),
                json!({
                    "limit_kind": e.context.limit_kind,
                    "limit": e.context.limit,
                    "observed_count": e.context.observed_count
                }),
            )?;
            return limited.finish();
        }
        Err(_) => (None, true),
    };
    let Some(mut assignments) =
        assignments::inspect(&mut out, &snapshot, &rows, (start, end), &audit)?
    else {
        return out.finish();
    };
    let policy = if snapshot.settings_bad.is_empty() {
        Policy::from_settings(&snapshot.settings).ok()
    } else {
        None
    };
    let policy = policy.as_ref();
    let indexes = indexes.as_ref();
    let Some(evaluated) = rules::evaluate(
        &mut out,
        &snapshot,
        &rows,
        &assignments,
        policy,
        indexes,
        index_failed,
    )?
    else {
        return out.finish();
    };
    let periods = if let Some(policy) = policy {
        let Some(totals) = workload::totals(
            &mut out,
            &snapshot,
            &rows,
            &mut assignments,
            (start, end),
            policy,
        )?
        else {
            return out.finish();
        };
        Some((policy, totals))
    } else {
        None
    };

    // Every hard pass has finished. Preserve warning order even when truncated.
    if !audit_warnings(&mut out, &snapshot, &audit, policy)? {
        return out.finish();
    }
    let Some(chronological) = workload::overlaps(&mut out, &rows, &assignments)? else {
        return out.finish();
    };
    let evaluated_shifts = evaluated.shifts(&rows);
    let preference_shifts = evaluated.preference_shifts(&snapshot, &rows);
    if !rules::warnings(&mut out, &snapshot, &rows, policy, indexes, evaluated)? {
        return out.finish();
    }
    if let Some((policy, mut totals)) = periods {
        let totals = &mut totals;
        if !workload::period_warnings(&mut out, &snapshot, &rows, &assignments, policy, totals)?
            || !workload::daily_warnings(&mut out, &snapshot, &rows, &assignments, policy)?
            || !workload::rest_warnings(&mut out, &snapshot, &rows, &chronological, policy)?
        {
            return out.finish();
        }
        if assignments.reliable() && snapshot.employee_bad.is_empty() {
            let assigned = |row: &&Checked| row.employee.is_some();
            out.checked = Some(CheckedFacts {
                shifts: rows.len(),
                assigned_shifts: rows.iter().filter(assigned).count(),
                evaluated_shifts,
                preference_shifts,
                rest_exempt_shifts: rows.iter().filter(assigned).filter(|r| r.manual()).count(),
                rest_gaps: out.rest_gaps,
                overtime_minutes: policy.overtime,
                consecutive_days: policy.consecutive,
                rest_minutes: policy.rest,
                rest_after_every_shift: policy.quick,
                time_off_findings: std::mem::take(&mut out.time_off_findings),
                ..workload::balance(&snapshot, &rows, totals)
            });
        }
    }
    out.finish()
}

/// Manager-invoked CLI access to the same read-only command. Summary only: no
/// assignment contents, names, notes or PTO details are printed or persisted.
pub fn execute_cli(mut args: impl Iterator<Item = String>) {
    use crate::{
        database::DatabasePaths,
        error::{AppError, ErrorCode},
    };
    #[derive(Serialize)]
    struct Summary {
        schedule_id: String,
        error_count: usize,
        warning_count: usize,
        complete: bool,
        truncated: bool,
        code_counts: BTreeMap<ValidationCode, usize>,
        finding_ids: Vec<String>,
    }
    let result = match args.next().zip(args.next()) {
        Some((database, id)) if args.next().is_none() => tauri::async_runtime::block_on(async {
            let paths = DatabasePaths::cli_path(database, ErrorCode::InvalidText)?;
            let value = validate_schedule(&paths, &id).await?;
            let mut code_counts = BTreeMap::new();
            for finding in &value.findings {
                *code_counts.entry(finding.code).or_default() += 1;
            }
            Ok(Summary {
                schedule_id: value.schedule_id,
                error_count: value.error_count,
                warning_count: value.warning_count,
                complete: value.complete,
                truncated: value.truncated,
                code_counts,
                finding_ids: value.findings.into_iter().map(|f| f.id).collect(),
            })
        }),
        _ => Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Usage: ShiftHappens --validate-schedule ABSOLUTE_DATABASE_PATH SCHEDULE_ID. This reads saved data without changing it.",
        )),
    };
    crate::cli::print_summary(result, "The validation summary could not be formatted.");
}
