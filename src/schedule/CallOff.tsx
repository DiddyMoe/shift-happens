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
  movedTo,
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
import { DominoArcCanvas } from "../callOff/DominoArcCanvas";
import { dayGap, withoutCover } from "../callOff/dayGap";
import { TimeOffLink } from "../callOff/TimeOffLink";
import { WhoIsOut } from "../callOff/WhoIsOut";
import { BackIcon } from "../components/icons";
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
import type {
  Candidates,
  EditorAction,
  CallOffWindow,
} from "../lib/scheduleEditor";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import type { Assignment, Schedule } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { neighboringSchedules, type StripWeek } from "./boardWeeks";
import { useAssignmentCandidates } from "./useAssignmentCandidates";
import { useNeighborShifts } from "./useNeighborShifts";
import { useTwoPersonMoves, type TwoPersonMove } from "./useTwoPersonMoves";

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
  onApplyDomino,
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
    window?: CallOffWindow,
  ) => void;
  onApplyDomino?:
    | ((
        target: Assignment,
        chain: TwoPersonMove,
        window?: CallOffWindow,
      ) => void)
    | undefined;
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
  // 5-Minute Emergency Console state: 2-tab Rescue Picker + optional auto-sick PTO recording.
  const [rescueTab, setRescueTab] = useState<"direct" | "domino">("direct");
  const [recordSickPto, setRecordSickPto] = useState(false);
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
  const dominoMoves = useTwoPersonMoves(
    canCall ? (target ?? null) : null,
    read,
    roster,
    policy,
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
    setRecordSickPto(false);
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
      onChange={(next) => {
        setRecordSickPto(false);
        setAbsence(next);
      }}
      onSelect={select}
      onSomeoneElse={startOver}
    />
  );
  function select(shift: Assignment) {
    setAbsence(movedTo(absence!, shift.id));
  }

  const window = absenceWindow(absence);
  const sickLeave =
    recordSickPto && window ? { ...window, employee_id: person } : undefined;
  const startDate = window?.start.slice(0, 10);
  const endDate =
    window &&
    (window.end.endsWith("T00:00:00")
      ? moveDate(window.end.slice(0, 10), -1)
      : window.end.slice(0, 10));
  const spanLabel =
    window && startDate && endDate
      ? window.start.endsWith("T00:00:00") && window.end.endsWith("T00:00:00")
        ? startDate === endDate
          ? dayTitle(startDate)
          : `${dayTitle(startDate)} – ${dayTitle(endDate)}`
        : `${dayTitle(startDate)} ${window.start.slice(11, 16)} – ${dayTitle(window.end.slice(0, 10))} ${window.end.slice(11, 16)}`
      : "";

  function save(
    row: Assignment,
    action: EditorAction,
    shown?: readonly string[],
  ) {
    select(row);
    onEdit(row, action, shown, sickLeave);
  }

  if (!target)
    return (
      <div className="call-off">
        <section className="co-view is-bare" aria-labelledby={headlineId}>
          <header className="co-head">
            <button
              type="button"
              className="btn btn-sm btn-quiet co-back-btn"
              onClick={finish}
            >
              <BackIcon />
              Back to board
            </button>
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
              <TimeOffLink
                employeeId={person}
                name={name}
                startDate={startDate}
                endDate={endDate ?? undefined}
              />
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
              <TimeOffLink
                employeeId={person}
                name={name}
                startDate={startDate}
                endDate={endDate ?? undefined}
              />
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
          <div className="co-rescue-tabs">
            <div
              className="segmented"
              role="group"
              aria-label="Coverage rescue strategy"
            >
              <button
                type="button"
                aria-pressed={rescueTab === "direct"}
                onClick={() => setRescueTab("direct")}
              >
                Call ladder
              </button>
              <button
                type="button"
                aria-pressed={rescueTab === "domino"}
                onClick={() => setRescueTab("domino")}
              >
                2-person domino
                {dominoMoves.list.length > 0
                  ? ` (${dominoMoves.list.length})`
                  : ""}
              </button>
            </div>
          </div>
          <div className="side-panel-body">
            {rescueTab === "direct" ? (
              ranked ? (
                <CallList
                  key={target.id}
                  ranked={ranked}
                  position={position}
                  shiftWhen={when}
                  employeesById={roster.employeesById}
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
              )
            ) : (
              <div className="co-tell">
                {dominoMoves.list.length > 0 && onApplyDomino ? (
                  <DominoArcCanvas
                    target={target}
                    roster={roster}
                    policy={policy}
                    ranked={ranked}
                    moves={dominoMoves}
                    busy={busy}
                    compact
                    onApplyDomino={(chain) => {
                      select(target);
                      onApplyDomino(target, chain, sickLeave);
                    }}
                  />
                ) : (
                  <p className="muted">
                    No 2-person zero-overtime chains are needed or available for
                    this shift. Check Call ladder or leave the shift open below.
                  </p>
                )}
              </div>
            )}
          </div>
          <footer className="co-foot">
            <label className="co-sick-check">
              <input
                type="checkbox"
                checked={recordSickPto}
                onChange={(e) => setRecordSickPto(e.target.checked)}
              />
              <span>
                Also record approved sick time off for {name} ({spanLabel})
              </span>
            </label>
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
              <span className="co-foot-link">
                <TimeOffLink
                  employeeId={person}
                  name={name}
                  startDate={startDate}
                  endDate={endDate ?? undefined}
                />
              </span>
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
          <button
            type="button"
            className="btn btn-sm btn-quiet co-back-btn"
            onClick={finish}
          >
            <BackIcon />
            Back to board
          </button>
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
        <div className="co-stage">
          {canCall &&
            target &&
            ranked &&
            (() => {
              const cleanest = ranked.find(
                (c) => c.tone === "ready" && c.assignable,
              );
              if (!cleanest && dominoMoves.list.length === 0) return null;
              return (
                <div
                  className="co-quick-banner"
                  role="region"
                  aria-label="Fastest cover"
                >
                  {cleanest ? (
                    <>
                      <span className="tag tag-ok">Fastest clean cover</span>
                      <span>
                        <strong>{cleanest.name}</strong> ({cleanest.summary})
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        aria-disabled={busy || undefined}
                        onClick={() => {
                          if (!busy)
                            save(
                              target,
                              {
                                kind: "assign",
                                employee_id: cleanest.employeeId,
                              },
                              cleanest.candidate.warnings.map(
                                (w) => w.warning_id,
                              ),
                            );
                        }}
                      >
                        Assign {cleanest.name}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="tag tag-warn">Zero-OT option</span>
                      <span>
                        No clean direct cover, but{" "}
                        <strong>
                          {dominoMoves.list.length} 2-person domino{" "}
                          {dominoMoves.list.length === 1 ? "move" : "moves"}
                        </strong>{" "}
                        available.
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRescueTab("domino")}
                      >
                        View domino →
                      </button>
                    </>
                  )}
                </div>
              );
            })()}
          {gap ? (
            <DayClock
              gap={gap}
              targetId={target.id}
              position={position}
              absentName={name}
              nameOf={nameOf}
              onSelectShift={onReview}
            />
          ) : (
            <p className="co-head muted">
              The times of this shift cannot be read, so there is no clock.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
