//! Decode stored snapshots and establish which workload claims are reliable.
use super::{Audit, C, Output, Target, ValidationSnapshot, limited, limited_ids};
use crate::{
    employees::TimeOfDay,
    error::AppResult,
    holidays::HolidaySet,
    local_values::{LocalDate, LocalDateTime, LocalInterval, LocalTime, wall_clock_minutes},
    shift_time::required_lunch_minutes,
    validation_snapshot::Facts,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};

pub(super) struct Checked {
    pub(super) raw: Facts,
    pub(super) date: Option<LocalDate>,
    pub(super) start: Option<LocalDateTime>,
    pub(super) interval: Option<LocalInterval>,
    pub(super) trustworthy_interval: bool,
    pub(super) employee: Option<String>,
    pub(super) membership: bool,
    pub(super) structural: bool,
    /// An extra shift: one with no coverage line, outside the slot counts.
    pub(super) extra: bool,
    pub(super) paid: Option<i64>,
    elapsed: Option<i64>,
    pub(super) lunch_ok: bool,
    pub(super) paid_ok: bool,
    pub(super) category: Option<TimeOfDay>,
    pub(super) night: Option<bool>,
    pub(super) recovery: Option<bool>,
    pub(super) holiday: bool,
    pub(super) holiday_set: Option<HolidaySet>,
    pub(super) legacy: Vec<(String, String)>,
    pub(super) missing: Vec<String>,
    pub(super) bad: Vec<String>,
}
impl Checked {
    /// Cover a manager added by hand. The rest rule leaves it out.
    pub(super) fn manual(&self) -> bool {
        self.raw.s("assignment_source") == Some("manual")
    }
}
fn fallback(
    row: &mut Facts,
    snapshot: &ValidationSnapshot,
    table: &'static str,
    id_key: &str,
    mapping: &[(&str, &str)],
    legacy: &mut Vec<(String, String)>,
    missing: &mut Vec<String>,
) {
    for &(dest, source) in mapping {
        if !row.absent(dest) {
            continue;
        }
        let id = row.s(id_key).unwrap_or("").to_owned();
        let value = snapshot
            .fallback
            .get(table)
            .and_then(|m| m.get(&id))
            .and_then(|r| r.0.get(source))
            .filter(|v| !v.is_null())
            .cloned();
        if let Some(v) = value {
            if let Some(m) = row.0.as_object_mut() {
                m.insert(dest.to_owned(), v);
            }
            legacy.push((dest.to_owned(), id));
        } else {
            missing.push(dest.to_owned());
        }
    }
}
pub(super) fn check(
    mut raw: Facts,
    snapshot: &ValidationSnapshot,
    start: LocalDate,
    end: LocalDate,
) -> Checked {
    let mut legacy = Vec::new();
    let mut missing = Vec::new();
    let mut bad = Vec::new();
    fallback(
        &mut raw,
        snapshot,
        "shift_templates",
        "shift_template_id",
        &[
            ("shift_start_snapshot", "start_time"),
            ("shift_end_snapshot", "end_time"),
            ("shift_category_snapshot", "time_of_day"),
            ("shift_lunch_minutes_snapshot", "unpaid_lunch_minutes"),
            ("shift_paid_minutes_snapshot", "paid_minutes"),
            ("shift_recovery_snapshot", "requires_recovery_after_shift"),
            ("shift_night_snapshot", "is_night_shift"),
        ],
        &mut legacy,
        &mut missing,
    );
    fallback(
        &mut raw,
        snapshot,
        "coverage_template_items",
        "coverage_item_id",
        &[
            ("coverage_required_count_snapshot", "required_count"),
            ("coverage_start_offset_snapshot", "actual_start_day_offset"),
            ("coverage_end_offset_snapshot", "actual_end_day_offset"),
            ("coverage_sort_order_snapshot", "sort_order"),
        ],
        &mut legacy,
        &mut missing,
    );
    fallback(
        &mut raw,
        snapshot,
        "coverage_templates",
        "coverage_template_id",
        &[("coverage_day_type_snapshot", "day_type")],
        &mut legacy,
        &mut missing,
    );
    let holiday = !raw.absent("holiday_id");
    if holiday {
        fallback(
            &mut raw,
            snapshot,
            "holidays",
            "holiday_id",
            &[
                ("holiday_set_snapshot", "holiday_set"),
                ("holiday_coverage_behavior_snapshot", "coverage_behavior"),
            ],
            &mut legacy,
            &mut missing,
        );
    }
    // A nullable position seed is authoritative when the position snapshot exists.
    if raw.b("position_name_valid") != Some(true) {
        fallback(
            &mut raw,
            snapshot,
            "shift_positions",
            "shift_position_id",
            &[("position_seed_key_snapshot", "seed_key")],
            &mut legacy,
            &mut missing,
        );
    }
    let employee = raw.s("assigned_employee_id").map(str::to_owned);
    let names = [
        raw.b("first_present"),
        raw.b("last_present"),
        raw.b("display_present"),
    ];
    let membership = match raw.b("open_shift") {
        Some(true) => raw.absent("assigned_employee_id") && names.iter().all(|v| *v == Some(false)),
        Some(false) => employee.is_some() && raw.b("names_valid") == Some(true),
        None => false,
    };
    if !membership {
        bad.push("employee_membership_or_snapshots".to_owned());
    }
    let date = raw
        .s("schedule_date")
        .and_then(|v| LocalDate::parse(v).ok());
    let actual_start = raw
        .s("actual_start_datetime")
        .and_then(|v| LocalDateTime::parse(v).ok());
    let actual_end = raw
        .s("actual_end_datetime")
        .and_then(|v| LocalDateTime::parse(v).ok());
    let actual = actual_start
        .zip(actual_end)
        .and_then(|(a, b)| LocalInterval::new(a, b).ok());
    let elapsed = actual
        .and_then(|i| wall_clock_minutes(i.start(), i.end()).ok())
        .filter(|n| (1..=1439).contains(n));
    let interval = actual.filter(|_| elapsed.is_some());
    let snapped_start = raw
        .s("shift_start_snapshot")
        .and_then(|v| LocalTime::parse(v).ok());
    let snapped_end = raw
        .s("shift_end_snapshot")
        .and_then(|v| LocalTime::parse(v).ok());
    let offsets = raw
        .n("coverage_start_offset_snapshot")
        .zip(raw.n("coverage_end_offset_snapshot"))
        .filter(|v| matches!(v, (0, 0) | (0, 1) | (1, 1)));
    let snapped = date
        .zip(snapped_start.zip(snapped_end))
        .zip(offsets)
        .and_then(|((d, (a, b)), (x, y))| {
            Some((
                LocalDateTime::from_date_time(d, a, x).ok()?,
                LocalDateTime::from_date_time(d, b, y).ok()?,
            ))
        });
    let trustworthy_interval = interval.is_some()
        && snapped_start.zip(snapped_end).is_some_and(|(a, b)| a != b)
        && snapped == actual_start.zip(actual_end);
    let category = raw
        .s("shift_category_snapshot")
        .and_then(|v| serde_json::from_value::<TimeOfDay>(json!(v)).ok());
    let night = raw.b("shift_night_snapshot");
    let recovery = raw.b("shift_recovery_snapshot");
    let holiday_set = raw
        .s("holiday_set_snapshot")
        .and_then(|v| serde_json::from_value::<HolidaySet>(json!(v)).ok());
    if category.is_none() || night.is_none() || recovery.is_none() {
        bad.push("shift_rule_snapshots".to_owned());
    }
    if holiday
        && (holiday_set.is_none()
            || !matches!(
                raw.s("holiday_coverage_behavior_snapshot"),
                Some("normal" | "custom")
            )
            || raw.b("holiday_name_valid") != Some(true))
        || !holiday
            && [
                "holiday_set_snapshot",
                "holiday_seed_key_snapshot",
                "holiday_coverage_behavior_snapshot",
            ]
            .iter()
            .any(|k| !raw.absent(k))
        || !holiday && raw.b("holiday_name_present") != Some(false)
    {
        bad.push("holiday_snapshots".to_owned());
    }
    let count = raw.n("coverage_required_count_snapshot");
    let index = raw.n("coverage_slot_index_snapshot");
    let slot = count.is_some_and(|n| (1..=100).contains(&n))
        && index.zip(count).is_some_and(|(i, n)| i >= 1 && i <= n);
    let extra = raw.absent("coverage_item_id");
    if !slot || (extra && (count != Some(1) || index != Some(1))) {
        bad.push("slot_index_or_count".to_owned());
    }
    let custom = raw.s("holiday_coverage_behavior_snapshot") == Some("custom");
    let day_type_ok = date.is_some_and(|d| {
        raw.s("coverage_day_type_snapshot")
            == Some(if custom {
                "holiday_custom"
            } else {
                d.weekday().as_str()
            })
    });
    if !day_type_ok {
        bad.push("coverage_day_type".to_owned());
    }
    let invalid_id = |key| {
        raw.s(key).is_none_or(|v| {
            v.trim().is_empty() || v.len() > crate::error::DIAGNOSTIC_SOURCE_ID_BYTES
        })
    };
    for key in [
        "id",
        "coverage_template_id",
        "coverage_item_id",
        "shift_position_id",
        "shift_template_id",
    ] {
        if key == "coverage_item_id" && extra {
            continue;
        }
        if invalid_id(key) {
            bad.push(key.to_owned());
        }
    }
    for key in ["assigned_employee_id", "holiday_id"] {
        if !raw.absent(key) && invalid_id(key) {
            bad.push(key.to_owned());
        }
    }
    if raw.b("shift_name_valid") != Some(true)
        || raw.b("position_name_valid") != Some(true)
        || raw.b("coverage_name_valid") != Some(true)
    {
        bad.push("required_display_snapshots".to_owned());
    }
    if raw.n("coverage_sort_order_snapshot").is_none()
        || !matches!(raw.s("assignment_source"), Some("generated" | "manual"))
        || ["locked", "manually_edited"]
            .iter()
            .any(|k| raw.b(k).is_none())
    {
        bad.push("assignment_flags_or_sort_order".to_owned());
    }
    if !raw.absent("shift_color_snapshot")
        && raw.s("shift_color_snapshot").is_none_or(|c| {
            crate::shift_time::normalize_color(Some(c.to_owned())).ok() != Some(Some(c.to_owned()))
        })
    {
        bad.push("shift_color_snapshot".to_owned());
    }
    if !raw.absent("position_seed_key_snapshot")
        && raw.s("position_seed_key_snapshot").is_none_or(|s| {
            crate::text::normalize_optional_label(Some(s.to_owned())).ok()
                != Some(Some(s.to_owned()))
        })
    {
        bad.push("position_seed_key_snapshot".to_owned());
    }
    let paid = raw
        .n("shift_paid_minutes_snapshot")
        .filter(|n| (1..=1439).contains(n));
    if paid.is_none() {
        bad.push("paid_minutes".to_owned());
    }
    let lunch = raw.n("shift_lunch_minutes_snapshot");
    let lunch_ok = elapsed.is_some_and(|n| lunch == Some(required_lunch_minutes(n)));
    let paid_ok = elapsed
        .zip(lunch)
        .and_then(|(n, l)| n.checked_sub(l))
        .zip(paid)
        .is_some_and(|(a, b)| a == b);
    let structural = slot
        && date.is_some_and(|d| d >= start && d <= end)
        && (extra || raw.s("coverage_item_id").is_some_and(|v| !v.is_empty()))
        && day_type_ok;
    bad.sort();
    bad.dedup();
    missing.sort();
    missing.dedup();
    legacy.sort();
    legacy.dedup();
    Checked {
        raw,
        date,
        start: actual_start,
        interval,
        trustworthy_interval,
        employee,
        membership,
        structural,
        extra,
        paid,
        elapsed,
        lunch_ok,
        paid_ok,
        category,
        night,
        recovery,
        holiday,
        holiday_set,
        legacy,
        missing,
        bad,
    }
}

#[derive(Default)]
pub(super) struct Assignments {
    pub(super) tainted: BTreeSet<String>,
    pub(super) unknown_membership: bool,
    pub(super) by_employee: BTreeMap<String, Vec<usize>>,
    pub(super) incomplete_slots: bool,
}
impl Assignments {
    /// Whether every shift could be counted toward its employee's totals.
    pub(super) fn reliable(&self) -> bool {
        self.tainted.is_empty() && !self.unknown_membership && !self.incomplete_slots
    }
}

pub(super) fn inspect(
    out: &mut Output,
    snapshot: &ValidationSnapshot,
    rows: &[Checked],
    (start, end): (LocalDate, LocalDate),
    audit: &Audit,
) -> AppResult<Option<Assignments>> {
    let mut assignments = Assignments::default();
    let mut slots = Vec::with_capacity(rows.len());
    let mut valid_dates = BTreeSet::new();
    for (i, row) in rows.iter().enumerate() {
        if let (Some(date), Some(item)) = (row.date, row.raw.s("coverage_item_id")) {
            let index = row.raw.n("coverage_slot_index_snapshot");
            slots.push(((date, item), index, i));
            if row.structural {
                valid_dates.insert(date);
            }
        }
        if let Some(id) = &row.employee {
            assignments
                .by_employee
                .entry(id.clone())
                .or_default()
                .push(i);
        }
        if !row.membership && row.employee.is_none() {
            assignments.unknown_membership = true;
        }
        if !row.bad.is_empty()
            && !out.plain(
                C::CorruptAssignmentState,
                Target::row(row),
                json!({"invalid_facts":row.bad}),
            )?
        {
            return Ok(None);
        }
        if !row.missing.is_empty()
            && !out.plain(
                C::MissingReference,
                Target::row(row),
                json!({"missing_snapshots_and_sources":row.missing}),
            )?
        {
            return Ok(None);
        }
        let outside = row.date.is_none_or(|d| d < start || d > end);
        if outside
            && !out.plain(
                C::AssignmentOutsideScheduleRange,
                Target::row(row),
                json!({
                    "schedule_date": row.raw.0.get("schedule_date"),
                    "start_date": start.format(), "end_date": end.format()
                }),
            )?
        {
            return Ok(None);
        }
        if !row.trustworthy_interval
            && !out.plain(
                C::InvalidAssignmentInterval,
                Target::row(row),
                json!({
                    "actual_start": row.raw.0.get("actual_start_datetime"),
                    "actual_end": row.raw.0.get("actual_end_datetime"),
                    "snapped_start": row.raw.0.get("shift_start_snapshot"),
                    "snapped_end": row.raw.0.get("shift_end_snapshot"),
                    "start_offset": row.raw.0.get("coverage_start_offset_snapshot"),
                    "end_offset": row.raw.0.get("coverage_end_offset_snapshot")
                }),
            )?
        {
            return Ok(None);
        }
        if let Some(elapsed) = row.elapsed {
            if !row.lunch_ok
                && !out.plain(
                    C::LunchPolicyViolation,
                    Target::row(row),
                    json!({
                        "elapsed_minutes": elapsed,
                        "lunch_minutes": row.raw.0.get("shift_lunch_minutes_snapshot"),
                        "required_lunch_minutes": required_lunch_minutes(elapsed)
                    }),
                )?
            {
                return Ok(None);
            }
            if !row.paid_ok
                && !out.plain(
                    C::AssignmentPaidTimeMismatch,
                    Target::row(row),
                    json!({
                        "elapsed_minutes": elapsed,
                        "lunch_minutes": row.raw.n("shift_lunch_minutes_snapshot"),
                        "paid_minutes": row.raw.0.get("shift_paid_minutes_snapshot")
                    }),
                )?
            {
                return Ok(None);
            }
        }
        if let Some(id) = &row.employee {
            if !row.membership
                || !row.trustworthy_interval
                || !row.paid_ok
                || !row.lunch_ok
                || outside
            {
                assignments.tainted.insert(id.clone());
            }
            if !snapshot.employee_states.contains_key(id)
                && !out.plain(
                    C::MissingReference,
                    Target::row(row),
                    json!({"missing_fact":"assigned_employee","employee_id":id}),
                )?
            {
                return Ok(None);
            }
            if snapshot.employee_states.get(id) == Some(&false)
                && !out.plain(
                    C::InactiveOrArchivedEmployeeAssigned,
                    Target::row(row),
                    json!({"employee_id":id,"currently_active":false}),
                )?
            {
                return Ok(None);
            }
        }
    }
    assignments.incomplete_slots =
        match check_coverage(out, rows, (start, end), audit, slots, valid_dates)? {
            Some(incomplete) => incomplete,
            None => return Ok(None),
        };
    Ok(Some(assignments))
}

type Slot<'a> = ((LocalDate, &'a str), Option<i64>, usize);

fn check_coverage(
    out: &mut Output,
    rows: &[Checked],
    (start, end): (LocalDate, LocalDate),
    audit: &Audit,
    mut slots: Vec<Slot<'_>>,
    valid_dates: BTreeSet<LocalDate>,
) -> AppResult<Option<bool>> {
    // One ordering serves duplicate detection and coverage counts. The row
    // index breaks ties in assignment-ID order for stable finding identities.
    slots.sort_unstable();
    for group in slots.chunk_by(|a, b| a.0 == b.0 && a.1 == b.1) {
        let ((date, item), Some(index), _) = group[0] else {
            continue;
        };
        if group.len() < 2 {
            continue;
        }
        let identity = (date.format(), item, index);
        let full: Vec<_> = group.iter().map(|&(_, _, i)| rows[i].raw.id()).collect();
        if !out.emit(
            C::DuplicateScheduleSlot,
            Target {
                date: Some(date.format()),
                ..Target::default()
            },
            json!({"slot_identity":identity,"assignment_ids":limited_ids(full.iter().copied())}),
            |f| {
                for id in &full {
                    f.text(id);
                }
                Ok(())
            },
        )? {
            return Ok(None);
        }
    }
    let mut missing_dates = Vec::new();
    let mut date = start;
    loop {
        if !valid_dates.contains(&date) {
            missing_dates.push(date.format());
        }
        if date == end {
            break;
        }
        date = date.add_days(1)?;
    }
    let mut bad_groups = Vec::new();
    for group in slots.chunk_by(|a, b| a.0 == b.0) {
        let required = |i: usize| rows[i].raw.n("coverage_required_count_snapshot");
        let correct = group.len() <= 100
            && group.iter().enumerate().all(|(pos, &(_, index, i))| {
                index == Some(pos as i64 + 1) && required(i) == Some(group.len() as i64)
            });
        if !correct {
            let (date, item) = group[0].0;
            let counts: BTreeSet<_> = group.iter().map(|&(_, _, i)| required(i)).collect();
            let indices: BTreeSet<_> = group.iter().filter_map(|slot| slot.1).collect();
            bad_groups.push(json!({
                "schedule_date": date.format(),
                "coverage_item_id": item,
                "required_counts": limited(counts),
                "observed_indices": limited(indices),
                "observed_rows": group.len()
            }));
        }
    }
    drop(slots);
    let Audit {
        known, expected, ..
    } = *audit;
    let slot_rows = rows.iter().filter(|r| !r.extra).count();
    let count_bad = known && expected.is_none_or(|n| n as usize != slot_rows);
    let incomplete_slots = count_bad || !missing_dates.is_empty() || !bad_groups.is_empty();
    if incomplete_slots {
        let context = json!({
            "missing_dates": limited(&missing_dates),
            "invalid_groups": limited(&bad_groups),
            "expected_assignment_count": expected,
            "observed_assignment_count": slot_rows,
            "recognized_count_format": known,
            "count_invalid_or_mismatched": count_bad
        });
        if !out.emit(
            C::IncompleteScheduleSlots,
            Target::default(),
            context,
            |f| {
                for d in &missing_dates {
                    f.text(d);
                }
                for g in &bad_groups {
                    f.text(&g.to_string());
                }
                Ok(())
            },
        )? {
            return Ok(None);
        }
    }
    Ok(Some(incomplete_slots))
}
