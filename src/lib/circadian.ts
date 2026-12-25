import { timeOfDayOf } from "./timeOfDay";
import type { Assignment } from "./schedules";

export type BridgeSeverity = "safe" | "quick" | "whiplash";

export interface ShiftBridge {
  readonly fromId: string;
  readonly toId: string;
  readonly restMinutes: number;
  readonly severity: BridgeSeverity;
  readonly flipLabel: string | null;
}

export interface StaffCircadianProfile {
  /** 0 (severely strained) to 100 (well rested) */
  readonly recoveryScore: number;
  readonly level: "steady" | "watch" | "strained";
  readonly quickTurnarounds: number;
  readonly circadianFlips: number;
  readonly consecutiveNightsMax: number;
  readonly woclShifts: number;
  /** Keyed by the incoming shift id (`toId`). */
  readonly bridgesByShift: ReadonlyMap<string, ShiftBridge>;
}

function parseMinutes(iso: string): number {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return NaN;
  const ms = Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
  );
  return Math.round(ms / 60_000);
}

/** True when a shift overlaps the Window of Circadian Low (02:00 to 06:00). */
export function touchesWocl(row: Assignment): boolean {
  const startMin = parseMinutes(row.actual_start_datetime);
  const endMin = parseMinutes(row.actual_end_datetime);
  if (
    !Number.isFinite(startMin) ||
    !Number.isFinite(endMin) ||
    endMin <= startMin
  )
    return row.shift_night_snapshot;
  const dayStart = Math.floor(startMin / 1440) * 1440;
  for (let d = dayStart; d <= endMin; d += 1440) {
    const woclStart = d + 120; // 02:00
    const woclEnd = d + 360; // 06:00
    if (startMin < woclEnd && endMin > woclStart) return true;
  }
  return false;
}

export function formatRestHours(minutes: number): string {
  const hrs = Math.round((minutes / 60) * 10) / 10;
  return Number.isInteger(hrs) ? `${hrs}h` : `${hrs.toFixed(1)}h`;
}

/**
 * Evaluates inter-shift recovery bridges, circadian flips (Day <-> Night),
 * WOCL exposure, and a 0-100 Recovery Battery score for one staff member.
 */
export function evaluateStaffCircadian(
  shifts: readonly Assignment[],
  minRestMinutes = 660,
): StaffCircadianProfile {
  const ordered = shifts
    .filter((s) => !s.open_shift)
    .map((s) => ({
      row: s,
      start: parseMinutes(s.actual_start_datetime),
      end: parseMinutes(s.actual_end_datetime),
      tod: timeOfDayOf(s),
    }))
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end))
    .sort((a, b) => a.start - b.start);

  const bridgesByShift = new Map<string, ShiftBridge>();
  let quickTurnarounds = 0;
  let circadianFlips = 0;
  let woclShifts = 0;
  let nightRun = 0;
  let consecutiveNightsMax = 0;
  let prevNightDate: number | null = null;

  for (let i = 0; i < ordered.length; i++) {
    const cur = ordered[i]!;
    if (touchesWocl(cur.row)) woclShifts++;

    if (cur.tod === "night") {
      const curDay = Math.floor(cur.start / 1440);
      if (prevNightDate !== null && curDay - prevNightDate <= 1) {
        nightRun++;
      } else {
        nightRun = 1;
      }
      prevNightDate = curDay;
      if (nightRun > consecutiveNightsMax) consecutiveNightsMax = nightRun;
    } else {
      nightRun = 0;
      prevNightDate = null;
    }

    if (i === 0) continue;
    const prev = ordered[i - 1]!;
    const restMinutes = Math.max(0, cur.start - prev.end);
    // Only connect adjacent shifts within 48 hours.
    if (restMinutes > 48 * 60) continue;

    const isFlip =
      (prev.tod === "day" && cur.tod === "night") ||
      (prev.tod === "night" && cur.tod === "day");
    const isQuick = restMinutes < minRestMinutes;

    let severity: BridgeSeverity = "safe";
    let flipLabel: string | null = null;
    if (isFlip && restMinutes < 24 * 60) {
      severity = "whiplash";
      circadianFlips++;
      flipLabel = prev.tod === "day" ? "D→N flip" : "N→D flip";
    } else if (isQuick) {
      severity = "quick";
      quickTurnarounds++;
      flipLabel = `${formatRestHours(restMinutes)} turn`;
    } else if (isFlip) {
      severity = "quick";
      circadianFlips++;
      flipLabel = prev.tod === "day" ? "D→N" : "N→D";
    }

    bridgesByShift.set(cur.row.id, {
      fromId: prev.row.id,
      toId: cur.row.id,
      restMinutes,
      severity,
      flipLabel,
    });
  }

  const penalty =
    quickTurnarounds * 22 +
    circadianFlips * 18 +
    Math.max(0, consecutiveNightsMax - 2) * 14 +
    Math.max(0, woclShifts - 3) * 4;
  const recoveryScore = Math.max(12, Math.min(100, 100 - penalty));
  const level =
    recoveryScore < 55 ? "strained" : recoveryScore < 80 ? "watch" : "steady";

  return {
    recoveryScore,
    level,
    quickTurnarounds,
    circadianFlips,
    consecutiveNightsMax,
    woclShifts,
    bridgesByShift,
  };
}
