import { assignmentsInRange, isOpen, positionLabel } from "../lib/board";
import type { TimeOfDay } from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import type { AssignmentIssue } from "../lib/validation";

export interface PeriodCoverage {
  total: number;
  filled: number;
  open: number;
  errors: number;
}

export interface DayCoverage {
  total: number;
  filled: number;
  open: number;
  holiday: string | null;
  firstOpen: Assignment | null;
  errors: number;
  warnings: number;
  firstError: Assignment | null;
  firstWarning: Assignment | null;
  slotTones: ("ok" | "warn" | "error")[];
  periods: Record<TimeOfDay, PeriodCoverage>;
  /** Short EID shortfall callout for the day header (e.g., "-1 RN Night"). */
  shortfallHint: string | null;
  /** Full Day / Eve / Night breakdown for hover tooltip. */
  periodSummary: string;
}

const PERIOD_LABELS: Record<TimeOfDay, string> = {
  day: "Day",
  evening: "Eve",
  night: "Night",
};

// Compute from the unfiltered roster so row filters never hide coverage gaps.
export function boardCoverage(
  assignments: readonly Assignment[],
  visibleDateStrings: readonly string[],
  issueDetails: ReadonlyMap<string, AssignmentIssue> | undefined,
  showTicks: boolean,
) {
  const map = new Map<string, DayCoverage>();
  const openRolesByDay = new Map<string, Map<string, number>>();
  for (const d of visibleDateStrings) {
    map.set(d, {
      total: 0,
      filled: 0,
      open: 0,
      holiday: null,
      firstOpen: null,
      errors: 0,
      warnings: 0,
      firstError: null,
      firstWarning: null,
      slotTones: [],
      periods: {
        day: { total: 0, filled: 0, open: 0, errors: 0 },
        evening: { total: 0, filled: 0, open: 0, errors: 0 },
        night: { total: 0, filled: 0, open: 0, errors: 0 },
      },
      shortfallHint: null,
      periodSummary: "",
    });
    openRolesByDay.set(d, new Map());
  }
  for (const a of assignmentsInRange(
    assignments,
    visibleDateStrings[0],
    visibleDateStrings.at(-1),
  )) {
    const bucket = map.get(a.schedule_date);
    if (!bucket) continue;
    bucket.holiday ??= a.holiday_name_snapshot;
    bucket.total += 1;
    const periodKey: TimeOfDay = a.shift_night_snapshot
      ? "night"
      : a.shift_category_snapshot;
    const period = bucket.periods[periodKey];
    period.total += 1;

    const severity = issueDetails?.get(a.id)?.severity;
    if (severity === "error") {
      bucket.errors++;
      period.errors++;
      bucket.firstError ??= a;
    }
    if (severity === "warning") {
      bucket.warnings++;
      bucket.firstWarning ??= a;
    }
    const open = isOpen(a);
    if (showTicks)
      bucket.slotTones.push(
        severity === "error" ? "error" : open || severity ? "warn" : "ok",
      );
    if (open) {
      bucket.open += 1;
      period.open += 1;
      bucket.firstOpen ??= a;
      const roles = openRolesByDay.get(a.schedule_date);
      if (roles) {
        const label = positionLabel(a);
        roles.set(label, (roles.get(label) ?? 0) + 1);
      }
    } else {
      bucket.filled += 1;
      period.filled += 1;
    }
  }
  for (const [date, bucket] of map) {
    const { slotTones } = bucket;
    const count = slotTones.length;
    if (count > 12) {
      let start = 0;
      for (let i = 0; i < 12; i++) {
        const end = Math.floor(((i + 1) * count) / 12);
        let tone: (typeof slotTones)[number] = "ok";
        for (let j = start; j < end; j++) {
          if (slotTones[j] === "error") {
            tone = "error";
            break;
          }
          if (slotTones[j] === "warn") tone = "warn";
        }
        slotTones[i] = tone;
        start = end;
      }
      slotTones.length = 12;
    }
    const parts: string[] = [];
    for (const key of ["day", "evening", "night"] as const) {
      const p = bucket.periods[key];
      if (p.total > 0)
        parts.push(`${PERIOD_LABELS[key]} ${p.filled}/${p.total}`);
    }
    bucket.periodSummary = parts.join(" · ");
    if (bucket.errors > 0) {
      bucket.shortfallHint = `${bucket.errors} blocker${bucket.errors === 1 ? "" : "s"}`;
    } else if (bucket.open > 0) {
      const roles = [...(openRolesByDay.get(date)?.entries() ?? [])].sort(
        (a, b) => b[1] - a[1],
      );
      if (roles.length === 1) {
        const [role, n] = roles[0]!;
        bucket.shortfallHint = `−${n} ${role}`;
      } else if (roles.length > 1) {
        bucket.shortfallHint = `−${bucket.open} open (${roles[0]![0]} +${roles.length - 1})`;
      }
    }
  }
  return map;
}
