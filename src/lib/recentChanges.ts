import { positionLabel } from "./board";
import type { TimeOfDay } from "./employees";
import { readCommandResult, type CommandResult } from "./ipc";
import { readPreference, writePreference } from "./preferences";
import {
  savedKind,
  type EditorAction,
  type EditorOutcome,
} from "./scheduleEditor";
import { listSchedules, type Assignment, type Schedule } from "./schedules";
import { TIMES_OF_DAY, timeOfDayOf } from "./timeOfDay";

/** The last edits made to a schedule, kept on this computer so the Inbox can
 * show where work stopped after the app was closed. They hold ids, dates and
 * position codes only. Names are looked up when they are shown, and a shift's
 * note is never kept. */

const changeKinds = [
  "opened",
  "assigned",
  "swapped",
  "paired",
  "added",
  "removed",
  "locked",
  "unlocked",
  "undone",
  "redone",
] as const;
export type ChangeKind = (typeof changeKinds)[number];

export interface ChangedShift {
  readonly id: string;
  readonly code: string;
  readonly date: string;
  readonly time: TimeOfDay;
  /** Who had the shift after the change. Null when it was open. */
  readonly personId: string | null;
}
export interface RecentChange {
  readonly kind: ChangeKind;
  readonly scheduleId: string;
  readonly shift: ChangedShift;
  /** The second shift of a swap or a paired change. */
  readonly other: ChangedShift | null;
  /** Who a shift was taken from when it was marked open. */
  readonly takenFrom: string | null;
  /** When it was saved, in milliseconds: the time the save gave its schedule,
   * so the two can be compared. */
  readonly at: number;
}

const STORAGE_KEY = "shifthappens.recentChanges";
const KEEP = 8;

type SavedShift = Omit<Assignment, "operational_day_label">;
type SavedCommand =
  | {
      readonly kind: "edit";
      readonly previousId: string | null;
      readonly request: { action: EditorAction };
    }
  | {
      readonly kind: "replay";
      readonly request: { direction: "undo" | "redo" };
    }
  | { readonly kind: "swap" | "pair" | "add" };

function changeKind(command: SavedCommand): ChangeKind | null {
  switch (command.kind) {
    case "edit":
      switch (command.request.action.kind) {
        case "assign":
          return "assigned";
        case "open":
          return "opened";
        case "lock":
          return "locked";
        case "unlock":
          return "unlocked";
        case "note":
          return null;
      }
      break;
    case "replay":
      return command.request.direction === "undo" ? "undone" : "redone";
    case "swap":
      return "swapped";
    case "pair":
      return "paired";
    case "add":
      return "added";
  }
}

function changedShift(row: SavedShift): ChangedShift {
  return {
    id: row.id,
    code: positionLabel(row),
    date: row.schedule_date,
    time: timeOfDayOf(row),
    personId: row.open_shift ? null : row.assigned_employee_id,
  };
}

function keep(change: RecentChange) {
  const ids = new Set([change.shift.id, change.other?.id]);
  const others = readRecentChanges().filter(
    (earlier) =>
      !ids.has(earlier.shift.id) &&
      // Locking a whole week is many saves. One line stands for all of them.
      !(
        (change.kind === "locked" || change.kind === "unlocked") &&
        earlier.kind === change.kind
      ),
  );
  writePreference(
    STORAGE_KEY,
    JSON.stringify([change, ...others].slice(0, KEEP)),
  );
}

/** Remembers a saved edit. A note, also one that Undo or Redo stepped through,
 * and a save that changed nothing are skipped. */
export function rememberChange(
  command: SavedCommand,
  result: CommandResult<EditorOutcome>,
) {
  const kind = changeKind(command);
  if (!kind || result.status !== "success") return;
  if (savedKind(result.data) === "note") return;
  const { schedule, assignment, secondary_assignment } = result.data;
  keep({
    kind,
    scheduleId: schedule.id,
    shift: changedShift(assignment),
    other: secondary_assignment && changedShift(secondary_assignment),
    takenFrom:
      command.kind === "edit" && kind === "opened" ? command.previousId : null,
    at: Date.parse(schedule.updated_at),
  });
}

/** `schedule` is the one the removal returned. */
export function rememberRemoval(row: Assignment, schedule: Schedule) {
  keep({
    kind: "removed",
    scheduleId: schedule.id,
    shift: changedShift(row),
    other: null,
    takenFrom: null,
    at: Date.parse(schedule.updated_at),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isChangedShift(value: unknown): value is ChangedShift {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.code === "string" &&
    typeof value.date === "string" &&
    TIMES_OF_DAY.some((time) => time === value.time) &&
    (value.personId === null || typeof value.personId === "string")
  );
}

function isRecentChange(value: unknown): value is RecentChange {
  return (
    isRecord(value) &&
    changeKinds.some((kind) => kind === value.kind) &&
    typeof value.scheduleId === "string" &&
    typeof value.at === "number" &&
    isChangedShift(value.shift) &&
    (value.other === null || isChangedShift(value.other)) &&
    (value.takenFrom === null || typeof value.takenFrom === "string")
  );
}

/** After a restore, forgets the edits that the restored schedules don't hold.
 * Every edit moves its schedule's time on, so an edit later than that time is
 * not in the schedule. */
export async function forgetLostChanges() {
  const changes = readRecentChanges();
  if (!changes.length) return;
  const schedules = readCommandResult(await listSchedules("all"));
  const times = new Map(
    schedules.map(({ id, updated_at }) => [id, Date.parse(updated_at)]),
  );
  const kept = changes.filter(
    ({ scheduleId, at }) => at <= (times.get(scheduleId) ?? at),
  );
  if (kept.length < changes.length)
    writePreference(STORAGE_KEY, JSON.stringify(kept));
}

/** Newest first, one per shift. Anything unreadable is left out. */
export function readRecentChanges(): readonly RecentChange[] {
  const stored = readPreference(STORAGE_KEY);
  if (!stored) return [];
  try {
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(isRecentChange) : [];
  } catch {
    return [];
  }
}
