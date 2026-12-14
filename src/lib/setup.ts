import { mondayFirst as weekdays } from "./calendar";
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

export type SetupState = "ok" | "warn" | "blocking";
export interface SetupItem {
  readonly key:
    "settings" | "employees" | "shift_templates" | "coverage" | "holidays";
  readonly title: string;
  readonly path: string;
  readonly detail: string;
  readonly state: SetupState;
  readonly tag: string;
}

/**
 * What a manager still needs before generating a useful draft. Readiness is
 * checked for the current calendar month, the default generation range;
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
  if (
    ready.error &&
    !coverageBlocked &&
    blocker !== "holiday_collision" &&
    blocker !== "two_week_anchor_required"
  ) {
    throw new Error(describeError(ready.error));
  }
  // Readiness already counted active staff and read the pay period setting.
  // Only blocked previews lack those details.
  const { active_employee_count: employeeCount, two_week_anchor_date: anchor } =
    ready.data ?? (await blockedSetupDetails());
  const windowLabel = `from ${month.value.start_date} through ${formatLocalDate(yearAhead.value)}`;
  return [
    {
      key: "settings",
      title: "Settings",
      path: "/settings",
      detail: anchor
        ? "Workweek and two-week pay period start are configured."
        : anchorRequired
          ? "Set your two-week pay period start date before generating."
          : "Choose your workweek start and two-week pay period date.",
      state: anchor ? "ok" : anchorRequired ? "blocking" : "warn",
      tag: anchor
        ? "Ready"
        : anchorRequired
          ? "Required"
          : "Pay period not set",
    },
    {
      key: "employees",
      title: "Employees",
      path: "/employees",
      detail:
        employeeCount > 0
          ? `${employeeCount} active ${employeeCount === 1 ? "employee" : "employees"} on file.`
          : "Add your staff so generated drafts can assign shifts automatically.",
      state: employeeCount > 0 ? "ok" : "warn",
      tag: employeeCount > 0 ? "Configured" : "Add staff",
    },
    {
      key: "shift_templates",
      title: "Shift templates",
      path: "/shift-templates",
      detail:
        templateCount > 0
          ? `${templateCount} active shift ${templateCount === 1 ? "template" : "templates"} ready.`
          : "Add the shift times your department schedules.",
      state: templateCount > 0 ? "ok" : "warn",
      tag: templateCount > 0 ? "Configured" : "None active",
    },
    {
      key: "coverage",
      title: "Coverage defaults",
      path:
        coverageDate && parseLocalDate(coverageDate).ok
          ? `/positions-coverage?date=${coverageDate}`
          : "/positions-coverage",
      detail: coverageBlocked
        ? (ready.error?.message ?? "Review daily coverage settings.")
        : `${defaultCount} of 7 weekdays have default staffing coverage.`,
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
