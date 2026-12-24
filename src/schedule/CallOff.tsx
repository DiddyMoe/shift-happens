import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { LoadError } from "../RecordControls";
import {
  absenceFrom,
  absenceWindow,
  affectedShifts,
  enterCallOff,
  localNow,
  needsCover,
  nextShift,
  personName,
} from "../callOff/absence";
import { AbsenceControls } from "../callOff/AbsenceControls";
import { CallList } from "../callOff/CallList";
import {
  callsStillNeeded,
  forgetCalls,
  rememberCalls,
  rememberedCalls,
  withReply,
  type Reply,
} from "../callOff/calls";
import { DayClock } from "../callOff/DayClock";
import { dayGap, withoutCover } from "../callOff/dayGap";
import { TimeOffLink } from "../callOff/TimeOffLink";
import { WhoIsOut } from "../callOff/WhoIsOut";
import { LoadingLine } from "../components/LoadingLine";
import { useLocalToday } from "../hooks/useLocalToday";
import { useAnnouncement } from "../lib/announce";
import {
  assignmentsInRange,
  boardShiftClock,
  employeeLabel,
  positionLabel,
  type AssignmentIndex,
} from "../lib/board";
import { rankCandidates } from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import { moveDate } from "../lib/localDate";
import type { Candidates, EditorAction } from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { neighboringSchedules, type StripWeek } from "./boardWeeks";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useNeighborShifts } from "./useNeighborShifts";

const noReplies: ReadonlyMap<string, Reply> = new Map();

/**
 * Someone cannot come in. It takes the place of the board: the day without
 * them on the left, and who to call, in order, on the right.
 */
export function CallOff({
  candidateRefresh,
  initialShift,
  expectedEmployee,
  roster,
  schedules,
  schedule,
  policy,
  busy,
  onEdit,
  onReload,
  onClose,
  onReview,
  onReopen,
}: {
  candidateRefresh: number | null;
  /** Empty when the call-off does not start from a shift. */
  initialShift: string;
  expectedEmployee: string | null;
  roster: AssignmentIndex;
  schedules: readonly Schedule[];
  schedule: Schedule;
  policy: SchedulingPolicy;
  busy: boolean;
  onEdit: (
    target: Assignment,
    action: EditorAction,
    /** Ids of the warnings that are on screen. A new one is asked about. */
    shown?: readonly string[],
  ) => void;
  onReload: () => void;
  onClose: () => void;
  onReview: (assignment: Assignment) => void;
  onReopen: () => void;
}) {
  const [now, setNow] = useState(() => localNow());
  // "Who is out?" can stay on screen overnight.
  const today = useLocalToday();
  const [lastToday, setLastToday] = useState(today);
  if (today !== lastToday) {
    setLastToday(today);
    setNow(localNow());
  }
  const [entry] = useState(() =>
    enterCallOff(
      roster,
      rememberedCalls(schedule.id).absence,
      initialShift,
      expectedEmployee,
      now,
    ),
  );
  const [absence, setAbsence] = useState(entry.absence);
  const [notice, setNotice] = useState(entry.notice);
  const [savedCalls, setCalls] = useState(
    () => rememberedCalls(schedule.id).calls,
  );
  // A shift that someone has taken, in whatever way, loses its record.
  const calls = callsStillNeeded(savedCalls, roster);
  if (calls !== savedCalls) setCalls(calls);

  const affected = useMemo(
    () => (absence ? affectedShifts(absence, roster) : []),
    [absence, roster],
  );
  const person = absence?.person ?? "";
  const target =
    affected.find((a) => a.id === absence?.shiftId) ??
    affected.find((a) => needsCover(a, person)) ??
    affected[0];
  const covered = target !== undefined && !needsCover(target, person);
  const upNext = affected.find((a) => a !== target && needsCover(a, person));
  const isOver = !affected.some((a) => needsCover(a, person));
  useEffect(
    () => rememberCalls(schedule.id, isOver ? null : absence, calls),
    [schedule.id, isOver, absence, calls],
  );

  const day = target?.schedule_date;
  const neighbors = useMemo(
    () => neighboringSchedules(schedules, schedule),
    [schedules, schedule],
  );
  // A night of the day before still runs on this day, and it can belong to
  // the schedule before this one.
  const around = useMemo<readonly StripWeek[] | undefined>(
    () =>
      day === undefined
        ? undefined
        : [
            {
              first: moveDate(day, -1),
              last: moveDate(day, 1),
              dates: [],
              side: null,
              shown: true,
            },
          ],
    [day],
  );
  const beside = useNeighborShifts(around, neighbors);
  const { employeeNames } = roster;
  const short = useMemo(
    () =>
      shortNames(
        Array.from(employeeNames, ([id, display_name]) => ({
          id,
          display_name,
        })),
      ),
    [employeeNames],
  );
  const nameOf = useCallback(
    (shift: Assignment) =>
      short.get(shift.assigned_employee_id ?? "") ?? employeeLabel(shift),
    [short],
  );
  const gap = useMemo(() => {
    if (!target || !around) return null;
    const { first, last } = around[0]!;
    const out = new Set(
      affected.flatMap((a) => (a.assigned_employee_id === person ? a.id : [])),
    );
    return dayGap(
      target,
      out,
      [
        ...assignmentsInRange(roster.rows, first, last),
        ...assignmentsInRange(beside.assignments, first, last),
      ],
      nameOf,
    );
  }, [
    target,
    around,
    affected,
    person,
    roster.rows,
    beside.assignments,
    nameOf,
  ]);

  const canCall =
    target !== undefined &&
    !covered &&
    !target.locked &&
    schedule.status === "draft";
  const query = useAssignmentCandidates(
    schedule,
    canCall ? target : undefined,
    candidateRefresh,
  );
  // The list stays on screen while it is read again, but takes no Yes then.
  const [lastRead, setLastRead] = useState<Candidates | null>(null);
  if (query.data && query.data !== lastRead) setLastRead(query.data);
  const read =
    query.data ??
    (lastRead && lastRead.assignment_id === target?.id ? lastRead : null);
  const ranked = useMemo(
    () =>
      read && target
        ? rankCandidates(
            read.candidates.filter((c) => c.employee_id !== person),
            target,
            roster,
            policy,
          )
        : null,
    [read, target, person, roster, policy],
  );

  const headline = useRef<HTMLHeadingElement>(null);
  const headlineId = useId();
  const started = useRef(false);
  const place = absence
    ? `${target?.id} ${target?.assigned_employee_id}`
    : "start";
  useEffect(() => {
    // The pressed button is gone once the view shows something else.
    const active = document.activeElement;
    if (
      !started.current ||
      !active ||
      active === document.body ||
      active.id === "page-title" ||
      !active.checkVisibility()
    )
      headline.current?.focus();
    started.current = true;
  }, [place]);

  const noticeText =
    notice?.kind === "changed"
      ? "This shift has changed since then. Pick who is out."
      : notice
        ? `${personName(roster, notice.person)} has no shifts in this schedule.`
        : null;
  useAnnouncement(noticeText, "assertive");

  function finish() {
    forgetCalls(schedule.id);
    onClose();
  }
  function pick(shift: Assignment) {
    setNotice(null);
    setAbsence(absenceFrom(shift, shift.assigned_employee_id!));
  }
  function startOver() {
    setNow(localNow());
    setNotice(null);
    setAbsence(null);
  }

  if (!absence)
    return (
      <div className="call-off">
        <WhoIsOut
          headline={headline}
          roster={roster}
          now={now}
          notice={
            noticeText && (
              <p className="notice">
                {noticeText}{" "}
                {notice?.kind === "no_shifts" && (
                  <TimeOffLink
                    employeeId={notice.person}
                    name={personName(roster, notice.person)}
                  />
                )}
              </p>
            )
          }
          onPick={pick}
          onClose={finish}
        />
      </div>
    );

  const { shiftId, handled } = absence;
  const fullName = personName(roster, person);
  // Their name was changed since: then both are said.
  const name =
    fullName === employeeNames.get(person)
      ? (short.get(person) ?? fullName)
      : fullName;
  const controls = (
    <AbsenceControls
      absence={absence}
      affected={affected}
      target={target}
      base={
        target ??
        roster.get(absence.shiftId) ??
        nextShift(roster.byPerson.get(person), now)
      }
      label={roster.label}
      onChange={setAbsence}
      onSelect={select}
      onSomeoneElse={startOver}
    />
  );
  function select(shift: Assignment) {
    setAbsence({
      ...absence!,
      shiftId: shift.id,
      // One that was left open no longer has their name on it. Keep it listed.
      handled: handled.includes(shiftId) ? handled : [...handled, shiftId],
    });
  }

  /** Saves an edit, and keeps the shift listed when the times chosen moved the
   * call-off on to another shift than the one it began with. */
  function save(...edit: Parameters<typeof onEdit>) {
    if (edit[0].id !== shiftId) select(edit[0]);
    onEdit(...edit);
  }

  if (!target)
    return (
      <div className="call-off">
        <section className="co-view is-bare" aria-labelledby={headlineId}>
          <header className="co-head">
            <h2 id={headlineId} ref={headline} tabIndex={-1}>
              {name} is out.
            </h2>
            <p>
              {absenceWindow(absence)
                ? "None of their shifts are in these times."
                : "Enter both times, with the end after the start."}
            </p>
            {controls}
            <div className="co-none">
              <button type="button" className="btn" onClick={finish}>
                Done
              </button>
              <TimeOffLink employeeId={person} name={name} />
            </div>
          </header>
        </section>
      </div>
    );

  const position = positionLabel(target);
  const taker = covered ? nameOf(target) : null;
  const when = `${dayTitle(target.schedule_date)}, ${boardShiftClock(target)}.`;

  function meaning(gap: NonNullable<ReturnType<typeof dayGap>>) {
    if (!covered) {
      if (beside.error)
        return "The schedules beside this one could not be read, so the people below may not be everyone.";
      return beside.ready ? withoutCover(gap) : "";
    }
    if (gap.unreadable)
      return "Some shifts that day have times that cannot be read, so they are not shown.";
    const open = gap.otherOpen.map(positionLabel);
    return open.length
      ? `Still open that day: ${open.join(", ")}.`
      : "Everything that day is covered again.";
  }

  function panel(target: Assignment) {
    if (covered)
      return {
        title: "Covered",
        line: `${taker} takes ${position}. You can stop calling.`,
        body: (
          <div className="co-tell">
            {upNext && (
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => select(upNext)}
              >
                Next: {positionLabel(upNext)}, {dayTitle(upNext.schedule_date)}
              </button>
            )}
            <button
              type="button"
              className={`btn${upNext ? "" : " btn-primary"}`}
              onClick={finish}
            >
              Done
            </button>
            <p>
              <TimeOffLink employeeId={person} name={name} />
            </p>
          </div>
        ),
      };
    if (schedule.status !== "draft")
      return {
        title: "This schedule is final",
        line: "Reopen it as a draft to give the shift to someone.",
        body: (
          <div className="co-tell">
            <button
              type="button"
              className="btn btn-primary"
              // The dialog gives the focus back to it, so it stays enabled.
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onReopen();
              }}
            >
              Reopen as draft…
            </button>
          </div>
        ),
      };
    if (target.locked)
      return {
        title: "This shift is locked",
        line: "Open it and unlock it, then come back to call.",
        body: (
          <div className="co-tell">
            <button
              type="button"
              className="btn btn-primary"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) onReview(target);
              }}
            >
              Open shift
            </button>
          </div>
        ),
      };
    return {
      title: "Call in this order",
      line: "Fewest problems first, then who most needs the hours",
      body: query.error ? (
        <div className="co-tell">
          <LoadError message={query.error} onRetry={onReload} />
        </div>
      ) : (
        <>
          <div className="side-panel-body">
            {ranked ? (
              <CallList
                key={target.id}
                ranked={ranked}
                position={position}
                answers={calls.get(target.id)?.replies ?? noReplies}
                busy={busy}
                checking={query.data === null}
                findStaffIds={roster.findStaffIds}
                onReply={(id, reply) =>
                  setCalls(withReply(calls, target.id, person, id, reply))
                }
                onYes={({ employeeId, candidate }) =>
                  save(
                    target,
                    { kind: "assign", employee_id: employeeId },
                    candidate.warnings.map((w) => w.warning_id),
                  )
                }
              />
            ) : (
              <div className="co-tell">
                <LoadingLine text="Checking who can take it…" />
              </div>
            )}
          </div>
          <footer className="co-foot">
            <p>
              Who said what is kept until {position} is filled or you choose ✕.
            </p>
            <div>
              {target.assigned_employee_id === person && (
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-disabled={busy || undefined}
                  onClick={() => {
                    if (!busy) save(target, { kind: "open" });
                  }}
                >
                  Leave it open
                </button>
              )}
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (!busy) onReview(target);
                }}
              >
                Open shift / swap…
              </button>
            </div>
          </footer>
        </>
      ),
    };
  }
  const { title, line, body } = panel(target);

  return (
    <div className="call-off">
      <section className="co-view" aria-labelledby={headlineId}>
        <header className="co-head">
          <h2 id={headlineId} ref={headline} tabIndex={-1}>
            {covered
              ? `${taker} covers ${position}`
              : `${name} is out. ${position} needs someone.`}
          </h2>
          <p>
            {when} {gap && meaning(gap)}
          </p>
          {controls}
        </header>
        <aside className="side-panel co-panel" aria-label="Who to call">
          <header>
            <div>
              <h3>{title}</h3>
              <p>{line}</p>
            </div>
            <button
              type="button"
              className="btn btn-quiet"
              aria-label="Close the call-off"
              title="Close"
              onClick={finish}
            >
              ✕
            </button>
          </header>
          {body}
        </aside>
        {gap ? (
          <DayClock
            gap={gap}
            targetId={target.id}
            position={position}
            absentName={name}
            nameOf={nameOf}
          />
        ) : (
          <p className="co-head muted">
            The times of this shift cannot be read, so there is no clock.
          </p>
        )}
      </section>
    </div>
  );
}
