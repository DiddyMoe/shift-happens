//! Evaluate each assignment once, emitting hard findings before warnings.
use super::{
    C, Checked, Output, Severity, Target, ValidationSnapshot, assignments::Assignments, limited,
    limited_ids, open_shift_context, revisions,
};
use crate::{
    availability_rules::{AvailabilityAssessment, RuleCode},
    employees::{Employee, RulePeriod},
    error::AppResult,
    generation::ExclusionReason,
    generation_inputs::Policy,
    holidays,
    local_values::{LocalDate, LocalDateTime},
    rule_facts::MaterialFacts,
    scheduling_rules::{self, ORTHO_OR_POSITION_SEED, RuleIndexes, SlotRules},
    validation_snapshot::SourceProblem,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

type Problems<'a> = BTreeMap<&'a str, Vec<&'a SourceProblem>>;
pub(super) struct Evaluated<'a> {
    evaluations: Vec<Option<(Vec<ExclusionReason>, AvailabilityAssessment)>>,
    soft_problems: Problems<'a>,
    source_failures: BTreeMap<&'a str, BTreeSet<&'a str>>,
}

impl Evaluated<'_> {
    /// An employee with an unreadable rule source is left out: what that
    /// source says is unknown, so none of their shifts are fully checked.
    fn complete<'r>(&self, rows: &'r [Checked]) -> impl Iterator<Item = &'r Checked> {
        rows.iter()
            .zip(&self.evaluations)
            .filter_map(|(row, evaluation)| {
                let id = row.employee.as_deref()?;
                (evaluation.is_some() && !self.source_failures.contains_key(id)).then_some(row)
            })
    }
    pub(super) fn shifts(&self, rows: &[Checked]) -> usize {
        self.complete(rows).count()
    }
    pub(super) fn preference_shifts(
        &self,
        snapshot: &ValidationSnapshot,
        rows: &[Checked],
    ) -> usize {
        self.complete(rows)
            .filter_map(|row| snapshot.employees.get(row.employee.as_ref()?))
            .filter(|employee| employee.data.preferred_time_of_day.is_some())
            .count()
    }
}

fn source_material(f: &mut MaterialFacts, problems: &[&SourceProblem]) -> AppResult<()> {
    for p in problems {
        f.text(&p.id);
        f.text(p.kind);
        f.text(&p.material.to_string());
    }
    Ok(())
}

pub(super) fn evaluate<'a>(
    out: &mut Output,
    snapshot: &'a ValidationSnapshot,
    rows: &[Checked],
    assignments: &Assignments,
    policy: Option<&Policy>,
    indexes: Option<&RuleIndexes>,
    index_failed: bool,
) -> AppResult<Option<Evaluated<'a>>> {
    if policy.is_none()
        && !out.plain(
            C::HardRuleDataIncomplete,
            Target::default(),
            json!({"missing_or_invalid_settings":snapshot.settings_bad}),
        )?
    {
        return Ok(None);
    }
    if assignments.unknown_membership
        && !out.plain(
            C::HardRuleDataIncomplete,
            Target::default(),
            json!({
                "missing_fact": "assignment_employee_membership",
                "dependent_workload_claims_suppressed": true
            }),
        )?
    {
        return Ok(None);
    }
    if index_failed
        && !out.plain(
            C::HardRuleDataIncomplete,
            Target::default(),
            json!({
                "missing_fact": "current_rule_interval_index",
                "dependent_eligibility_claims_suppressed": true
            }),
        )?
    {
        return Ok(None);
    }
    let mut hard_problems = Problems::new();
    let mut soft_problems = Problems::new();
    let mut source_failures = BTreeMap::<&str, BTreeSet<&str>>::new();
    for problem in &snapshot.source_problems {
        let problems = if problem.hard {
            &mut hard_problems
        } else {
            &mut soft_problems
        };
        problems.entry(&problem.employee).or_default().push(problem);
        source_failures
            .entry(&problem.employee)
            .or_default()
            .insert(problem.kind);
    }
    let mut hard_reasons = snapshot.employee_bad.clone();
    for id in &assignments.tainted {
        hard_reasons
            .entry(id.clone())
            .or_default()
            .push("assignment_membership_interval_or_paid_minutes".to_owned());
    }
    for (&id, problems) in &hard_problems {
        for p in problems {
            hard_reasons
                .entry(id.to_owned())
                .or_default()
                .push(format!("unsupported_or_corrupt_{}", p.kind));
        }
    }
    if let Some(policy) = policy {
        for (id, e) in &snapshot.employees {
            if e.data.maximum_period == RulePeriod::TwoWeek
                && e.data.maximum_paid_minutes.is_some()
                && policy.anchor.is_none()
            {
                hard_reasons
                    .entry(id.clone())
                    .or_default()
                    .push("two_week_maximum_anchor".to_owned());
            }
        }
    }
    for (id, reasons) in &mut hard_reasons {
        reasons.sort();
        reasons.dedup();
        let problems = hard_problems
            .get(id.as_str())
            .map_or(&[][..], Vec::as_slice);
        if !out.emit(
            C::HardRuleDataIncomplete,
            Target::employee(id),
            json!({
                "missing_or_invalid_facts": reasons,
                "source_ids": limited_ids(problems.iter().map(|p| p.id.as_str())),
                "policy_revisions": revisions(snapshot, &["two_week_period_anchor_date"])
            }),
            |f| source_material(f, problems),
        )? {
            return Ok(None);
        }
    }
    // Both passes use the same sorted rows. Keep skipped rows empty so a
    // soft finding always uses the evaluation from its own assignment.
    let mut evaluations = vec![None; rows.len()];
    if let (Some(policy), Some(indexes)) = (policy, indexes) {
        for (i, row) in rows.iter().enumerate() {
            let Some(employee) = row
                .employee
                .as_ref()
                .and_then(|id| snapshot.employees.get(id))
            else {
                continue;
            };
            if !row.membership || !row.trustworthy_interval {
                continue;
            }
            let Some(rules) = slot_rules(row, policy) else {
                continue;
            };
            match scheduling_rules::evaluate_slot(rules, employee, indexes) {
                Ok(result) => {
                    for reason in &result.0 {
                        let code = rule_code(*reason);
                        if !source_authoritative(code, &employee.id, &source_failures) {
                            continue;
                        }
                        if code.severity() != Severity::Error {
                            continue;
                        }
                        if !emit_rule(out, code, row, employee, policy, indexes, snapshot)? {
                            return Ok(None);
                        }
                    }
                    evaluations[i] = Some(result);
                }
                Err(_) => {
                    if !out.plain(
                        C::HardRuleDataIncomplete,
                        Target::row(row),
                        json!({"missing_fact":"assignment_rule_evaluation"}),
                    )? {
                        return Ok(None);
                    }
                }
            }
        }
    }
    Ok(Some(Evaluated {
        evaluations,
        soft_problems,
        source_failures,
    }))
}

pub(super) fn warnings(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    policy: Option<&Policy>,
    indexes: Option<&RuleIndexes>,
    evaluated: Evaluated<'_>,
) -> AppResult<bool> {
    let Evaluated {
        evaluations,
        soft_problems,
        source_failures,
    } = evaluated;
    for (id, problems) in &soft_problems {
        if !out.emit(
            C::IncompleteData,
            Target::employee(id),
            json!({
                "missing_fact": "soft_rule_source",
                "source_ids": limited_ids(problems.iter().map(|p| p.id.as_str()))
            }),
            |f| source_material(f, problems),
        )? {
            return Ok(false);
        }
    }
    for (i, row) in rows.iter().enumerate() {
        if !row.legacy.is_empty()
            && !out.emit(
                C::IncompleteData,
                Target::row(row),
                json!({"missing_fact":"legacy_snapshots","fallbacks":limited(&row.legacy)}),
                |f| {
                    for (field, id) in &row.legacy {
                        f.text(field);
                        f.text(id);
                        f.text(&row.raw.0[field].to_string());
                    }
                    Ok(())
                },
            )?
        {
            return Ok(false);
        }
        let valid_open = row.raw.b("open_shift") == Some(true)
            && row.membership
            && row.bad.is_empty()
            && row.missing.is_empty()
            && row.trustworthy_interval
            && row.structural
            && row.lunch_ok
            && row.paid_ok;
        if valid_open
            && !out.plain(
                C::OpenShift,
                Target::row(row),
                open_shift_context(
                    row.date.map(LocalDate::format),
                    row.raw.s("actual_start_datetime"),
                    row.raw.s("actual_end_datetime"),
                    row.raw.s("coverage_item_id"),
                    row.raw.n("coverage_slot_index_snapshot"),
                ),
            )?
        {
            return Ok(false);
        }
        if let (Some(policy), Some(indexes), Some((reasons, assessment)), Some(employee)) = (
            policy,
            indexes,
            evaluations[i].as_ref(),
            row.employee
                .as_ref()
                .and_then(|id| snapshot.employees.get(id)),
        ) {
            for reason in reasons {
                let code = rule_code(*reason);
                if !source_authoritative(code, &employee.id, &source_failures) {
                    continue;
                }
                if code.severity() != Severity::Warning {
                    continue;
                }
                if !emit_rule(out, code, row, employee, policy, indexes, snapshot)? {
                    return Ok(false);
                }
            }
            if assessment.requested_pto
                && source_authoritative(C::RequestedPtoOverlap, &employee.id, &source_failures)
                && !emit_rule(
                    out,
                    C::RequestedPtoOverlap,
                    row,
                    employee,
                    policy,
                    indexes,
                    snapshot,
                )?
            {
                return Ok(false);
            }
            if assessment.facts.has_relevant_preferred_entries
                && !assessment.facts.has_preferred_overlap
                && source_authoritative(
                    C::PreferredAvailabilityNotMet,
                    &employee.id,
                    &source_failures,
                )
                && !emit_rule(
                    out,
                    C::PreferredAvailabilityNotMet,
                    row,
                    employee,
                    policy,
                    indexes,
                    snapshot,
                )?
            {
                return Ok(false);
            }
            if employee
                .data
                .preferred_time_of_day
                .is_some_and(|p| Some(p) != row.category)
                && !out.plain(
                    C::PreferredTimeMismatch,
                    Target::row(row),
                    json!({
                        "preferred_category": employee.data.preferred_time_of_day,
                        "assignment_category": row.category,
                        "actual_start": row.start.map(LocalDateTime::format),
                        "actual_end": row.interval.map(|i| i.end().format())
                    }),
                )?
            {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn rule_code(reason: ExclusionReason) -> C {
    match reason {
        ExclusionReason::ApprovedPtoConflict => C::ApprovedPtoConflict,
        ExclusionReason::AvailabilityHardConflict => C::AvailabilityHardConflict,
        ExclusionReason::ExplicitAvailabilityMissing => C::ExplicitAvailabilityMissing,
        ExclusionReason::EmployeeRestriction => C::EmployeeRestrictionConflict,
        ExclusionReason::ShiftTemplateRestriction => C::ShiftTemplateRestrictionConflict,
        ExclusionReason::PositionRestriction => C::PositionRestrictionConflict,
        ExclusionReason::DayCapabilityMissing => C::DayShiftIneligible,
        ExclusionReason::EveningCapabilityMissing => C::EveningShiftIneligible,
        ExclusionReason::NightCapabilityMissing => C::NightShiftIneligible,
        ExclusionReason::OrthoOrCapabilityMissing => C::OrthoOrIneligible,
        ExclusionReason::WeekendCapabilityMissing => C::WeekendIneligible,
        ExclusionReason::HolidayCapabilityMissing => C::HolidayIneligible,
        ExclusionReason::WeekendOffRotation => C::WeekendRotationMismatch,
        ExclusionReason::HolidayGroupMismatch => C::HolidayGroupMismatch,
        ExclusionReason::WeekdayAvailabilityMissing => C::WeekdayAvailabilityMissing,
        _ => C::HardRuleDataIncomplete,
    }
}
fn holiday_group(row: &Checked, policy: &Policy) -> Option<crate::employees::HolidayGroup> {
    holidays::rotation_for_year(row.date?.year(), policy.holiday_year)
        .ok()?
        .required_group(row.holiday_set?)
}
fn slot_rules<'a>(row: &'a Checked, policy: &Policy) -> Option<SlotRules<'a>> {
    // Missing holiday/position facts cannot establish rotation or capability.
    // Unrelated display/slot corruption still permits independent eligibility.
    if row.holiday && row.holiday_set.is_none()
        || row
            .bad
            .iter()
            .any(|field| field == "position_seed_key_snapshot")
    {
        return None;
    }
    Some(SlotRules {
        date: row.date?,
        interval: row.interval?,
        category: row.category?,
        night: row.night?,
        ortho: row.raw.s("position_seed_key_snapshot") == Some(ORTHO_OR_POSITION_SEED),
        is_holiday: row.holiday,
        holiday_group: holiday_group(row, policy),
        shift_id: row.raw.s("shift_template_id")?,
        position_id: row.raw.s("shift_position_id")?,
    })
}

fn emit_rule(
    out: &mut Output,
    code: C,
    row: &Checked,
    employee: &Employee,
    policy: &Policy,
    indexes: &RuleIndexes,
    snapshot: &ValidationSnapshot,
) -> AppResult<bool> {
    let Some(interval) = row.interval else {
        return Ok(true);
    };
    let mut context =
        json!({"actual_start":interval.start().format(),"actual_end":interval.end().format()});
    let availability_code = match code {
        C::ApprovedPtoConflict => Some(RuleCode::ApprovedPtoConflict),
        C::AvailabilityHardConflict => Some(RuleCode::AvailabilityHardConflict),
        C::ExplicitAvailabilityMissing => Some(RuleCode::ExplicitAvailabilityMissing),
        C::RequestedPtoOverlap => Some(RuleCode::RequestedPtoOverlap),
        C::PreferredAvailabilityNotMet => Some(RuleCode::PreferredAvailabilityNotMet),
        _ => None,
    };
    let mut material = MaterialFacts::new("validation_source_facts", code.as_str());
    if let Some(rule) = availability_code {
        context["intervals"] =
            indexes
                .availability
                .display_material(&employee.id, interval, rule)?;
        if code.severity() == Severity::Warning {
            let (ids, omitted) = indexes.availability.material_sources(
                &employee.id,
                interval,
                rule,
                &mut material,
            )?;
            context["source_ids"] = json!(ids);
            context["omitted_source_id_count"] = json!(omitted);
        } else {
            indexes.availability.append_hard_material(
                &employee.id,
                interval,
                code == C::ExplicitAvailabilityMissing,
                &mut material,
            )?;
        }
        if code == C::ExplicitAvailabilityMissing {
            context["requires_explicit_availability"] = json!(true);
            context["coverage"] =
                indexes
                    .availability
                    .positive_material(&employee.id, interval, &mut material)?;
        }
    }
    match code {
        C::EmployeeRestrictionConflict => {
            if let Some(category) = row.category {
                let ids = indexes
                    .restrictions
                    .evaluate(&employee.id, category, interval)?;
                context["source_ids"] = limited_ids(ids.iter().copied());
                indexes.restrictions.append_hard_material(
                    &employee.id,
                    category,
                    interval,
                    &mut material,
                )?;
            }
        }
        C::ShiftTemplateRestrictionConflict | C::PositionRestrictionConflict => {
            let (map, key) = if code == C::ShiftTemplateRestrictionConflict {
                (&indexes.template_blocks, row.raw.s("shift_template_id"))
            } else {
                (&indexes.position_blocks, row.raw.s("shift_position_id"))
            };
            if let Some(key) = key
                && let Some(ids) = map.get(&employee.id).and_then(|m| m.get(key))
            {
                context["source_ids"] = limited_ids(ids.iter().map(String::as_str));
                material.text(key);
                for id in ids {
                    material.text(id);
                }
            }
        }
        C::WeekendRotationMismatch => {
            context["anchor"] = json!(employee.data.weekend_rotation_anchor_date);
            context["pattern"] = json!(employee.data.weekend_rotation_pattern);
        }
        C::HolidayGroupMismatch => {
            context["holiday_set"] = json!(row.holiday_set);
            context["required_group"] = json!(holiday_group(row, policy));
            context["employee_group"] = json!(employee.data.holiday_group);
            context["rotation_start_year"] = json!(policy.holiday_year);
            context["policy_revisions"] = revisions(snapshot, &["holiday_rotation_start_year"]);
        }
        C::WeekdayAvailabilityMissing => {
            context["can_work_weekdays"] = json!(employee.data.can_work_weekdays);
            context["ordinary_weekday"] = json!(true);
            context["requires_explicit_availability"] = json!(false);
            context["coverage"] =
                indexes
                    .availability
                    .positive_material(&employee.id, interval, &mut material)?;
        }
        C::DayShiftIneligible => {
            context["category_snapshot"] = json!(row.category);
            context["can_work_day_shift"] = json!(employee.data.can_work_day_shift);
        }
        C::EveningShiftIneligible => {
            context["category_snapshot"] = json!(row.category);
            context["can_work_evening_shift"] = json!(employee.data.can_work_evening_shift);
        }
        C::NightShiftIneligible => {
            context["night_snapshot"] = json!(row.night);
            context["can_work_nights"] = json!(employee.data.can_work_night_shift);
        }
        C::OrthoOrIneligible => {
            context["position_seed"] = json!(row.raw.s("position_seed_key_snapshot"));
            context["can_work_ortho_or"] = json!(employee.data.can_work_ortho_or);
        }
        _ => {}
    }
    let digest = material.finish();
    out.emit(code, Target::row(row), context, |f| {
        f.text(&digest);
        Ok(())
    })
}

fn source_authoritative(
    code: C,
    employee: &str,
    failures: &BTreeMap<&str, BTreeSet<&str>>,
) -> bool {
    // A valid source interval proves a positive conflict even when another
    // source row is corrupt. In particular, malformed soft PTO/preference data
    // must never hide an independently observed approved-PTO or hard-block
    // error. Only absence/full-coverage claims require the complete source set:
    // an omitted interval could supply availability or a preferred overlap.
    let source = match code {
        C::ExplicitAvailabilityMissing
        | C::WeekdayAvailabilityMissing
        | C::PreferredAvailabilityNotMet => "availability_entries",
        _ => return true,
    };
    !failures
        .get(employee)
        .is_some_and(|kinds| kinds.contains(source))
}
