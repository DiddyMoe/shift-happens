import {
  displayLocalDate,
  localDateOrdinal,
  formatLocalDate,
  parseLocalDate,
  type LocalDate,
} from "./localDate.ts";
import {
  parseLocalTime,
  localTimeMinutes,
  toNativeTimeInput,
  type LocalTime,
} from "./localTime.ts";
import { localValueError, type LocalValueResult } from "./localValueResult.ts";

/** A validated local datetime; it has no timezone or offset. */
export class LocalDateTime {
  readonly date: LocalDate;
  readonly time: LocalTime;
  readonly second: number;

  private constructor(date: LocalDate, time: LocalTime, second: number) {
    this.date = date;
    this.time = time;
    this.second = second;
    Object.freeze(this);
  }

  static fromParts(
    date: LocalDate,
    time: LocalTime,
    second = 0,
  ): LocalValueResult<LocalDateTime> {
    if (!Number.isInteger(second) || second < 0 || second > 59) {
      return localValueError(
        "invalid_datetime",
        "Seconds must be an integer from 00 through 59.",
      );
    }
    return { ok: true, value: new LocalDateTime(date, time, second) };
  }
}

export function parseLocalDateTime(
  value: string,
): LocalValueResult<LocalDateTime> {
  if (
    value.length !== 19 ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(value)
  ) {
    return localValueError(
      "invalid_datetime",
      "Use YYYY-MM-DDTHH:MM:SS without a timezone.",
    );
  }
  const date = parseLocalDate(value.slice(0, 10));
  const time = parseLocalTime(value.slice(11, 13) + value.slice(14, 16));
  if (!date.ok || !time.ok) {
    return localValueError(
      "invalid_datetime",
      "Use a valid local date and time.",
    );
  }
  return LocalDateTime.fromParts(
    date.value,
    time.value,
    Number(value.slice(17, 19)),
  );
}

export function formatLocalDateTime(datetime: LocalDateTime): string {
  return `${formatLocalDate(datetime.date)}T${toNativeTimeInput(datetime.time)}:${String(datetime.second).padStart(2, "0")}`;
}

/** A wire-format civil value as a date and a clock: "Jan 10, 2027", "1500". */
function displayParts(value: string) {
  const parsed = parseLocalDateTime(value);
  if (!parsed.ok) return null;
  // Shift times have minute precision. Preserve any nonzero seconds in findings.
  const { second } = parsed.value;
  return {
    date: displayLocalDate(value.slice(0, 10)),
    clock:
      value.slice(11, 13) +
      value.slice(14, 16) +
      (second ? value.slice(16) : ""),
  };
}

/** Display a civil value without timezone conversion: "Jan 10, 2027 1500". */
export function displayLocalDateTime(value: string): string {
  const parts = displayParts(value);
  return parts ? `${parts.date} ${parts.clock}` : "Invalid local datetime";
}

/** "Jan 10, 2027 1500–2330", or both dates when it ends on another day. */
export function displayShiftInterval(shift: {
  actual_start_datetime: string;
  actual_end_datetime: string;
}) {
  const start = displayParts(shift.actual_start_datetime);
  const end = displayParts(shift.actual_end_datetime);
  return start && start.date === end?.date
    ? `${start.date} ${start.clock}–${end.clock}`
    : `${displayLocalDateTime(shift.actual_start_datetime)} – ${displayLocalDateTime(shift.actual_end_datetime)}`;
}

/** Local civil minutes, independent of UTC offsets and daylight-saving changes. */
export function wallClockMinutes(value: string) {
  const parsed = parseLocalDateTime(value);
  if (!parsed.ok) return null;
  const { date, time } = parsed.value;
  return localDateOrdinal(date) * 1440 + localTimeMinutes(time);
}

/** Native controls may omit seconds; omitted seconds are explicitly zero. */
export function fromNativeDateTimeInput(
  value: string,
): LocalValueResult<LocalDateTime> {
  return parseLocalDateTime(value.length === 16 ? value + ":00" : value);
}
