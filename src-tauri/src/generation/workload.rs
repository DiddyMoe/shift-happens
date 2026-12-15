//! Incremental period totals, workday runs and interval indexes shared by
//! generation, week copying and manual replacement analysis.
use crate::{
    employees::RulePeriod,
    error::AppResult,
    generation_inputs::{PlannedSlot, add, arithmetic_error},
    local_values::{LocalDate, LocalDateTime, LocalInterval, whole_minutes_between},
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
    /// Paid minutes the slot adds: its own, less any time it shares with the
    /// person's other selected shifts, which is paid once. Each shift keeps
    /// its own lunch. `index` names the slot, which a workload that already
    /// holds it skips.
    pub(crate) fn paid(&self, slot: &PlannedSlot, index: usize) -> AppResult<i64> {
        let (start, end) = (slot.interval.start(), slot.interval.end());
        let mut shared: Vec<_> = self
            .intervals
            .range(..(end, 0))
            .rev()
            .take_while(|((other, _), _)| start.date().days_since(other.date()) <= 1)
            .filter(|(_, other)| other.slot != index && other.end > start)
            .map(|((other, _), selected)| ((*other).max(start), selected.end.min(end)))
            .collect();
        let paid = slot.slot.structure().shift_paid_minutes_snapshot;
        if shared.is_empty() {
            return Ok(paid);
        }
        shared.sort_unstable();
        let (mut minutes, mut reach) = (0, start);
        for (from, to) in shared {
            let from = from.max(reach);
            if to > from {
                minutes = add(minutes, whole_minutes_between(from, to))?;
                reach = to;
            }
        }
        Ok(paid.saturating_sub(minutes).max(0))
    }
    pub(crate) fn select(&mut self, slot: &PlannedSlot, index: usize) -> AppResult<()> {
        let paid = self.paid(slot, index)?;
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
