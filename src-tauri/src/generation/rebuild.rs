//! Plans a draft again around its locked shifts, and changes as little as it can.
//!
//! The rules and the ranking are the generator's. Two things differ: the person
//! already on a shift keeps it unless someone else is clearly better, and the
//! finished roster is in view from the start, so locked shifts count on every
//! date and not only on the later ones.
//!
//! 1. A shift that is open, or whose holder the rules no longer allow, goes to
//!    the generator's first choice. A shift whose holder only has too much work
//!    comes after the others, whose moves may already cure that. When nobody can
//!    take a shift as things stand, one other unlocked shift may change hands to
//!    free someone.
//! 2. A holder the rules allow gives way only to someone who avoids requested
//!    time off, a break with a set schedule, overtime, or a shortfall in minimum
//!    hours. Preferences and even shares alone never move a shift.
//!
//! Each move leaves the roster strictly better on that list, so the passes end,
//! and a second rebuild finds nothing left to do.
use super::{
    Candidate, EvaluationMode, ExclusionReason, GenerationCode, GenerationDiagnostics,
    GenerationWarning, Preference, Warnings, Workload, evaluate, open_group_facts, open_warning,
    selected_warnings, slot_rules, warning,
};
use crate::{
    editor_analysis::{self, Roster},
    editor_history::{self, HistoryState},
    employees::Employee,
    error::{AppError, AppResult, CommandResult, ErrorCode},
    generation_inputs::{
        PartialMinimumPeriod, RuleInputs, add, arithmetic_error, generation_error,
        partial_minimum_periods,
    },
    local_values::{GENERATION_CANDIDATE_LIMIT, LocalDate, input_limit_error},
    metadata::MetadataClock,
    schedule_assignments::{self, Assignment, ReviewAssignment},
    schedule_editor::read_draft,
    schedule_write::SCHEDULE_WRITES,
    schedules::{self, Schedule},
    text::stable_text_order_key,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::{Sqlite, SqlitePool, Transaction};
use std::{
    collections::{BTreeMap, BTreeSet},
    time::Instant,
};

/// The passes end on their own after two or three. This only bounds them.
const PASS_LIMIT: usize = 20;
/// Rest, runs of days and pay periods all reach less far than this.
const NEARBY_DAYS: i64 = 14;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct RebuildRequest {
    pub schedule_id: String,
    pub expected_schedule_revision: i64,
}
/// Why a shift left the person who had it, or gained one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RebuildReason {
    /// The shift was open.
    OpenFilled,
    /// Its holder is inactive or archived.
    NotActive,
    /// The rules no longer allow its holder. `exclusions` says which ones.
    RulesBroken,
    /// It frees its holder, or the new person, for a shift nobody else could take.
    MadeRoom,
    /// Its holder asked for the time off.
    RequestedTimeOff,
    /// It matches a set schedule better.
    SetShift,
    /// It avoids or shortens overtime.
    Overtime,
    /// It goes to someone short of their minimum, from someone who is not.
    MinimumHours,
}
#[derive(Serialize)]
pub struct RebuildChange {
    pub assignment_id: String,
    pub schedule_date: String,
    pub before_employee_id: Option<String>,
    pub before_employee_name: Option<String>,
    pub after_employee_id: String,
    pub after_employee_name: String,
    pub reason: RebuildReason,
    pub exclusions: Vec<ExclusionReason>,
    /// The note stays with the shift, so the new person inherits it.
    pub has_note: bool,
}
/// A filled shift the generator would not have given to the person who holds it
/// after the rebuild: it is locked, or nobody else can take it.
#[derive(Serialize)]
pub struct RebuildProblem {
    pub assignment_id: String,
    pub schedule_date: String,
    pub employee_id: Option<String>,
    pub employee_name: Option<String>,
    pub locked: bool,
    pub inactive: bool,
    pub exclusions: Vec<ExclusionReason>,
}
/// A shift put back by a step through a rebuild that breaks a rule by now.
#[derive(Serialize)]
pub struct RestoredProblem {
    pub assignment_id: String,
    pub inactive: bool,
    pub exclusions: Vec<ExclusionReason>,
}
#[derive(Serialize)]
pub struct RebuildResult {
    pub schedule: Schedule,
    /// The new plan would have been worse, so the draft was left as it is.
    pub kept_previous: bool,
    pub changed_count: usize,
    pub open_after: usize,
    pub changes: Vec<RebuildChange>,
    pub problems: Vec<RebuildProblem>,
    pub history: HistoryState,
    pub warnings: Vec<GenerationWarning>,
    pub warning_counts: BTreeMap<GenerationCode, i64>,
    pub total_warning_count: i64,
    pub details_truncated: bool,
    pub partial_minimum_periods: Vec<PartialMinimumPeriod>,
    pub diagnostics: GenerationDiagnostics,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Holder {
    Open,
    /// Inactive or archived, so not among the people being planned.
    Gone,
    Active(usize),
}
/// What the rules say about the person now on a shift.
enum Standing {
    Open,
    Gone,
    Excluded(Vec<ExclusionReason>),
    Allowed(Goals),
}
/// The generator's main goals, in its order. Lower is better. Overtime is only
/// what this shift adds, so the sum over the roster can be compared.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
struct Goals {
    requested_pto: bool,
    set_shift: Preference,
    overtime: i64,
    minimum_met: bool,
}
impl Goals {
    /// The first goal on which another person improves on this one.
    fn reason(&self, other: &Self) -> RebuildReason {
        if self.requested_pto != other.requested_pto {
            RebuildReason::RequestedTimeOff
        } else if self.set_shift != other.set_shift {
            RebuildReason::SetShift
        } else if self.overtime != other.overtime {
            RebuildReason::Overtime
        } else {
            RebuildReason::MinimumHours
        }
    }
}
/// How far one look at the shifts that need a new person goes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Sweep {
    /// Passes over a shift whose holder only has too much work around it. The
    /// other shifts that have to move may be the ones in its way.
    Certain,
    Direct,
    /// Also moves one other shift to free someone.
    MakeRoom,
}
type Move = (RebuildReason, Vec<ExclusionReason>);
/// Who takes a slot, the shift they let go, and who takes that one.
type Room = (usize, usize, usize);
/// Requested time off, set schedules and overtime first, then a fixed order.
type RoomKey = (i64, Preference, i64, usize, usize, usize);
struct PlannedChange {
    slot: usize,
    employee: usize,
    reason: RebuildReason,
    exclusions: Vec<ExclusionReason>,
}
struct PlannedProblem {
    slot: usize,
    inactive: bool,
    exclusions: Vec<ExclusionReason>,
}
struct Plan {
    /// The active people, whom `PlannedChange::employee` indexes.
    employees: Vec<Employee>,
    /// Assignment ID and date of each shift, in schedule order.
    rows: Vec<(String, String)>,
    changes: Vec<PlannedChange>,
    problems: Vec<PlannedProblem>,
    kept_previous: bool,
    open_after: usize,
    warnings: Warnings,
    partial_minimum_periods: Vec<PartialMinimumPeriod>,
    diagnostics: GenerationDiagnostics,
}

/// The roster while it is being rebuilt.
struct Draft<'a> {
    inputs: &'a RuleInputs,
    range: (LocalDate, LocalDate),
    locked: &'a [bool],
    /// Slots in the order the generator fills them.
    order: Vec<usize>,
    /// Each person's place when two candidates rank the same.
    tie: Vec<usize>,
    holders: Vec<Holder>,
    /// Why each slot first changed hands.
    moves: Vec<Option<Move>>,
    held: Vec<BTreeSet<usize>>,
    workloads: Vec<Workload>,
    evaluations: i64,
}
impl<'a> Draft<'a> {
    fn new(
        inputs: &'a RuleInputs,
        range: (LocalDate, LocalDate),
        locked: &'a [bool],
        holders: Vec<Holder>,
    ) -> AppResult<Self> {
        let mut held = vec![BTreeSet::new(); inputs.employees.len()];
        for (index, holder) in holders.iter().enumerate() {
            if let Holder::Active(employee) = holder {
                held[*employee].insert(index);
            }
        }
        let workloads = held
            .iter()
            .map(|slots| workload(inputs, slots.iter().copied()))
            .collect::<AppResult<_>>()?;
        Ok(Self {
            inputs,
            range,
            locked,
            order: fill_order(inputs)?,
            tie: tie_order(&inputs.employees),
            moves: holders.iter().map(|_| None).collect(),
            holders,
            held,
            workloads,
            evaluations: 0,
        })
    }
    /// Sets a shift aside while its holder is checked for it or for another.
    fn lift(&mut self, employee: usize, slot: usize) -> AppResult<()> {
        self.workloads[employee].unselect(&self.inputs.slots[slot], slot)
    }
    fn put_back(&mut self, employee: usize, slot: usize) -> AppResult<()> {
        self.workloads[employee].select(&self.inputs.slots[slot], slot)
    }
    fn check(
        &mut self,
        index: usize,
        employee: usize,
        workload: &Workload,
    ) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
        self.evaluations = add(self.evaluations, 1)?;
        evaluate(
            self.inputs,
            workload,
            index,
            employee,
            self.range.0,
            self.range.1,
            EvaluationMode::Generate,
        )
    }
    /// As `check`, against everything the person holds now. They must not hold
    /// the slot itself.
    fn check_current(
        &mut self,
        index: usize,
        employee: usize,
    ) -> AppResult<Result<Candidate, Vec<ExclusionReason>>> {
        self.evaluations = add(self.evaluations, 1)?;
        evaluate(
            self.inputs,
            &self.workloads[employee],
            index,
            employee,
            self.range.0,
            self.range.1,
            EvaluationMode::Generate,
        )
    }
    fn goals(&self, index: usize, candidate: &Candidate) -> AppResult<Goals> {
        let rank = &candidate.rank;
        let week = self.workloads[candidate.employee].total(
            &self.inputs.slots[index],
            crate::employees::RulePeriod::Week,
        )?;
        let already = week
            .paid
            .checked_sub(self.inputs.policy.overtime)
            .ok_or_else(arithmetic_error)?
            .max(0);
        Ok(Goals {
            requested_pto: rank.requested_pto,
            set_shift: rank.set_shift,
            overtime: rank
                .overtime
                .checked_sub(already)
                .ok_or_else(arithmetic_error)?,
            minimum_met: !rank.below_minimum(),
        })
    }
    fn standing(&mut self, index: usize) -> AppResult<Standing> {
        let employee = match self.holders[index] {
            Holder::Open => return Ok(Standing::Open),
            Holder::Gone => return Ok(Standing::Gone),
            Holder::Active(employee) => employee,
        };
        self.lift(employee, index)?;
        let standing = match self.check_current(index, employee)? {
            Ok(candidate) => Standing::Allowed(self.goals(index, &candidate)?),
            Err(exclusions) => Standing::Excluded(exclusions),
        };
        self.put_back(employee, index)?;
        Ok(standing)
    }
    /// The generator's first choice among everyone but the present holder, or
    /// among those who do better than the holder's goals.
    fn best(&mut self, index: usize, than: Option<&Goals>) -> AppResult<Option<(usize, Goals)>> {
        let mut best: Option<(Candidate, Goals)> = None;
        for employee in 0..self.inputs.employees.len() {
            if self.holders[index] == Holder::Active(employee) {
                continue;
            }
            let Ok(candidate) = self.check_current(index, employee)? else {
                continue;
            };
            let goals = self.goals(index, &candidate)?;
            if than.is_some_and(|holder| goals >= *holder) {
                continue;
            }
            if best.as_ref().is_none_or(|(other, _)| {
                (&candidate.rank, self.tie[employee]) < (&other.rank, self.tie[other.employee])
            }) {
                best = Some((candidate, goals));
            }
        }
        Ok(best.map(|(candidate, goals)| (candidate.employee, goals)))
    }
    fn give(
        &mut self,
        index: usize,
        employee: usize,
        reason: RebuildReason,
        exclusions: Vec<ExclusionReason>,
    ) -> AppResult<()> {
        if let Holder::Active(previous) = self.holders[index] {
            self.held[previous].remove(&index);
            self.lift(previous, index)?;
        }
        self.held[employee].insert(index);
        self.put_back(employee, index)?;
        self.holders[index] = Holder::Active(employee);
        self.moves[index].get_or_insert((reason, exclusions));
        Ok(())
    }
    /// Fill the slot if it is open or its holder may not work it. Making room
    /// tries every trade, so it stops at the limit all generation shares, and
    /// comes only after a look for someone who can take the slot as it is: an
    /// earlier trade in the same sweep may have freed them.
    fn repair(&mut self, index: usize, sweep: Sweep) -> AppResult<bool> {
        let make_room = sweep == Sweep::MakeRoom;
        if make_room && self.evaluations >= GENERATION_CANDIDATE_LIMIT as i64 {
            return Ok(false);
        }
        let (reason, exclusions) = match self.standing(index)? {
            Standing::Allowed(_) => return Ok(false),
            Standing::Open => (RebuildReason::OpenFilled, Vec::new()),
            Standing::Gone => (RebuildReason::NotActive, Vec::new()),
            Standing::Excluded(exclusions)
                if sweep == Sweep::Certain
                    && exclusions.iter().all(|reason| depends_on_workload(*reason)) =>
            {
                return Ok(false);
            }
            Standing::Excluded(exclusions) => (RebuildReason::RulesBroken, exclusions),
        };
        if let Some((employee, _)) = self.best(index, None)? {
            self.give(index, employee, reason, exclusions)?;
            return Ok(true);
        }
        if !make_room {
            return Ok(false);
        }
        let Some((employee, freed, substitute)) = self.room(index)? else {
            return Ok(false);
        };
        self.give(freed, substitute, RebuildReason::MadeRoom, Vec::new())?;
        // The holder may stay, once their other shift is out of the way.
        if self.holders[index] != Holder::Active(employee) {
            self.give(index, employee, reason, exclusions)?;
        }
        Ok(true)
    }
    /// Someone who could take the slot if one of their unlocked shifts went to
    /// another person: who, which shift, and to whom.
    fn room(&mut self, index: usize) -> AppResult<Option<Room>> {
        let holder = match self.holders[index] {
            Holder::Active(employee) => Some(employee),
            Holder::Open | Holder::Gone => None,
        };
        // Nobody holds the slot while its next holder is looked for.
        if let Some(employee) = holder {
            self.lift(employee, index)?;
        }
        let mut best = None;
        for employee in 0..self.inputs.employees.len() {
            // A shift traded away cannot cure a missing skill or time off.
            if let Err(reasons) = self.check_current(index, employee)?
                && !reasons.iter().all(|reason| depends_on_workload(*reason))
            {
                continue;
            }
            for freed in self.nearby(index, employee) {
                self.lift(employee, freed)?;
                self.trade(index, employee, freed, &mut best)?;
                self.put_back(employee, freed)?;
            }
        }
        if let Some(employee) = holder {
            self.put_back(employee, index)?;
        }
        Ok(best.map(|(_, room)| room))
    }
    /// The unlocked shifts of a person close enough to the slot to matter.
    fn nearby(&self, index: usize, employee: usize) -> Vec<usize> {
        let date = self.inputs.slots[index].date;
        let near = |&slot: &usize| {
            slot != index
                && !self.locked[slot]
                && self.inputs.slots[slot].date.days_since(date).abs() <= NEARBY_DAYS
        };
        self.held[employee].iter().copied().filter(near).collect()
    }
    /// Keeps the best way for `employee`, who has just let go of `freed`, to
    /// take the slot while someone else takes `freed`.
    fn trade(
        &mut self,
        index: usize,
        employee: usize,
        freed: usize,
        best: &mut Option<(RoomKey, Room)>,
    ) -> AppResult<()> {
        let Ok(candidate) = self.check_current(index, employee)? else {
            return Ok(());
        };
        let first = self.goals(index, &candidate)?;
        for substitute in 0..self.inputs.employees.len() {
            if substitute == employee {
                continue;
            }
            let Ok(candidate) = self.check_current(freed, substitute)? else {
                continue;
            };
            let second = self.goals(freed, &candidate)?;
            let key = (
                i64::from(first.requested_pto) + i64::from(second.requested_pto),
                first.set_shift.max(second.set_shift),
                add(first.overtime, second.overtime)?,
                self.tie[employee],
                freed,
                self.tie[substitute],
            );
            if best.as_ref().is_none_or(|(other, _)| key < *other) {
                *best = Some((key, (employee, freed, substitute)));
            }
        }
        Ok(())
    }
    /// Replace an allowed holder by someone who does better on a main goal.
    fn improve(&mut self, index: usize) -> AppResult<bool> {
        let Standing::Allowed(holder) = self.standing(index)? else {
            return Ok(false);
        };
        let Some((employee, goals)) = self.best(index, Some(&holder))? else {
            return Ok(false);
        };
        self.give(index, employee, holder.reason(&goals), Vec::new())?;
        Ok(true)
    }
    fn rebuild(&mut self) -> AppResult<()> {
        let unlocked: Vec<_> = self
            .order
            .iter()
            .copied()
            .filter(|&index| !self.locked[index])
            .collect();
        for _ in 0..PASS_LIMIT {
            let mut changed = false;
            for sweep in [Sweep::Certain, Sweep::Direct, Sweep::MakeRoom] {
                for &index in &unlocked {
                    changed |= self.repair(index, sweep)?;
                }
            }
            for &index in &unlocked {
                changed |= self.improve(index)?;
            }
            if !changed {
                break;
            }
        }
        Ok(())
    }
    fn open(&self) -> usize {
        self.holders.iter().filter(|h| **h == Holder::Open).count()
    }
    /// Filled shifts, locked or not, whose holder the rules do not allow.
    fn problems(&mut self) -> AppResult<Vec<PlannedProblem>> {
        let mut problems = Vec::new();
        for slot in 0..self.holders.len() {
            let (inactive, exclusions) = match self.standing(slot)? {
                Standing::Open | Standing::Allowed(_) => continue,
                Standing::Gone => (true, Vec::new()),
                Standing::Excluded(exclusions) => (false, exclusions),
            };
            problems.push(PlannedProblem {
                slot,
                inactive,
                exclusions,
            });
        }
        Ok(problems)
    }
    /// What the generator would report had it filled the roster this way, shift
    /// by shift. Shifts that break a rule are in `problems` instead.
    fn warnings(&mut self) -> AppResult<Warnings> {
        let mut warnings = Warnings::default();
        let mut so_far: Vec<_> = self.held.iter().map(|_| Workload::default()).collect();
        let mut open = Vec::new();
        for index in self.order.clone() {
            let holder = match self.holders[index] {
                Holder::Active(employee) => employee,
                // Nobody was looked for, or the shift is meant to stay open.
                Holder::Open if !self.locked[index] => {
                    open.push(index);
                    continue;
                }
                Holder::Open | Holder::Gone => continue,
            };
            let mut exclusions = BTreeMap::new();
            let mut chosen = None;
            for (employee, workload) in so_far.iter().enumerate() {
                match self.check(index, employee, workload)? {
                    Ok(candidate) if employee == holder => chosen = Some(candidate),
                    Ok(_) => {}
                    Err(reasons) => count(&mut exclusions, reasons)?,
                }
            }
            if let Some(candidate) = chosen {
                selected_warnings(self.inputs, index, &candidate, &exclusions, &mut warnings)?;
            }
            so_far[holder].select(&self.inputs.slots[index], index)?;
        }
        let mut shared = None;
        for index in open {
            let mut exclusions = BTreeMap::new();
            for employee in 0..self.inputs.employees.len() {
                if let Err(reasons) = self.check_current(index, employee)? {
                    count(&mut exclusions, reasons)?;
                }
            }
            if let Some(count) =
                exclusions.get(&ExclusionReason::CandidateEligibilityDataIncomplete)
            {
                let code = GenerationCode::CandidateEligibilityDataIncomplete;
                warnings.emit(index, code, || {
                    let facts = json!({"excluded_candidate_count": count});
                    warning(self.inputs, index, None, code, facts)
                })?;
            }
            // Openings of one coverage line on one date share these facts.
            let slot = &self.inputs.slots[index];
            let line = (slot.date, slot.slot.structure().coverage_item_id.clone());
            warnings.emit(
                index,
                GenerationCode::OpenShiftNoQualifyingCandidate,
                || {
                    let facts = match &shared {
                        Some((other, facts)) if line.1.is_some() && *other == line => facts,
                        _ => {
                            let facts = open_group_facts(self.inputs, &self.workloads, index)?;
                            &shared.insert((line, facts)).1
                        }
                    };
                    open_warning(self.inputs, index, &exclusions, facts.clone())
                },
            )?;
        }
        warnings.finish(self.range.0, self.range.1)
    }
}
fn count(
    exclusions: &mut BTreeMap<ExclusionReason, i64>,
    reasons: Vec<ExclusionReason>,
) -> AppResult<()> {
    for reason in reasons {
        let count = exclusions.entry(reason).or_default();
        *count = add(*count, 1)?;
    }
    Ok(())
}
fn depends_on_workload(reason: ExclusionReason) -> bool {
    matches!(
        reason,
        ExclusionReason::ConsecutiveWorkdayLimit
            | ExclusionReason::EmployeeAssignmentOverlap
            | ExclusionReason::MaximumPaidMinutesExceeded
            | ExclusionReason::MinimumRestNotMet
            | ExclusionReason::RecoveryNotMet
            | ExclusionReason::SameDayAssignment
    )
}
fn workload(inputs: &RuleInputs, slots: impl Iterator<Item = usize>) -> AppResult<Workload> {
    let mut workload = Workload::default();
    for index in slots {
        workload.select(&inputs.slots[index], index)?;
    }
    Ok(workload)
}
/// By date, and within a date the shifts fewest people qualify for first, as the
/// generator fills them.
fn fill_order(inputs: &RuleInputs) -> AppResult<Vec<usize>> {
    let mut lines = BTreeMap::new();
    let mut keys = Vec::with_capacity(inputs.slots.len());
    for (index, slot) in inputs.slots.iter().enumerate() {
        let qualified = || {
            let mut qualified = 0;
            for employee in &inputs.employees {
                let rules = slot_rules(slot);
                let (exclusions, _) =
                    crate::scheduling_rules::evaluate_slot(rules, employee, &inputs.indexes)?;
                qualified += usize::from(exclusions.is_empty());
            }
            Ok::<_, AppError>((qualified, index))
        };
        // An extra shift belongs to no coverage line and stands alone.
        let key = match &slot.slot.structure().coverage_item_id {
            None => qualified()?,
            Some(id) => match lines.entry((slot.date, id)) {
                std::collections::btree_map::Entry::Occupied(entry) => *entry.get(),
                std::collections::btree_map::Entry::Vacant(entry) => *entry.insert(qualified()?),
            },
        };
        keys.push((slot.date, key, index));
    }
    keys.sort_unstable();
    Ok(keys.into_iter().map(|(_, _, index)| index).collect())
}
fn tie_order(employees: &[Employee]) -> Vec<usize> {
    let mut order: Vec<_> = employees
        .iter()
        .enumerate()
        .map(|(i, e)| (stable_text_order_key(&e.data.display_name), &e.id, i))
        .collect();
    order.sort_unstable();
    let mut tie = vec![0; employees.len()];
    for (place, (_, _, employee)) in order.into_iter().enumerate() {
        tie[employee] = place;
    }
    tie
}

/// Who holds each row, among the people being planned.
fn holders(rows: &[ReviewAssignment], employees: &[Employee]) -> Vec<Holder> {
    let people: BTreeMap<_, _> = employees
        .iter()
        .enumerate()
        .map(|(index, employee)| (employee.id.as_str(), index))
        .collect();
    rows.iter()
        .map(|row| match &row.assigned_employee_id {
            None => Holder::Open,
            Some(id) => people
                .get(id.as_str())
                .map_or(Holder::Gone, |&index| Holder::Active(index)),
        })
        .collect()
}
fn dates(schedule: &Schedule) -> AppResult<(LocalDate, LocalDate)> {
    Ok((
        LocalDate::parse(&schedule.start_date)?,
        LocalDate::parse(&schedule.end_date)?,
    ))
}
/// Two-week rules can't be checked before the pay period start is set.
fn lacks_anchor(roster: &Roster, set_two_week: bool) -> bool {
    let two_week = |e: &Employee| editor_analysis::active(e) && e.data.uses_two_week_period();
    roster.rules.policy.anchor.is_none()
        && (set_two_week || roster.rules.employees.iter().any(two_week))
}

fn plan(roster: Roster, range: (LocalDate, LocalDate)) -> AppResult<Plan> {
    let Roster {
        rules: mut inputs,
        rows,
        source_count,
        sql_read_count,
        expanded_count,
    } = roster;
    inputs.employees.retain(editor_analysis::active);
    let evaluations = rows.len().saturating_mul(inputs.employees.len());
    if evaluations > GENERATION_CANDIDATE_LIMIT {
        return Err(input_limit_error(
            "candidate_evaluations",
            GENERATION_CANDIDATE_LIMIT,
            evaluations,
        ));
    }
    let before = holders(&rows, &inputs.employees);
    let locked: Vec<_> = rows.iter().map(|row| row.locked).collect();
    let mut draft = Draft::new(&inputs, range, &locked, before.clone())?;
    let open_before = draft.open();
    let problems_before = draft.problems()?;
    draft.rebuild()?;
    let mut problems = draft.problems()?;
    let kept_previous = draft.open() > open_before || problems.len() > problems_before.len();
    if kept_previous {
        draft = Draft::new(&inputs, range, &locked, before.clone())?;
        problems = problems_before;
    }
    let warnings = draft.warnings()?;
    let mut changes = Vec::new();
    for (slot, (holder, first)) in draft.holders.iter().zip(&draft.moves).enumerate() {
        let (Holder::Active(employee), Some((reason, exclusions))) = (holder, first) else {
            continue;
        };
        if before[slot] != *holder {
            changes.push(PlannedChange {
                slot,
                employee: *employee,
                reason: *reason,
                exclusions: exclusions.clone(),
            });
        }
    }
    let open_after = draft.open();
    let diagnostics = GenerationDiagnostics {
        source_row_count: source_count,
        preflight_sql_read_count: sql_read_count,
        expanded_interval_count: expanded_count,
        candidate_evaluation_count: draft.evaluations,
        elapsed_milliseconds: 0,
    };
    let partial_minimum_periods =
        partial_minimum_periods(range.0, range.1, &inputs.employees, &inputs.slots)?;
    let rows = rows
        .into_iter()
        .zip(&inputs.slots)
        .map(|(row, slot)| (row.id, slot.date.format()))
        .collect();
    Ok(Plan {
        employees: inputs.employees,
        rows,
        changes,
        problems,
        kept_previous,
        open_after,
        warnings,
        partial_minimum_periods,
        diagnostics,
    })
}

/// Read and plan in the caller's transaction. Also returns the shifts that
/// change, as saved, and who takes each.
async fn prepare(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: Schedule,
) -> AppResult<(RebuildResult, Vec<Assignment>, Vec<Employee>)> {
    let range = dates(&schedule)?;
    let sources = editor_analysis::load_roster(tx, &schedule).await?;
    let set_two_week = crate::set_schedules::uses_two_week(tx).await?;
    let read = schedule.clone();
    let plan = tauri::async_runtime::spawn_blocking(move || {
        let roster = sources.build_roster(&read)?;
        if lacks_anchor(&roster, set_two_week) {
            return Err(AppError::new(
                ErrorCode::TwoWeekAnchorRequired,
                "Some active employees have two-week rules or set schedules. Set the two-week pay period start in Rules, then try again.",
            ));
        }
        plan(roster, range)
    })
    .await
    .map_err(|_| arithmetic_error())??;
    let id = |slot: usize| plan.rows[slot].0.as_str();
    let changed: Vec<_> = plan.changes.iter().map(|c| id(c.slot)).collect();
    let broken: Vec<_> = plan.problems.iter().map(|p| id(p.slot)).collect();
    // Two reads, because each takes a shift once and a changed shift can still
    // break a rule.
    let rows = schedule_assignments::read_assignments(tx, &schedule, &changed).await?;
    let problem_rows = schedule_assignments::read_assignments(tx, &schedule, &broken).await?;
    let mut employees = Vec::with_capacity(rows.len());
    let mut changes = Vec::with_capacity(rows.len());
    let mut moved_to = BTreeMap::new();
    for (change, row) in plan.changes.into_iter().zip(&rows) {
        let employee = &plan.employees[change.employee];
        moved_to.insert(change.slot, employee);
        changes.push(RebuildChange {
            assignment_id: row.id.clone(),
            schedule_date: plan.rows[change.slot].1.clone(),
            before_employee_id: row.editable.assigned_employee_id.clone(),
            before_employee_name: row.editable.employee_display_name_snapshot.clone(),
            after_employee_id: employee.id.clone(),
            after_employee_name: employee.data.display_name.clone(),
            reason: change.reason,
            exclusions: change.exclusions,
            has_note: row.editable.notes.is_some(),
        });
        employees.push(employee.clone());
    }
    let problems: Vec<_> = plan
        .problems
        .into_iter()
        .zip(problem_rows)
        .map(|(problem, row)| {
            // The rows are from before the rebuild, the problems from after it.
            let (employee_id, employee_name) = match moved_to.get(&problem.slot) {
                Some(e) => (Some(e.id.clone()), Some(e.data.display_name.clone())),
                None => (
                    row.editable.assigned_employee_id,
                    row.editable.employee_display_name_snapshot,
                ),
            };
            RebuildProblem {
                assignment_id: row.id,
                schedule_date: plan.rows[problem.slot].1.clone(),
                employee_id,
                employee_name,
                locked: row.editable.locked,
                inactive: problem.inactive,
                exclusions: problem.exclusions,
            }
        })
        .collect();
    let result = RebuildResult {
        history: editor_history::state(&schedule.id),
        schedule,
        kept_previous: plan.kept_previous,
        changed_count: changes.len(),
        open_after: plan.open_after,
        changes,
        problems,
        warnings: plan
            .warnings
            .details
            .into_iter()
            .map(|(_, warning)| warning)
            .collect(),
        warning_counts: plan.warnings.counts,
        total_warning_count: plan.warnings.total,
        details_truncated: plan.warnings.truncated,
        partial_minimum_periods: plan.partial_minimum_periods,
        diagnostics: plan.diagnostics,
    };
    Ok((result, rows, employees))
}

/// Which of these shifts, just put back by undo or redo, break a rule as things
/// stand now. Empty when the rules can't be checked, as the step must still work.
pub(crate) async fn restored_problems(
    tx: &mut Transaction<'_, Sqlite>,
    schedule: &Schedule,
    restored: &[Assignment],
) -> AppResult<Vec<RestoredProblem>> {
    let range = dates(schedule)?;
    let sources = editor_analysis::load_roster(tx, schedule).await?;
    let set_two_week = crate::set_schedules::uses_two_week(tx).await?;
    let read = schedule.clone();
    let restored: BTreeSet<_> = restored.iter().map(|row| row.id.clone()).collect();
    tauri::async_runtime::spawn_blocking(move || {
        let roster = sources.build_roster(&read)?;
        if lacks_anchor(&roster, set_two_week) {
            return Ok(Vec::new());
        }
        let Roster {
            rules: mut inputs,
            rows,
            ..
        } = roster;
        inputs.employees.retain(editor_analysis::active);
        let locked: Vec<_> = rows.iter().map(|row| row.locked).collect();
        let before = holders(&rows, &inputs.employees);
        let problems = Draft::new(&inputs, range, &locked, before)?.problems()?;
        Ok(problems
            .into_iter()
            .filter(|problem| restored.contains(&rows[problem.slot].id))
            .map(|problem| RestoredProblem {
                assignment_id: rows[problem.slot].id.clone(),
                inactive: problem.inactive,
                exclusions: problem.exclusions,
            })
            .collect())
    })
    .await
    .map_err(|_| arithmetic_error())?
}

/// Rebuild and save as one change, which one undo takes back.
pub async fn rebuild_schedule(
    pool: &SqlitePool,
    clock: &dyn MetadataClock,
    request: RebuildRequest,
) -> CommandResult<RebuildResult> {
    async fn rebuild(
        pool: &SqlitePool,
        clock: &dyn MetadataClock,
        request: RebuildRequest,
    ) -> AppResult<CommandResult<RebuildResult>> {
        let started = Instant::now();
        let (_guard, mut tx) = SCHEDULE_WRITES.begin(pool).await?;
        let mut schedule = read_draft(
            &mut tx,
            &request.schedule_id,
            request.expected_schedule_revision,
        )
        .await?;
        editor_history::verify_live(&mut tx, &schedule).await?;
        let (mut result, before, employees) = prepare(&mut tx, schedule.clone()).await?;
        if before.is_empty() {
            tx.rollback().await?;
            result.history = editor_history::state(&schedule.id);
            result.diagnostics.elapsed_milliseconds = started.elapsed().as_millis();
            return Ok(CommandResult::NoChange { data: result });
        }
        let mut after = before.clone();
        for (row, employee) in after.iter_mut().zip(&employees) {
            row.rebuild_for(employee)?;
        }
        schedule_assignments::write_rows(&mut tx, clock, &mut schedule, &mut after).await?;
        result.schedule = schedules::read_schedule(&mut tx, &schedule.id).await?;
        let replaced = before
            .iter()
            .filter_map(|row| row.editable.assigned_employee_id.as_deref());
        let gone = editor_history::gone_employees(&mut tx, replaced).await?;
        tx.commit().await?;
        editor_history::record_rebuild_after_commit(&result.schedule, &before, &after, None);
        editor_history::do_without(&schedule.id, &gone);
        result.history = editor_history::state(&schedule.id);
        result.diagnostics.elapsed_milliseconds = started.elapsed().as_millis();
        let warnings = if result.history.unavailable {
            vec![editor_history::unavailable_warning()]
        } else {
            Vec::new()
        };
        Ok(CommandResult::Success {
            data: result,
            warnings,
        })
    }
    let schedule_id = request.schedule_id.clone();
    match rebuild(pool, clock, request).await {
        Ok(result) => result,
        Err(mut error) => {
            error.context.history = serde_json::to_value(editor_history::state(&schedule_id)).ok();
            Err(generation_error(error)).into()
        }
    }
}
