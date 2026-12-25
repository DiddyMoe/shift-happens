import { useDeferredValue, useMemo, useRef, useState } from "react";
import { localNow } from "../callOff/absence";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import {
  type AssignmentIndex,
  boardShiftClock,
  employeeLabel,
  positionLabel,
  positionWithSlot,
  shiftClock,
  shiftsForRest,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import {
  computeCandidateRestContext,
  daysInARowWith,
  prepareRestCalculation,
  workweekRange,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import type { Assignment } from "../lib/schedules";
import { shortNames } from "../lib/shortNames";
import { plural } from "../lib/text";

const SWAP_PAGE_SIZE = 24;
const BLOCKED_PAGE_SIZE = 16;

/** The warnings a row already shows: an overlap in its heading, days in a row
 * beside the name. The editor has no warning for a short rest. */
function shownCodes(preview: SwapEntry["preview"]): readonly string[] {
  if (!preview) return [];
  return [
    ...(preview.tier === 3
      ? ["employee_assignment_overlap", "multiple_shifts_same_day"]
      : []),
    ...(preview.rowDays || preview.otherDays
      ? ["max_consecutive_workdays"]
      : []),
  ];
}

function createSwapSearch() {
  const cache = new WeakMap<Assignment, string>();
  return (shift: Assignment) => {
    let text = cache.get(shift);
    if (text === undefined) {
      text = [
        shift.open_shift ? "Open shift" : employeeLabel(shift),
        positionWithSlot(shift),
        shift.schedule_date,
        dayTitle(shift.schedule_date),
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

/** The days in a row that taking `gets` for `gives` leads to, if too many. */
function tooManyDays(
  gets: Assignment,
  gives: Assignment,
  kept: readonly Assignment[],
  policy: SchedulingPolicy,
): number | null {
  const date = gets.schedule_date;
  // The same days as before.
  if (
    gives.schedule_date === date ||
    kept.some((s) => s.schedule_date === date)
  )
    return null;
  const days = daysInARowWith(date, kept);
  return days > policy.maxConsecutiveWorkdays ? days : null;
}

// `rowRest` is prepared for the shift being traded, and `rowKept` is what the
// person giving it up keeps. Both are the same whichever shift it goes for.
function swapRestPreview(
  rowRest: ReturnType<typeof prepareRestCalculation>,
  rowKept: readonly Assignment[],
  other: Assignment,
  roster: AssignmentIndex,
) {
  const { targetShift: row, policy } = rowRest;
  let overlap = false;
  let short = false;
  let rowRestMin: number | null = null;
  let otherRestMin: number | null = null;
  let rowDays: number | null = null;
  let otherDays: number | null = null;
  if (other.assigned_employee_id) {
    const otherKept = shiftsForRest(roster, other.assigned_employee_id).filter(
      (item) => item.id !== other.id,
    );
    const ctx = computeCandidateRestContext(
      other.assigned_employee_id,
      otherKept,
      rowRest,
    );
    otherDays = tooManyDays(row, other, otherKept, policy);
    const mins = [ctx.restBeforeMinutes, ctx.restAfterMinutes].filter(
      (v): v is number => v !== null,
    );
    if (mins.length) otherRestMin = Math.min(...mins);
    if (ctx.overlap) overlap = true;
    else if (ctx.short) short = true;
  }
  if (row.assigned_employee_id)
    rowDays = tooManyDays(other, row, rowKept, policy);
  if (!overlap && row.assigned_employee_id) {
    const ctx = computeCandidateRestContext(
      row.assigned_employee_id,
      rowKept,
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
  return {
    tier: overlap
      ? (3 as const)
      : short || rowDays || otherDays
        ? (2 as const)
        : (1 as const),
    rowDays,
    otherDays,
    rowRestMin,
    otherRestMin,
    deltaMin,
    samePos,
  };
}

/** "Jo: 2 h more, 15.5 h rest, 6 days in a row" */
function tradeText(
  name: string,
  delta: number,
  rest: number | null,
  days: number | null,
) {
  const hours = delta
    ? `${formatHours(Math.abs(delta))} ${delta > 0 ? "more" : "less"}`
    : "same hours";
  const gap = rest !== null && rest > 0 ? formatHours(rest) : "no";
  return `${name}: ${hours}${rest === null ? "" : `, ${gap} rest`}${days ? `, ${days} days in a row` : ""}`;
}

type SwapEntry = {
  other: Assignment;
  preview: ReturnType<typeof swapRestPreview> | null;
  /** Its shift is over, and the one being traded is not. */
  isOver: boolean;
};

const overLast = (a: SwapEntry, b: SwapEntry) =>
  Number(a.isOver) - Number(b.isOver);

// Same role first, then shorter or equal hours (helps reduce overtime).
function byFit(a: SwapEntry, b: SwapEntry) {
  return (
    overLast(a, b) ||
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

/** Every shift this one can trade places with: first those with enough rest
 * and no long run of days, then the others, then overlaps. In each group the
 * shifts that are over come last. The panel around it names the shift. */
export function SwapPicker({
  row,
  roster,
  policy,
  disabled,
  onSwap,
  onPreviewSwap,
}: {
  row: Assignment;
  roster: AssignmentIndex;
  policy?: SchedulingPolicy | undefined;
  disabled: boolean;
  /** With the codes of the warnings that were on screen. */
  onSwap: (target: Assignment, shown: readonly string[]) => void;
  /** Highlights the candidate swap target live on the board before confirming. */
  onPreviewSwap?: ((target: Assignment | null) => void) | undefined;
}) {
  const { findRosterIds, rows: swapTargets } = roster;
  const [swapSearch, setSwapSearch] = useState("");
  const [samePositionOnly, setSamePositionOnly] = useState(false);
  const [sameWeekOnly, setSameWeekOnly] = useState(false);
  const [showBlocked, setShowBlocked] = useState(false);
  const [swapLimit, setSwapLimit] = useState(SWAP_PAGE_SIZE);
  const [blockedLimit, setBlockedLimit] = useState(BLOCKED_PAGE_SIZE);
  const [now] = useState(() => localNow());
  const picker = useRef<HTMLDivElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const rowWeek = useMemo(
    () =>
      policy
        ? workweekRange(row.schedule_date, policy.workweekStart)
        : undefined,
    [policy, row.schedule_date],
  );

  const swapText = useMemo(() => createSwapSearch(), []);
  const short = useMemo(
    () => shortNames([...roster.employeesById.values()]),
    [roster.employeesById],
  );
  // Rate every possible trade once. Typing and the role filter only narrow
  // these results; the search runs a render behind so typing stays smooth.
  const rated = useMemo(() => {
    const rec: SwapEntry[] = [];
    const caut: SwapEntry[] = [];
    const blk: SwapEntry[] = [];
    if (row.locked) return { rec, caut, blk };
    const rowRest = policy ? prepareRestCalculation(row, policy) : null;
    const rowKept = shiftsForRest(
      roster,
      row.assigned_employee_id ?? "",
    ).filter((item) => item.id !== row.id);
    const isComing = row.actual_end_datetime > now;
    for (const other of swapTargets) {
      if (other.id === row.id || other.locked) continue;
      if (
        other.assigned_employee_id === row.assigned_employee_id &&
        other.open_shift === row.open_shift
      )
        continue;
      const preview = rowRest
        ? swapRestPreview(rowRest, rowKept, other, roster)
        : null;
      const isOver = isComing && other.actual_end_datetime <= now;
      const entry = { other, preview, isOver };
      if (preview?.tier === 3) blk.push(entry);
      else if (preview?.tier === 2) caut.push(entry);
      else rec.push(entry);
    }
    rec.sort(byFit);
    caut.sort(byFit);
    blk.sort(overLast);
    return { rec, caut, blk };
  }, [swapTargets, roster, row, policy, now]);

  const query = useDeferredValue(swapSearch);
  const matches = useMemo(() => {
    const q = query.trim().normalize("NFC").toLowerCase();
    const staffIds = q ? findRosterIds(query) : null;
    const keep = ({ other }: SwapEntry) => {
      if (samePositionOnly && other.shift_position_id !== row.shift_position_id)
        return false;
      if (
        sameWeekOnly &&
        rowWeek &&
        (other.schedule_date < rowWeek.start ||
          other.schedule_date > rowWeek.endInclusive)
      )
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
  }, [
    rated,
    query,
    samePositionOnly,
    sameWeekOnly,
    rowWeek,
    row,
    findRosterIds,
    swapText,
  ]);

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

  /** The button goes with the last page, so the first shift that page adds
   * takes the focus. */
  function focusAdded(added: SwapEntry | undefined) {
    if (added)
      focusAfterRender(
        () =>
          picker.current?.querySelector<HTMLElement>(
            `[data-shift="${CSS.escape(added.other.id)}"]`,
          ),
        true,
      );
  }

  const shortName = (shift: Assignment) =>
    short.get(shift.assigned_employee_id ?? "") ?? employeeLabel(shift);
  const renderRow = ({ other, preview }: SwapEntry) => {
    const who = other.open_shift ? "Open shift" : employeeLabel(other);
    const what = `${positionWithSlot(other)}, ${dayTitle(other.schedule_date)}, ${shiftClock(other)}`;
    const trade = preview
      ? [
          !other.open_shift &&
            tradeText(
              shortName(other),
              -preview.deltaMin,
              preview.otherRestMin,
              preview.otherDays,
            ),
          !row.open_shift &&
            tradeText(
              shortName(row),
              preview.deltaMin,
              preview.rowRestMin,
              preview.rowDays,
            ),
        ].filter(Boolean)
      : [];
    return (
      <li
        key={other.id}
        className="as-row as-swap-row"
        onMouseEnter={() => onPreviewSwap?.(other)}
        onMouseLeave={() => onPreviewSwap?.(null)}
        onFocus={() => onPreviewSwap?.(other)}
        onBlur={() => onPreviewSwap?.(null)}
      >
        <div>
          <b>{who}</b>
          <span>{what}</span>
          {trade.length > 0 && <small>{trade.join(". ")}</small>}
        </div>
        <button
          type="button"
          className="btn btn-sm"
          data-shift={other.id}
          aria-label={`Swap with ${who}, ${what}`}
          aria-disabled={disabled || undefined}
          onClick={(event) => {
            // The second click of a double click would answer the next question.
            if (!disabled && event.detail <= 1) {
              onPreviewSwap?.(null);
              onSwap(other, shownCodes(preview));
            }
          }}
        >
          Swap
        </button>
      </li>
    );
  };

  return (
    <div ref={picker} className="swap-picker">
      <div className="as-search">
        <input
          type="search"
          placeholder="Name, position or date…"
          aria-label="Find a shift to swap with"
          value={swapSearch}
          onChange={(e) => {
            setSwapSearch(e.target.value);
            setSwapLimit(SWAP_PAGE_SIZE);
            setBlockedLimit(BLOCKED_PAGE_SIZE);
          }}
          onKeyDown={(e) => {
            // Escape clears the search first, and closes the panel after that.
            if (e.key !== "Escape" || !swapSearch) return;
            e.preventDefault();
            setSwapSearch("");
            setSwapLimit(SWAP_PAGE_SIZE);
            setBlockedLimit(BLOCKED_PAGE_SIZE);
          }}
        />
      </div>
      <div className="as-swap-filters" role="group" aria-label="Swap filters">
        <button
          type="button"
          className={`btn btn-sm${samePositionOnly ? " btn-primary" : ""}`}
          aria-pressed={samePositionOnly}
          onClick={() => setSamePositionOnly((v) => !v)}
        >
          Only {positionLabel(row)}
        </button>
        {rowWeek && (
          <button
            type="button"
            className={`btn btn-sm${sameWeekOnly ? " btn-primary" : ""}`}
            aria-pressed={sameWeekOnly}
            onClick={() => setSameWeekOnly((v) => !v)}
          >
            Same week
          </button>
        )}
      </div>

      {recommended.length > 0 && (
        <>
          <h4>
            Rest and days in a row are fine (
            {groupCount(recommended.length, matches.rec.length)})
          </h4>
          <ol className="as-list">{recommended.map(renderRow)}</ol>
        </>
      )}
      {caution.length > 0 && (
        <>
          <h4>
            Short rest or too many days in a row (
            {groupCount(caution.length, matches.caut.length)})
          </h4>
          <ol className="as-list">{caution.map(renderRow)}</ol>
        </>
      )}
      {recommended.length + caution.length < totalVisible && (
        <button
          type="button"
          className="btn btn-sm as-more"
          onClick={() => {
            setSwapLimit((limit) => limit + SWAP_PAGE_SIZE);
            focusAdded(
              matches.rec[recommended.length] ?? matches.caut[caution.length],
            );
          }}
        >
          Show more swaps ({recommended.length + caution.length} of{" "}
          {totalVisible} shown)
        </button>
      )}
      {blocked.length > 0 && (
        <details
          className="as-fold"
          open={showBlocked}
          onToggle={(event) => setShowBlocked(event.currentTarget.open)}
        >
          <summary>
            {plural(blocked.length, "shift overlaps", "shifts overlap")}
          </summary>
          {showBlocked && (
            <>
              <ol className="as-list">
                {blocked.slice(0, blockedLimit).map(renderRow)}
              </ol>
              {blocked.length > blockedLimit && (
                <button
                  type="button"
                  className="btn btn-sm as-more"
                  onClick={() => {
                    setBlockedLimit((limit) => limit + BLOCKED_PAGE_SIZE);
                    focusAdded(blocked[blockedLimit]);
                  }}
                >
                  Show more ({blockedLimit} of {blocked.length} shown)
                </button>
              )}
            </>
          )}
        </details>
      )}
      {recommended.length + caution.length + blocked.length === 0 && (
        <p className="as-no">No unlocked shift matches.</p>
      )}
    </div>
  );
}
