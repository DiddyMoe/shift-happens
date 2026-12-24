//! Deterministic greedy scheduling. No lookahead, random ties, or cross-schedule totals.
//! Generation never breaks a work-rule limit (one shift per operational day, rest,
//! recovery, consecutive days); a slot no one can take within them stays open.
//! Dates fill in order; within a date, slots fewest employees qualify for fill first,
//! so a scarce skill isn't used up on a shift anyone could take.
use crate::{
    availability_rules::RuleCode,
    employees::{HolidayGroup, RulePeriod, TimeOfDay, WeekendPattern},
    error::{AppError, AppResult, ErrorCode},
    generation_inputs::{self, PlannedSlot, RuleInputs, add, arithmetic_error},
    local_values::LocalDate,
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

mod candidate;
mod ingredients;
mod rebuild;
mod workload;
pub(crate) use candidate::{Candidate, EvaluationMode, Preference, evaluate};
use candidate::{Eligibility, evaluate_workload, slot_rules};
pub(crate) use ingredients::{Ingredients, Surroundings};
pub(crate) use rebuild::restored_problems;
pub use rebuild::{RebuildRequest, RebuildResult, RestoredProblem, rebuild_schedule};
pub(crate) use workload::Workload;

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
            let facts = warning_material(code, &context)?;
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
// Field order is part of the v1 warning digest. Match the sorted keys of
// serde_json::Value without building an owned JSON tree for every employee.
#[derive(Serialize)]
struct SlotIdentity<'a> {
    actual_end: &'a str,
    actual_start: &'a str,
    coverage_item_id: Option<&'a str>,
    coverage_template_id: &'a str,
    schedule_date: &'a str,
    slot_index: i64,
}
fn slot_identity(slot: &PlannedSlot) -> SlotIdentity<'_> {
    let s = slot.slot.structure();
    SlotIdentity {
        actual_end: &s.actual_end_datetime,
        actual_start: &s.actual_start_datetime,
        coverage_item_id: s.coverage_item_id.as_deref(),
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
// `index` names the group's first unfilled slot. The group's slots share one
// interval and its filled slots come before it, so what it would add to a
// person's paid minutes holds for every unfilled slot in the group.
fn open_group_facts(
    inputs: &RuleInputs,
    workloads: &[Workload],
    index: usize,
) -> AppResult<MaterialFacts> {
    let code = GenerationCode::OpenShiftNoQualifyingCandidate;
    let slot = &inputs.slots[index];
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
    let rules = slot_rules(slot);
    let weekend = crate::scheduling_rules::is_weekend(slot.date);
    let ordinary = crate::scheduling_rules::is_ordinary_weekday(&rules);
    for (employee, workload) in inputs.employees.iter().zip(workloads) {
        let e = &employee.data;
        let run = workload.projected_run(slot.date);
        let weekday_availability = !e.can_work_weekdays && ordinary;
        let positive = e.requires_explicit_availability || weekday_availability;
        facts.text(&employee.id);
        let material = OpenEmployeeFacts {
            // Time shared with a person's own shift is paid once, as in the
            // maximum-hours check that excluded them.
            candidate_paid_minutes: workload.paid(slot, index)?.of(e.maximum_period),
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
            ortho_or_capability: rules.ortho.then_some(e.can_work_ortho_or),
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
            GenerationCode::OvertimeAvoidanceFailed => r.overtime > 0,
            GenerationCode::PreferredAvailabilityNotMet => r.availability == Preference::Mismatch,
            GenerationCode::PreferredTimeMismatch => r.time == Preference::Mismatch,
            GenerationCode::RequestedPtoAvoidanceFailed => r.requested_pto,
            GenerationCode::SoftRuleDataIncomplete => r.minimum_incomplete,
            _ => false,
        };
        if !applies {
            continue;
        }
        warnings.emit(index, code, || {
            let slot = &inputs.slots[index];
            let material = match code {
                GenerationCode::OvertimeAvoidanceFailed => json!({"period_start": slot.week.start.format(), "period_end_exclusive": slot.week.end_exclusive.format(), "projected_paid_minutes": r.week_paid, "threshold_minutes": inputs.policy.overtime, "excess_minutes": r.overtime}),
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
                        EvaluationMode::Generate,
                        eligibility,
                    )?,
                    None => evaluate(
                        inputs,
                        workload,
                        index,
                        employee,
                        start,
                        end,
                        EvaluationMode::Generate,
                    )?,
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
                    let Err(reasons) = evaluate(
                        inputs,
                        workload,
                        slots.start,
                        employee,
                        start,
                        end,
                        EvaluationMode::Generate,
                    )?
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
                            None => {
                                group_facts.insert(open_group_facts(inputs, &workloads, index)?)
                            }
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
    let result = match generation_inputs::preflight(&mut tx, start, end, None).await {
        Ok(inputs) => ingredients::read_surroundings(&mut tx, start, end)
            .await
            .map(|surroundings| (inputs, surroundings)),
        Err(error) => Err(error),
    };
    tx.rollback().await?;
    let (inputs, surroundings) = result.map_err(generation_inputs::generation_error)?;
    tauri::async_runtime::spawn_blocking(move || inputs.into_readiness(start, end, surroundings))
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
                extras: Vec::new(),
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
