import {
  positionLabel,
  shiftClock,
  shiftsForRest,
  type AssignmentIndex,
} from "./board";
import { formatHours, hoursText } from "./duration";
import { editorFindingLabel } from "./editorText";
import type { Employee, TimeOfDay } from "./employees";
import { moveDate } from "./localDate";
import type { Candidate, Finding, Projection } from "./scheduleEditor";
import type { Assignment } from "./schedules";
import {
  computeCandidateRestContext,
  daysInARowWith,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "./schedulingPolicy";

/** The `kind` of working a weekend that the rotation has off. */
export const WEEKEND_OFF = "a weekend off";

/** Why someone is not a clean choice for a shift. */
export interface CandidateReason {
  /** Reads on after a name: "only 8 h after their M". */
  readonly text: string;
  /** The same in a few words, for a tight space: "8 h rest". */
  readonly tag: string;
  /** What sort of problem it is, after "with": "overtime", "short rest". */
  readonly kind: string;
  /** How big a problem it is. Only the order matters. Hours count rounded, so
   * that a few minutes never outrank a second problem. */
  readonly weight: number;
}

export interface RankedCandidate {
  readonly candidate: Candidate;
  readonly employeeId: string;
  readonly name: string;
  /** "caution" costs something. "off" is blocked or already at work then. */
  readonly tone: "ready" | "caution" | "off";
  /**
   * False when the app refuses to save it. Someone already at work then is
   * "off" but can still be given the shift on purpose, as a double shift.
   */
  readonly assignable: boolean;
  /** Biggest problem first. Empty when they are ready. */
  readonly reasons: readonly CandidateReason[];
  /** All the reasons, or how a ready person stands with their hours. */
  readonly summary: string;
  /** The shift they are already working then. */
  readonly clash: Assignment | null;
  readonly hoursBefore: number;
  readonly hoursAfter: number;
}

/** "22.5 → 34 h", for the week the shift is in. */
export function hoursChange({
  hoursBefore,
  hoursAfter,
}: Pick<RankedCandidate, "hoursBefore" | "hoursAfter">): string {
  return `${hoursText(hoursBefore)} → ${formatHours(hoursAfter)}`;
}

/** Why someone is out, after their name: "has M", "is on approved time off". */
export function whyNot({
  clash,
  reasons,
  summary,
}: Pick<RankedCandidate, "clash" | "reasons" | "summary">): string {
  if (clash) return `has ${positionLabel(clash)}`;
  const text = reasons[0]?.text ?? summary;
  if (/^(on|not) /u.test(text)) return `is ${text}`;
  return text.startsWith("no ") ? `has ${text}` : text;
}

const minutes = (value: unknown) => (typeof value === "number" ? value : 0);
const plural: Record<TimeOfDay, string> = {
  day: "days",
  evening: "evenings",
  night: "nights",
};
const TOO_MANY_DAYS = "too many days in a row";
function daysInARow(days: number): CandidateReason {
  const text = `${days > 0 ? days : "too many"} days in a row`;
  return { text, tag: text, kind: TOO_MANY_DAYS, weight: 4 };
}
const always = (text: string): CandidateReason => ({
  text,
  tag: text,
  kind: text,
  weight: 0,
});

function blockerReason({ code }: Finding, target: Assignment): CandidateReason {
  switch (code) {
    case "approved_pto_conflict":
      return always("on approved time off");
    case "availability_hard_conflict":
      return always("not available then");
    case "explicit_availability_missing":
      return always("no availability entered for all of it");
    case "employee_restriction":
      return always("never works at that time");
    case "shift_template_restriction":
      return always("does not work this shift");
    case "position_restriction":
      return always(`does not work ${positionLabel(target)}`);
    case "day_capability_missing":
      return always(`does not work ${plural.day}`);
    case "evening_capability_missing":
      return always(`does not work ${plural.evening}`);
    case "night_capability_missing":
      return always(`does not work ${plural.night}`);
    case "ortho_or_capability_missing":
      return always("does not work ORTHO & OR");
    case "weekend_capability_missing":
      return always("does not work weekends");
    case "holiday_capability_missing":
      return always("does not work holidays");
    default:
      return always(editorFindingLabel(code).toLowerCase());
  }
}

/** Null when another reason already says it, or when it is about whoever has
 * the shift now and so tells nobody apart. */
function warningReason(
  { code, context }: Finding,
  { weekly_overtime_minutes, added_paid_minutes }: Candidate,
): CandidateReason | null {
  switch (code) {
    // The other shift is named below.
    case "employee_assignment_overlap":
    case "multiple_shifts_same_day":
    // About whoever has the shift now, and the same for every candidate.
    case "source_employee_minimum_shortfall_worsened":
      return null;
    case "projected_overtime": {
      // Someone already over the limit gains only what this shift adds.
      const over = Math.min(weekly_overtime_minutes, added_paid_minutes);
      return {
        text: `${formatHours(over)} overtime`,
        tag: `+${formatHours(over)} over`,
        kind: "overtime",
        // Never as big as a rest that is too short.
        weight: 6 + Math.min(3, Math.round(over / 60) / 4),
      };
    }
    case "requested_pto_overlap":
      return {
        text: "asked for this time off",
        tag: "asked off",
        kind: "requested time off",
        weight: 5.5,
      };
    case "maximum_paid_minutes_exceeded": {
      const over =
        minutes(context.after_paid_minutes) -
        minutes(context.maximum_paid_minutes);
      // The overtime of that week already says it when both limits are equal.
      if (
        over > 0 &&
        over === weekly_overtime_minutes &&
        moveDate(String(context.period_start), 7) ===
          context.period_end_exclusive
      )
        return null;
      return {
        text:
          over > 0
            ? `${formatHours(over)} above their hour limit`
            : "above their hour limit",
        tag: "over limit",
        kind: "too many hours",
        weight: 5,
      };
    }
    case "max_consecutive_workdays":
      // A long list comes without the numbers behind each warning.
      return daysInARow(minutes(context.limit) + minutes(context.excess));
    case "weekday_availability_missing":
      return {
        text: "not set up to work weekdays",
        tag: "not weekdays",
        kind: "weekday work",
        weight: 4,
      };
    case "holiday_group_mismatch":
      return {
        text: "their holiday group is off",
        tag: "holiday off",
        kind: "a holiday off",
        weight: 4,
      };
    case "weekend_off_rotation":
      return {
        text: "their weekend off",
        tag: "weekend off",
        kind: WEEKEND_OFF,
        weight: 3,
      };
    case "preferred_time_mismatch":
      return {
        text: "not their preferred time of day",
        tag: "rather not",
        kind: "a time they do not prefer",
        weight: 2,
      };
    case "preferred_availability_not_met":
      return {
        text: "outside the times they prefer",
        tag: "rather not",
        kind: "a time they do not prefer",
        weight: 2,
      };
    default: {
      const text = editorFindingLabel(code).toLowerCase();
      return { text, tag: text, kind: text, weight: 3.5 };
    }
  }
}

/** Whether someone's minimum counts two weeks, unlike the week's hours. */
export function isTwoWeekMinimum(minimum: Projection): boolean {
  return moveDate(minimum.period_start, 7) < minimum.period_end_exclusive;
}

function standing(
  { minimum, weekly_paid_minutes }: Candidate,
  employee: Employee | undefined,
): string {
  if (minimum?.complete && minimum.required !== null) {
    const left = minimum.shortfall_after;
    const amount = (n: number) =>
      minimum.metric === "paid_minutes"
        ? formatHours(n)
        : `${n} ${n === 1 ? "shift" : "shifts"}`;
    const isTwoWeek = isTwoWeekMinimum(minimum);
    const name = isTwoWeek ? "two-week minimum" : "minimum";
    if (left > 0) return `still ${amount(left)} under their ${name}`;
    return minimum.shortfall_before > 0
      ? `brings them to ${amount(minimum.after)}${isTwoWeek ? " in two weeks" : ""}`
      : `already at their ${name}`;
  }
  if (employee?.employment_type === "prn") return "PRN, no minimum hours";
  return `${formatHours(weekly_paid_minutes)} that week`;
}

function shortGap(rest: number, side: "before" | "after", shift: Assignment) {
  const place = `${side} their ${positionLabel(shift)}`;
  return {
    rest,
    text: rest > 0 ? `only ${formatHours(rest)} ${place}` : `right ${place}`,
  };
}

const toneOrder = { ready: 0, caution: 1, off: 2 } as const;

/** The biggest problem decides, then the next one. Fewer problems win. */
function compareReasons(a: RankedCandidate, b: RankedCandidate): number {
  const length = Math.max(a.reasons.length, b.reasons.length);
  for (let i = 0; i < length; i++) {
    const difference =
      (a.reasons[i]?.weight ?? 0) - (b.reasons[i]?.weight ?? 0);
    if (difference) return difference;
  }
  return 0;
}

/**
 * Everyone who could be given a shift, best choice first: nothing against it,
 * then the smallest trade-off, then who cannot. The editor's own check says
 * nothing about rest and counts days in a row only inside the schedule, so
 * both come from the shifts on screen and right next to them.
 */
export function rankCandidates(
  candidates: readonly Candidate[],
  target: Assignment,
  roster: Pick<
    AssignmentIndex,
    "byPerson" | "beside" | "employeesById" | "label"
  >,
  policy: SchedulingPolicy,
): readonly RankedCandidate[] {
  const { employeesById, label } = roster;
  const prepared = prepareRestCalculation(target, policy);
  const minimumHours = policy.minimumRestMinutes / 60;

  const ranked = candidates.map((candidate): RankedCandidate => {
    const id = candidate.employee_id;
    const shifts = shiftsForRest(roster, id);
    const rest = computeCandidateRestContext(id, shifts, prepared);
    const { previousShift, nextShift } = rest;
    const blocked = candidate.status === "blocked";
    const clash = rest.overlap
      ? rest.restBeforeMinutes !== null && rest.restBeforeMinutes < 0
        ? previousShift
        : nextShift
      : null;

    let reasons: CandidateReason[];
    if (blocked)
      reasons = candidate.blockers.map((f) => blockerReason(f, target));
    else {
      reasons = candidate.warnings.flatMap(
        (f) => warningReason(f, candidate) ?? [],
      );
      if (clash)
        reasons.push({
          text: `already working ${positionLabel(clash)} ${shiftClock(clash)}`,
          tag: `has ${positionLabel(clash)}`,
          kind: "a shift at the same time",
          weight: 100,
        });
      const gaps: { rest: number; text: string }[] = [];
      if (!clash && rest.shortBefore && previousShift)
        gaps.push(
          shortGap(rest.restBeforeMinutes ?? 0, "after", previousShift),
        );
      if (!clash && rest.shortAfter && nextShift)
        gaps.push(shortGap(rest.restAfterMinutes ?? 0, "before", nextShift));
      if (gaps.length) {
        const shortest = Math.min(...gaps.map((gap) => gap.rest));
        reasons.push({
          text: gaps.map((gap) => gap.text).join(" and "),
          tag: shortest > 0 ? `${formatHours(shortest)} rest` : "no rest",
          kind: "short rest",
          weight: gaps.reduce(
            (total, gap) =>
              total + Math.max(0, Math.round(minimumHours - gap.rest / 60)),
            10,
          ),
        });
      }
      const sameDay = shifts.find(
        (s) => s.schedule_date === target.schedule_date && s.id !== target.id,
      );
      if (sameDay && !clash && !rest.short)
        reasons.push({
          text: `also works ${positionLabel(sameDay)} that day`,
          tag: "second shift",
          kind: "a second shift that day",
          weight: 4.5,
        });
      const days = daysInARowWith(target.schedule_date, shifts);
      if (days > policy.maxConsecutiveWorkdays) {
        reasons = reasons.filter((r) => r.kind !== TOO_MANY_DAYS);
        reasons.push(daysInARow(days));
      }
      reasons.sort((a, b) => b.weight - a.weight);
    }

    return {
      candidate,
      employeeId: id,
      name: label(id, candidate.display_name),
      tone: blocked || clash ? "off" : reasons.length ? "caution" : "ready",
      assignable: !blocked,
      reasons,
      summary: reasons.length
        ? reasons.map((r) => r.text).join(", ")
        : standing(candidate, employeesById.get(id)),
      clash,
      hoursBefore: Math.max(
        0,
        candidate.weekly_paid_minutes - candidate.added_paid_minutes,
      ),
      hoursAfter: candidate.weekly_paid_minutes,
    };
  });

  // Of two ready people, whoever is still short of their minimum comes first.
  const short = ({ candidate: { minimum } }: RankedCandidate) =>
    Number(!!minimum?.complete && minimum.shortfall_before > 0);
  return ranked.sort(
    (a, b) =>
      toneOrder[a.tone] - toneOrder[b.tone] ||
      Number(b.assignable) - Number(a.assignable) ||
      // Nobody picks from these by merit. By name they are easy to find.
      (a.tone === "off" ? a.name.localeCompare(b.name) : 0) ||
      compareReasons(a, b) ||
      short(b) - short(a) ||
      a.hoursAfter - b.hoursAfter,
  );
}
