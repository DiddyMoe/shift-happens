import {
  addLocalDays,
  formatLocalDate,
  parseLocalDate,
} from "../lib/localDate";
import type { Schedule } from "../lib/schedules";

export function moveDate(date: string, days: number) {
  const parsed = parseLocalDate(date);
  if (!parsed.ok) return "";
  const moved = addLocalDays(parsed.value, days);
  return moved.ok ? formatLocalDate(moved.value) : "";
}

export function planLabel(plan: Schedule) {
  return (
    plan.name +
    " · " +
    plan.start_date +
    " – " +
    plan.end_date +
    (plan.archived_at ? " · Archived" : "")
  );
}
