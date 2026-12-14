import { assignmentsInRange, isOpen } from "../lib/board";
import type { Assignment } from "../lib/schedules";
import type { AssignmentIssue } from "../lib/validation";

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
}

// Compute from the unfiltered roster so row filters never hide coverage gaps.
export function boardCoverage(
  assignments: readonly Assignment[],
  visibleDateStrings: readonly string[],
  issueDetails: ReadonlyMap<string, AssignmentIssue> | undefined,
  showTicks: boolean,
) {
  const map = new Map<string, DayCoverage>();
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
    });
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
    const severity = issueDetails?.get(a.id)?.severity;
    if (severity === "error") {
      bucket.errors++;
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
      bucket.firstOpen ??= a;
    } else {
      bucket.filled += 1;
    }
  }
  // Keep at most twelve ticks per day. Collapse in place once per
  // coverage change, so filtering and drag previews reuse the same ticks.
  for (const { slotTones } of map.values()) {
    const count = slotTones.length;
    if (count <= 12) continue;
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
  return map;
}
