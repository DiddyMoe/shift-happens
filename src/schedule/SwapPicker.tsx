import { useDeferredValue, useMemo, useState } from "react";
import {
  type AssignmentIndex,
  employeeLabel,
  positionWithSlot,
  boardShiftClock,
  shiftClock,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { displayLocalDate } from "../lib/localDate";
import { shiftNameHasClock } from "../lib/shiftTime";
import { colorStyle } from "../lib/magnetColor";
import {
  computeCandidateRestContext,
  prepareRestCalculation,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";

const SWAP_PAGE_SIZE = 24;
const BLOCKED_PAGE_SIZE = 16;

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

function rowsByEmployee(rows: readonly Assignment[]) {
  const byEmployee = new Map<string, Assignment[]>();
  for (const item of rows) {
    const id = item.assigned_employee_id;
    if (!id) continue;
    const list = byEmployee.get(id);
    if (list) list.push(item);
    else byEmployee.set(id, [item]);
  }
  return byEmployee;
}

function swapRestPreview(
  row: Assignment,
  other: Assignment,
  byEmployee: ReadonlyMap<string, readonly Assignment[]>,
  policy: SchedulingPolicy,
) {
  // Rest only depends on the two people's own shifts. After the swap, those
  // are their current shifts other than the two being traded, plus the two.
  const nearby = [row, other];
  for (const id of new Set([
    row.assigned_employee_id,
    other.assigned_employee_id,
  ])) {
    if (!id) continue;
    for (const item of byEmployee.get(id) ?? [])
      if (item.id !== row.id && item.id !== other.id) nearby.push(item);
  }
  const simulated = nearby.map((item) => {
    if (item.id === row.id) {
      return {
        ...item,
        assigned_employee_id: other.assigned_employee_id,
        open_shift: other.open_shift,
      };
    }
    if (item.id === other.id) {
      return {
        ...item,
        assigned_employee_id: row.assigned_employee_id,
        open_shift: row.open_shift,
      };
    }
    return item;
  });
  let overlap = false;
  let short = false;
  let rowRestMin: number | null = null;
  let otherRestMin: number | null = null;
  if (other.assigned_employee_id) {
    const ctx = computeCandidateRestContext(
      other.assigned_employee_id,
      simulated,
      prepareRestCalculation(row, policy),
    );
    const mins = [ctx.restBeforeMinutes, ctx.restAfterMinutes].filter(
      (v): v is number => v !== null,
    );
    if (mins.length) otherRestMin = Math.min(...mins);
    if (ctx.overlap) overlap = true;
    else if (ctx.short) short = true;
  }
  if (!overlap && row.assigned_employee_id) {
    const ctx = computeCandidateRestContext(
      row.assigned_employee_id,
      simulated,
      prepareRestCalculation(other, policy),
    );
    const mins = [ctx.restBeforeMinutes, ctx.restAfterMinutes].filter(
      (v): v is number => v !== null,
    );
    if (mins.length) rowRestMin = Math.min(...mins);
    if (ctx.overlap) overlap = true;
    else if (ctx.short) short = true;
  }
  const deltaMin =
    other.shift_paid_minutes_snapshot - row.shift_paid_minutes_snapshot;
  const samePos = other.shift_position_id === row.shift_position_id;
  if (overlap)
    return {
      tier: 3 as const,
      label: "Overlap",
      tone: "tag-danger" as const,
      rowRestMin,
      otherRestMin,
      deltaMin,
      samePos,
    };
  if (short)
    return {
      tier: 2 as const,
      label: "Short rest",
      tone: "tag-warn" as const,
      rowRestMin,
      otherRestMin,
      deltaMin,
      samePos,
    };
  return {
    tier: 1 as const,
    label: "Rest OK",
    tone: "tag-ok" as const,
    rowRestMin,
    otherRestMin,
    deltaMin,
    samePos,
  };
}

type SwapEntry = {
  other: Assignment;
  preview: ReturnType<typeof swapRestPreview> | null;
};

// Same role first, then shorter or equal hours (helps reduce overtime).
function byFit(a: SwapEntry, b: SwapEntry) {
  return (
    Number(b.preview?.samePos ?? false) - Number(a.preview?.samePos ?? false) ||
    (a.preview?.deltaMin ?? 0) - (b.preview?.deltaMin ?? 0) ||
    a.other.schedule_date.localeCompare(b.other.schedule_date)
  );
}

// A group header gives the group's full count, and says when only part of
// the group is listed.
function groupCount(shown: number, total: number) {
  return shown < total ? `${shown} of ${total}` : String(total);
}

/**
 * #29 Bilateral Shift Swap Workbench:
 * Pinned header for the shift being traded, same-position filter, 3-tier ranking
 * (recommended / short rest / collapsed overlaps), and 2-person hours+rest summary.
 */
export function SwapPicker({
  row,
  roster,
  policy,
  disabled,
  onSwap,
}: {
  row: Assignment;
  roster: AssignmentIndex;
  policy?: SchedulingPolicy | undefined;
  disabled: boolean;
  onSwap: (target: Assignment) => void;
}) {
  const { findRosterIds, rows: swapTargets } = roster;
  const [swapSearch, setSwapSearch] = useState("");
  const [samePositionOnly, setSamePositionOnly] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [swapLimit, setSwapLimit] = useState(SWAP_PAGE_SIZE);
  const [blockedLimit, setBlockedLimit] = useState(BLOCKED_PAGE_SIZE);

  const swapText = useMemo(() => createSwapSearch(), []);
  const byEmployee = useMemo(() => rowsByEmployee(swapTargets), [swapTargets]);
  // Rate every possible trade once. Typing and the role filter only narrow
  // these results; the search runs a render behind so typing stays smooth.
  const rated = useMemo(() => {
    const rec: SwapEntry[] = [];
    const caut: SwapEntry[] = [];
    const blk: SwapEntry[] = [];
    if (row.locked) return { rec, caut, blk };
    for (const other of swapTargets) {
      if (other.id === row.id || other.locked) continue;
      if (
        other.assigned_employee_id === row.assigned_employee_id &&
        other.open_shift === row.open_shift
      )
        continue;
      const preview = policy
        ? swapRestPreview(row, other, byEmployee, policy)
        : null;
      const entry = { other, preview };
      if (preview?.tier === 3) blk.push(entry);
      else if (preview?.tier === 2) caut.push(entry);
      else rec.push(entry);
    }
    rec.sort(byFit);
    caut.sort(byFit);
    return { rec, caut, blk };
  }, [swapTargets, byEmployee, row, policy]);

  const query = useDeferredValue(swapSearch);
  const matches = useMemo(() => {
    const q = query.trim().normalize("NFC").toLowerCase();
    const staffIds = q ? findRosterIds(query) : null;
    const keep = ({ other }: SwapEntry) => {
      if (samePositionOnly && other.shift_position_id !== row.shift_position_id)
        return false;
      if (!q) return true;
      const id = other.assigned_employee_id;
      return Boolean(id && staffIds?.has(id)) || swapText(other).includes(q);
    };
    return {
      rec: rated.rec.filter(keep),
      caut: rated.caut.filter(keep),
      blk: rated.blk.filter(keep),
    };
  }, [rated, query, samePositionOnly, row, findRosterIds, swapText]);

  if (row.locked) {
    return (
      <p className="field-help">
        Unlock this shift to swap staff with another shift on the board.
      </p>
    );
  }

  const recommended = matches.rec.slice(0, swapLimit);
  const caution = matches.caut.slice(
    0,
    Math.max(8, swapLimit - matches.rec.length),
  );
  const blocked = matches.blk;
  const totalVisible = matches.rec.length + matches.caut.length;

  const renderCard = ({ other, preview }: SwapEntry) => {
    const giver = row.open_shift ? "Open shift" : employeeLabel(row);
    const receiver = other.open_shift ? "Open shift" : employeeLabel(other);
    return (
      <div
        key={other.id}
        className="swap-row"
        style={colorStyle("--swatch", other.shift_color_snapshot)}
      >
        <div className="swap-row-main">
          <div className="swap-row-top">
            <strong>{receiver}</strong>
            <span className="fine-print">
              {displayLocalDate(other.schedule_date)}
            </span>
            {preview && (
              <span className={`tag ${preview.tone}`}>{preview.label}</span>
            )}
            {preview?.samePos && (
              <span className="tag tag-info">Same role</span>
            )}
          </div>
          <div className="swap-row-meta">
            <span className="cand-rest-seg">{positionWithSlot(other)}</span>
            <span className="cand-rest-seg">{other.shift_name_snapshot}</span>
            {!shiftNameHasClock(
              other.shift_name_snapshot,
              other.actual_start_datetime.slice(11, 16),
              other.actual_end_datetime.slice(11, 16),
            ) && (
              <span className="cand-rest-seg display">
                {boardShiftClock(other)}
              </span>
            )}
          </div>
          {preview && (
            <div className="fine-print" style={{ marginTop: 3 }}>
              {giver}:{" "}
              {preview.deltaMin === 0
                ? `${formatHours(0)} change`
                : `${preview.deltaMin > 0 ? "+" : "−"}${formatHours(Math.abs(preview.deltaMin))}`}
              {preview.rowRestMin !== null
                ? ` (${formatHours(Math.max(0, preview.rowRestMin))} rest)`
                : ""}
              {" · "}
              {receiver}:{" "}
              {preview.deltaMin === 0
                ? `${formatHours(0)} change`
                : `${preview.deltaMin < 0 ? "+" : "−"}${formatHours(Math.abs(preview.deltaMin))}`}
              {preview.otherRestMin !== null
                ? ` (${formatHours(Math.max(0, preview.otherRestMin))} rest)`
                : ""}
            </div>
          )}
        </div>
        <button
          type="button"
          className={`btn btn-sm cand-quick-assign${preview?.tier === 1 ? " btn-primary" : ""}`}
          aria-label={`Swap with ${receiver} · ${positionWithSlot(other)} · ${other.shift_name_snapshot} · ${displayLocalDate(other.schedule_date)} · ${boardShiftClock(other)}`}
          disabled={disabled}
          onClick={() => onSwap(other)}
        >
          Swap
        </button>
      </div>
    );
  };

  return (
    <div className="swap-picker">
      {/* Pinned Give Shift Context */}
      <div
        className="panel-quiet"
        style={{
          padding: "8px 10px",
          marginBottom: 8,
          borderLeft: "3px solid var(--accent)",
        }}
      >
        <div className="fine-print">Shift being traded</div>
        <strong>
          {row.open_shift ? "Open shift" : employeeLabel(row)} ·{" "}
          {positionWithSlot(row)} · {displayLocalDate(row.schedule_date)} (
          {boardShiftClock(row)} ·{" "}
          {formatHours(row.shift_paid_minutes_snapshot)})
        </strong>
      </div>

      <div className="cluster" style={{ marginBottom: 8 }}>
        <div className="cand-search" style={{ flex: 1 }}>
          <input
            type="search"
            placeholder="Search by staff, position, or date…"
            aria-label="Search shift to swap with"
            value={swapSearch}
            onChange={(e) => {
              setSwapSearch(e.target.value);
              setSwapLimit(SWAP_PAGE_SIZE);
              setBlockedLimit(BLOCKED_PAGE_SIZE);
            }}
          />
        </div>
        <button
          type="button"
          className={`btn btn-sm${samePositionOnly ? " btn-primary" : ""}`}
          aria-pressed={samePositionOnly}
          onClick={() => setSamePositionOnly((v) => !v)}
        >
          Same role
        </button>
      </div>

      <div className="cand-list">
        {recommended.length > 0 && (
          <div className="swap-date-group">
            <div className="swap-date-head">
              Recommended trades (
              {groupCount(recommended.length, matches.rec.length)})
            </div>
            {recommended.map(renderCard)}
          </div>
        )}
        {caution.length > 0 && (
          <div className="swap-date-group">
            <div className="swap-date-head">
              Soft caution · short rest (
              {groupCount(caution.length, matches.caut.length)})
            </div>
            {caution.map(renderCard)}
          </div>
        )}
        {recommended.length + caution.length < totalVisible && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setSwapLimit((limit) => limit + SWAP_PAGE_SIZE)}
          >
            Show more trades ({recommended.length + caution.length} of{" "}
            {totalVisible} shown)
          </button>
        )}
        {blocked.length > 0 && (
          <div className="swap-date-group">
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-expanded={showBlocked}
              onClick={() => setShowBlocked((v) => !v)}
            >
              {showBlocked ? "Hide " : "Show "}
              {plural(blocked.length, "blocked overlap")}
              <span aria-hidden="true">{showBlocked ? " ▴" : " ▾"}</span>
            </button>
            {showBlocked && blocked.slice(0, blockedLimit).map(renderCard)}
            {showBlocked && blocked.length > blockedLimit && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setBlockedLimit((limit) => limit + BLOCKED_PAGE_SIZE)
                }
              >
                Show more overlaps ({blockedLimit} of {blocked.length} shown)
              </button>
            )}
          </div>
        )}
        {recommended.length === 0 &&
          caution.length === 0 &&
          blocked.length === 0 && (
            <p className="muted">No unlocked shifts match your filter.</p>
          )}
      </div>
    </div>
  );
}
