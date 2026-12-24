import {
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { useAnnouncement } from "../lib/announce";
import type { AssignmentIndex } from "../lib/board";
import {
  hoursChange,
  rankCandidates,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { hoursText } from "../lib/duration";
import { hasFacts } from "../lib/findings";
import { readCommandResult } from "../lib/ipc";
import { displayLocalDateTime } from "../lib/localDateTime";
import { getCandidates } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import {
  ACCEPT_NOTE_LIMIT,
  validationCodeLabel,
  type AcceptedFindings,
  type Finding,
} from "../lib/validation";
import {
  findingText,
  monthDay,
  shortHoursTable,
  type Cause,
  type CauseNames,
} from "./causes";
import { FindingDetails } from "./FindingDetails";
import { useFindingPages } from "./useFindingPages";

/** Opens a shift. `returnTo` names the control to focus on the way back. */
export type OpenFinding = (
  returnTo: string,
  assignmentId: string,
  employeeId?: string,
  isSwap?: boolean,
) => void;

const FULL_WEEK = 40 * 60;
const SHORT_LIST = 12;

/** Who is short, and by how much, in each week. */
export function ShortHours({
  cause,
  names,
}: {
  cause: Cause;
  names: CauseNames;
}) {
  const [showsAll, setShowsAll] = useState(false);
  const { weeks, rows } = useMemo(() => shortHoursTable(cause), [cause]);
  if (!rows.length) return null;
  const visible = showsAll ? rows : rows.slice(0, SHORT_LIST);
  return (
    <div className="cause-weeks">
      <div className="cause-weeks-scroll">
        <table>
          <caption>Hours short, by week</caption>
          <thead>
            <tr>
              <td />
              {weeks.map((week) => (
                <th key={week} scope="col">
                  {monthDay(week)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => {
              const cells: ReactNode[] = [];
              let next = 0;
              row.cells.forEach((cell, index) => {
                if (cell.week > next)
                  cells.push(
                    <td key={`gap-${next}`} colSpan={cell.week - next} />,
                  );
                cells.push(
                  <td key={index} colSpan={cell.span}>
                    <span
                      className="cause-short"
                      style={
                        {
                          "--v": Math.min(1, cell.short / FULL_WEEK),
                        } as CSSProperties
                      }
                    >
                      {hoursText(cell.short)}
                      <span className="visually-hidden"> h</span>
                    </span>
                  </td>,
                );
                next = Math.max(next, cell.week) + cell.span;
              });
              if (next < weeks.length)
                cells.push(<td key="rest" colSpan={weeks.length - next} />);
              return (
                <tr key={row.employeeId}>
                  <th scope="row">{names.full(row.employeeId)}</th>
                  {cells}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > SHORT_LIST && (
        <button
          type="button"
          className="btn-link"
          aria-expanded={showsAll}
          onClick={() => setShowsAll(!showsAll)}
        >
          {showsAll ? "Show fewer" : `Show all ${rows.length} people`}
        </button>
      )}
    </div>
  );
}

/** The best three people nothing speaks against, in the order used elsewhere. */
function QuickFixOpenShift({
  scheduleId,
  assignment,
  roster,
  policy,
  disabled,
  onQuickAssign,
}: {
  scheduleId: string;
  assignment: Assignment;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  disabled: boolean;
  onQuickAssign: (assignment: Assignment, employeeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [options, setOptions] = useState<readonly RankedCandidate[] | null>(
    null,
  );
  const [err, setErr] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  useAnnouncement(err, "assertive");

  async function load() {
    setOpen(true);
    if (options !== null) return;
    // The pressed button is replaced by the result.
    focusAfterRender(() => panel.current);
    setLoading(true);
    setErr("");
    try {
      const data = readCommandResult(
        await getCandidates(scheduleId, assignment.id),
      );
      setOptions(
        rankCandidates(data.candidates, assignment, roster, policy)
          .filter((c) => c.tone === "ready")
          .slice(0, 3),
      );
    } catch {
      setErr("Could not check who can take it.");
    } finally {
      setLoading(false);
    }
  }

  if (!open) {
    return (
      <button type="button" className="btn btn-sm" onClick={() => void load()}>
        Who can take it
      </button>
    );
  }

  return (
    <div
      className="cause-quickfix"
      role="group"
      aria-label="Who can take it"
      ref={panel}
      tabIndex={-1}
    >
      {loading && <span className="fine-print">Checking who can take it…</span>}
      {err && (
        <>
          <span className="fine-print">{err}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void load()}
          >
            Try again
          </button>
        </>
      )}
      {options && options.length === 0 && (
        <span className="fine-print">
          No one fits without a warning. Open the shift to see everyone.
        </span>
      )}
      {options &&
        options.map((c) => (
          <button
            key={c.employeeId}
            type="button"
            className="btn btn-sm"
            title={c.summary}
            aria-disabled={disabled || undefined}
            onClick={() => {
              if (!disabled) onQuickAssign(assignment, c.employeeId);
            }}
          >
            Assign {c.name} ({hoursChange(c)})
          </button>
        ))}
    </div>
  );
}

/** The single findings behind a cause, each with its shift and its reasons. */
export function FindingList({
  findings,
  names,
  roster,
  schedule,
  page,
  onPage,
  hasText = true,
  disabled,
  onOpen,
  policy,
  onQuickAssign,
}: {
  findings: readonly Finding[];
  names: CauseNames;
  roster: AssignmentIndex | undefined;
  schedule: Schedule | null;
  page: number;
  onPage: (page: number) => void;
  /** False when the cause already says what its one finding says. */
  hasText?: boolean;
  /** No shift can be opened or changed right now. */
  disabled: boolean;
  onOpen: OpenFinding;
  policy: SchedulingPolicy | undefined;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
}) {
  const pages = useFindingPages(findings, page, onPage, "findings");
  const isEditable = schedule?.status === "draft" && !schedule.archived_at;
  function link(label: string, returnTo: string, id: string, isSwap = false) {
    return (
      <button
        type="button"
        className="btn-link"
        data-finding-id={returnTo}
        aria-disabled={disabled || undefined}
        onClick={() => {
          if (!disabled) onOpen(returnTo, id, undefined, isSwap);
        }}
      >
        {label}
      </button>
    );
  }
  return (
    <>
      {pages.top}
      <ul className="cause-findings">
        {pages.visible.map((f) => {
          const row = names.shift(f.assignment_id);
          return (
            <li key={f.id}>
              {hasText && <FindingSentence finding={f} names={names} />}
              {f.actual_datetime && !row && (
                <p className="fine-print">
                  {displayLocalDateTime(f.actual_datetime)}
                </p>
              )}
              {(f.assignment_id || f.counterpart_assignment_id) && (
                <div className="cause-links">
                  {f.assignment_id && link("Open shift", f.id, f.assignment_id)}
                  {f.counterpart_assignment_id &&
                    link(
                      f.assignment_id ? "Open related shift" : "Open shift",
                      `${f.id}:related`,
                      f.counterpart_assignment_id,
                    )}
                  {f.assignment_id &&
                    isEditable &&
                    f.code === "preferred_time_mismatch" &&
                    row?.assigned_employee_id &&
                    link("Find a swap", `${f.id}:swap`, f.assignment_id, true)}
                  {isEditable &&
                    f.code === "open_shift" &&
                    onQuickAssign &&
                    roster &&
                    policy &&
                    row?.open_shift &&
                    !row.locked && (
                      <QuickFixOpenShift
                        scheduleId={schedule.id}
                        assignment={row}
                        roster={roster}
                        policy={policy}
                        disabled={disabled}
                        onQuickAssign={onQuickAssign}
                      />
                    )}
                </div>
              )}
              {hasFacts(f.context) && (
                <details className="cause-why">
                  <summary>Why</summary>
                  <FindingDetails finding={f} />
                </details>
              )}
            </li>
          );
        })}
      </ul>
      {pages.bottom}
    </>
  );
}

function FindingSentence({
  finding,
  names,
}: {
  finding: Finding;
  names: CauseNames;
}) {
  const text = findingText(finding, names);
  if (!text)
    return (
      <>
        <p>{finding.message}</p>
        {finding.employee_id && (
          <p className="fine-print">{names.full(finding.employee_id)}</p>
        )}
      </>
    );
  if (!finding.employee_id) return <p>{text}</p>;
  const isVerb = /^(?:works|has) /u.test(text);
  return (
    <p>
      <strong>{names.short(finding.employee_id)}</strong>
      {isVerb ? " " : ": "}
      {text}
      {isVerb && !text.endsWith(".") && "."}
    </p>
  );
}

/** Accepts every warning of a cause at once, with a note if one is wanted. */
export function CauseActions({
  isAccepted,
  isSaving,
  canAccept,
  note,
  onNote,
  label = "Accept",
  onAccept,
  onUndo,
  children,
}: {
  isAccepted: boolean;
  isSaving: boolean;
  /** False for problems, and on a schedule that can no longer change. */
  canAccept: boolean;
  /** Null while its field is closed. */
  note: string | null;
  onNote: (note: string) => void;
  label?: string;
  onAccept: (note: string) => void;
  onUndo: () => void;
  children?: ReactNode;
}) {
  const noteId = useId();
  const input = useRef<HTMLInputElement>(null);
  const focusAfterRender = useFocusAfterRender();
  if (!canAccept)
    return children ? <div className="cause-actions">{children}</div> : null;
  if (isAccepted)
    return (
      <div className="cause-actions">
        <button
          type="button"
          className="btn"
          data-cause-action
          aria-disabled={isSaving || undefined}
          onClick={() => {
            if (!isSaving) onUndo();
          }}
        >
          Undo accept
        </button>
      </div>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!isSaving) onAccept(note ?? "");
      }}
    >
      {note !== null && (
        <p className="cause-note">
          <label htmlFor={noteId}>Note kept with the schedule</label>
          <input
            ref={input}
            id={noteId}
            type="text"
            value={note}
            maxLength={ACCEPT_NOTE_LIMIT}
            onChange={(e) => onNote(e.target.value)}
          />
        </p>
      )}
      <div className="cause-actions">
        <button
          type="submit"
          className="btn btn-primary"
          data-cause-action
          aria-disabled={isSaving || undefined}
        >
          {label}
        </button>
        {children}
        {note === null && (
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => {
              onNote("");
              focusAfterRender(() => input.current);
            }}
          >
            Add a note
          </button>
        )}
      </div>
    </form>
  );
}

/** The notes left while accepting, shown with a finalized schedule. */
export function AcceptedNotes({ accepted }: { accepted: AcceptedFindings }) {
  const notes = useMemo(() => {
    const notes = new Map<string, Map<string, number>>();
    for (const { note, code } of accepted.values()) {
      if (!note) continue;
      const codes = notes.get(note) ?? new Map<string, number>();
      const label = validationCodeLabel(code);
      codes.set(label, (codes.get(label) ?? 0) + 1);
      notes.set(note, codes);
    }
    return [...notes];
  }, [accepted]);
  if (!notes.length) return null;
  return (
    <details className="accepted-notes">
      <summary>{plural(notes.length, "note")} from finalizing</summary>
      <ul>
        {notes.map(([note, codes]) => (
          <li key={note}>
            <p>{note}</p>
            <p className="fine-print">
              {Array.from(codes, ([label, count]) =>
                count > 1 ? `${label} (${count})` : label,
              ).join(", ")}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}
