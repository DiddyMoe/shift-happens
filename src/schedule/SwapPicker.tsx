import { useMemo, useState } from "react";
import {
  type AssignmentIndex,
  employeeLabel,
  positionWithSlot,
  boardShiftClock,
  shiftClock,
} from "../lib/board";
import { displayLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";

const SWAP_PAGE_SIZE = 24;

// A broad search may fill the first page after only a few shifts. Format
// only the rows reached, then reuse their text as the manager keeps typing.
function createSwapSearch() {
  const cache = new WeakMap<Assignment, string>();
  return (shift: Assignment) => {
    let text = cache.get(shift);
    if (text === undefined) {
      text = [
        shift.open_shift ? "Open shift" : employeeLabel(shift),
        positionWithSlot(shift),
        shift.schedule_date,
        shiftClock(shift),
        boardShiftClock(shift),
        shift.shift_name_snapshot,
        shift.position_name_snapshot,
      ]
        .join(" ")
        .normalize("NFC")
        .toLowerCase();
      cache.set(shift, text);
    }
    return text;
  };
}

export function SwapPicker({
  row,
  roster,
  disabled,
  onSwap,
}: {
  row: Assignment;
  roster: AssignmentIndex;
  disabled: boolean;
  onSwap: (target: Assignment) => void;
}) {
  const { findRosterIds, rows: swapTargets } = roster;
  const [swapOpen, setSwapOpen] = useState(false);
  const [swapSearch, setSwapSearch] = useState("");
  const [swapLimit, setSwapLimit] = useState(SWAP_PAGE_SIZE);

  const swapText = useMemo(
    () => (swapOpen ? createSwapSearch() : null),
    [swapOpen],
  );
  const filteredSwapTargets = useMemo(() => {
    if (!swapText || row.locked) return [];
    const q = swapSearch.trim().normalize("NFC").toLowerCase();
    const staffIds = findRosterIds(swapSearch);
    const matches: Assignment[] = [];
    for (const other of swapTargets) {
      if (other.id === row.id || other.locked) continue;
      if (
        other.assigned_employee_id === row.assigned_employee_id &&
        other.open_shift === row.open_shift
      )
        continue;
      if (
        q &&
        !(
          other.assigned_employee_id &&
          staffIds?.has(other.assigned_employee_id)
        ) &&
        !swapText(other).includes(q)
      )
        continue;
      matches.push(other);
      if (matches.length > swapLimit) break;
    }
    return matches;
  }, [swapText, swapTargets, swapSearch, swapLimit, row, findRosterIds]);

  if (row.locked) return null;
  return (
    <details
      className="sheet-section"
      onToggle={(event) => setSwapOpen(event.currentTarget.open)}
    >
      <summary>Swap with another shift</summary>
      <p className="field-help">
        Atomically trades staff between this shift and another shift on the
        board (evaluated together so no false overlap or overtime warnings
        fire). You can also drag one shift onto another on the board.
      </p>
      <div className="cand-search">
        <input
          type="search"
          placeholder="Search by staff, position, or date…"
          aria-label="Search shift to swap with"
          value={swapSearch}
          onChange={(e) => {
            setSwapSearch(e.target.value);
            setSwapLimit(SWAP_PAGE_SIZE);
          }}
        />
      </div>
      <div className="cand-list">
        {filteredSwapTargets.slice(0, swapLimit).map((other) => (
          <div key={other.id} className="cand-row-wrap">
            <div className="cand-card" style={{ cursor: "default" }}>
              <div className="cand-card-top">
                <strong>
                  {other.open_shift ? "Open shift" : employeeLabel(other)}
                </strong>
                <span className="tag">{positionWithSlot(other)}</span>
              </div>
              <div className="cand-card-meta">
                <span>{other.shift_name_snapshot}</span>
                <span>{displayLocalDate(other.schedule_date)}</span>
                <span>{boardShiftClock(other)}</span>
              </div>
            </div>
            <button
              type="button"
              className="btn cand-quick-assign"
              aria-label={`Swap with ${other.open_shift ? "open shift" : employeeLabel(other)} · ${positionWithSlot(other)} · ${other.shift_name_snapshot} · ${other.schedule_date} · ${boardShiftClock(other)}`}
              disabled={disabled}
              onClick={() => onSwap(other)}
            >
              Swap
            </button>
          </div>
        ))}
        {filteredSwapTargets.length > swapLimit && (
          <button
            type="button"
            className="btn"
            onClick={() => setSwapLimit((limit) => limit + SWAP_PAGE_SIZE)}
          >
            Show more shifts
          </button>
        )}
        {filteredSwapTargets.length === 0 && (
          <p className="muted">No unlocked shifts match your search.</p>
        )}
      </div>
    </details>
  );
}
