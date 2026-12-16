//! Canonical assignment eligibility and rest facts for generation, editor and validation.
use crate::{
    availability_pto::{AvailabilityEntry, PtoEntry},
    availability_rules::{AvailabilityAssessment, AvailabilityPtoIndex},
    employee_restrictions::{EmployeeRestriction, RestrictionIndex},
    employees::{self, Employee, TimeOfDay, WeekendPattern, weekend_is_on_rotation},
    entry_intervals::EvaluationWindows,
    error::AppResult,
    generation::ExclusionReason,
    generation_inputs::{Policy, arithmetic_error},
    local_values::{ExpandedIntervalBudget, LocalDate, LocalInterval, Weekday, wall_clock_minutes},
    position_restrictions::PositionRestriction,
    set_schedules::{SetShiftRow, SetShifts},
    target_restrictions::{Restriction, Target, verify_restriction},
    template_restrictions::TemplateRestriction,
};
use std::collections::BTreeMap;

/// Shifts in this seeded position need the Ortho & OR capability.
pub(crate) const ORTHO_OR_POSITION_SEED: &str = "position_ortho_or";

pub(crate) struct SlotRules<'a> {
    pub date: LocalDate,
    pub interval: LocalInterval,
    pub category: TimeOfDay,
    pub shift_id: &'a str,
    pub position_id: &'a str,
    pub night: bool,
    pub ortho: bool,
    pub is_holiday: bool,
    pub holiday_group: Option<employees::HolidayGroup>,
}
/// Owned rule rows can leave the read transaction before interval expansion.
#[derive(Default)]
pub(crate) struct RuleSources {
    pub restrictions: Vec<EmployeeRestriction>,
    pub availability: Vec<AvailabilityEntry>,
    pub pto: Vec<PtoEntry>,
    pub template_blocks: Vec<TemplateRestriction>,
    pub position_blocks: Vec<PositionRestriction>,
    pub set_shifts: Vec<SetShiftRow>,
}

// Employee -> restricted template or position -> ordered source IDs.
type Blocks = BTreeMap<String, BTreeMap<String, Vec<String>>>;

fn index_blocks<D: Target>(rows: Vec<Restriction<D>>) -> AppResult<Blocks> {
    let mut blocks = Blocks::new();
    for row in rows {
        verify_restriction(&row)?;
        blocks
            .entry(row.employee_id)
            .or_default()
            .entry(row.data.into_target_id())
            .or_default()
            .push(row.id);
    }
    Ok(blocks)
}

pub(crate) struct RuleIndexes {
    pub restrictions: RestrictionIndex,
    pub availability: AvailabilityPtoIndex,
    pub template_blocks: Blocks,
    pub position_blocks: Blocks,
    pub set_shifts: SetShifts,
}

impl RuleSources {
    pub fn into_indexes(
        self,
        windows: &[LocalInterval],
        expanded: &mut ExpandedIntervalBudget,
    ) -> AppResult<RuleIndexes> {
        let windows = EvaluationWindows::new(windows)?;
        let restrictions =
            RestrictionIndex::build_for_days(&self.restrictions, windows.source_days(), expanded)?;
        let availability = AvailabilityPtoIndex::build_for_windows(
            &self.availability,
            &self.pto,
            windows,
            expanded,
        )?;
        let template_blocks = index_blocks(self.template_blocks)?;
        let position_blocks = index_blocks(self.position_blocks)?;
        Ok(RuleIndexes {
            restrictions,
            availability,
            template_blocks,
            position_blocks,
            set_shifts: SetShifts::new(self.set_shifts)?,
        })
    }
}

pub(crate) fn evaluate_slot(
    slot: SlotRules<'_>,
    employee: &Employee,
    indexes: &RuleIndexes,
) -> AppResult<(Vec<ExclusionReason>, AvailabilityAssessment)> {
    let e = &employee.data;
    let availability = indexes.availability.assess(&employee.id, slot.interval)?;
    let mut exclusions = Vec::new();
    if availability.approved_pto {
        exclusions.push(ExclusionReason::ApprovedPtoConflict);
    }
    if availability.hard_block {
        exclusions.push(ExclusionReason::AvailabilityHardConflict);
    }
    // Without weekdays, an ordinary weekday shift needs entered availability
    // covering the whole shift, the same proof explicit availability asks for.
    let requires_positive =
        e.requires_explicit_availability || (!e.can_work_weekdays && is_ordinary_weekday(&slot));
    if requires_positive && !availability.facts.has_full_available_coverage {
        exclusions.push(if availability.facts.positive_availability_incomplete {
            ExclusionReason::CandidateEligibilityDataIncomplete
        } else if e.requires_explicit_availability {
            ExclusionReason::ExplicitAvailabilityMissing
        } else {
            ExclusionReason::WeekdayAvailabilityMissing
        });
    }
    if indexes
        .restrictions
        .blocks(&employee.id, slot.category, slot.interval)?
    {
        exclusions.push(ExclusionReason::EmployeeRestriction);
    }
    if indexes
        .template_blocks
        .get(&employee.id)
        .is_some_and(|blocks| blocks.contains_key(slot.shift_id))
    {
        exclusions.push(ExclusionReason::ShiftTemplateRestriction);
    }
    if indexes
        .position_blocks
        .get(&employee.id)
        .is_some_and(|blocks| blocks.contains_key(slot.position_id))
    {
        exclusions.push(ExclusionReason::PositionRestriction);
    }
    if slot.category == TimeOfDay::Day && !e.can_work_day_shift {
        exclusions.push(ExclusionReason::DayCapabilityMissing);
    }
    if slot.category == TimeOfDay::Evening && !e.can_work_evening_shift {
        exclusions.push(ExclusionReason::EveningCapabilityMissing);
    }
    if slot.night && !e.can_work_night_shift {
        exclusions.push(ExclusionReason::NightCapabilityMissing);
    }
    if slot.ortho && !e.can_work_ortho_or {
        exclusions.push(ExclusionReason::OrthoOrCapabilityMissing);
    }
    if is_weekend(slot.date) {
        if !e.can_work_weekends {
            exclusions.push(ExclusionReason::WeekendCapabilityMissing);
        }
        if e.weekend_rotation_pattern == WeekendPattern::EveryOtherWeekend {
            let anchor = LocalDate::parse(
                e.weekend_rotation_anchor_date
                    .as_deref()
                    .ok_or_else(arithmetic_error)?,
            )?;
            if weekend_is_on_rotation(slot.date, anchor)? == Some(false) {
                exclusions.push(ExclusionReason::WeekendOffRotation);
            }
        }
    }
    if slot.is_holiday && !e.can_work_holidays {
        exclusions.push(ExclusionReason::HolidayCapabilityMissing);
    }
    if slot
        .holiday_group
        .is_some_and(|group| group != e.holiday_group)
    {
        exclusions.push(ExclusionReason::HolidayGroupMismatch);
    }
    Ok((exclusions, availability))
}

/// Monday to Friday and not a holiday.
pub(crate) fn is_ordinary_weekday(slot: &SlotRules<'_>) -> bool {
    !slot.is_holiday && !is_weekend(slot.date)
}

pub(crate) fn is_weekend(date: LocalDate) -> bool {
    matches!(date.weekday(), Weekday::Saturday | Weekday::Sunday)
}

pub(crate) struct RestViolation {
    pub gap: i64,
    pub deficit: i64,
    pub also_minimum_rest: bool,
}

pub(crate) fn rest_violation(
    prior: LocalInterval,
    next: LocalInterval,
    recovery: bool,
    policy: &Policy,
) -> AppResult<Option<RestViolation>> {
    let gap = wall_clock_minutes(prior.end(), next.start())?;
    // Overlaps have their own rule. Recovery applies even when quick turnaround is off.
    if gap < 0 || gap >= policy.rest || !(recovery || policy.quick) {
        return Ok(None);
    }
    Ok(Some(RestViolation {
        gap,
        deficit: policy.rest - gap,
        also_minimum_rest: recovery && policy.quick,
    }))
}
