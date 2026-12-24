// The rule check lists one finding per shift, person or week. Many of them can
// come from one fact, so the panel and the review read them by cause instead.
import { positionLabel, shiftClock, type AssignmentIndex } from "../lib/board";
import { formatHours, hoursText } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { plural } from "../lib/text";
import {
  affectedAssignments,
  validationCodeLabel,
  type AcceptedFindings,
  type Finding,
  type HoursBalance,
  type Severity,
  type ValidationCode,
  type ValidationResult,
} from "../lib/validation";
import { boardCellKey, type BoardFocus } from "./boardFocus";

/** In the order they are listed, after errors. */
const CAUSE_KINDS = [
  "data",
  "unchecked",
  "time-off",
  "unavailable",
  "inactive",
  "skill",
  "rest",
  "overlap",
  "run",
  "overtime",
  "maximum",
  "same-day",
  "asked-off",
  "open",
  "hours",
  "shift-count",
  "preference",
  "preferred-availability",
  "weekend-rotation",
  "holiday-group",
  "weekday",
  "other",
] as const;
export type CauseKind = (typeof CAUSE_KINDS)[number];

/** Every code has a place here, so a new one cannot be left out. */
const kindOfCode: Readonly<Record<ValidationCode, CauseKind>> = {
  invalid_schedule_state: "data",
  corrupt_assignment_state: "data",
  duplicate_schedule_slot: "data",
  incomplete_schedule_slots: "data",
  assignment_outside_schedule_range: "data",
  invalid_assignment_interval: "data",
  assignment_paid_time_mismatch: "data",
  lunch_policy_violation: "data",
  missing_reference: "data",
  validation_input_limit_exceeded: "data",
  validation_output_limit_exceeded: "data",
  hard_rule_data_incomplete: "unchecked",
  incomplete_data: "unchecked",
  two_week_anchor_missing: "unchecked",
  approved_pto_conflict: "time-off",
  availability_hard_conflict: "unavailable",
  explicit_availability_missing: "unavailable",
  inactive_or_archived_employee_assigned: "inactive",
  day_shift_ineligible: "skill",
  evening_shift_ineligible: "skill",
  night_shift_ineligible: "skill",
  ortho_or_ineligible: "skill",
  weekend_ineligible: "skill",
  holiday_ineligible: "skill",
  employee_restriction_conflict: "skill",
  shift_template_restriction_conflict: "skill",
  position_restriction_conflict: "skill",
  minimum_rest_violation: "rest",
  recovery_rule_violation: "rest",
  assignment_overlap_conflict: "overlap",
  consecutive_workdays_exceeded: "run",
  overtime_week_exceeded: "overtime",
  maximum_paid_minutes_exceeded: "maximum",
  multiple_shifts_same_day: "same-day",
  requested_pto_overlap: "asked-off",
  open_shift: "open",
  full_time_week_minimum_not_met: "hours",
  part_time_two_week_minimum_not_met: "hours",
  custom_employee_minimum_not_met: "hours",
  preferred_time_mismatch: "preference",
  preferred_availability_not_met: "preferred-availability",
  weekend_rotation_mismatch: "weekend-rotation",
  holiday_group_mismatch: "holiday-group",
  weekday_availability_missing: "weekday",
};

export interface Cause {
  /** The same for as long as the cause itself lasts. */
  readonly id: string;
  readonly kind: CauseKind;
  readonly severity: Severity;
  /** Explained by approved time off, so there is nothing to do. */
  readonly state: "open" | "accepted" | "explained";
  readonly findings: readonly Finding[];
}

function kindOf(finding: Finding): CauseKind {
  // A version mismatch can bring a code this list does not know yet.
  const kind = kindOfCode[finding.code] ?? "other";
  return kind === "hours" && finding.context.metric === "assignment_count"
    ? "shift-count"
    : kind;
}

/** Findings with the same key share a cause. */
function keyOf(kind: CauseKind, finding: Finding): string {
  switch (kind) {
    // Short rest and missing skills always stand alone, one per case.
    case "rest":
      return `${kind}:${affectedAssignments(finding).sort().join(":") || finding.id}`;
    case "skill":
      return `${kind}:${finding.assignment_id ?? finding.id}`;
    case "other":
      return `${kind}:${finding.id}`;
    // These have little in common beyond their kind.
    case "data":
    case "unchecked":
    case "unavailable":
      return `${kind}:${finding.code}`;
    default:
      return kind;
  }
}

/**
 * Every finding, in exactly one cause: errors first, then warnings in the
 * order above, and last what time off explains. Accepted findings make a cause
 * of their own, so one that turns up later shows as open beside them.
 */
export function groupCauses(
  result: ValidationResult,
  accepted: AcceptedFindings,
): Cause[] {
  const explained = new Set(result.checked?.time_off_findings);
  const causes = new Map<string, Cause & { findings: Finding[] }>();
  for (const finding of result.findings) {
    const { severity } = finding;
    const state =
      severity === "error"
        ? "open"
        : explained.has(finding.id)
          ? "explained"
          : accepted.has(finding.id)
            ? "accepted"
            : "open";
    const kind = kindOf(finding);
    const id =
      state === "explained"
        ? `${state}:${kind}`
        : `${state}:${severity}:${keyOf(kind, finding)}`;
    const cause = causes.get(id);
    if (cause) cause.findings.push(finding);
    else causes.set(id, { id, kind, severity, state, findings: [finding] });
  }
  const rank = (cause: Cause) =>
    (cause.severity === "error" ? 0 : cause.state === "explained" ? 200 : 100) +
    CAUSE_KINDS.indexOf(cause.kind);
  // Sorting is stable, so cases of one kind stay in date order.
  return [...causes.values()].sort((a, b) => rank(a) - rank(b));
}

/** Who and what the sentences name. */
export interface CauseNames {
  readonly short: (id: string | null) => string;
  readonly full: (id: string | null) => string;
  readonly shift: (id: string | null) => Assignment | undefined;
}

export function causeNames(roster: AssignmentIndex | undefined): CauseNames {
  const names = roster?.employeeNames ?? new Map<string, string>();
  const short = shortNames(
    Array.from(names, ([id, display_name]) => ({ id, display_name })),
  );
  const full = (id: string | null) => names.get(id ?? "") ?? "Someone";
  return {
    full,
    short: (id) => short.get(id ?? "") ?? full(id),
    shift: (id) => (id ? roster?.get(id) : undefined),
  };
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const amount = (value: unknown) => Number(value) || 0;

/** Each person once, whoever has the most findings first. */
function causePeople(cause: Cause): string[] {
  const counts = new Map<string, number>();
  for (const { employee_id: id } of cause.findings)
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).map(([id]) => id);
}

const andMore = (items: readonly string[], limit: number) =>
  items.length > limit
    ? `${items.slice(0, limit - 1).join(", ")} and ${items.length - limit + 1} more`
    : items.join(", ");

/** "Carmen, Hana and Femi" */
export function nameList(names: readonly string[], limit = 4): string {
  if (names.length > limit) return andMore(names, limit);
  const last = names.at(-1) ?? "";
  return names.length > 1
    ? `${names.slice(0, -1).join(", ")} and ${last}`
    : last;
}

function peopleSummary(cause: Cause, names: CauseNames) {
  const counts = new Map<string, number>();
  for (const { employee_id: id } of cause.findings)
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  return andMore(
    causePeople(cause).map((id) => {
      const times = counts.get(id) ?? 1;
      const name = names.short(id);
      if (times === 1) return name;
      return times === 2 ? `${name} twice` : `${name} ${times} times`;
    }),
    4,
  );
}

/** "Jan 9" */
export const monthDay = (date: string) => dayTitle(date).replace(/^\S+ /u, "");
/** The dates a schedule covers, as "Jan 3 – Jan 30". */
export const scheduleDates = (schedule: {
  start_date: string;
  end_date: string;
}) => `${monthDay(schedule.start_date)} – ${monthDay(schedule.end_date)}`;

/** "OR, Sat Jan 9 0645–1515" */
function shiftText(row: Assignment | undefined, date: string | null) {
  if (row)
    return `${positionLabel(row)}, ${dayTitle(row.schedule_date)} ${shiftClock(row)}`;
  return date ? dayTitle(date) : "";
}

/** "the week of Jan 3" or "the two weeks from Jan 3" */
function periodText({ context }: Finding) {
  const start = monthDay(text(context.period_start));
  return context.period === "two_week"
    ? `the two weeks from ${start}`
    : `the week of ${start}`;
}

const categoryWords: Readonly<Record<string, string>> = {
  day: "days",
  evening: "evenings",
  night: "nights",
};

/** "nights", or empty when the person has no single preferred time. */
export const preferredTime = ({ context }: Finding) =>
  categoryWords[text(context.preferred_category)] ?? "";

/** What one finding says about its person, read after the name. */
export function findingText(finding: Finding, names: CauseNames): string {
  const { context } = finding;
  const row = names.shift(finding.assignment_id);
  const shift = shiftText(row, finding.operational_date);
  switch (kindOf(finding)) {
    case "preference": {
      const wants = preferredTime(finding);
      return wants
        ? `works ${shift}, prefers ${wants}`
        : `works ${shift}, not a time they prefer`;
    }
    case "hours":
      return `has ${formatHours(amount(context.total))} of ${formatHours(amount(context.threshold))} in ${periodText(finding)}`;
    case "shift-count":
      return `has ${amount(context.total)} of ${plural(amount(context.threshold), "shift")} in ${periodText(finding)}`;
    case "overtime":
    case "maximum":
      return `has ${formatHours(amount(context.total))} in ${periodText(finding)}, ${formatHours(amount(context.excess))} over ${formatHours(amount(context.threshold))}`;
    case "run":
      return `works ${plural(amount(context.distinct_operational_days), "day")} in a row from ${dayTitle(text(context.run_start))} to ${dayTitle(text(context.run_end))}. The limit is ${amount(context.threshold)}`;
    case "same-day":
      return `works ${plural(amount(context.shift_count), "shift")} on ${dayTitle(text(context.date))}`;
    case "overlap": {
      const other = names.shift(finding.counterpart_assignment_id);
      return `works ${shift}${other ? ` and ${shiftText(other, null)}` : ""}`;
    }
    case "rest": {
      const other = names.shift(finding.counterpart_assignment_id);
      const [first, second] = [row, other]
        .filter((item) => item !== undefined)
        .sort((a, b) =>
          a.actual_start_datetime.localeCompare(b.actual_start_datetime),
        );
      const between =
        first && second
          ? `${shiftText(first, null)}, then ${shiftText(second, null)}. `
          : "";
      return `${between}${context.recovery ? "This shift needs" : "The minimum is"} ${formatHours(amount(context.required_rest_minutes))}${context.recovery ? " to recover" : ""}, so it is ${formatHours(amount(context.deficit_minutes))} short`;
    }
    default:
      return shift;
  }
}

/** Why one shift is flagged, as a sentence for the panel about that shift. */
function shiftProblemText(finding: Finding, names: CauseNames): string {
  const name = names.short(finding.employee_id);
  switch (kindOf(finding)) {
    case "time-off":
      return `${name} has approved time off then.`;
    case "asked-off":
      return `${name} asked for time off then. It has not been answered yet.`;
    case "unavailable":
      return finding.code === "explicit_availability_missing"
        ? `It is outside the times ${name} can work.`
        : `${name} is not available then.`;
    case "inactive":
      return `${name} is inactive or archived.`;
    case "skill":
      return `${skillTitle(finding, names)}.`;
    case "preference": {
      const wants = preferredTime(finding);
      return wants
        ? `${name} prefers ${wants}.`
        : `It is not a time ${name} prefers.`;
    }
    case "preferred-availability":
      return `It is outside the times ${name} prefers.`;
    case "weekend-rotation":
      return `${name} has this weekend off by rotation.`;
    case "holiday-group":
      return `It is not the turn of ${name}’s group to work this holiday.`;
    case "weekday":
      return `${name} is not set up for weekdays, and their available times do not cover this shift.`;
    case "rest":
      return `${name} has ${formatHours(amount(finding.context.gap_minutes))} between two shifts. ${findingText(finding, names)}.`;
    case "run":
    case "overtime":
    case "maximum":
    case "same-day":
    case "overlap":
    case "hours":
    case "shift-count":
      return `${name} ${findingText(finding, names)}.`;
    default:
      return finding.message;
  }
}

export interface ShiftProblem {
  readonly id: string;
  readonly severity: Severity;
  readonly text: string;
}

/**
 * What a shift that somebody has is flagged for, what needs fixing first.
 * Settled findings do not flag it, as on the board.
 */
export function shiftProblems(
  result: ValidationResult | null,
  settled: ReadonlySet<string>,
  shiftId: string,
  names: CauseNames,
): ShiftProblem[] {
  const problems = (result?.findings ?? [])
    .filter(
      (finding) =>
        finding.code !== "open_shift" &&
        !settled.has(finding.id) &&
        affectedAssignments(finding).includes(shiftId),
    )
    .map((finding) => ({
      id: finding.id,
      severity: finding.severity,
      text: shiftProblemText(finding, names),
    }));
  return [
    ...problems.filter(({ severity }) => severity === "error"),
    ...problems.filter(({ severity }) => severity !== "error"),
  ];
}

function skillTitle(finding: Finding, names: CauseNames) {
  const name = names.short(finding.employee_id);
  const missing = (what: string) => `${name} is not set up for ${what}`;
  const row = names.shift(finding.assignment_id);
  switch (finding.code) {
    case "day_shift_ineligible":
      return missing("day shifts");
    case "evening_shift_ineligible":
      return missing("evening shifts");
    case "night_shift_ineligible":
      return missing("night shifts");
    case "ortho_or_ineligible":
      return missing("ORTHO & OR");
    case "weekend_ineligible":
      return missing("weekends");
    case "holiday_ineligible":
      return missing("holidays");
    case "position_restriction_conflict":
      return `${name} can't work ${row ? positionLabel(row) : "this position"}`;
    case "shift_template_restriction_conflict":
      return `${name} can't work ${row ? row.shift_name_snapshot : "this shift"}`;
    default:
      return `${name} can't work at this time`;
  }
}

/** Hours a week, whatever period the check compared. */
const weekly = (minutes: number, balance: HoursBalance) =>
  (minutes * 7) / balance.days;

/** How far the shifts fall short of the minimums. Null when they do not, or
 * when the two could not be compared. All in minutes a week. */
export function hoursShortage(result: ValidationResult) {
  const balance = result.checked?.hours;
  if (!balance || balance.days <= 0) return null;
  const minimum = weekly(balance.minimum_minutes, balance);
  const shifts = weekly(balance.shift_minutes, balance);
  const short = minimum - shifts;
  if (short <= 0) return null;
  return {
    minimum,
    shifts,
    short,
    /** The whole hours, "33". Null for small amounts. */
    about: short >= 600 ? hoursText(Math.round(short / 60) * 60) : null,
  };
}

export const aboutHours = (shortage: {
  readonly short: number;
  readonly about: string | null;
}) => (shortage.about ? `${shortage.about} h` : formatHours(shortage.short));

/** The share of the whole schedule's shifts at a preferred time, accepted
 * misses included. Rounded down: it never says 100 while one does not match. */
function preferenceShare(result: ValidationResult) {
  const total = result.checked?.preference_shifts ?? 0;
  const misses = result.findings.filter(
    (finding) => kindOf(finding) === "preference",
  ).length;
  return total > 0 && misses <= total
    ? Math.floor(((total - misses) / total) * 100)
    : null;
}

const openLead = (count: number) =>
  count === 1
    ? "You can finalize with an open shift. It prints as open so people can ask for it."
    : "You can finalize with open shifts. They print as open so people can ask for them.";

export interface CauseText {
  /** A short name for lists: "Open shifts". */
  readonly label: string;
  /** Who or when, for lists: "Sat 9, Wed 13". */
  readonly summary: string;
  /** The cause as one sentence. */
  readonly title: string;
  /** The figures behind it. */
  readonly lead: string;
}

/** "Sat 9" */
const weekdayAndDay = (date: string) => {
  const [weekday = "", , day = ""] = dayTitle(date).split(" ");
  return `${weekday} ${day}`;
};

export function causeText(
  cause: Cause,
  result: ValidationResult,
  names: CauseNames,
): CauseText {
  const { findings, kind } = cause;
  const first = findings[0]!;
  const n = findings.length;
  const people = causePeople(cause);
  const name = names.short(first.employee_id);
  const who = peopleSummary(cause, names);
  // "3 people are" or, for one, "Ben is"
  const subject = (one: string, many: string) =>
    people.length === 1
      ? `${name} ${one}`
      : `${plural(people.length, "person", "people")} ${many}`;
  const shifts = (one: string, many: string) =>
    `${plural(n, "shift")} ${n === 1 ? one : many}`;
  // Cases that stand alone say when, so two of one person can be told apart.
  const day = first.operational_date && dayTitle(first.operational_date);
  const onDay = (title: string) => (day ? `${title}, ${day}` : title);
  const { message } = first;

  if (cause.state === "explained")
    return {
      label: "Explained by time off",
      summary: who,
      title: `${n} ${n === 1 ? "is" : "are"} explained by time off`,
      lead: `${nameList(people.map(names.short))} ${people.length === 1 ? "is" : "are"} under their minimum in a week when they have approved time off. Nothing to do.`,
    };

  switch (kind) {
    case "open":
      return {
        label: "Open shifts",
        summary: andMore(
          [
            ...new Set(
              findings.map((f) => weekdayAndDay(f.operational_date ?? "")),
            ),
          ],
          5,
        ),
        title: shifts("is still open", "are still open"),
        lead: openLead(n),
      };
    case "hours": {
      const shortage = hoursShortage(result);
      const balance = result.checked?.hours;
      return {
        label: "Hours under a minimum",
        summary: shortage ? "One cause: too few shifts" : who,
        title: shortage
          ? "There are not enough hours to go round"
          : subject(
              "is under their minimum hours",
              "are under their minimum hours",
            ),
        lead: shortage
          ? `Weekly minimums add up to ${formatHours(shortage.minimum)}. The shifts add up to ${formatHours(shortage.shifts)}. About ${aboutHours(shortage)} a week stays short, whoever works what.`
          : balance
            ? "The schedule holds enough hours for every minimum, so moving shifts may fix this."
            : message,
      };
    }
    case "shift-count":
      return {
        label: "Shifts under a minimum",
        summary: who,
        title: subject(
          "is under their minimum number of shifts",
          "are under their minimum number of shifts",
        ),
        lead: "",
      };
    case "preference": {
      const share = preferenceShare(result);
      return {
        label: "Not their preferred time",
        summary: who,
        title: shifts(
          "is at a time they would not pick",
          "are at a time they would not pick",
        ),
        lead: `A preference, not a rule.${share === null ? "" : ` ${share}% of shifts across the schedule match.`}`,
      };
    }
    case "rest":
      return {
        label: "Short rest",
        summary: `${name}, ${formatHours(amount(first.context.gap_minutes))}`,
        title: onDay(
          `${name} has ${formatHours(amount(first.context.gap_minutes))} between two shifts`,
        ),
        lead: `${findingText(first, names)}.`,
      };
    case "skill":
      return {
        label: "Can't work this shift",
        summary: onDay(name),
        title: onDay(skillTitle(first, names)),
        lead: `${findingText(first, names)}. ${findings.map((f) => f.message).join(" ")}`,
      };
    case "run":
      return {
        label: "Too many days in a row",
        summary: who,
        title:
          n === 1
            ? `${name} works ${plural(amount(first.context.distinct_operational_days), "day")} in a row`
            : subject(
                "works too many days in a row",
                "work too many days in a row",
              ),
        lead: `The limit is ${plural(amount(first.context.threshold), "day")} in a row.`,
      };
    case "overtime":
      return {
        label: "Overtime",
        summary: who,
        title: subject("works overtime", "work overtime"),
        lead: `Overtime starts after ${formatHours(amount(first.context.threshold))} in a week.`,
      };
    case "maximum":
      return {
        label: "Over a maximum",
        summary: who,
        title: subject(
          "is over their maximum hours",
          "are over their maximum hours",
        ),
        lead: "",
      };
    case "same-day":
      return {
        label: "More than one shift a day",
        summary: who,
        title: subject(
          "works more than one shift in a day",
          "work more than one shift in a day",
        ),
        lead: "",
      };
    case "overlap":
      return {
        label: "Overlapping shifts",
        summary: who,
        title: subject("has overlapping shifts", "have overlapping shifts"),
        lead: "",
      };
    case "time-off":
      return {
        label: "During approved time off",
        summary: who,
        title: shifts(
          "is during approved time off",
          "are during approved time off",
        ),
        lead: `Give ${n === 1 ? "this shift" : "these shifts"} to someone else, or change the time off.`,
      };
    case "asked-off":
      return {
        label: "During time off asked for",
        summary: who,
        title: shifts(
          "is during time off someone asked for",
          "are during time off people asked for",
        ),
        lead: "This time off has not been answered yet.",
      };
    case "unavailable":
      return {
        label: "Not available",
        summary: who,
        title:
          first.code === "explicit_availability_missing"
            ? shifts(
                "is outside the times the person can work",
                "are outside the times people can work",
              )
            : shifts(
                "is at a time the person is not available",
                "are at a time people are not available",
              ),
        lead: "",
      };
    case "inactive":
      return {
        label: "No longer on staff",
        summary: who,
        title: shifts(
          "is given to someone inactive or archived",
          "are given to people who are inactive or archived",
        ),
        lead: `Give ${n === 1 ? "it" : "them"} to someone else, or make the person active again.`,
      };
    case "preferred-availability":
      return {
        label: "Outside preferred times",
        summary: who,
        title: shifts(
          "is outside the times they prefer",
          "are outside the times they prefer",
        ),
        lead: "A preference, not a rule.",
      };
    case "weekend-rotation":
      return {
        label: "Weekend rotation",
        summary: who,
        title: shifts(
          "is on a weekend off by rotation",
          "are on a weekend off by rotation",
        ),
        lead: "",
      };
    case "holiday-group":
      return {
        label: "Holiday groups",
        summary: who,
        title: `${plural(n, "holiday shift")} ${n === 1 ? "is" : "are"} outside the holiday group`,
        lead: "The group whose turn it is should work this holiday.",
      };
    case "weekday":
      return {
        label: "Weekdays",
        summary: who,
        title: `${plural(n, "weekday shift")} ${n === 1 ? "is" : "are"} with people not set up for weekdays`,
        lead: `Their available times do not cover ${n === 1 ? "this shift" : "these shifts"} either.`,
      };
    case "unchecked":
      return {
        label: "Could not be checked",
        summary: who || validationCodeLabel(first.code),
        title:
          first.code === "two_week_anchor_missing"
            ? "The two-week pay period has no start date"
            : first.code === "incomplete_data"
              ? "Some preferences could not be checked"
              : "Some rules could not be checked",
        lead: message,
      };
    case "data":
    case "other":
      return {
        label: validationCodeLabel(first.code),
        summary: who || (n > 1 ? `${n} places` : ""),
        title: validationCodeLabel(first.code),
        lead: message,
      };
  }
}

/** What to call a shift on a small label: "T4, Sat Jan 9". */
export const shiftChip = (row: Assignment) =>
  `${positionLabel(row)}, ${dayTitle(row.schedule_date)}`;

/** Rows of "Hours short, by week": people by the weeks of their minimums. */
export interface ShortHoursTable {
  /** The first day of each week. */
  readonly weeks: readonly string[];
  readonly rows: readonly {
    readonly employeeId: string;
    /** Minutes over all the weeks shown. */
    readonly total: number;
    readonly cells: readonly {
      /** Which week it starts in, counted from 0. */
      readonly week: number;
      readonly span: number;
      readonly short: number;
    }[];
  }[];
}

const DAY = 86_400_000;
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to) - Date.parse(from)) / DAY);

export function shortHoursTable(cause: Cause): ShortHoursTable {
  const periods = cause.findings.flatMap(({ employee_id, context }) => {
    const start = text(context.period_start);
    const end = text(context.period_end_exclusive);
    return employee_id && start && end
      ? [{ employee_id, start, end, short: amount(context.shortfall) }]
      : [];
  });
  const from = periods.reduce(
    (min, p) => (!min || p.start < min ? p.start : min),
    "",
  );
  const to = periods.reduce((max, p) => (p.end > max ? p.end : max), "");
  const count = from ? Math.ceil(daysBetween(from, to) / 7) : 0;
  const weeks = Array.from({ length: count }, (_, i) => moveDate(from, i * 7));
  const rows = new Map<
    string,
    {
      employeeId: string;
      total: number;
      cells: { week: number; span: number; short: number }[];
    }
  >();
  for (const { employee_id, start, end, short } of periods) {
    const row = rows.get(employee_id) ?? {
      employeeId: employee_id,
      total: 0,
      cells: [],
    };
    row.total += short;
    row.cells.push({
      week: Math.floor(daysBetween(from, start) / 7),
      span: Math.max(1, Math.round(daysBetween(start, end) / 7)),
      short,
    });
    rows.set(employee_id, row);
  }
  for (const row of rows.values()) row.cells.sort((a, b) => a.week - b.week);
  return { weeks, rows: [...rows.values()].sort((a, b) => b.total - a.total) };
}

/** What a cause lights up on the board. */
export function causeFocus(cause: Cause): BoardFocus {
  const flagged = new Set(cause.findings.flatMap(affectedAssignments));
  const people = causePeople(cause);
  const weeks = new Set<string>();
  if (["hours", "shift-count", "overtime", "maximum"].includes(cause.kind))
    for (const { employee_id: id, context } of cause.findings) {
      const end = text(context.period_end_exclusive);
      for (
        let day = text(context.period_start);
        id && day && day < end;
        day = moveDate(day, 7)
      )
        weeks.add(boardCellKey(id, day));
    }
  return {
    source: "causes",
    // An open shift belongs to nobody, so nobody fades.
    ...(people.length ? { litEmployees: new Set(people) } : {}),
    ...(flagged.size ? { flagged } : {}),
    ...(weeks.size ? { weeks } : {}),
  };
}

/** What to open first: a problem, or else the decision that covers the most. */
export function firstCause(causes: readonly Cause[]): Cause | undefined {
  const open = causes.filter((cause) => cause.state === "open");
  return (
    open.find((cause) => cause.severity === "error") ??
    [...open].sort((a, b) => b.findings.length - a.findings.length)[0]
  );
}

/** The cause that holds every open shift. */
export const OPEN_SHIFTS_CAUSE = "open:warning:open";

/** Stays the same when the cause is accepted or opened again. */
export const causeKey = (id: string) => id.replace(/^(?:open|accepted):/u, "");
/** The cause with this id, also once it was accepted or opened again. */
export const findCause = (causes: readonly Cause[], id: string) =>
  causes.find((cause) => cause.id === id) ??
  causes.find((cause) => causeKey(cause.id) === causeKey(id));

/** The notes kept with an accepted cause, each once. */
export const causeNotes = (cause: Cause, accepted: AcceptedFindings) => [
  ...new Set(cause.findings.flatMap(({ id }) => accepted.get(id)?.note ?? [])),
];

/** "Short staffed" as "Short staffed.", so that more can follow. */
export const asSentence = (note: string) =>
  /[.!?]$/u.test(note) ? note : `${note}.`;

/** What the note field holds once an accepted cause is opened again: every note
 * kept with it, then what was typed for the part that was still open. Nothing
 * else keeps these notes, so the limit for typing does not cut them. */
export function reopenedNote(
  cause: Cause,
  accepted: AcceptedFindings,
  typed = "",
): string {
  const notes = new Set([...causeNotes(cause, accepted), typed.trim()]);
  notes.delete("");
  return [...notes]
    .map((note, index) => (index < notes.size - 1 ? asSentence(note) : note))
    .join(" ");
}

/** Whether a typed note still has an open warning to be kept with. Until a check
 * has finished, every note counts. */
export function hasUsableNote(
  notes: ReadonlyMap<string, string>,
  result: ValidationResult | null,
  accepted: AcceptedFindings,
): boolean {
  const typed = [...notes].filter(([, note]) => note.trim());
  if (!typed.length || !result) return typed.length > 0;
  const open = new Set(
    groupCauses(result, accepted)
      .filter(({ state }) => state === "open")
      .map(({ id }) => causeKey(id)),
  );
  return typed.some(([key]) => open.has(key));
}

/** Where the facts behind a cause can be changed. */
export function causeLink(
  cause: Cause,
): { readonly label: string; readonly to: string } | null {
  const first = cause.findings[0]!;
  const person = first.employee_id;
  switch (cause.kind) {
    // Each person has their own minimum. Start with the one who is most short.
    case "hours":
    case "shift-count":
      return {
        label: "Change a minimum",
        to: `/employees?employee=${encodeURIComponent(shortHoursTable(cause).rows[0]?.employeeId ?? person ?? "")}`,
      };
    case "maximum":
      return person && causePeople(cause).length === 1
        ? {
            label: "Change their maximum",
            to: `/employees?employee=${encodeURIComponent(person)}`,
          }
        : null;
    case "overtime":
    case "rest":
    case "run":
    case "same-day":
      return { label: "See the rule", to: "/settings?tab=rules" };
    case "unchecked":
      return first.code === "two_week_anchor_missing"
        ? { label: "Set the pay period", to: "/settings?tab=rules" }
        : null;
    case "skill":
      return person
        ? {
            label: "See what they can work",
            to: `/employees?employee=${encodeURIComponent(person)}`,
          }
        : null;
    case "time-off":
    case "asked-off":
    case "unavailable":
    case "preferred-availability":
    case "weekday": {
      const many = causePeople(cause).length > 1;
      return {
        label:
          cause.kind === "time-off" || cause.kind === "asked-off"
            ? "See the time off"
            : "See available times",
        to:
          person && !many
            ? `/availability-pto?employee=${encodeURIComponent(person)}`
            : "/availability-pto",
      };
    }
    case "inactive":
      return person && causePeople(cause).length === 1
        ? {
            label: "Open their page",
            to: `/employees?employee=${encodeURIComponent(person)}&show=archived`,
          }
        : null;
    case "holiday-group":
      return { label: "See the holidays", to: "/holidays" };
    case "open":
    case "preference":
    case "weekend-rotation":
    case "overlap":
    case "data":
    case "other":
      return null;
  }
}

/** What the check looked at and found in order. Only rules that really ran
 * are listed, so this is empty when part of the check could not. */
export function fineChecks(result: ValidationResult): string[] {
  const { checked } = result;
  if (!checked) return [];
  const found = new Set(result.findings.map(kindOf));
  const { shifts, assigned_shifts: assigned } = checked;
  const evaluatedAll = assigned > 0 && checked.evaluated_shifts === assigned;
  const fine: string[] = [];
  if (!found.has("overtime") && checked.workweeks > 0)
    fine.push("No one works overtime");
  if (!found.has("rest") && checked.rest_gaps > 0) {
    const exempt = checked.rest_exempt_shifts;
    fine.push(
      `${
        checked.rest_after_every_shift
          ? `At least ${formatHours(checked.rest_minutes)} rest between shifts`
          : "Enough rest after every night shift"
      }${exempt > 0 ? `, not counting ${plural(exempt, "shift")} placed by hand` : ""}`,
    );
  }
  if (!found.has("run") && assigned > 0)
    fine.push(
      `No one works more than ${plural(checked.consecutive_days, "day")} in a row`,
    );
  if (!found.has("skill") && evaluatedAll)
    fine.push("Everyone is trained for their shifts");
  if (!found.has("time-off") && evaluatedAll)
    fine.push("No one works during approved time off");
  if (
    !found.has("hours") &&
    !found.has("shift-count") &&
    checked.minimum_periods > 0
  )
    fine.push("Everyone reaches their minimum");
  if (shifts > 0 && assigned === shifts) fine.push("Every shift has someone");
  const low = checked.time_off_findings.length;
  if (low > 0)
    fine.push(
      `${plural(low, "low week")} ${low === 1 ? "is" : "are"} explained by time off`,
    );
  return fine;
}

/** Whether the sentences of a cause already say all that its findings do. */
export function saysEverything({ kind, findings }: Cause): boolean {
  if (kind === "rest" || kind === "skill") return true;
  const [first] = findings;
  return (
    (kind === "data" || kind === "unchecked" || kind === "other") &&
    findings.length === 1 &&
    !first?.assignment_id &&
    !first?.employee_id
  );
}

/** The same cause, worded as a decision to make before finalizing. */
export function reviewText(
  cause: Cause,
  result: ValidationResult,
  names: CauseNames,
): Pick<CauseText, "title" | "lead"> {
  const n = cause.findings.length;
  const shortage = cause.kind === "hours" ? hoursShortage(result) : null;
  if (cause.kind === "open")
    return {
      title: `${plural(n, "shift")} ${n === 1 ? "has" : "have"} nobody yet`,
      lead: openLead(n),
    };
  if (shortage)
    return {
      title: `About ${shortage.about ? `${shortage.about} hours` : formatHours(shortage.short)} a week can’t be met`,
      lead: "Your weekly minimums add up to more than your shifts do. Moving people around only changes who is short.",
    };
  const { title, lead } = causeText(cause, result, names);
  return cause.kind === "preference"
    ? {
        title: `${plural(n, "shift")} ${n === 1 ? "is" : "are"} at a time they wouldn’t pick`,
        lead,
      }
    : { title, lead };
}

/** A note to start from, where the facts alone say why it is accepted. */
export function suggestedNote(cause: Cause, result: ValidationResult) {
  // No number: the note stays when some of these shifts are filled later.
  if (cause.kind === "open") return "Finalize with these shifts open.";
  return cause.kind === "hours" && hoursShortage(result)
    ? "Not enough shifts to meet every minimum."
    : "";
}
