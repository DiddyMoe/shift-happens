import { localValueError, type LocalValueResult } from "./localValueResult.ts";

/** A validated local clock time with minute precision. */
export class LocalTime {
  readonly hour: number;
  readonly minute: number;

  private constructor(hour: number, minute: number) {
    this.hour = hour;
    this.minute = minute;
    Object.freeze(this);
  }

  static fromParts(hour: number, minute: number): LocalValueResult<LocalTime> {
    if (
      !Number.isInteger(hour) ||
      hour < 0 ||
      hour > 23 ||
      !Number.isInteger(minute) ||
      minute < 0 ||
      minute > 59
    ) {
      return localValueError(
        "invalid_time",
        "Use a time from 0000 through 2359.",
      );
    }
    return { ok: true, value: new LocalTime(hour, minute) };
  }
}

export function parseLocalTime(value: string): LocalValueResult<LocalTime> {
  if (value.length !== 4 || !/^[0-9]{4}$/.test(value)) {
    return localValueError("invalid_time", "Use a local time in HHMM format.");
  }
  return LocalTime.fromParts(
    Number(value.slice(0, 2)),
    Number(value.slice(2, 4)),
  );
}

export function formatLocalTime(time: LocalTime): string {
  return `${String(time.hour).padStart(2, "0")}${String(time.minute).padStart(2, "0")}`;
}

/** Minutes past midnight as "HH:MM", wrapped into one day. */
export function minutesClock(minutes: number) {
  const time = ((minutes % 1440) + 1440) % 1440;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(Math.floor(time / 60))}:${pad(time % 60)}`;
}

export function localTimeMinutes(time: LocalTime): number {
  return time.hour * 60 + time.minute;
}

export function toNativeTimeInput(time: LocalTime): string {
  const canonical = formatLocalTime(time);
  return canonical.slice(0, 2) + ":" + canonical.slice(2, 4);
}

/** Parses common 24-hour and shorthand clock inputs ("0700", "7:00", "1930",
 * "7a", "7:30p") into canonical 4-digit "HHMM", or null when invalid. */
export function parseFlexibleTime(raw: string): string | null {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  const meridiemMatch = trimmed.match(
    /^(\d{1,2})(?::?(\d{2}))?\s*(a|am|p|pm)$/,
  );
  if (meridiemMatch) {
    let hour = Number(meridiemMatch[1]);
    const minute = meridiemMatch[2] ? Number(meridiemMatch[2]) : 0;
    const isPm = meridiemMatch[3]!.startsWith("p");
    if (hour < 1 || hour > 12 || minute > 59) return null;
    if (hour === 12) hour = isPm ? 12 : 0;
    else if (isPm) hour += 12;
    const parsed = LocalTime.fromParts(hour, minute);
    return parsed.ok ? formatLocalTime(parsed.value) : null;
  }
  const colonMatch = trimmed.match(/^(\d{1,2}):(\d{2})$/);
  if (colonMatch) {
    const parsed = LocalTime.fromParts(
      Number(colonMatch[1]),
      Number(colonMatch[2]),
    );
    return parsed.ok ? formatLocalTime(parsed.value) : null;
  }
  if (/^\d{4}$/.test(trimmed)) {
    const parsed = parseLocalTime(trimmed);
    return parsed.ok ? formatLocalTime(parsed.value) : null;
  }
  if (/^\d{3}$/.test(trimmed)) {
    const parsed = LocalTime.fromParts(
      Number(trimmed.slice(0, 1)),
      Number(trimmed.slice(1, 3)),
    );
    return parsed.ok ? formatLocalTime(parsed.value) : null;
  }
  if (/^\d{1,2}$/.test(trimmed)) {
    const parsed = LocalTime.fromParts(Number(trimmed), 0);
    return parsed.ok ? formatLocalTime(parsed.value) : null;
  }
  return null;
}
