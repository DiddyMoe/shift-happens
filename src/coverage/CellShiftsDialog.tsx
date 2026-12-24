import { useId, useRef, useState, type KeyboardEvent } from "react";
import { DirtySwitchDialog } from "../RecordControls";
import { ModalDialog } from "../components/ModalDialog";
import { useDialogDraft } from "../hooks/useWindowDraft";
import { announce } from "../lib/announce";
import { isOvernightShift } from "../lib/positionsCoverage";
import { isActive, statusSuffix } from "../lib/records";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { formatShiftWithClock } from "../lib/shiftTime";
import { timingFor } from "./timings";
import {
  clock,
  fingerprint,
  lineKey,
  MAX_NEEDED,
  TYPING_GAP_MS,
  type NeedLine,
} from "./weeklyNeeds";

interface Row {
  readonly id: number;
  readonly shiftId: string;
  /** Kept while another shift is tried, so use `startOf` to read it. */
  readonly start: number;
  readonly count: string;
}

const countOf = (text: string) => {
  const count = Number(text);
  return Number.isInteger(count) && count >= 1 && count <= MAX_NEEDED
    ? count
    : null;
};

/** Which shifts one cell's number stands for. Nothing here is saved yet. */
export function CellShiftsDialog({
  title,
  lines,
  startCount,
  typedAt,
  shifts,
  onUse,
  onClose,
}: {
  title: string;
  lines: readonly NeedLine[];
  /** The number already typed into an empty cell. */
  startCount: number;
  /** When its last digit was typed, if it was. More digits may follow. */
  typedAt: number | undefined;
  shifts: readonly ShiftTemplate[];
  onUse: (lines: readonly NeedLine[]) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const problemId = useId();
  const nextId = useRef(lines.length + 1);
  const addButton = useRef<HTMLButtonElement>(null);
  const lastDigitAt = useRef(typedAt ?? -Infinity);
  const [rows, setRows] = useState<readonly Row[]>(() =>
    lines.length
      ? lines.map((line, id) => ({
          id,
          shiftId: line.shiftId,
          start: line.start,
          count: String(line.count),
        }))
      : [{ id: 0, shiftId: "", start: 0, count: String(startCount) }],
  );
  const [problem, setProblem] = useState("");
  const shiftOf = (id: string) => shifts.find((shift) => shift.id === id);
  /** Only a shift in the small hours can belong to the day before it starts,
   * or one that is saved that way. */
  const canStartNextDay = (shift: ShiftTemplate) =>
    !isOvernightShift(shift) &&
    (Number(clock(shift.start_time)) < 600 ||
      lines.some((line) => line.shiftId === shift.id && line.start === 1));
  const startOf = (row: Row, shift: ShiftTemplate) =>
    canStartNextDay(shift) ? row.start : 0;
  const result = rows.map((row): NeedLine | null => {
    const shift = shiftOf(row.shiftId);
    const count = countOf(row.count);
    if (!shift || count === null) return null;
    const { start, end } = timingFor(shift, startOf(row, shift));
    return { shiftId: shift.id, start, end, count };
  });
  const complete = result.filter((line) => line !== null);
  // An empty first row is only an offer to pick a shift.
  const untouched =
    !lines.length && rows.length === 1 && !rows[0]!.shiftId && !problem;
  const dirty =
    !untouched &&
    (complete.length < rows.length ||
      fingerprint(complete) !== fingerprint(lines));
  const { requestClose, confirmation } = useDialogDraft(
    dirty,
    "the shifts of this cell",
    onClose,
  );
  const change = (id: number, patch: Partial<Row>) => {
    setProblem("");
    setRows((all) =>
      all.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  };
  /**
   * This opens on the first digit of a number typed into the grid. The digits
   * after it arrive here and still belong to the number.
   */
  function goOnTyping(event: KeyboardEvent) {
    const row = rows[0];
    if (
      !row ||
      event.target instanceof HTMLInputElement ||
      !/^\d$/.test(event.key) ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.timeStamp - lastDigitAt.current >= TYPING_GAP_MS
    )
      return;
    event.preventDefault();
    const count = row.count + event.key;
    if (Number(count) > MAX_NEEDED) return;
    lastDigitAt.current = event.timeStamp;
    change(row.id, { count });
    announce(count);
  }
  function use() {
    if (complete.length < rows.length) {
      setProblem(
        rows.some((row) => !shiftOf(row.shiftId))
          ? "Pick a shift on every line, or remove the line."
          : `Use a whole number from 1 to ${MAX_NEEDED} on every line.`,
      );
      return;
    }
    if (new Set(complete.map(lineKey)).size < complete.length) {
      setProblem("The same shift is listed twice. Put the people on one line.");
      return;
    }
    onUse(complete);
  }
  return (
    <ModalDialog
      className="dialog wn-shifts"
      aria-labelledby={titleId}
      busy={false}
      onClose={requestClose}
      onKeyDown={goOnTyping}
    >
      <form
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          use();
        }}
      >
        <header className="dialog-head">
          <h2 id={titleId}>{title}</h2>
        </header>
        <p>Which shift, and how many people on it.</p>
        <ul className="wn-shift-lines">
          {rows.map((row, i) => {
            const shift = shiftOf(row.shiftId);
            const listed = shifts.filter(
              (s) =>
                isActive(s) ||
                s.id === row.shiftId ||
                lines.some((line) => line.shiftId === s.id),
            );
            return (
              <li key={row.id}>
                <label>
                  Shift
                  <select
                    value={row.shiftId}
                    onChange={(event) =>
                      change(row.id, { shiftId: event.target.value })
                    }
                  >
                    {!row.shiftId && <option value="">Pick a shift</option>}
                    {listed.map((s) => (
                      <option key={s.id} value={s.id}>
                        {formatShiftWithClock(
                          s.name,
                          clock(s.start_time),
                          clock(s.end_time),
                        )}
                        {statusSuffix(s)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="wn-shift-count">
                  People
                  <input
                    type="number"
                    min={1}
                    max={MAX_NEEDED}
                    value={row.count}
                    onChange={(event) =>
                      change(row.id, { count: event.target.value })
                    }
                  />
                </label>
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-label={`Remove line ${i + 1}`}
                  onClick={() => {
                    setProblem("");
                    setRows((all) => all.filter((r) => r.id !== row.id));
                    addButton.current?.focus();
                  }}
                >
                  Remove
                </button>
                {shift && canStartNextDay(shift) && (
                  <label className="wn-shift-next">
                    <input
                      type="checkbox"
                      checked={row.start === 1}
                      onChange={(event) =>
                        change(row.id, { start: event.target.checked ? 1 : 0 })
                      }
                    />
                    Starts after midnight, on the next day
                  </label>
                )}
              </li>
            );
          })}
        </ul>
        {!rows.length && <p className="wn-shift-none">Nobody is needed.</p>}
        <button
          ref={addButton}
          type="button"
          className="btn btn-sm"
          onClick={() => {
            setProblem("");
            const id = nextId.current++;
            setRows((all) => [
              ...all,
              { id, shiftId: "", start: 0, count: "1" },
            ]);
          }}
        >
          {rows.length ? "Add another shift" : "Add a shift"}
        </button>
        <p id={problemId} className="wn-shift-problem" role="alert">
          {problem}
        </p>
        <div className="dialog-actions">
          <button type="button" className="btn" onClick={requestClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            aria-describedby={problem ? problemId : undefined}
          >
            Use these
          </button>
        </div>
      </form>
      {confirmation && <DirtySwitchDialog {...confirmation} />}
    </ModalDialog>
  );
}
