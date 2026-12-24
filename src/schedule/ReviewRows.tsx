import { useEffect, useMemo, useState, type ReactNode } from "react";
import { shiftClock, positionLabel, type AssignmentIndex } from "../lib/board";
import { rankCandidates } from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import { readCommandResult } from "../lib/ipc";
import { getCandidates, type Candidate } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import type { Finding } from "../lib/validation";
import {
  findingText,
  preferredTime,
  type Cause,
  type CauseNames,
} from "./causes";

const SHORT_LIST = 8;
const NAMED = 3;

/** Opens a shift, with the swaps showing when that is what is wanted. */
export type OpenShift = (
  returnTo: string,
  assignmentId: string,
  isSwap?: boolean,
) => void;

/** The findings of a cause that are listed: the first few until all are asked
 * for, or until the one whose shift was opened from here is further down. */
function useShortList({ findings }: Cause, opened: string | null) {
  const [showsAll, setShowsAll] = useState(
    () => findings.findIndex((f) => f.id === opened) >= SHORT_LIST,
  );
  return {
    visible: showsAll ? findings : findings.slice(0, SHORT_LIST),
    total: findings.length,
    showsAll,
    toggle: () => setShowsAll(!showsAll),
  };
}

/** One line for each shift of a cause: its card, what is known, what to do. */
function ShiftRows({
  list: { visible, total, showsAll, toggle },
  names,
  describe,
  action,
  disabled,
  onOpen,
}: {
  list: ReturnType<typeof useShortList>;
  names: CauseNames;
  describe: (
    finding: Finding,
    row: Assignment | undefined,
  ) => { title: string; text: ReactNode };
  /** Null when there is nothing to do from here but look. */
  action: (row: Assignment) => { label: string; isSwap?: boolean };
  disabled: boolean;
  onOpen: OpenShift;
}) {
  return (
    <>
      <ul className="review-rows">
        {visible.map((f) => {
          const row = names.shift(f.assignment_id);
          const { title, text } = describe(f, row);
          const act = row && action(row);
          return (
            <li key={f.id}>
              {row && (
                <span
                  className={`tod-card ${timeOfDayClass[timeOfDayOf(row)]}${row.assigned_employee_id ? "" : " is-open"}`}
                >
                  <b>{positionLabel(row)}</b>
                  <small>{shiftClock(row)}</small>
                </span>
              )}
              <p>
                <b>{title}</b>
                <small>{text}</small>
              </p>
              {row && act && (
                <button
                  type="button"
                  className="btn btn-sm"
                  data-finding-id={f.id}
                  aria-label={`${act.label}, ${positionLabel(row)} ${dayTitle(row.schedule_date)}`}
                  aria-disabled={disabled || undefined}
                  onClick={() => {
                    if (!disabled) onOpen(f.id, row.id, act.isSwap);
                  }}
                >
                  {act.label}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {total > SHORT_LIST && (
        <button
          type="button"
          className="btn-link"
          aria-expanded={showsAll}
          onClick={toggle}
        >
          {showsAll ? "Show fewer" : `Show all ${total} shifts`}
        </button>
      )}
    </>
  );
}

/** Loads who can work each open shift, one after the other, in list order. */
function useCandidates(rows: readonly Assignment[], schedule: Schedule) {
  const [found, setFound] = useState<
    ReadonlyMap<string, readonly Candidate[] | null>
  >(new Map());
  const keyOf = (row: Assignment) =>
    `${row.id}:${row.revision}:${schedule.revision}`;
  const next = rows.find((row) => !row.locked && !found.has(keyOf(row)));
  const nextId = next?.id;
  const nextKey = next && keyOf(next);
  const scheduleId = schedule.id;
  useEffect(() => {
    if (!nextId || !nextKey) return;
    let isCurrent = true;
    const store = (value: readonly Candidate[] | null) => {
      if (isCurrent)
        setFound((current) => new Map(current).set(nextKey, value));
    };
    getCandidates(scheduleId, nextId)
      .then((result) => store(readCommandResult(result).candidates))
      .catch(() => store(null));
    return () => {
      isCurrent = false;
    };
  }, [nextId, nextKey, scheduleId]);
  return (row: Assignment) => found.get(keyOf(row));
}

/** Who can work an open shift. The candidates are undefined while they load and
 * null when they could not be read. */
function WhoCanWork({
  row,
  candidates,
  names,
  roster,
  policy,
}: {
  row: Assignment;
  candidates: readonly Candidate[] | null | undefined;
  names: CauseNames;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
}) {
  // Each answer that arrives draws the whole list again. Rank it only once.
  const ranked = useMemo(
    () => candidates && rankCandidates(candidates, row, roster, policy),
    [candidates, row, roster, policy],
  );
  if (row.locked) return "Locked. Unlock it to choose someone.";
  if (ranked === undefined) return "Checking who can work it…";
  if (ranked === null) return "Open the shift to see who can work it.";
  const ready = ranked.filter((c) => c.tone === "ready");
  if (ready.length) {
    const first = ready
      .slice(0, NAMED)
      .map((c) => names.short(c.employeeId))
      .join(", ");
    const more = ready.length - NAMED;
    return more > 0 ? `${first} and ${more} more ready` : `${first} ready`;
  }
  const closest = ranked.find((c) => c.tone === "caution");
  return closest
    ? `No one ready. Closest: ${names.short(closest.employeeId)}, ${closest.reasons[0]?.text ?? closest.summary}`
    : "No one can work this shift.";
}

/** Open shifts, each with the people who could take it. */
export function OpenRows({
  cause,
  names,
  roster,
  schedule,
  policy,
  opened,
  disabled,
  onOpen,
}: {
  cause: Cause;
  names: CauseNames;
  roster: AssignmentIndex;
  schedule: Schedule;
  policy: SchedulingPolicy;
  opened: string | null;
  disabled: boolean;
  onOpen: OpenShift;
}) {
  const list = useShortList(cause, opened);
  // Each answer checks everyone, so only the listed shifts are asked about.
  const candidatesFor = useCandidates(
    list.visible.flatMap((f) => names.shift(f.assignment_id) ?? []),
    schedule,
  );
  return (
    <ShiftRows
      list={list}
      names={names}
      disabled={disabled}
      onOpen={onOpen}
      describe={(finding, row) => ({
        title: row ? dayTitle(row.schedule_date) : findingText(finding, names),
        text: row && (
          <WhoCanWork
            row={row}
            candidates={candidatesFor(row)}
            names={names}
            roster={roster}
            policy={policy}
          />
        ),
      })}
      action={(row) => ({
        label: row.locked ? "Open shift" : "Choose someone",
      })}
    />
  );
}

/** People at a time they would not pick, each with a way to a swap. */
export function PreferenceRows({
  cause,
  names,
  opened,
  disabled,
  onOpen,
}: {
  cause: Cause;
  names: CauseNames;
  opened: string | null;
  disabled: boolean;
  onOpen: OpenShift;
}) {
  const list = useShortList(cause, opened);
  return (
    <ShiftRows
      list={list}
      names={names}
      disabled={disabled}
      onOpen={onOpen}
      describe={(finding, row) => {
        const wants = preferredTime(finding);
        const day = row?.schedule_date ?? finding.operational_date;
        return {
          title: [
            finding.employee_id && names.full(finding.employee_id),
            day && dayTitle(day),
          ]
            .filter(Boolean)
            .join(", "),
          text: wants ? `Prefers ${wants}` : findingText(finding, names),
        };
      }}
      action={(row) =>
        row.locked || !row.assigned_employee_id
          ? { label: "Open shift" }
          : { label: "Find a swap", isSwap: true }
      }
    />
  );
}
