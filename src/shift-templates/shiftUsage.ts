import { mondayFirst, weekdayLabels } from "../lib/calendar";
import { readCommandResult } from "../lib/ipc";
import {
  listCoverageItems,
  listCoverageTemplates,
  listPositions,
} from "../lib/positionsCoverage";

/** How often the weekly needs ask for one shift, and for whom. */
export interface ShiftUse {
  /** 0 when no normal week asks for it. */
  readonly perWeek: number;
  /** "T3, Mon to Fri" */
  readonly where: string;
  /** Only plans a weekday doesn't use ask for it. New drafts leave it out, but
   * it can't be archived while it is in one. */
  readonly alternativesOnly?: boolean;
}
export interface WeeklyUsage {
  readonly total: number;
  /** Has no entry for a shift that no plan asks for. */
  readonly shifts: ReadonlyMap<string, ShiftUse>;
}

const dayName = (day: number) => weekdayLabels[mondayFirst[day]!].slice(0, 3);
const andList = (words: readonly string[]) => words.join(" and ");

/** Days of the week in words. `days` counts from Monday and is in order. */
function describeDays(days: readonly number[]): string {
  const [first = 0] = days;
  const last = days.at(-1) ?? first;
  if (days.length === 7) return "every day";
  if (days.length > 2 && last - first === days.length - 1)
    return `${dayName(first)} to ${dayName(last)}`;
  if (days.length > 4)
    return `except ${andList([0, 1, 2, 3, 4, 5, 6].filter((day) => !days.includes(day)).map(dayName))}`;
  const names = days.map(dayName);
  return days.length === 2 ? andList(names) : names.join(" ");
}

function describeUse(counts: ReadonlyMap<string, readonly number[]>) {
  // Days that need the same number of people read as one phrase.
  const parts = [...counts].flatMap(([label, perDay]) =>
    [...new Set(perDay.filter((count) => count > 0))].map((count) => ({
      label: count > 1 ? `${label} ×${count}` : label,
      days: describeDays(
        perDay.flatMap((needed, day) => (needed === count ? [day] : [])),
      ),
    })),
  );
  const [only] = parts;
  if (only && parts.length === 1 && !/^e/.test(only.days))
    return `${only.label}, ${only.days}`;
  return parts.map(({ label, days }) => `${label} ${days}`).join(", ");
}

/** Reads what each day of the week needs and adds it up per shift. */
export async function loadWeeklyUsage(): Promise<WeeklyUsage> {
  const [templates, positions] = await Promise.all([
    listCoverageTemplates("active").then(readCommandResult),
    listPositions("all").then(readCommandResult),
  ]);
  const lists = await Promise.all(
    templates.map(async (plan) => ({
      plan,
      items: readCommandResult(await listCoverageItems(plan.id, "active")),
    })),
  );
  let total = 0;
  const holidays = new Set<string>();
  const alternatives = new Set<string>();
  const byShift = new Map<string, Map<string, number[]>>();
  const ordered = [...positions].sort((a, b) => a.sort_order - b.sort_order);
  for (const position of ordered) {
    for (const { plan, items } of lists) {
      for (const item of items) {
        if (item.shift_position_id !== position.id) continue;
        // A holiday may name any holiday plan, a weekday only uses its default.
        if (plan.day_type === "holiday_custom") {
          holidays.add(item.shift_template_id);
          continue;
        }
        if (!plan.is_default) {
          alternatives.add(item.shift_template_id);
          continue;
        }
        const day = mondayFirst.indexOf(plan.day_type);
        total += item.required_count;
        const label =
          item.display_label ?? position.display_label ?? position.name;
        const labels =
          byShift.get(item.shift_template_id) ?? new Map<string, number[]>();
        byShift.set(item.shift_template_id, labels);
        const perDay = labels.get(label) ?? [0, 0, 0, 0, 0, 0, 0];
        labels.set(label, perDay);
        perDay[day] = (perDay[day] ?? 0) + item.required_count;
      }
    }
  }
  // Each later loop replaces the weaker use that an earlier one found.
  const shifts = new Map<string, ShiftUse>();
  for (const id of alternatives)
    shifts.set(id, {
      perWeek: 0,
      where: "Alternative plans only",
      alternativesOnly: true,
    });
  for (const id of holidays)
    shifts.set(id, { perWeek: 0, where: "Holidays only" });
  for (const [id, labels] of byShift)
    shifts.set(id, {
      perWeek: [...labels.values()].flat().reduce((sum, n) => sum + n, 0),
      where: describeUse(labels),
    });
  return { total, shifts };
}
