//! Incremental period totals, workday runs and interval indexes shared by
//! generation, week copying and manual replacement analysis.
use crate::{
    employees::RulePeriod,
    error::AppResult,
    generation_inputs::{PlannedSlot, add, arithmetic_error},
    local_values::{LocalDate, LocalDateTime, LocalInterval},
    shift_time::paid_once,
};
use std::collections::BTreeMap;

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
    fn less(self, paid: i64, assignments: i64) -> AppResult<Self> {
        Ok(Self {
            paid: self.paid.checked_sub(paid).ok_or_else(arithmetic_error)?,
            assignments: self
                .assignments
                .checked_sub(assignments)
                .ok_or_else(arithmetic_error)?,
        })
    }
}
/// What adding a slot does to a person's paid minutes: for the whole
/// schedule, and for the slot's own workweek and two-week period. Time the
/// slot takes from another shift is taken off that shift's periods.
#[derive(Clone, Copy)]
pub(crate) struct Added {
    pub whole: i64,
    pub week: i64,
    pub two_week: i64,
}
impl Added {
    pub(crate) fn of(self, period: RulePeriod) -> i64 {
        match period {
            RulePeriod::Week => self.week,
            RulePeriod::TwoWeek => self.two_week,
            RulePeriod::None => self.whole,
        }
    }
}
struct SelectedInterval {
    interval: LocalInterval,
    recovery: bool,
    slot: usize,
    minutes: i64,
    week: LocalDate,
    two_week: Option<LocalDate>,
}
/// A change to one shift's paid minutes, in that shift's own periods.
struct Change {
    week: LocalDate,
    two_week: Option<LocalDate>,
    minutes: i64,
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
            .filter_map(|(_, other)| {
                (other.interval.end() > interval.start()).then_some(other.slot)
            })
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
                if latest.interval.end().date().days_since(key.0.date()) > 1 {
                    break;
                }
                if (other.interval.end(), other.recovery) > (latest.interval.end(), latest.recovery)
                {
                    latest = other;
                }
            }
            prior = Some(latest);
        }
        let prior_overlap = prior.is_some_and(|p| p.interval.end() > interval.start());
        let overlap = prior_overlap || next.is_some_and(|(start, _)| start.0 < interval.end());
        (prior.map(|p| p.slot), next.map(|(_, p)| p.slot), overlap)
    }
    pub(super) fn projected_run(&self, date: LocalDate) -> (LocalDate, LocalDate) {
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
    /// The person's selected shifts near the slot: every shift that shares
    /// time with it, and every shift that decides what those are paid. A
    /// workload that already holds the slot leaves it out.
    fn near(&self, slot: &PlannedSlot, index: usize) -> impl Iterator<Item = &SelectedInterval> {
        let (start, end) = (slot.interval.start(), slot.interval.end());
        // Validated shifts last less than a day, including overnight shifts.
        self.intervals
            .range(..(end, 0))
            .rev()
            .take_while(move |((other, _), _)| start.date().days_since(other.date()) <= 1)
            .filter_map(move |(_, other)| (other.slot != index).then_some(other))
    }
    fn shares_time(&self, slot: &PlannedSlot, index: usize) -> bool {
        self.near(slot, index)
            .any(|other| other.interval.end() > slot.interval.start())
    }
    /// Paid-minute changes from adding the slot, its own first. Time two of
    /// a person's shifts share is paid once, by the same rule as every other
    /// hours total: see `shift_time::paid_once`.
    fn changes(&self, slot: &PlannedSlot, index: usize) -> Vec<Change> {
        let own = |minutes| Change {
            week: slot.week.start,
            two_week: slot.two_week.as_ref().map(|period| period.start),
            minutes,
        };
        let paid = slot.slot.structure().shift_paid_minutes_snapshot;
        if !self.shares_time(slot, index) {
            return vec![own(paid)];
        }
        let mut near: Vec<_> = self.near(slot, index).collect();
        // Schedule order, as validation reads the same shifts.
        near.sort_unstable_by_key(|other| other.slot);
        let at = near.partition_point(|other| other.slot < index);
        let mut shifts: Vec<_> = near
            .iter()
            .map(|other| (other.interval, other.minutes))
            .collect();
        let before = paid_once(&shifts);
        shifts.insert(at, (slot.interval, paid));
        let mut after = paid_once(&shifts);
        let mut changes = vec![own(after.remove(at))];
        for ((other, before), after) in near.iter().zip(before).zip(after) {
            if after != before {
                changes.push(Change {
                    week: other.week,
                    two_week: other.two_week,
                    minutes: after - before,
                });
            }
        }
        changes
    }
    /// What the slot adds to the person's paid minutes. `index` names the
    /// slot, which a workload that already holds it skips.
    pub(crate) fn paid(&self, slot: &PlannedSlot, index: usize) -> AppResult<Added> {
        if !self.shares_time(slot, index) {
            let paid = slot.slot.structure().shift_paid_minutes_snapshot;
            return Ok(Added {
                whole: paid,
                week: paid,
                two_week: paid,
            });
        }
        let two_week = slot.two_week.as_ref().map(|period| period.start);
        let mut added = Added {
            whole: 0,
            week: 0,
            two_week: 0,
        };
        for change in self.changes(slot, index) {
            added.whole = add(added.whole, change.minutes)?;
            if change.week == slot.week.start {
                added.week = add(added.week, change.minutes)?;
            }
            if change.two_week == two_week {
                added.two_week = add(added.two_week, change.minutes)?;
            }
        }
        Ok(added)
    }
    pub(crate) fn select(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        let mut changes = self.changes(slot, index).into_iter();
        let paid = changes.next().ok_or_else(arithmetic_error)?.minutes;
        let week = self.weeks.entry(slot.week.start).or_default();
        *week = week.projected(paid)?;
        if let Some(period) = &slot.two_week {
            let total = self.two_weeks.entry(period.start).or_default();
            *total = total.projected(paid)?;
        }
        self.whole = self.whole.projected(paid)?;
        // A shift that starts later gives up the time it shares.
        for change in changes {
            let week = self.weeks.entry(change.week).or_default();
            week.paid = add(week.paid, change.minutes)?;
            if let Some(start) = change.two_week {
                let total = self.two_weeks.entry(start).or_default();
                total.paid = add(total.paid, change.minutes)?;
            }
            self.whole.paid = add(self.whole.paid, change.minutes)?;
        }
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
                interval: slot.interval,
                recovery: slot.slot.structure().shift_recovery_snapshot,
                slot: index,
                minutes: slot.slot.structure().shift_paid_minutes_snapshot,
                week: slot.week.start,
                two_week: slot.two_week.as_ref().map(|period| period.start),
            },
        );
        Ok(())
    }
    /// Takes a selected slot out again, leaving every total and run as if it
    /// had never been selected.
    pub(crate) fn unselect(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        self.intervals.remove(&(slot.interval.start(), index));
        // What the slot adds to the others is what they lose with it.
        for (place, change) in self.changes(slot, index).into_iter().enumerate() {
            let own = i64::from(place == 0);
            let week = self.weeks.entry(change.week).or_default();
            *week = week.less(change.minutes, own)?;
            if let Some(start) = change.two_week {
                let total = self.two_weeks.entry(start).or_default();
                *total = total.less(change.minutes, own)?;
            }
            self.whole = self.whole.less(change.minutes, own)?;
        }
        let day = self.days.entry(slot.date).or_default();
        day.retain(|other| *other != index);
        if !day.is_empty() {
            return Ok(());
        }
        self.days.remove(&slot.date);
        let run = self.runs.range(..=slot.date).next_back();
        if let Some((&first, &last)) = run {
            self.runs.remove(&first);
            if first < slot.date {
                self.runs.insert(first, slot.date.subtract_days(1)?);
            }
            if last > slot.date {
                self.runs.insert(slot.date.add_days(1)?, last);
            }
        }
        Ok(())
    }
}
