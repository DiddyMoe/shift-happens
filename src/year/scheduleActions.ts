import type { Schedule } from "../lib/schedules";

/** What the page can do to a schedule from any of its rows. */
export interface ScheduleActions {
  readonly busy: boolean;
  setCurrent: (schedule: Schedule) => void;
  clearCurrent: () => void;
  open: (kind: "archive" | "reopen" | "details", schedule: Schedule) => void;
  /** Opens the confirmation; nothing is deleted before it. */
  remove: (schedule: Schedule) => void;
  /** "published" also records when staff received an active final. */
  changes: (schedule: Schedule, source: "published" | "final") => void;
  compare: (schedule: Schedule) => void;
}
