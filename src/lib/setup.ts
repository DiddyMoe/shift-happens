import { mondayFirst as weekdays, shortMonths } from "./calendar";
import { listEmployees } from "./employees";
import { describeError } from "./errors";
import { commandOutcome, getGenerationReadiness } from "./generation";
import { readHolidayCollisions } from "./holidays";
import { getSettings, readCommandResult, type ErrorCode } from "./ipc";
import {
  addLocalDays,
  calendarMonthRange,
  localToday,
  formatLocalDate,
  parseLocalDate,
} from "./localDate";
import { listCoverageTemplates } from "./positionsCoverage";
import { listShiftTemplates } from "./shiftTemplates";

type SetupState = "ok" | "warn" | "blocking";
export interface SetupItem {
  readonly key:
    "settings" | "employees" | "shift_templates" | "coverage" | "holidays";
  readonly title: string;
  readonly path: string;
  readonly detail: string;
  readonly state: SetupState;
  readonly tag: string;
}

/** What to do next: what blocks a draft first, then the rest in order. */
export const nextSetupItem = (items: readonly SetupItem[]) =>
  items.find((item) => item.state === "blocking") ??
  items.find((item) => item.state !== "ok");

/**
 * What a manager still needs before building a useful draft. Readiness is
 * checked for the current calendar month, whatever dates the draft gets;
 * include the entire month in the holiday check, even after it has started.
 */
export async function loadSetupStatus(
  today = localToday(),
): Promise<readonly SetupItem[]> {
  const parsedToday = parseLocalDate(today);
  const yearAhead = parsedToday.ok
    ? addLocalDays(parsedToday.value, 365)
    : null;
  const month = calendarMonthRange(today.slice(0, 7));
  if (!month.ok || !yearAhead?.ok)
    throw new Error("Today's date could not be read.");
  const [templates, coverage, readiness, collisions] = await Promise.all([
    listShiftTemplates("active"),
    listCoverageTemplates("active"),
    getGenerationReadiness(month.value.start_date, month.value.end_date),
    readHolidayCollisions({
      kind: "range",
      start_date: month.value.start_date,
      end_date: formatLocalDate(yearAhead.value),
    }),
  ]);
  const templateCount = readCommandResult(templates).length;
  const defaults = new Set(
    readCommandResult(coverage)
      .filter((template) => template.is_default)
      .map((template) => template.day_type),
  );
  const defaultCount = weekdays.filter((day) => defaults.has(day)).length;
  const collisionCount = readCommandResult(collisions).collision_count;
  const ready = commandOutcome(readiness);
  const blocker: ErrorCode | null = ready.error?.code ?? null;
  const anchorRequired =
    blocker === "two_week_anchor_required" ||
    (ready.data?.two_week_anchor_required ?? false);
  const coverageBlocked =
    blocker?.startsWith("coverage_") ||
    blocker === "invalid_required_count" ||
    blocker === "duplicate_planned_slot";
  const coverageDate = coverageBlocked && ready.error?.context.key;
  // These limit the size of one draft. A shorter one can still be built, so
  // nothing is missing in the setup.
  const limit = ready.error?.context.limit_kind;
  const monthTooLarge =
    limit === "candidate_evaluations" || limit === "planned_slots";
  if (
    ready.error &&
    !coverageBlocked &&
    !monthTooLarge &&
    blocker !== "holiday_collision" &&
    blocker !== "two_week_anchor_required"
  ) {
    throw new Error(describeError(ready.error));
  }
  // Readiness already counted active staff and read the pay period setting.
  // Only blocked previews lack those details.
  const { active_employee_count: employeeCount, two_week_anchor_date: anchor } =
    ready.data ?? (await blockedSetupDetails());
  const { year, month: lastMonth, day } = yearAhead.value;
  const windowLabel = `from this month through ${shortMonths[lastMonth - 1]} ${day}, ${year}`;
  return [
    {
      key: "settings",
      title: "Rules",
      path: "/settings",
      detail: anchor
        ? "The start of the work week and of the pay period are set."
        : anchorRequired
          ? "Set the first day of a pay period before you build a draft."
          : "Set the day your work week starts and the first day of a pay period.",
      state: anchor ? "ok" : anchorRequired ? "blocking" : "warn",
      tag: anchor
        ? "Ready"
        : anchorRequired
          ? "Required"
          : "Pay period not set",
    },
    {
      key: "employees",
      title: "People",
      path: "/employees",
      detail:
        employeeCount > 0
          ? `${employeeCount} active ${employeeCount === 1 ? "person" : "people"}.`
          : "Add your people so a new draft can give them shifts.",
      state: employeeCount > 0 ? "ok" : "warn",
      tag: employeeCount > 0 ? "Configured" : "Add staff",
    },
    {
      key: "shift_templates",
      title: "Shifts",
      path: "/shift-templates",
      detail:
        templateCount > 0
          ? `${templateCount} active ${templateCount === 1 ? "shift" : "shifts"} ready.`
          : "Add the shift times your department schedules.",
      state: templateCount > 0 ? "ok" : "warn",
      tag: templateCount > 0 ? "Configured" : "None active",
    },
    {
      key: "coverage",
      title: "Weekly needs",
      path:
        coverageDate && parseLocalDate(coverageDate).ok
          ? `/positions-coverage?date=${coverageDate}`
          : "/positions-coverage",
      detail: coverageBlocked
        ? (ready.error?.message ?? "Review how many people each day needs.")
        : `${defaultCount} of 7 weekdays say how many people they need.`,
      state: coverageBlocked ? "blocking" : defaultCount < 7 ? "warn" : "ok",
      tag: coverageBlocked ? "Required" : `${defaultCount}/7 days`,
    },
    {
      key: "holidays",
      title: "Holidays",
      path: "/holidays",
      detail:
        collisionCount === 0
          ? `No overlapping holidays ${windowLabel}.`
          : `${collisionCount} ${collisionCount === 1 ? "date has" : "dates have"} overlapping holidays ${windowLabel}.`,
      state:
        blocker === "holiday_collision"
          ? "blocking"
          : collisionCount > 0
            ? "warn"
            : "ok",
      tag:
        blocker === "holiday_collision"
          ? "Required"
          : collisionCount === 0
            ? "Ready"
            : `${collisionCount} ${collisionCount === 1 ? "overlap" : "overlaps"}`,
    },
  ];
}

async function blockedSetupDetails() {
  const [employees, settings] = await Promise.all([
    listEmployees("active", null, "", { omit_notes: true }),
    getSettings(),
  ]);
  const anchor = readCommandResult(settings).find(
    (setting) => setting.key === "two_week_period_anchor_date",
  )?.value;
  return {
    active_employee_count: readCommandResult(employees).length,
    two_week_anchor_date: anchor?.kind === "date" ? anchor.value : null,
  };
}
