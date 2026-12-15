use crate::{
    error::{AppError, AppResult, ErrorCode},
    local_values::{LocalDateTime, LocalInterval, LocalTime, whole_minutes_between},
};
use serde::{Deserialize, Serialize};
use std::cmp::Reverse;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct ShiftTimeCalculation {
    pub elapsed_minutes: i64,
    pub unpaid_lunch_minutes: i64,
    pub paid_minutes: i64,
    pub overnight: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewShiftTimeRequest {
    pub start_time: String,
    pub end_time: String,
}

fn invalid() -> AppError {
    AppError::new(
        ErrorCode::InvalidShiftTemplate,
        "Use distinct start and end times less than 24 hours apart.",
    )
}

pub(crate) fn required_lunch_minutes(elapsed: i64) -> i64 {
    if elapsed >= 480 { 30 } else { 0 }
}

/// Paid minutes for each of one person's shifts, paying any time two of
/// them share once, as in a double shift. The later shift, or the shorter
/// on a tied start, loses the shared minutes; each shift keeps its own
/// unpaid lunch. A shift inside another adds nothing. Results follow the
/// input order.
pub(crate) fn paid_once(shifts: &[(LocalInterval, i64)]) -> Vec<i64> {
    let mut order: Vec<usize> = (0..shifts.len()).collect();
    order.sort_by_key(|&i| (shifts[i].0.start(), Reverse(shifts[i].0.end()), i));
    let mut paid: Vec<i64> = shifts.iter().map(|(_, minutes)| *minutes).collect();
    let mut reach: Option<LocalDateTime> = None;
    for i in order {
        let (interval, minutes) = shifts[i];
        if let Some(reach) = reach.filter(|r| *r > interval.start()) {
            let shared = whole_minutes_between(interval.start(), reach.min(interval.end()));
            paid[i] = minutes.saturating_sub(shared).max(0);
        }
        reach = Some(reach.map_or(interval.end(), |r| r.max(interval.end())));
    }
    paid
}

/// Template duration only. Operational coverage supplies its own explicit offsets.
/// All paid-time consumers reuse this calculation; no DST/UTC conversion occurs.
pub fn calculate_shift_time(start: &str, end: &str) -> AppResult<ShiftTimeCalculation> {
    calculate_parsed(LocalTime::parse(start)?, LocalTime::parse(end)?)
}

pub(crate) fn calculate_parsed(
    start: LocalTime,
    end: LocalTime,
) -> AppResult<ShiftTimeCalculation> {
    if start == end {
        return Err(invalid());
    }
    let overnight = end < start;
    let elapsed_minutes = end
        .minutes_since_midnight()
        .checked_sub(start.minutes_since_midnight())
        .and_then(|v| v.checked_add(if overnight { 1440 } else { 0 }))
        .filter(|v| (1..=1439).contains(v))
        .ok_or_else(invalid)?;
    let unpaid_lunch_minutes = required_lunch_minutes(elapsed_minutes);
    let paid_minutes = elapsed_minutes
        .checked_sub(unpaid_lunch_minutes)
        .filter(|v| (1..=1439).contains(v))
        .ok_or_else(invalid)?;
    Ok(ShiftTimeCalculation {
        elapsed_minutes,
        unpaid_lunch_minutes,
        paid_minutes,
        overnight,
    })
}

pub fn normalize_color(value: Option<String>) -> AppResult<Option<String>> {
    value
        .map(|v| {
            let bytes = v.as_bytes();
            // Do not trim: whitespace is not part of an accepted color shape.
            if bytes.len() != 7 || bytes[0] != b'#' || !bytes[1..].iter().all(u8::is_ascii_hexdigit)
            {
                return Err(AppError::new(
                    ErrorCode::InvalidColor,
                    "Use a six-digit hex color such as #DBEAFE, or leave color empty.",
                ));
            }
            Ok(v.to_ascii_uppercase())
        })
        .transpose()
}
