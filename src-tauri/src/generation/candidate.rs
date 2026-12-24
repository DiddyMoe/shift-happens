//! Candidate eligibility and ordering shared by generation and the editor.
use super::{ExclusionReason, Workload, workload::Totals};
use crate::{
    availability_rules::AvailabilityAssessment,
    employees::RulePeriod,
    error::AppResult,
    generation_inputs::{PlannedSlot, RuleInputs, add, arithmetic_error},
    local_values::LocalDate,
    scheduling_rules::{self, ORTHO_OR_POSITION_SEED, SlotRules},
};

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Preference {
    Match,
    Unspecified,
    Mismatch,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum MinimumStatus {
    Below,
    NotApplicable,
    Met,
}

// Field and enum declaration order define the scheduling priority. Lower
// wins, followed by display name and ID in select(). Rest, recovery and
// consecutive-day limits already exclude candidates before ranking.
#[derive(PartialEq, Eq, PartialOrd, Ord)]
pub(crate) struct Rank {
    pub requested_pto: bool,
    // The employee's set schedule names this shift (Match) or another shift
    // needed that date (Mismatch). Hard rules already excluded candidates.
    pub set_shift: Preference,
    pub overtime: i64,
    minimum: MinimumStatus,
    pub availability: Preference,
    pub time: Preference,
    completion: i64,
    pub week_paid: i64,
    whole_paid: i64,
    whole_assignments: i64,
    pub minimum_incomplete: bool,
}
impl Rank {
    /// Without this shift the person is short of their minimum hours or shifts.
    pub(super) fn below_minimum(&self) -> bool {
        self.minimum == MinimumStatus::Below
    }
}

pub(crate) struct Candidate {
    pub rank: Rank,
    pub consecutive_excess: i64,
    pub employee: usize,
    pub run: (LocalDate, LocalDate),
    // The employee's other slots on this operational date.
    pub same_day: Vec<usize>,
    pub overrides: Vec<ExclusionReason>,
    pub exclusions: Vec<ExclusionReason>,
}
pub(super) fn slot_rules(slot: &PlannedSlot) -> SlotRules<'_> {
    let s = slot.slot.structure();
    SlotRules {
        date: slot.date,
        interval: slot.interval,
        category: s.shift_category_snapshot,
        shift_id: &s.shift_template_id,
        position_id: &s.shift_position_id,
        night: s.shift_night_snapshot,
        ortho: s.position_seed_key_snapshot.as_deref() == Some(ORTHO_OR_POSITION_SEED),
        is_holiday: s.holiday_id.is_some(),
        holiday_group: slot.holiday_group,
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum EvaluationMode {
    Generate,
    Manual,
}

pub(crate) fn evaluate(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    start: LocalDate,
    end: LocalDate,
    mode: EvaluationMode,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let eligibility = scheduling_rules::evaluate_slot(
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
        mode,
        eligibility,
    )
}

pub(super) type Eligibility = (Vec<ExclusionReason>, AvailabilityAssessment);

pub(super) fn evaluate_workload(
    inputs: &RuleInputs,
    state: &Workload,
    slot_index: usize,
    employee_index: usize,
    (start, end): (LocalDate, LocalDate),
    mode: EvaluationMode,
    (mut exclusions, availability): Eligibility,
) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
    let slot = &inputs.slots[slot_index];
    let s = slot.slot.structure();
    let e = &inputs.employees[employee_index].data;
    let manual = mode == EvaluationMode::Manual;
    let maximum_incomplete = manual
        && e.maximum_paid_minutes.is_some()
        && e.maximum_period == RulePeriod::TwoWeek
        && inputs.policy.anchor.is_none();
    if maximum_incomplete {
        exclusions.push(ExclusionReason::CandidateEligibilityDataIncomplete);
    }
    // Maximum, overtime and minimum rules often use the same period.
    // Look up and project each period only when a rule needs it. Time the
    // shift shares with another of the person's shifts is paid once.
    let added = state.paid(slot, slot_index)?;
    let mut week_totals = None;
    let mut two_week_totals = None;
    let mut project = |period| -> AppResult<(Totals, Totals)> {
        let cached = match period {
            RulePeriod::Week => &mut week_totals,
            RulePeriod::TwoWeek => &mut two_week_totals,
            RulePeriod::None => return Err(arithmetic_error()),
        };
        if let Some(totals) = *cached {
            return Ok(totals);
        }
        let current = state.total(slot, period)?;
        let totals = (current, current.projected(added.of(period))?);
        *cached = Some(totals);
        Ok(totals)
    };
    if !maximum_incomplete
        && let Some(maximum) = e.maximum_paid_minutes
        && project(e.maximum_period)?.1.paid > maximum
    {
        exclusions.push(ExclusionReason::MaximumPaidMinutesExceeded);
    }
    let (prior, next, overlap) = state.neighbors(slot.interval);
    if overlap {
        exclusions.push(ExclusionReason::EmployeeAssignmentOverlap);
    }
    let mut recovery_violation = false;
    let mut rest_violation = false;
    // Manual replacements check overlap, but rest and recovery are
    // generation constraints only. They cannot affect a manual decision.
    if !manual {
        for (a, b) in [
            prior.map(|p| (p, slot_index)),
            next.map(|n| (slot_index, n)),
        ]
        .into_iter()
        .flatten()
        {
            let prior = &inputs.slots[a];
            let recovery = prior.slot.structure().shift_recovery_snapshot;
            if scheduling_rules::rest_violation(
                prior.interval,
                inputs.slots[b].interval,
                recovery,
                &inputs.policy,
            )?
            .is_some()
            {
                recovery_violation |= recovery;
                rest_violation |= !recovery;
            }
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
            (recovery_violation, ExclusionReason::RecoveryNotMet),
            (rest_violation, ExclusionReason::MinimumRestNotMet),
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
    let (_, week) = project(RulePeriod::Week)?;
    let whole = state.whole.projected(added.whole)?;
    // A partial or missing minimum has no authoritative completion ratio.
    let mut minimum = MinimumStatus::NotApplicable;
    let mut completion = 10_000;
    let minimum_incomplete =
        manual && e.minimum_period == RulePeriod::TwoWeek && inputs.policy.anchor.is_none();
    if e.minimum_period != RulePeriod::None && !minimum_incomplete {
        let period = slot.period(e.minimum_period)?;
        if period.complete_in(start, end) {
            let (current, projected) = project(e.minimum_period)?;
            let (current, projected, required) = if let Some(required) = e.minimum_paid_minutes {
                (current.paid, projected.paid, required)
            } else {
                (
                    current.assignments,
                    projected.assignments,
                    e.minimum_assignment_count.ok_or_else(arithmetic_error)?,
                )
            };
            minimum = if current < required {
                MinimumStatus::Below
            } else {
                MinimumStatus::Met
            };
            completion = projected
                .checked_mul(10_000)
                .ok_or_else(arithmetic_error)?
                .checked_div(required)
                .ok_or_else(arithmetic_error)?
                .min(10_000);
        }
    }
    let availability_preference = if availability.facts.has_preferred_overlap {
        Preference::Match
    } else if availability.facts.has_relevant_preferred_entries {
        Preference::Mismatch
    } else {
        Preference::Unspecified
    };
    let time = match e.preferred_time_of_day {
        Some(p) if p == s.shift_category_snapshot => Preference::Match,
        Some(_) => Preference::Mismatch,
        None => Preference::Unspecified,
    };
    let set_shift = match inputs.indexes.set_shifts.matches(
        &inputs.employees[employee_index].id,
        slot.date,
        &s.shift_template_id,
        inputs.policy.anchor,
    ) {
        Some(true) => Preference::Match,
        Some(false) => Preference::Mismatch,
        None => Preference::Unspecified,
    };
    Ok(Ok(Candidate {
        rank: Rank {
            requested_pto: availability.requested_pto,
            set_shift,
            overtime: week
                .paid
                .checked_sub(inputs.policy.overtime)
                .ok_or_else(arithmetic_error)?
                .max(0),
            minimum,
            availability: availability_preference,
            time,
            completion,
            week_paid: week.paid,
            whole_paid: whole.paid,
            whole_assignments: whole.assignments,
            minimum_incomplete,
        },
        consecutive_excess,
        employee: employee_index,
        run,
        same_day: same_day.to_vec(),
        overrides,
        exclusions,
    }))
}
