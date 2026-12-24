//! Paid periods, overlapping assignments, operational days and rest.
use super::{
    C, Checked, CheckedFacts, HoursBalance, Output, Target, ValidationSnapshot,
    assignments::Assignments, revisions,
};
use crate::{
    employees::{Employee, EmploymentType, RulePeriod, WeekendPattern, weekend_is_on_rotation},
    error::AppResult,
    generation_inputs::Policy,
    local_values::{LocalDate, LocalDateTime, LocalInterval},
    scheduling_rules, shift_time,
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Total {
    end: LocalDate,
    minutes: i64,
    count: i64,
    complete: bool,
    /// Below the minimum only because of approved time off.
    time_off: bool,
}

impl Total {
    fn empty(end: LocalDate, complete: bool) -> Self {
        Self {
            end,
            minutes: 0,
            count: 0,
            complete,
            time_off: false,
        }
    }
}

// Sort by the serialized period label to retain the original emission order.
type Periods<'a> = BTreeMap<(&'a str, &'static str, LocalDate), Total>;

pub(super) fn totals<'a>(
    out: &mut Output,
    snapshot: &'a ValidationSnapshot,
    rows: &'a [Checked],
    assignments: &mut Assignments,
    (start, end): (LocalDate, LocalDate),
    policy: &Policy,
) -> AppResult<Option<Periods<'a>>> {
    let mut periods = Periods::new();
    // Workweeks and pay periods are shared by the whole schedule. Keep
    // the valid prefix even if the final period exceeds the date bounds.
    let calendar = |kind| {
        let mut ranges = Vec::new();
        let mut date = start;
        while date <= end {
            let Ok(range) = policy.period(date, kind) else {
                return (ranges, false);
            };
            date = range.end_exclusive;
            ranges.push(range);
        }
        (ranges, true)
    };
    let weeks = calendar(RulePeriod::Week);
    let fortnights = policy.anchor.map(|_| calendar(RulePeriod::TwoWeek));
    let calendars_for = |e: &Employee| {
        let two_week = e.data.uses_two_week_period();
        std::iter::once((RulePeriod::Week, "week", &weeks)).chain(
            fortnights
                .as_ref()
                .filter(|_| two_week)
                .map(|bounds| (RulePeriod::TwoWeek, "two_week", bounds)),
        )
    };
    for (id, e) in &snapshot.employees {
        if assignments.tainted.contains(id)
            || snapshot.employee_bad.contains_key(id)
            || assignments.unknown_membership
        {
            continue;
        }
        for (kind, label, (ranges, bounded)) in calendars_for(e) {
            if !bounded
                && !out.plain(
                    C::HardRuleDataIncomplete,
                    Target::employee(id),
                    json!({"missing_fact":"bounded_work_period","period":label}),
                )?
            {
                return Ok(None);
            }
            // Only a minimum can produce a finding for zero shifts.
            // Leave maximum and overtime totals to the assignment pass.
            if assignments.incomplete_slots
                || e.data.minimum_period != kind
                || snapshot.employee_states.get(id) != Some(&true)
            {
                continue;
            }
            for p in ranges {
                if p.complete_in(start, end) {
                    periods.insert(
                        (id.as_str(), label, p.start),
                        Total::empty(p.end_exclusive, true),
                    );
                }
            }
        }
    }
    // Time an employee's shifts share, as in a double shift, is paid once.
    let mut paid: Vec<Option<i64>> = rows.iter().map(|row| row.paid).collect();
    let mut shifts = BTreeMap::<&str, Vec<(usize, (LocalInterval, i64))>>::new();
    for (i, row) in rows.iter().enumerate() {
        if let (Some(id), Some(interval), Some(minutes)) = (
            &row.employee,
            row.interval.filter(|_| row.membership),
            row.paid,
        ) {
            shifts
                .entry(id.as_str())
                .or_default()
                .push((i, (interval, minutes)));
        }
    }
    for list in shifts.values().filter(|list| list.len() > 1) {
        let times: Vec<_> = list.iter().map(|(_, shift)| *shift).collect();
        for ((i, _), minutes) in list.iter().zip(shift_time::paid_once(&times)) {
            paid[*i] = Some(minutes);
        }
    }
    for (row, paid) in rows.iter().zip(paid) {
        let (Some(id), Some(date), Some(paid)) = (&row.employee, row.date, paid) else {
            continue;
        };
        if !row.membership || assignments.tainted.contains(id) || assignments.unknown_membership {
            continue;
        }
        let Some(e) = snapshot.employees.get(id) else {
            continue;
        };
        if snapshot.employee_bad.contains_key(id) {
            continue;
        }
        for (_, label, (ranges, _)) in calendars_for(e) {
            let index = ranges.partition_point(|p| p.end_exclusive <= date);
            if let Some(p) = ranges.get(index).filter(|p| date >= p.start) {
                let total = periods
                    .entry((id.as_str(), label, p.start))
                    .or_insert(Total::empty(p.end_exclusive, p.complete_in(start, end)));
                if let (Some(minutes), Some(count)) =
                    (total.minutes.checked_add(paid), total.count.checked_add(1))
                {
                    total.minutes = minutes;
                    total.count = count;
                } else {
                    assignments.tainted.insert(id.clone());
                    if !out.plain(
                        C::HardRuleDataIncomplete,
                        Target::employee(id),
                        json!({"missing_fact":"checked_period_totals"}),
                    )? {
                        return Ok(None);
                    }
                }
            }
        }
    }

    Ok(Some(periods))
}

fn period_rule(label: &str) -> RulePeriod {
    if label == "week" {
        RulePeriod::Week
    } else {
        RulePeriod::TwoWeek
    }
}

/// The minimum an employee's own settings ask for in this kind of period.
fn minimum(e: &Employee, rule: RulePeriod) -> Option<(&'static str, i64)> {
    if e.data.minimum_period != rule {
        return None;
    }
    e.data
        .minimum_paid_minutes
        .map(|n| ("paid_minutes", n))
        .or_else(|| {
            e.data
                .minimum_assignment_count
                .map(|n| ("assignment_count", n))
        })
}

/// Taking off a weekend that the person never works, or that their rotation
/// leaves free, costs no day of work.
fn could_work(e: &Employee, date: LocalDate) -> bool {
    if !scheduling_rules::is_weekend(date) {
        return true;
    }
    let anchor = e
        .data
        .weekend_rotation_anchor_date
        .as_deref()
        .filter(|_| e.data.weekend_rotation_pattern == WeekendPattern::EveryOtherWeekend)
        .and_then(|anchor| LocalDate::parse(anchor).ok());
    let off_rotation = anchor
        .is_some_and(|anchor| matches!(weekend_is_on_rotation(date, anchor), Ok(Some(false))));
    e.data.can_work_weekends && !off_rotation
}

/// Days each employee works and days they have approved off, to recognize a
/// low period that time off accounts for.
struct TimeOff<'a> {
    worked: BTreeMap<&'a str, BTreeSet<LocalDate>>,
    off: BTreeMap<&'a str, BTreeSet<LocalDate>>,
    typical_minutes: i64,
}

impl<'a> TimeOff<'a> {
    fn new(snapshot: &'a ValidationSnapshot, rows: &'a [Checked]) -> Self {
        let mut worked = BTreeMap::<&str, BTreeSet<_>>::new();
        for row in rows {
            if let (Some(id), Some(date)) = (&row.employee, row.date) {
                worked.entry(id).or_default().insert(date);
            }
        }
        let mut off = BTreeMap::<&str, BTreeSet<_>>::new();
        for (id, first, last) in &snapshot.time_off {
            let days = off.entry(id).or_default();
            let mut date = *first;
            while date <= *last {
                days.insert(date);
                let Ok(next) = date.add_days(1) else { break };
                date = next;
            }
        }
        let mut lengths: Vec<_> = rows.iter().filter_map(|row| row.paid).collect();
        lengths.sort_unstable();
        Self {
            worked,
            off,
            typical_minutes: lengths.get(lengths.len() / 2).copied().unwrap_or(0),
        }
    }

    /// Would the days off, worked as usual, have reached the minimum? Or did
    /// they leave no other day to work? Shifts differ a little in length, so
    /// hours are compared in whole days of work. A period with enough days of
    /// work is low for another reason.
    fn explains(
        &self,
        e: &Employee,
        first: LocalDate,
        total: &Total,
        (metric, required): (&str, i64),
    ) -> bool {
        let id = e.id.as_str();
        let (Some(off), true) = (self.off.get(id), self.typical_minutes > 0) else {
            return false;
        };
        let worked = self.worked.get(id);
        let days = |set: &BTreeSet<LocalDate>| set.range(first..total.end).count() as i64;
        let (away, idle): (Vec<_>, Vec<_>) = (0..total.end.days_since(first))
            .filter_map(|day| first.add_days(day).ok())
            .filter(|date| worked.is_none_or(|days| !days.contains(date)))
            .filter(|date| could_work(e, *date))
            .partition(|date| off.contains(date));
        let (reached, needed) = if metric == "assignment_count" {
            (total.count, required)
        } else {
            let needed = (required + self.typical_minutes / 2) / self.typical_minutes;
            (worked.map_or(0, days), needed.max(1))
        };
        reached < needed
            && !away.is_empty()
            && (idle.is_empty() || reached + away.len() as i64 >= needed)
    }
}

/// How many period totals were checked, and whether the shifts hold enough
/// paid hours for every hour minimum. Two-week minimums set the days compared
/// when there are any, so weekly minimums and shifts cover those same days.
/// More shifts would not help someone who is off, so a period that is low
/// because of time off asks only for the hours it holds.
pub(super) fn balance(
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    periods: &Periods<'_>,
) -> CheckedFacts {
    let mut facts = CheckedFacts::default();
    let mut minimums = Vec::new();
    for ((id, label, first), total) in periods {
        if *label == "week" && total.count > 0 {
            facts.workweeks += 1;
        }
        if !total.complete || snapshot.employee_states.get(*id) != Some(&true) {
            continue;
        }
        if let Some((metric, required)) = minimum(&snapshot.employees[*id], period_rule(label)) {
            facts.minimum_periods += 1;
            if metric == "paid_minutes" {
                let asked = if total.time_off {
                    total.minutes
                } else {
                    required
                };
                minimums.push((*id, *label, *first, total.end, asked));
            }
        }
    }
    let two_week = minimums.iter().any(|m| m.1 == "two_week");
    let window = minimums
        .iter()
        .filter(|m| !two_week || m.1 == "two_week")
        .map(|m| (m.2, m.3))
        .reduce(|(first, end), (a, b)| (first.min(a), end.max(b)));
    facts.hours = window.map(|(first, end)| {
        let inside = || minimums.iter().filter(|m| m.2 >= first && m.3 <= end);
        let minutes = |open: bool| {
            rows.iter()
                .filter(|row| row.date.is_some_and(|date| date >= first && date < end))
                .filter(|row| !open || row.employee.is_none())
                .filter_map(|row| row.paid)
                .sum()
        };
        HoursBalance {
            start_date: first.format(),
            end_date_exclusive: end.format(),
            days: end.days_since(first),
            employees: inside().map(|m| m.0).collect::<BTreeSet<_>>().len(),
            minimum_minutes: inside().fold(0, |sum, m| sum.saturating_add(m.4)),
            shift_minutes: minutes(false),
            open_minutes: minutes(true),
        }
    });
    facts
}

pub(super) fn period_warnings(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    assignments: &Assignments,
    policy: &Policy,
    periods: &mut Periods<'_>,
) -> AppResult<bool> {
    let time_off = TimeOff::new(snapshot, rows);
    for ((id, kind, first), total) in periods {
        let id = *id;
        let e = &snapshot.employees[id];
        if assignments.tainted.contains(id) {
            continue;
        }
        let rule = period_rule(kind);
        let target = || Target {
            date: Some(first.format()),
            ..Target::employee(id)
        };
        let excess = |threshold, keys: &[&str]| {
            json!({
                "period": kind, "period_start": first.format(), "period_end_exclusive": total.end.format(),
                "complete_period": total.complete, "metric": "paid_minutes", "total": total.minutes,
                "threshold": threshold, "excess": total.minutes - threshold, "policy_revisions": revisions(snapshot, keys)
            })
        };
        if rule == RulePeriod::Week
            && total.minutes > policy.overtime
            && !out.plain(
                C::OvertimeWeekExceeded,
                target(),
                excess(
                    policy.overtime,
                    &[
                        "workweek_start_weekday",
                        "weekly_overtime_threshold_minutes",
                    ],
                ),
            )?
        {
            return Ok(false);
        }
        // A manager may confirm hours past the maximum, as with overtime.
        if e.data.maximum_period == rule
            && let Some(max) = e.data.maximum_paid_minutes.filter(|m| total.minutes > *m)
            && !out.plain(
                C::MaximumPaidMinutesExceeded,
                target(),
                excess(
                    max,
                    &["workweek_start_weekday", "two_week_period_anchor_date"],
                ),
            )?
        {
            return Ok(false);
        }
        if snapshot.employee_states.get(id) != Some(&true)
            || !total.complete
            || assignments.incomplete_slots
        {
            continue;
        }
        let Some((metric, required)) = minimum(e, rule) else {
            continue;
        };
        let amount = if metric == "paid_minutes" {
            total.minutes
        } else {
            total.count
        };
        if amount < required {
            let code = match (e.data.employment_type, metric, rule, required) {
                (EmploymentType::FullTime, "paid_minutes", RulePeriod::Week, 2400) => {
                    C::FullTimeWeekMinimumNotMet
                }
                (EmploymentType::PartTime, "paid_minutes", RulePeriod::TwoWeek, 2400) => {
                    C::PartTimeTwoWeekMinimumNotMet
                }
                _ => C::CustomEmployeeMinimumNotMet,
            };
            let revision = if rule == RulePeriod::Week {
                "workweek_start_weekday"
            } else {
                "two_week_period_anchor_date"
            };
            if !out.plain(
                code,
                target(),
                json!({
                    "period": kind, "period_start": first.format(), "period_end_exclusive": total.end.format(),
                    "complete_period": true, "metric": metric, "total": amount, "threshold": required,
                    "shortfall": required - amount, "policy_revisions": revisions(snapshot, &[revision])
                }),
            )? {
                return Ok(false);
            }
            if time_off.explains(e, *first, total, (metric, required))
                && let Some(finding) = out.findings.last()
            {
                out.time_off_findings.push(finding.id.clone());
                total.time_off = true;
            }
        }
    }
    Ok(true)
}

type Chronology = Vec<Vec<usize>>;

// Emit pairs in employee and active ID order. Stop on the first real overflow
// without retaining a separate list of pairs. Rest needs fully ordered rows.
pub(super) fn overlaps(
    out: &mut Output,
    rows: &[Checked],
    assignments: &Assignments,
) -> AppResult<Option<Chronology>> {
    let mut chronological = Chronology::new();
    // Bound even malformed snapshots whose duplicate IDs can suppress findings.
    let mut remaining = out.limit + 1;
    for indices in assignments.by_employee.values() {
        let mut order = indices.clone();
        order.sort_unstable_by_key(|i| {
            (
                rows[*i].start,
                // Check the gap before a simultaneous double against the
                // generated shift, even when the manual shift ends earlier.
                rows[*i].manual(),
                rows[*i].interval.map(|v| v.end()),
                rows[*i].raw.id(),
            )
        });
        let mut active = BTreeMap::<&str, usize>::new();
        let mut expires = BTreeSet::<(LocalDateTime, &str, usize)>::new();
        for &i in &order {
            let row = &rows[i];
            let Some(interval) = row.interval.filter(|_| row.membership) else {
                continue;
            };
            while let Some((end, id, _)) = expires.first().copied() {
                if end > interval.start() {
                    break;
                }
                expires.pop_first();
                active.remove(id);
            }
            for &j in active.values().take(remaining) {
                remaining -= 1;
                let other = &rows[j];
                // Only shifts with a known interval enter the active set.
                if let Some(prior) = other.interval
                    && !out.plain(
                        C::AssignmentOverlapConflict,
                        Target::pair(other, row),
                        json!({
                            "intervals": pair_intervals(other, row),
                            "intersection_start": prior.start().max(interval.start()).format(),
                            "intersection_end": prior.end().min(interval.end()).format()
                        }),
                    )?
                {
                    return Ok(None);
                }
            }
            active.insert(row.raw.id(), i);
            expires.insert((interval.end(), row.raw.id(), i));
        }
        if order.iter().all(|&i| rows[i].start.is_some()) {
            chronological.push(order);
        }
    }
    Ok(Some(chronological))
}

pub(super) fn daily_warnings(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    assignments: &Assignments,
    policy: &Policy,
) -> AppResult<bool> {
    for (id, indices) in &assignments.by_employee {
        if assignments.unknown_membership
            || indices
                .iter()
                .any(|i| !rows[*i].membership || rows[*i].date.is_none())
        {
            continue;
        }
        let mut days = BTreeMap::<LocalDate, Vec<&Checked>>::new();
        for i in indices {
            if let Some(date) = rows[*i].date {
                days.entry(date).or_default().push(&rows[*i]);
            }
        }
        for (date, shifts) in &mut days {
            shifts.sort_by_key(|row| (row.start, row.raw.id()));
            for pair in shifts.windows(2) {
                if !out.plain(
                    C::MultipleShiftsSameDay,
                    Target::pair(pair[0], pair[1]),
                    json!({
                        "date": date.format(),
                        "intervals": pair_intervals(pair[0], pair[1]),
                        "shift_count": shifts.len()
                    }),
                )? {
                    return Ok(false);
                }
            }
        }
        let mut run: Option<(LocalDate, LocalDate)> = None;
        for &date in days.keys() {
            match run {
                Some((a, b)) if date.days_since(b) == 1 => run = Some((a, date)),
                Some((a, b)) => {
                    if !emit_run(out, id, a, b, policy, snapshot)? {
                        return Ok(false);
                    }
                    run = Some((date, date));
                }
                None => run = Some((date, date)),
            }
        }
        if let Some((a, b)) = run
            && !emit_run(out, id, a, b, policy, snapshot)?
        {
            return Ok(false);
        }
    }
    Ok(true)
}

pub(super) fn rest_warnings(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    chronological: &Chronology,
    policy: &Policy,
) -> AppResult<bool> {
    for indices in chronological {
        // Overlapping shifts are one stretch of work, so rest runs from the
        // latest end so far to the next shift, and a shift inside that
        // stretch has no rest before it. A shift that starts as the stretch
        // ends has 0 minutes of rest, a short rest as in generation. An
        // untrustworthy row breaks the chain, so rest is never measured
        // across it.
        let mut latest: Option<usize> = None;
        for &next in indices {
            let b = &rows[next];
            let Some(bi) = b
                .interval
                .filter(|_| b.membership && b.trustworthy_interval)
            else {
                latest = None;
                continue;
            };
            // Manual cover is exempt. It must neither trigger a rest
            // warning nor hide a short gap between generated shifts.
            if b.manual() {
                continue;
            }
            let prior = latest;
            latest = match prior.and_then(|p| rows[p].interval.map(|ai| (p, ai))) {
                Some((p, ai))
                    if ai.end() > bi.end()
                        || (ai.end() == bi.end() && rows[p].recovery >= b.recovery) =>
                {
                    Some(p)
                }
                _ => Some(next),
            };
            let Some(a) = prior.map(|p| &rows[p]) else {
                continue;
            };
            let (Some(ai), Some(recovery)) = (a.interval, a.recovery) else {
                continue;
            };
            if bi.start() < ai.end() {
                continue;
            }
            if recovery || policy.quick {
                out.rest_gaps += 1;
            }
            let Some(violation) = scheduling_rules::rest_violation(ai, bi, recovery, policy)?
            else {
                continue;
            };
            let code = if recovery {
                C::RecoveryRuleViolation
            } else {
                C::MinimumRestViolation
            };
            if !out.plain(
                code,
                Target::pair(a, b),
                json!({
                    "prior_assignment_id": a.raw.id(), "next_assignment_id": b.raw.id(),
                    "intervals": pair_intervals(a, b), "required_rest_minutes": policy.rest,
                    "gap_minutes": violation.gap, "deficit_minutes": violation.deficit, "recovery": recovery,
                    "also_minimum_rest": violation.also_minimum_rest,
                    "policy_revisions": revisions(snapshot, &[
                        "minimum_rest_minutes_between_shifts",
                        "quick_turnaround_rule_enabled"
                    ])
                }),
            )? {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

fn pair_intervals(a: &Checked, b: &Checked) -> Value {
    let (first, second) = if a.raw.id() < b.raw.id() {
        (a, b)
    } else {
        (b, a)
    };
    let interval = |row: &Checked| {
        json!({
            "assignment_id": row.raw.id(),
            "start": row.raw.s("actual_start_datetime"),
            "end": row.raw.s("actual_end_datetime"),
        })
    };
    json!([interval(first), interval(second)])
}
fn emit_run(
    out: &mut Output,
    id: &str,
    a: LocalDate,
    b: LocalDate,
    policy: &Policy,
    snapshot: &ValidationSnapshot,
) -> AppResult<bool> {
    let days = b.days_since(a) + 1;
    if days <= policy.consecutive {
        return Ok(true);
    }
    out.plain(
        C::ConsecutiveWorkdaysExceeded,
        Target {
            date: Some(a.format()),
            ..Target::employee(id)
        },
        json!({
            "run_start": a.format(),
            "run_end": b.format(),
            "distinct_operational_days": days,
            "threshold": policy.consecutive,
            "excess": days-policy.consecutive,
            "policy_revisions": revisions(snapshot, &["max_consecutive_workdays"])
        }),
    )
}
