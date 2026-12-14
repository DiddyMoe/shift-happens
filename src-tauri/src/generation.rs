//! Deterministic greedy scheduling. No lookahead, random ties, or cross-schedule totals.
//! Generation never breaks a work-rule limit (one shift per operational day, rest,
//! recovery, consecutive days); a slot no one can take within them stays open.
//! Dates fill in order; within a date, slots fewest employees qualify for fill first,
//! so a scarce skill isn't used up on a shift anyone could take.
use crate::{
    availability_rules::{AvailabilityAssessment, RuleCode},
    employees::{HolidayGroup, RulePeriod, TimeOfDay, WeekendPattern},
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{self, PlannedSlot, RuleInputs, add, arithmetic_error},
    local_values::{LocalDate, LocalDateTime, LocalInterval, Weekday},
    metadata::MetadataClock,
    rule_facts::MaterialFacts,
    schedule_assignments::{
        GeneratedEmployee, GeneratedSchedulePlan, PlannedAssignment, store_generated_plan,
    },
    schedule_write::SCHEDULE_WRITES,
    schedules::{self, Schedule},
    text::{normalize_required_text, stable_text_order_key},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sqlx::SqlitePool;
use std::collections::BTreeMap;
use std::time::Instant;

pub const GENERATION_WARNING_LIMIT: usize = 10_000;
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GenerateScheduleRequest {
    pub name: String,
    pub start_date: String,
    pub end_date: String,
    pub make_current: bool,
    pub expected_current_setting_revision: Option<i64>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct GenerationReadinessRequest {
    pub start_date: String,
    pub end_date: String,
}
fn range(start: &str, end: &str) -> AppResult<(LocalDate, LocalDate)> {
    let start = LocalDate::parse(start)?;
    let end = LocalDate::parse(end)?;
    if start > end || end.days_since(start) >= crate::local_values::SCHEDULE_DAY_LIMIT as i64 {
        return Err(AppError::new(
            ErrorCode::InvalidSchedule,
            "Choose an inclusive range from 1 through 370 days, with the start on or before the end.",
        ));
    }
    Ok((start, end))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum GenerationCode {
    CandidateEligibilityDataIncomplete,
    GenerationWarningOutputLimitExceeded,
    OpenShiftNoQualifyingCandidate,
    OvertimeAvoidanceFailed,
    PreferredAvailabilityNotMet,
    PreferredTimeMismatch,
    RequestedPtoAvoidanceFailed,
    SoftRuleDataIncomplete,
}
impl GenerationCode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CandidateEligibilityDataIncomplete => "candidate_eligibility_data_incomplete",
            Self::GenerationWarningOutputLimitExceeded => {
                "generation_warning_output_limit_exceeded"
            }
            Self::OpenShiftNoQualifyingCandidate => "open_shift_no_qualifying_candidate",
            Self::OvertimeAvoidanceFailed => "overtime_avoidance_failed",
            Self::PreferredAvailabilityNotMet => RuleCode::PreferredAvailabilityNotMet.as_str(),
            Self::PreferredTimeMismatch => {
                crate::validation::ValidationCode::PreferredTimeMismatch.as_str()
            }
            Self::RequestedPtoAvoidanceFailed => "requested_pto_avoidance_failed",
            Self::SoftRuleDataIncomplete => "soft_rule_data_incomplete",
        }
    }
}
impl Serialize for GenerationCode {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(self.as_str())
    }
}
// These exclude only during generation. A shift the manager assigns afterwards is
// their call (covering a call-off, for example): ConsecutiveWorkdayLimit,
// SameDayAssignment, MaximumPaidMinutesExceeded and EmployeeAssignmentOverlap (a
// double shift) become warnings to acknowledge, and MinimumRestNotMet and
// RecoveryNotMet aren't checked at all.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExclusionReason {
    ApprovedPtoConflict,
    AvailabilityHardConflict,
    CandidateEligibilityDataIncomplete,
    ConsecutiveWorkdayLimit,
    DayCapabilityMissing,
    EmployeeAssignmentOverlap,
    EmployeeRestriction,
    EveningCapabilityMissing,
    ExplicitAvailabilityMissing,
    HolidayCapabilityMissing,
    HolidayGroupMismatch,
    MaximumPaidMinutesExceeded,
    MinimumRestNotMet,
    NightCapabilityMissing,
    OrthoOrCapabilityMissing,
    PositionRestriction,
    RecoveryNotMet,
    SameDayAssignment,
    ShiftTemplateRestriction,
    WeekdayAvailabilityMissing,
    WeekendCapabilityMissing,
    WeekendOffRotation,
}
#[derive(Serialize)]
pub struct GenerationWarning {
    pub code: GenerationCode,
    pub warning_id: String,
    pub context: Value,
    pub source_ids: Vec<String>,
    pub omitted_source_id_count: usize,
}
#[derive(Default)]
struct Warnings {
    // Tagged with the planned slot so details read in slot order, not fill order.
    details: Vec<(usize, GenerationWarning)>,
    counts: BTreeMap<GenerationCode, i64>,
    total: i64,
    truncated: bool,
}
impl Warnings {
    fn emit(
        &mut self,
        slot: usize,
        code: GenerationCode,
        make: impl FnOnce() -> AppResult<GenerationWarning>,
    ) -> AppResult<()> {
        self.total = add(self.total, 1)?;
        let count = self.counts.entry(code).or_default();
        *count = add(*count, 1)?;
        if self.details.len() < GENERATION_WARNING_LIMIT {
            self.details.push((slot, make()?));
        } else {
            self.truncated = true;
        }
        Ok(())
    }
    fn finish(mut self, start: LocalDate, end: LocalDate) -> AppResult<Self> {
        // Only make room for the overflow notice once a warning was omitted.
        if self.truncated {
            self.details.pop();
        }
        // Stable, so each slot keeps its own warnings in emission order.
        self.details.sort_by_key(|(slot, _)| *slot);
        if self.truncated {
            let code = GenerationCode::GenerationWarningOutputLimitExceeded;
            let context = json!({"details_truncated": true, "limit": GENERATION_WARNING_LIMIT, "total_warning_count": self.total, "warning_counts": self.counts, "start_date": start.format(), "end_date": end.format()});
            let mut facts = MaterialFacts::new("generate_schedule", code.as_str());
            facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
            self.details.push((
                usize::MAX,
                GenerationWarning {
                    code,
                    warning_id: facts.finish(),
                    context,
                    source_ids: Vec::new(),
                    omitted_source_id_count: 0,
                },
            ));
        }
        Ok(self)
    }
}
#[derive(Serialize)]
pub struct GenerationDiagnostics {
    pub source_row_count: usize,
    pub preflight_sql_read_count: i64,
    pub expanded_interval_count: usize,
    pub candidate_evaluation_count: i64,
    pub elapsed_milliseconds: u128,
}
#[derive(Serialize)]
pub struct GenerationResult {
    pub schedule: Schedule,
    pub assignment_count: usize,
    pub assigned_count: i64,
    pub open_count: i64,
    pub made_current: bool,
    pub warnings: Vec<GenerationWarning>,
    pub warning_counts: BTreeMap<GenerationCode, i64>,
    pub total_warning_count: i64,
    pub details_truncated: bool,
    pub partial_minimum_periods: Vec<generation_inputs::PartialMinimumPeriod>,
    pub diagnostics: GenerationDiagnostics,
}
#[derive(Default, Clone, Copy)]
pub(crate) struct Totals {
    pub paid: i64,
    pub assignments: i64,
}
impl Totals {
    pub(crate) fn projected(self, paid: i64) -> AppResult<Self> {
        Ok(Self {
            paid: add(self.paid, paid)?,
            assignments: add(self.assignments, 1)?,
        })
    }
}
struct SelectedInterval {
    end: LocalDateTime,
    recovery: bool,
    slot: usize,
}
#[derive(Default)]
pub(crate) struct Workload {
    weeks: BTreeMap<LocalDate, Totals>,
    two_weeks: BTreeMap<LocalDate, Totals>,
    pub whole: Totals,
    intervals: BTreeMap<(LocalDateTime, usize), SelectedInterval>,
    has_overlapping_intervals: bool,
    // Disjoint maximal inclusive runs, so bridge lookup is logarithmic.
    runs: BTreeMap<LocalDate, LocalDate>,
    // Selected slots by operational date.
    days: BTreeMap<LocalDate, Vec<usize>>,
}
impl Workload {
    pub(crate) fn same_day(&self, date: LocalDate) -> &[usize] {
        self.days.get(&date).map_or(&[], Vec::as_slice)
    }
    pub(crate) fn total(&self, slot: &PlannedSlot, period: RulePeriod) -> AppResult<Totals> {
        match period {
            RulePeriod::Week => Ok(self
                .weeks
                .get(&slot.week.start)
                .copied()
                .unwrap_or_default()),
            RulePeriod::TwoWeek => Ok(self
                .two_weeks
                .get(&slot.two_week.as_ref().ok_or_else(arithmetic_error)?.start)
                .copied()
                .unwrap_or_default()),
            RulePeriod::None => Ok(Totals::default()),
        }
    }
    /// The workload already excludes the edited slot (or both swap legs).
    /// Keep source order because warning IDs include the ordered context.
    pub(crate) fn overlapping_slots(&self, interval: LocalInterval) -> Vec<usize> {
        // Validated shifts last less than a day, including overnight shifts.
        let mut hits: Vec<_> = self
            .intervals
            .range(..(interval.end(), 0))
            .rev()
            .take_while(|((start, _), _)| interval.start().date().days_since(start.date()) <= 1)
            .filter_map(|(_, other)| (other.end > interval.start()).then_some(other.slot))
            .collect();
        hits.sort_unstable();
        hits
    }

    pub(crate) fn neighbors(
        &self,
        interval: LocalInterval,
    ) -> (Option<usize>, Option<usize>, bool) {
        let mut earlier = self.intervals.range(..(interval.start(), 0)).rev();
        let mut prior = earlier.next().map(|(_, p)| p);
        let next = self.intervals.range((interval.start(), 0)..).next();
        // A shorter manual shift can sit inside a longer one. Rest starts
        // at the latest end, including recovery on a tie. No shift starting
        // two calendar dates before that end can reach it.
        if self.has_overlapping_intervals
            && let Some(last) = prior
        {
            let mut latest = last;
            for (key, other) in earlier {
                if latest.end.date().days_since(key.0.date()) > 1 {
                    break;
                }
                if (other.end, other.recovery) > (latest.end, latest.recovery) {
                    latest = other;
                }
            }
            prior = Some(latest);
        }
        let prior_overlap = prior.is_some_and(|p| p.end > interval.start());
        let overlap = prior_overlap || next.is_some_and(|(start, _)| start.0 < interval.end());
        (prior.map(|p| p.slot), next.map(|(_, p)| p.slot), overlap)
    }
    fn projected_run(&self, date: LocalDate) -> (LocalDate, LocalDate) {
        let prior = self.runs.range(..=date).next_back();
        if let Some((&first, &last)) = prior
            && date <= last
        {
            return (first, last);
        }
        let first = prior
            .filter(|(_, last)| date.days_since(**last) == 1)
            .map_or(date, |(first, _)| *first);
        let last = self
            .runs
            .range(date..)
            .next()
            .filter(|(first, _)| first.days_since(date) == 1)
            .map_or(date, |(_, last)| *last);
        (first, last)
    }
    pub(crate) fn select(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        let paid = slot.slot.structure().shift_paid_minutes_snapshot;
        let week = self.weeks.entry(slot.week.start).or_default();
        *week = week.projected(paid)?;
        if let Some(period) = &slot.two_week {
            let total = self.two_weeks.entry(period.start).or_default();
            *total = total.projected(paid)?;
        }
        self.whole = self.whole.projected(paid)?;
        let (first, last) = self.projected_run(slot.date);
        if let Some((&key, &end)) = self.runs.range(..=slot.date).next_back()
            && slot.date.days_since(end) <= 1
        {
            self.runs.remove(&key);
        }
        if let Some((&key, _)) = self.runs.range(slot.date..).next()
            && key.days_since(slot.date) == 1
        {
            self.runs.remove(&key);
        }
        self.runs.insert(first, last);
        self.days.entry(slot.date).or_default().push(index);
        if !self.has_overlapping_intervals {
            self.has_overlapping_intervals = self.neighbors(slot.interval).2;
        }
        self.intervals.insert(
            (slot.interval.start(), index),
            SelectedInterval {
                end: slot.interval.end(),
                recovery: slot.slot.structure().shift_recovery_snapshot,
                slot: index,
            },
        );
        Ok(())
    }
}
// A rest or recovery shortfall between two of an employee's slots.
struct GapFact {
    deficit: i64,
    recovery: bool,
}
// Candidate rank positions read outside the ranking itself.
pub(crate) const RANK_CONSECUTIVE: usize = 4;
pub(crate) const RANK_REQUESTED_PTO: usize = 5;
pub(crate) const RANK_OVERTIME: usize = 6;
pub(crate) const RANK_AVAILABILITY_PREFERENCE: usize = 8;
pub(crate) const RANK_TIME_PREFERENCE: usize = 9;
pub(crate) const RANK_WEEK_PAID: usize = 11;
pub(crate) const RANK_MINIMUM_INCOMPLETE: usize = 14;
pub(crate) struct Candidate {
    // Fifteen numeric tuple components in deterministic ranking order; lower wins:
    // recovery deficit and pairs, rest deficit and pairs, consecutive excess,
    // requested PTO, overtime excess, minimum class (under = 0, no rule = 1, met = 2),
    // availability preference, time-of-day preference, minimum completion, week paid,
    // whole paid, whole assignments, minimum incomplete. Preferences (match = 0,
    // none = 1, mismatch = 2) outrank hour balancing and give way only to overtime,
    // requested PTO and someone still short of their minimum. Missing/non-authoritative
    // minimum completion = 10,000. Components 0–4 (recovery, rest, consecutive excess)
    // are always zero for a generation candidate, since a shortfall excludes it.
    // Manual edits warn only on consecutive excess: rest doesn't apply to a shift the
    // manager adds.
    pub rank: [i64; 15],
    pub employee: usize,
    pub run: (LocalDate, LocalDate),
    // The employee's other slots on this operational date.
    pub same_day: Vec<usize>,
    pub overrides: Vec<ExclusionReason>,
    pub exclusions: Vec<ExclusionReason>,
}
fn gap_fact(
    prior: usize,
    next: usize,
    slots: &[PlannedSlot],
    inputs: &RuleInputs,
) -> AppResult<Option<GapFact>> {
    let a = &slots[prior];
    let b = &slots[next];
    let recovery = a.slot.structure().shift_recovery_snapshot;
    let (_, deficit, violates, _) =
        crate::scheduling_rules::rest_fact(a.interval, b.interval, recovery, &inputs.policy)?;
    Ok(violates.then_some(GapFact { deficit, recovery }))
}
fn slot_rules(slot: &PlannedSlot) -> crate::scheduling_rules::SlotRules<'_> {
    let s = slot.slot.structure();
    crate::scheduling_rules::SlotRules {
        date: slot.date,
        interval: slot.interval,
        category: s.shift_category_snapshot,
        shift_id: &s.shift_template_id,
        position_id: &s.shift_position_id,
        night: s.shift_night_snapshot,
        ortho: s.position_seed_key_snapshot.as_deref() == Some("position_ortho_or"),
        is_holiday: s.holiday_id.is_some(),
        holiday_group: slot.holiday_group,
    }
}
pub(crate) fn evaluate(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    start: LocalDate,
    end: LocalDate,
    manual: bool,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let eligibility = crate::scheduling_rules::evaluate_slot(
        slot_rules(&inputs.slots[slot_index]),
        &inputs.employees[employee_index],
        &inputs.indexes,
    )?;
    evaluate_workload(
        inputs,
        state,
        slot_index,
        employee_index,
        (start, end),
        manual,
        eligibility,
    )
}

type Eligibility = (Vec<ExclusionReason>, AvailabilityAssessment);

fn evaluate_workload(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    (start, end): (LocalDate, LocalDate),
    manual: bool,
    (mut exclusions, availability): Eligibility,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let slot = &inputs.slots[slot_index];
    let s = slot.slot.structure();
    let e = &inputs.employees[employee_index].data;
    let maximum_incomplete = manual
        && e.maximum_paid_minutes.is_some()
        && e.maximum_period == RulePeriod::TwoWeek
        && inputs.policy.anchor.is_none();
    if maximum_incomplete {
        exclusions.push(ExclusionReason::CandidateEligibilityDataIncomplete);
    }
    if !maximum_incomplete
        && let Some(maximum) = e.maximum_paid_minutes
        && state
            .total(slot, e.maximum_period)?
            .projected(s.shift_paid_minutes_snapshot)?
            .paid
            > maximum
    {
        exclusions.push(ExclusionReason::MaximumPaidMinutesExceeded);
    }
    let (prior, next, overlap) = state.neighbors(slot.interval);
    if overlap {
        exclusions.push(ExclusionReason::EmployeeAssignmentOverlap);
    }
    let mut recovery_deficit = 0;
    let mut recovery_pairs = 0;
    let mut rest_deficit = 0;
    let mut rest_pairs = 0;
    for (a, b) in [
        prior.map(|p| (p, slot_index)),
        next.map(|n| (slot_index, n)),
    ]
    .into_iter()
    .flatten()
    {
        let Some(gap) = gap_fact(a, b, &inputs.slots, inputs)? else {
            continue;
        };
        if gap.recovery {
            recovery_deficit = add(recovery_deficit, gap.deficit)?;
            recovery_pairs = add(recovery_pairs, 1)?;
        } else {
            rest_deficit = add(rest_deficit, gap.deficit)?;
            rest_pairs = add(rest_pairs, 1)?;
        }
    }
    let run = state.projected_run(slot.date);
    let consecutive_excess = add(run.1.days_since(run.0), 1)?
        .checked_sub(inputs.policy.consecutive)
        .ok_or_else(arithmetic_error)?
        .max(0);
    let same_day = state.same_day(slot.date);
    let mut overrides = Vec::new();
    if manual {
        exclusions.retain(|reason| {
            if matches!(
                reason,
                ExclusionReason::WeekendOffRotation
                    | ExclusionReason::HolidayGroupMismatch
                    | ExclusionReason::WeekdayAvailabilityMissing
                    | ExclusionReason::MaximumPaidMinutesExceeded
                    | ExclusionReason::EmployeeAssignmentOverlap
            ) {
                overrides.push(*reason);
                false
            } else {
                true
            }
        });
    } else {
        for (breaks, reason) in [
            (!same_day.is_empty(), ExclusionReason::SameDayAssignment),
            (recovery_pairs > 0, ExclusionReason::RecoveryNotMet),
            (rest_pairs > 0, ExclusionReason::MinimumRestNotMet),
            (
                consecutive_excess > 0,
                ExclusionReason::ConsecutiveWorkdayLimit,
            ),
        ] {
            if breaks {
                exclusions.push(reason);
            }
        }
        if !exclusions.is_empty() {
            return Ok(Err(exclusions));
        }
    }
    let week = state
        .total(slot, RulePeriod::Week)?
        .projected(s.shift_paid_minutes_snapshot)?;
    let whole = state.whole.projected(s.shift_paid_minutes_snapshot)?;
    let (mut minimum_class, mut completion) = (1, 10_000);
    let minimum_incomplete =
        manual && e.minimum_period == RulePeriod::TwoWeek && inputs.policy.anchor.is_none();
    if e.minimum_period != RulePeriod::None && !minimum_incomplete {
        let period = slot.period(e.minimum_period)?;
        if period.start >= start && period.end_exclusive.days_since(end) <= 1 {
            let current = state.total(slot, e.minimum_period)?;
            let projected = current.projected(s.shift_paid_minutes_snapshot)?;
            let (current, projected, required) = if let Some(required) = e.minimum_paid_minutes {
                (current.paid, projected.paid, required)
            } else {
                (
                    current.assignments,
                    projected.assignments,
                    e.minimum_assignment_count.ok_or_else(arithmetic_error)?,
                )
            };
            minimum_class = if current < required { 0 } else { 2 };
            completion = projected
                .checked_mul(10_000)
                .ok_or_else(arithmetic_error)?
                .checked_div(required)
                .ok_or_else(arithmetic_error)?
                .min(10_000);
        }
    }
    let preference = if availability.facts.has_preferred_overlap {
        0
    } else if !availability.facts.has_relevant_preferred_entries {
        1
    } else {
        2
    };
    let time_preference = e
        .preferred_time_of_day
        .map_or(1, |p| if p == s.shift_category_snapshot { 0 } else { 2 });
    Ok(Ok(Candidate {
        rank: [
            recovery_deficit,
            recovery_pairs,
            rest_deficit,
            rest_pairs,
            consecutive_excess,
            i64::from(availability.requested_pto),
            week.paid
                .checked_sub(inputs.policy.overtime)
                .ok_or_else(arithmetic_error)?
                .max(0),
            minimum_class,
            preference,
            time_preference,
            completion,
            week.paid,
            whole.paid,
            whole.assignments,
            i64::from(minimum_incomplete),
        ],
        employee: employee_index,
        run,
        same_day: same_day.to_vec(),
        overrides,
        exclusions,
    }))
}
// Field order is part of the v1 warning digest. Match the sorted keys of
// serde_json::Value without building an owned JSON tree for every employee.
#[derive(Serialize)]
struct SlotIdentity<'a> {
    actual_end: &'a str,
    actual_start: &'a str,
    coverage_item_id: &'a str,
    coverage_template_id: &'a str,
    schedule_date: &'a str,
    slot_index: i64,
}
fn slot_identity(slot: &PlannedSlot) -> SlotIdentity<'_> {
    let s = slot.slot.structure();
    SlotIdentity {
        actual_end: &s.actual_end_datetime,
        actual_start: &s.actual_start_datetime,
        coverage_item_id: &s.coverage_item_id,
        coverage_template_id: &s.coverage_template_id,
        schedule_date: &s.schedule_date,
        slot_index: s.coverage_slot_index_snapshot,
    }
}
#[derive(Serialize)]
struct OpenEmployeeFacts<'a> {
    candidate_paid_minutes: i64,
    current_period_paid_minutes: i64,
    day_capability: Option<bool>,
    evening_capability: Option<bool>,
    explicit_availability: bool,
    holiday_capability: Option<bool>,
    holiday_group: Option<HolidayGroup>,
    maximum_paid_minutes: Option<i64>,
    maximum_period: RulePeriod,
    night_capability: Option<bool>,
    ortho_or_capability: Option<bool>,
    projected_run: [String; 2],
    required_group: Option<HolidayGroup>,
    weekday_availability: bool,
    weekend_anchor: Option<&'a str>,
    weekend_capability: Option<bool>,
    weekend_pattern: Option<WeekendPattern>,
    works_operational_date: bool,
}
fn append_json(
    facts: &mut MaterialFacts,
    buffer: &mut Vec<u8>,
    value: &impl Serialize,
) -> AppResult<()> {
    buffer.clear();
    serde_json::to_writer(&mut *buffer, value).map_err(|_| arithmetic_error())?;
    facts.bytes(buffer);
    Ok(())
}
fn warning_material(code: GenerationCode, context: &Value) -> AppResult<MaterialFacts> {
    let mut facts = MaterialFacts::new("generate_schedule", code.as_str());
    facts.text(&serde_json::to_string(context).map_err(|_| arithmetic_error())?);
    Ok(facts)
}
// Every unfilled slot in a dated coverage item sees the same final workloads.
// Hash the shared facts once, then fork the digest for each slot's own context.
fn open_group_facts(
    inputs: &RuleInputs,
    workloads: &[Workload],
    slot: &PlannedSlot,
) -> AppResult<MaterialFacts> {
    let code = GenerationCode::OpenShiftNoQualifyingCandidate;
    let s = slot.slot.structure();
    let mut facts = MaterialFacts::new("generate_schedule", code.as_str());
    facts.text(
        &serde_json::to_string(&json!({
            "minimum_rest_minutes": inputs.policy.rest,
            "quick_turnaround": inputs.policy.quick,
            "max_consecutive_workdays": inputs.policy.consecutive,
        }))
        .map_err(|_| arithmetic_error())?,
    );
    let mut buffer = Vec::with_capacity(640);
    let weekend = matches!(slot.date.weekday(), Weekday::Saturday | Weekday::Sunday);
    let ordinary = crate::scheduling_rules::is_ordinary_weekday(&slot_rules(slot));
    for (employee, workload) in inputs.employees.iter().zip(workloads) {
        let e = &employee.data;
        let run = workload.projected_run(slot.date);
        let weekday_availability = !e.can_work_weekdays && ordinary;
        let positive = e.requires_explicit_availability || weekday_availability;
        facts.text(&employee.id);
        let material = OpenEmployeeFacts {
            candidate_paid_minutes: s.shift_paid_minutes_snapshot,
            current_period_paid_minutes: workload.total(slot, e.maximum_period)?.paid,
            day_capability: (s.shift_category_snapshot == TimeOfDay::Day)
                .then_some(e.can_work_day_shift),
            evening_capability: (s.shift_category_snapshot == TimeOfDay::Evening)
                .then_some(e.can_work_evening_shift),
            explicit_availability: e.requires_explicit_availability,
            holiday_capability: s.holiday_id.as_ref().map(|_| e.can_work_holidays),
            holiday_group: slot.holiday_group.map(|_| e.holiday_group),
            maximum_paid_minutes: e.maximum_paid_minutes,
            maximum_period: e.maximum_period,
            night_capability: s.shift_night_snapshot.then_some(e.can_work_night_shift),
            ortho_or_capability: (s.position_seed_key_snapshot.as_deref()
                == Some("position_ortho_or"))
            .then_some(e.can_work_ortho_or),
            projected_run: [run.0.format(), run.1.format()],
            required_group: slot.holiday_group,
            weekday_availability,
            weekend_anchor: e
                .weekend_rotation_anchor_date
                .as_deref()
                .filter(|_| weekend),
            weekend_capability: weekend.then_some(e.can_work_weekends),
            weekend_pattern: weekend.then_some(e.weekend_rotation_pattern),
            works_operational_date: !workload.same_day(slot.date).is_empty(),
        };
        append_json(&mut facts, &mut buffer, &material)?;
        inputs.indexes.availability.append_hard_material(
            &employee.id,
            slot.interval,
            positive,
            &mut facts,
        )?;
        inputs.indexes.restrictions.append_hard_material(
            &employee.id,
            s.shift_category_snapshot,
            slot.interval,
            &mut facts,
        )?;
        for (blocks, target) in [
            (&inputs.indexes.template_blocks, &s.shift_template_id),
            (&inputs.indexes.position_blocks, &s.shift_position_id),
        ] {
            if let Some(ids) = blocks.get(&employee.id).and_then(|b| b.get(target)) {
                for id in ids {
                    facts.text(id);
                    facts.text(target);
                }
            }
        }
        // Neighbors decide overlap, rest and recovery.
        let (prior, next, _) = workload.neighbors(slot.interval);
        for neighbor in [prior, next].into_iter().flatten() {
            append_json(
                &mut facts,
                &mut buffer,
                &slot_identity(&inputs.slots[neighbor]),
            )?;
        }
    }
    Ok(facts)
}
fn open_warning(
    inputs: &RuleInputs,
    index: usize,
    exclusions: &BTreeMap<ExclusionReason, i64>,
    mut facts: MaterialFacts,
) -> AppResult<GenerationWarning> {
    let code = GenerationCode::OpenShiftNoQualifyingCandidate;
    let context = json!({"slot": slot_identity(&inputs.slots[index]), "employee_id": null, "facts": {"active_employee_count": inputs.employees.len(), "exclusion_counts": exclusions}});
    facts.text(&serde_json::to_string(&context).map_err(|_| arithmetic_error())?);
    Ok(GenerationWarning {
        code,
        warning_id: facts.finish(),
        context,
        source_ids: Vec::new(),
        omitted_source_id_count: 0,
    })
}
fn warning(
    inputs: &RuleInputs,
    index: usize,
    employee: Option<usize>,
    code: GenerationCode,
    material: Value,
) -> AppResult<GenerationWarning> {
    let slot = &inputs.slots[index];
    let employee_id = employee.map(|i| inputs.employees[i].id.as_str());
    let context =
        json!({"slot": slot_identity(slot), "employee_id": employee_id, "facts": material});
    let mut facts = warning_material(code, &context)?;
    let (source_ids, omitted_source_id_count) = match (code, employee_id) {
        (GenerationCode::RequestedPtoAvoidanceFailed, Some(id)) => inputs
            .indexes
            .availability
            .material_sources(id, slot.interval, RuleCode::RequestedPtoOverlap, &mut facts)?,
        (GenerationCode::PreferredAvailabilityNotMet, Some(id)) => {
            inputs.indexes.availability.material_sources(
                id,
                slot.interval,
                RuleCode::PreferredAvailabilityNotMet,
                &mut facts,
            )?
        }
        _ => (Vec::new(), 0),
    };
    Ok(GenerationWarning {
        code,
        warning_id: facts.finish(),
        context,
        source_ids,
        omitted_source_id_count,
    })
}
fn selected_warnings(
    inputs: &RuleInputs,
    index: usize,
    candidate: &Candidate,
    exclusions: &BTreeMap<ExclusionReason, i64>,
    warnings: &mut Warnings,
) -> AppResult<()> {
    // Alphabetical code order within each already sorted planned slot.
    for code in [
        GenerationCode::CandidateEligibilityDataIncomplete,
        GenerationCode::OvertimeAvoidanceFailed,
        GenerationCode::PreferredAvailabilityNotMet,
        GenerationCode::PreferredTimeMismatch,
        GenerationCode::RequestedPtoAvoidanceFailed,
        GenerationCode::SoftRuleDataIncomplete,
    ] {
        let r = &candidate.rank;
        let applies = match code {
            GenerationCode::CandidateEligibilityDataIncomplete => {
                exclusions.contains_key(&ExclusionReason::CandidateEligibilityDataIncomplete)
            }
            GenerationCode::OvertimeAvoidanceFailed => r[RANK_OVERTIME] > 0,
            GenerationCode::PreferredAvailabilityNotMet => r[RANK_AVAILABILITY_PREFERENCE] == 2,
            GenerationCode::PreferredTimeMismatch => r[RANK_TIME_PREFERENCE] == 2,
            GenerationCode::RequestedPtoAvoidanceFailed => r[RANK_REQUESTED_PTO] > 0,
            GenerationCode::SoftRuleDataIncomplete => r[RANK_MINIMUM_INCOMPLETE] > 0,
            _ => false,
        };
        if !applies {
            continue;
        }
        warnings.emit(index, code, || {
            let slot = &inputs.slots[index];
            let material = match code {
                GenerationCode::OvertimeAvoidanceFailed => json!({"period_start": slot.week.start.format(), "period_end_exclusive": slot.week.end_exclusive.format(), "projected_paid_minutes": r[RANK_WEEK_PAID], "threshold_minutes": inputs.policy.overtime, "excess_minutes": r[RANK_OVERTIME]}),
                GenerationCode::PreferredTimeMismatch => json!({"preferred_category": inputs.employees[candidate.employee].data.preferred_time_of_day, "assignment_category": slot.slot.structure().shift_category_snapshot}),
                GenerationCode::CandidateEligibilityDataIncomplete => json!({"excluded_candidate_count": exclusions.get(&ExclusionReason::CandidateEligibilityDataIncomplete)}),
                GenerationCode::RequestedPtoAvoidanceFailed => json!({"requested_pto_overlap": true}),
                GenerationCode::PreferredAvailabilityNotMet => json!({"has_relevant_preference": true, "has_preferred_overlap": false}),
                _ => json!({"incomplete_fact": "soft_preference"}),
            };
            warning(inputs, index, Some(candidate.employee), code, material)
        })?;
    }
    Ok(())
}
struct Selection {
    assignments: Vec<Option<usize>>,
    warnings: Warnings,
    assigned: i64,
    open: i64,
    evaluations: i64,
}
// Operational dates in order; within a date, slots the fewest employees could ever
// take come first (capabilities, restrictions, PTO and availability, before workload).
// Ortho & OR, say, then claims its few qualified people before a shift anyone can work
// takes them for the day. Ties keep planned slot order.
struct FillGroup {
    slots: std::ops::Range<usize>,
    eligible: usize,
    eligibility: Vec<Eligibility>,
}

// Reuse the static checks from the scarcity ranking for one day at a time.
// Bound temporary storage even for a very large single-day plan. Beyond the
// cache budget, recompute as for a single edit. Workload is always live.
fn fill_order(inputs: &RuleInputs, day: std::ops::Range<usize>) -> AppResult<Vec<FillGroup>> {
    let mut budget = 65_536usize;
    let mut groups = Vec::new();
    let mut first = day.start;
    for group in inputs.slots[day]
        .chunk_by(|a, b| a.slot.structure().coverage_item_id == b.slot.structure().coverage_item_id)
    {
        let keep = inputs.employees.len() <= budget;
        let mut eligibility = Vec::new();
        let mut eligible = 0;
        for employee in &inputs.employees {
            let result = crate::scheduling_rules::evaluate_slot(
                slot_rules(&group[0]),
                employee,
                &inputs.indexes,
            )?;
            eligible += usize::from(result.0.is_empty());
            if keep {
                eligibility.push(result);
            }
        }
        budget -= eligibility.len();
        let slots = first..first + group.len();
        first = slots.end;
        groups.push(FillGroup {
            slots,
            eligible,
            eligibility,
        });
    }
    groups.sort_unstable_by_key(|group| (group.eligible, group.slots.start));
    Ok(groups)
}
fn select(inputs: &RuleInputs, start: LocalDate, end: LocalDate) -> AppResult<Selection> {
    let mut workloads: Vec<_> = inputs
        .employees
        .iter()
        .map(|_| Workload::default())
        .collect();
    let names: Vec<_> = inputs
        .employees
        .iter()
        .map(|e| stable_text_order_key(&e.data.display_name))
        .collect();
    let mut assignments = vec![None; inputs.slots.len()];
    let mut warnings = Warnings::default();
    let mut assigned = 0;
    let mut open = 0;
    let mut evaluations = 0;
    let mut first = 0;
    let mut candidates = Vec::new();
    let compare = |a: &Candidate, b: &Candidate| {
        a.rank
            .cmp(&b.rank)
            .then_with(|| names[a.employee].cmp(&names[b.employee]))
            .then_with(|| {
                inputs.employees[a.employee]
                    .id
                    .cmp(&inputs.employees[b.employee].id)
            })
    };
    for day in inputs.slots.chunk_by(|a, b| a.date == b.date) {
        let order = fill_order(inputs, first..first + day.len())?;
        first += day.len();
        for group in order {
            // All slots of one item on one date have identical rules. Choosing
            // someone disqualifies them for the rest of this group and leaves
            // every other employee's workload and rank unchanged.
            let mut slots = group.slots;
            let index = slots.start;
            let needed = slots.len();
            let mut cached = group.eligibility.into_iter();
            let mut exclusions = BTreeMap::new();
            for (employee, workload) in workloads.iter().enumerate() {
                evaluations = add(evaluations, 1)?;
                let result = match cached.next() {
                    Some(eligibility) => evaluate_workload(
                        inputs,
                        workload,
                        index,
                        employee,
                        (start, end),
                        false,
                        eligibility,
                    )?,
                    None => evaluate(inputs, workload, index, employee, start, end, false)?,
                };
                match result {
                    Ok(candidate) if needed == 1 && !candidates.is_empty() => {
                        if compare(&candidate, &candidates[0]).is_lt() {
                            candidates[0] = candidate;
                        }
                    }
                    Ok(candidate) => candidates.push(candidate),
                    Err(reasons) => {
                        for reason in reasons {
                            let count = exclusions.entry(reason).or_default();
                            *count = add(*count, 1)?;
                        }
                    }
                }
            }
            if candidates.len() > needed {
                candidates.select_nth_unstable_by(needed, compare);
                candidates.truncate(needed);
            }
            candidates.sort_unstable_by(compare);
            let has_openings = candidates.len() < needed;
            for best in candidates.drain(..) {
                let index = slots.next().ok_or_else(arithmetic_error)?;
                selected_warnings(inputs, index, &best, &exclusions, &mut warnings)?;
                let employee = best.employee;
                let workload = &mut workloads[employee];
                workload.select(&inputs.slots[index], index)?;
                assignments[index] = Some(employee);
                assigned = add(assigned, 1)?;
                if has_openings {
                    // Report every applicable reason (including a newly
                    // exceeded maximum) for each remaining open slot.
                    evaluations = add(evaluations, 1)?;
                    let Err(reasons) =
                        evaluate(inputs, workload, slots.start, employee, start, end, false)?
                    else {
                        return Err(arithmetic_error());
                    };
                    for reason in reasons {
                        let count = exclusions.entry(reason).or_default();
                        *count = add(*count, 1)?;
                    }
                }
            }
            // Keep this lazy: emit skips details beyond the warning limit.
            let mut group_facts = None;
            for index in slots {
                if exclusions.contains_key(&ExclusionReason::CandidateEligibilityDataIncomplete) {
                    warnings.emit(index, GenerationCode::CandidateEligibilityDataIncomplete, || warning(inputs, index, None, GenerationCode::CandidateEligibilityDataIncomplete, json!({"excluded_candidate_count": exclusions.get(&ExclusionReason::CandidateEligibilityDataIncomplete)})))?;
                }
                warnings.emit(
                    index,
                    GenerationCode::OpenShiftNoQualifyingCandidate,
                    || {
                        let facts = match &group_facts {
                            Some(facts) => facts,
                            None => group_facts.insert(open_group_facts(
                                inputs,
                                &workloads,
                                &inputs.slots[index],
                            )?),
                        };
                        open_warning(inputs, index, &exclusions, facts.clone())
                    },
                )?;
                open = add(open, 1)?;
            }
        }
    }
    Ok(Selection {
        assignments,
        warnings: warnings.finish(start, end)?,
        assigned,
        open,
        evaluations,
    })
}

pub async fn get_generation_readiness(
    pool: &SqlitePool,
    request: GenerationReadinessRequest,
) -> AppResult<generation_inputs::GenerationReadiness> {
    let (start, end) = range(&request.start_date, &request.end_date)?;
    let mut tx = pool.begin().await?;
    let result = generation_inputs::preflight(&mut tx, start, end, None).await;
    tx.rollback().await?;
    let inputs = result.map_err(generation_inputs::generation_error)?;
    tauri::async_runtime::spawn_blocking(move || inputs.into_readiness())
        .await
        .map_err(|_| arithmetic_error())?
        .map_err(generation_inputs::generation_error)
}
pub async fn generate_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: GenerateScheduleRequest,
) -> AppResult<GenerationResult> {
    async fn generate(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: GenerateScheduleRequest,
    ) -> AppResult<GenerationResult> {
        let started = Instant::now();
        let name = normalize_required_text(&request.name)?;
        let (start, end) = range(&request.start_date, &request.end_date)?;
        if request.make_current != request.expected_current_setting_revision.is_some() {
            return Err(AppError::new(
                ErrorCode::InvalidRevision,
                "Supply the expected current-setting revision only when making this schedule current.",
            ));
        }
        if let Some(expected) = request.expected_current_setting_revision {
            crate::metadata::validate_revision(expected)?;
        }
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let inputs = generation_inputs::preflight(
            &mut tx,
            start,
            end,
            request.expected_current_setting_revision,
        )
        .await?;
        let (inputs, selection) = tauri::async_runtime::spawn_blocking(move || {
            let inputs = inputs.expand()?;
            let selection = select(&inputs.rules, start, end)?;
            Ok::<_, AppError>((inputs, selection))
        })
        .await
        .map_err(|_| arithmetic_error())??;
        let count = inputs.slots.len();
        let diagnostics = GenerationDiagnostics {
            source_row_count: inputs.source_count,
            preflight_sql_read_count: inputs.sql_read_count,
            expanded_interval_count: inputs.expanded_count,
            candidate_evaluation_count: selection.evaluations,
            elapsed_milliseconds: 0,
        };
        let assignments = inputs
            .rules
            .slots
            .into_iter()
            .zip(selection.assignments)
            .map(|(slot, employee)| {
                Ok(PlannedAssignment {
                    slot: slot.slot,
                    employee: employee
                        .map(|i| GeneratedEmployee::from_employee(&inputs.rules.employees[i]))
                        .transpose()?,
                })
            })
            .collect::<AppResult<Vec<_>>>()?;
        let schedule = store_generated_plan(
            &mut tx,
            clock,
            GeneratedSchedulePlan {
                name,
                start_date: start.format(),
                end_date: end.format(),
                notes: None,
                snapshot: inputs.snapshot,
                assignments,
            },
        )
        .await?;
        if let Some(expected) = request.expected_current_setting_revision {
            schedules::change_current_in_transaction(&mut tx, clock, Some(&schedule.id), expected)
                .await?;
        }
        // Build the complete response before commit; nothing fallible follows commit.
        let mut result = GenerationResult {
            schedule,
            assignment_count: count,
            assigned_count: selection.assigned,
            open_count: selection.open,
            made_current: request.make_current,
            warnings: selection
                .warnings
                .details
                .into_iter()
                .map(|(_, warning)| warning)
                .collect(),
            warning_counts: selection.warnings.counts,
            total_warning_count: selection.warnings.total,
            details_truncated: selection.warnings.truncated,
            partial_minimum_periods: inputs.summary.partial_minimum_periods,
            diagnostics,
        };
        tx.commit().await?;
        result.diagnostics.elapsed_milliseconds = started.elapsed().as_millis();
        Ok(result)
    }
    generate(pool, clock, request)
        .await
        .map_err(generation_inputs::generation_error)
}
