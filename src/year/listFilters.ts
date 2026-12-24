import { moveDate } from "../lib/localDate";
import type { Schedule } from "../lib/schedules";
import type { Reminder } from "./yearPlan";

/** The `show` values in the address. Links elsewhere use them. */
export type ListFilter =
  "all" | "non_archived" | "draft" | "due" | "awaiting" | "final" | "archived";

export const listFilters: readonly { value: ListFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "non_archived", label: "Active" },
  { value: "draft", label: "Drafts" },
  { value: "due", label: "Due soon" },
  { value: "awaiting", label: "Awaiting publication" },
  { value: "final", label: "Final" },
  { value: "archived", label: "Archived" },
];

/** Drafts whose publish target passed or comes within a week, until they end. */
function isDue(schedule: Schedule, reminder: Reminder, today: string) {
  if (reminder.kind !== "on" || schedule.status !== "draft") return false;
  const target = moveDate(schedule.start_date, -reminder.lead);
  return (
    target !== "" &&
    target <= (moveDate(today, 7) || "9999-12-31") &&
    schedule.end_date >= today
  );
}

export function inFilter(
  schedule: Schedule,
  filter: ListFilter,
  reminder: Reminder,
  today: string,
) {
  if (filter === "all") return true;
  if (schedule.archived_at) return filter === "archived";
  switch (filter) {
    case "archived":
      return false;
    case "non_archived":
      return true;
    case "due":
      return isDue(schedule, reminder, today);
    case "awaiting":
      return schedule.status === "final" && !schedule.published_on;
    case "draft":
    case "final":
      return schedule.status === filter;
  }
}
