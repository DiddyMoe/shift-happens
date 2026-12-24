import { useMemo } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { AffectedShift } from "../inbox/requestText";
import { listPto, type PtoData, type PtoEntry } from "../lib/availabilityPto";
import type { AssignmentIndex } from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import type { Candidate } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { useAssignmentCandidates } from "../schedule/useAssignmentCandidates";
import type { Days } from "./dates";
import type { Action, Reading } from "./resolve";

/** What the app says about a typed change before it is saved. */

type OffAction = Extract<Action, { kind: "off" }>;
interface TimeOffRead {
  readonly shifts: readonly AffectedShift[];
  readonly entries: readonly PtoEntry[];
}
/** What a time off entry does to the shifts under it. */
export interface TimeOffCheck {
  /** Shifts here that it opens. */
  readonly opens: readonly Assignment[];
  /** Locked shifts here. They stay with the person. */
  readonly locked: readonly Assignment[];
  /** Shifts in other schedules, which this one cannot change. */
  readonly elsewhere: readonly AffectedShift[];
  /** Approved whole days off that are already in these days. */
  readonly approved: readonly PtoEntry[];
  /** Whole days the person asked for that overlap them. */
  readonly requested: readonly PtoEntry[];
}
export interface ChangeCheck {
  readonly isChecking: boolean;
  readonly error: string;
  /** For an assignment: the person who was typed. */
  readonly person: RankedCandidate | null;
  /** For a shift without a name: everyone, best choice first. */
  readonly ranked: readonly RankedCandidate[] | null;
  readonly timeOff: TimeOffCheck | null;
  /** For a swap: both people, each with the shift they would get. */
  readonly swap: readonly RankedCandidate[] | null;
}

export const wholeDaysOff = (id: string, { first, last }: Days): PtoData => ({
  employee_id: id,
  start_date: first,
  end_date: last,
  is_full_day: true,
  start_time: null,
  end_time: null,
  active_status: "active",
  notes: null,
  status: "approved",
});

/** Time off counts for every schedule, so the server looks in all of them. */
async function readTimeOff(action: OffAction): Promise<TimeOffRead> {
  const [entries, impact] = await Promise.all([
    listPto(
      {
        employee_id: action.id,
        filter: "active",
        start_date: action.first,
        end_date: action.last,
        omit_notes: true,
      },
      null,
    ),
    desktopInvoke<{ shifts: readonly AffectedShift[] }>("get_pto_impact", {
      request: wholeDaysOff(action.id, action),
      editedId: null,
      countOnly: true,
    }),
  ]);
  return {
    entries: readCommandResult(entries).filter((entry) => entry.is_full_day),
    shifts: readCommandResult(impact).shifts,
  };
}

/** The warnings about the shift itself. The others count the hours of the
 * shift that is traded away too, so they say nothing about a swap. */
const ABOUT_THE_SHIFT: ReadonlySet<string> = new Set([
  "requested_pto_overlap",
  "weekday_availability_missing",
  "holiday_group_mismatch",
  "weekend_off_rotation",
  "preferred_time_mismatch",
  "preferred_availability_not_met",
]);

/** Whoever holds `given` in place of `target`'s holder. */
function traded(
  candidates: readonly Candidate[],
  target: Assignment,
  given: Assignment,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
) {
  const id = given.assigned_employee_id;
  const candidate = candidates.find((one) => one.employee_id === id);
  if (!id || !candidate) return null;
  const others = (roster.byPerson.get(id) ?? []).filter(
    (row) => row.id !== given.id,
  );
  const [person] = rankCandidates(
    [
      {
        ...candidate,
        warnings: candidate.warnings.filter(({ code }) =>
          ABOUT_THE_SHIFT.has(code),
        ),
      },
    ],
    target,
    { ...roster, byPerson: new Map([[id, others]]) },
    policy,
  );
  return person ?? null;
}

export function useChangeCheck(
  { action, rank }: Reading,
  schedule: Schedule,
  roster: AssignmentIndex,
  policy: SchedulingPolicy,
  /** Null while what decides who can work is being read again. */
  refresh: number | null,
): ChangeCheck {
  const off = action?.kind === "off" ? action : null;
  const swap = action?.kind === "swap" ? action : null;
  const assign = action?.kind === "assign" ? action : null;
  const target = assign?.row ?? rank?.row ?? swap?.first ?? null;
  const other = swap?.second ?? null;

  const read = useAssignmentCandidates(schedule, target, refresh);
  const otherRead = useAssignmentCandidates(schedule, other, refresh);
  const timeOffRead = useAsyncQuery(
    off && refresh !== null
      ? JSON.stringify([
          off.id,
          off.first,
          off.last,
          schedule.revision,
          refresh,
        ])
      : null,
    () => readTimeOff(off!),
    // A day is typed one digit at a time.
    150,
  );

  const candidates = read.data?.candidates;
  const ranked = useMemo(
    () =>
      candidates && target && !swap
        ? rankCandidates(
            candidates.filter(
              (one) => one.employee_id !== target.assigned_employee_id,
            ),
            target,
            roster,
            policy,
          )
        : null,
    [candidates, target, swap, roster, policy],
  );
  const otherCandidates = otherRead.data?.candidates;
  const both = useMemo(() => {
    if (!swap || !candidates || !otherCandidates) return null;
    const { first, second } = swap;
    const people = [
      traded(otherCandidates, second, first, roster, policy),
      traded(candidates, first, second, roster, policy),
    ];
    return people.flatMap((person) => person ?? []);
  }, [swap, candidates, otherCandidates, roster, policy]);

  const found = timeOffRead.currentData;
  const timeOff = useMemo<TimeOffCheck | null>(() => {
    if (!off || !found) return null;
    const here = found.shifts.flatMap(
      ({ id, schedule_id }) =>
        (schedule_id === schedule.id && roster.get(id)) || [],
    );
    return {
      opens: here.filter((row) => !row.locked),
      locked: here.filter((row) => row.locked),
      elsewhere: found.shifts.filter((row) => row.schedule_id !== schedule.id),
      approved: found.entries.filter(({ status }) => status === "approved"),
      requested: found.entries.filter(({ status }) => status === "requested"),
    };
  }, [off, found, schedule.id, roster]);

  const isWaiting = refresh === null && (target !== null || off !== null);
  return {
    isChecking:
      isWaiting || read.loading || otherRead.loading || timeOffRead.loading,
    error: read.error || otherRead.error || timeOffRead.error,
    person: assign
      ? (ranked?.find((one) => one.employeeId === assign.id) ?? null)
      : null,
    ranked: rank ? ranked : null,
    timeOff,
    swap: both,
  };
}
