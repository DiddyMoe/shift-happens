import { useMemo, useRef, useState, type ComponentProps } from "react";
import { SearchIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import {
  assignmentsInRange,
  dateSpanLabel,
  isOpen,
  type AssignmentIndex,
} from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import type { PeriodWeeks } from "../lib/periods";
import { listPositions } from "../lib/positionsCoverage";
import type { Assignment, Schedule } from "../lib/schedules";
import {
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { LoadError } from "../RecordControls";
import { boardCoverage } from "../schedule/boardCoverage";
import type { BoardFocus } from "../schedule/boardFocus";
import {
  boardWeeks,
  neighboringSchedules,
  turnedPage,
} from "../schedule/boardWeeks";
import { useAvailabilityOverlay } from "../schedule/useAvailabilityOverlay";
import { useBesideRows } from "../schedule/useBesideRows";
import { useBoardKeys } from "../schedule/useBoardKeys";
import { useBoardRows } from "../schedule/useBoardRows";
import { useNeighborShifts } from "../schedule/useNeighborShifts";
import { useStableHandler } from "../schedule/useStableHandler";
import { TimeLegend, WeekGrid, type BoardActions } from "../schedule/WeekGrid";
import { WeekStrip } from "../schedule/WeekStrip";

const noMoves: ComponentProps<typeof WeekGrid>["moves"] = [];
const noIds: ReadonlySet<string> = new Set();
const nothing = () => undefined;

/**
 * The real board with one thing to do on it: a click on a shift locks or
 * unlocks it. Everything else about a shift is changed on the Schedule page,
 * after the draft is kept.
 */
export function DraftBoard({
  schedule,
  others,
  roster,
  policy,
  weeks,
  onWeeks,
  changed,
  today,
  busy,
  onToggle,
}: {
  schedule: Schedule;
  /** The schedules beside a short draft complete the weeks of a long view. */
  others: readonly Schedule[];
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  weeks: PeriodWeeks;
  /** Set when the board pages through the weeks instead of showing all. */
  onWeeks: ((weeks: PeriodWeeks) => void) | undefined;
  /** What the last rebuild changed. */
  changed: ReadonlySet<string>;
  today: string;
  /** Clicks do nothing while a draft is built. */
  busy: boolean;
  onToggle: (shift: Assignment) => void;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const { start_date: start, end_date: end } = schedule;
  const [anchor, setAnchor] = useState(start);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const neighbors = useMemo(
    () => neighboringSchedules(others, schedule),
    [others, schedule],
  );
  const shown = useMemo(
    () =>
      boardWeeks({
        start,
        end,
        weekStart: policy.workweekStart,
        payPeriodStart: policy.twoWeekAnchorDate,
        weeks,
        anchor,
        neighbors,
      }),
    [
      start,
      end,
      policy.workweekStart,
      policy.twoWeekAnchorDate,
      weeks,
      anchor,
      neighbors,
    ],
  );
  const nearby = useNeighborShifts(shown?.weeks, neighbors);
  const days = useMemo(() => shown?.days ?? [], [shown]);
  const dates = useMemo(
    () => days.filter((day) => day.inRange).map((day) => day.date),
    [days],
  );
  const weekFirsts = useMemo(
    () =>
      shown?.weeks
        .filter((week) => week.shown)
        .flatMap((week) => week.dates.map(() => week.first)) ?? [],
    [shown],
  );
  const overlayDates = useMemo(
    () => days.filter((d) => d.inRange || d.side !== null).map((d) => d.date),
    [days],
  );
  const overlay = useAvailabilityOverlay(true, overlayDates);
  const positions = useAsyncQuery("positions", async () =>
    readCommandResult(await listPositions()),
  );
  const positionRank = useMemo(() => {
    const order = new Map(positions.data?.map((p, i) => [p.id, i]));
    return (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  }, [positions.data]);
  // The strip counts every week, the bottom row the ones in view.
  const coverage = useMemo(
    () =>
      boardCoverage(
        [...roster.rows, ...nearby.assignments],
        shown?.weeks.flatMap((week) => week.dates) ?? [],
        undefined,
      ),
    [roster.rows, nearby.assignments, shown],
  );
  const metrics = useMemo(
    () =>
      computeStaffWindowMetrics(
        (first, last) => assignmentsInRange(roster.rows, first, last),
        dates,
        roster.employeesById,
        policy,
        start,
        end,
      ),
    [roster, dates, policy, start, end],
  );
  const focus = useMemo<BoardFocus | null>(
    () => (changed.size ? { source: "draft", changed } : null),
    [changed],
  );
  const { rows, filterText, setFilter } = useBoardRows({
    view: "employees",
    positionRank,
    roster,
    firstVisible: dates[0] ?? start,
    lastVisible: dates.at(-1) ?? end,
    selectedId: "",
    sourceKey: null,
    targetKey: undefined,
    issueDetails: undefined,
    showDropTargets: false,
    canOpen: false,
    quickFilter: "all",
    hideEmpty: false,
    keepOrder: true,
    keepOpenRow: false,
  });
  // The approved look leaves the row for open shifts out when there are none.
  const ownRows = useMemo(
    () =>
      roster.openRows.length === 0 ? rows.filter((row) => !row.open) : rows,
    [rows, roster.openRows.length],
  );
  const { rows: shownRows, beside } = useBesideRows(
    ownRows,
    nearby.assignments,
    "employees",
    days[0]?.date,
    days.at(-1)?.date,
    filterText.trim() !== "",
  );
  const keyboard = useBoardKeys(
    wrapRef,
    shownRows,
    coverage,
    false,
    true,
    shown?.from ?? 0,
    `${days[0]?.date ?? ""}|${days.length}`,
    (step) => {
      const first = shown && turnedPage(shown, step);
      if (first) setAnchor(first);
    },
  );
  const toggle = useStableHandler((shift: Assignment) => {
    if (!busy) onToggle(shift);
  });
  const actions = useMemo<BoardActions>(
    () => ({
      pickPerson: (id) => setPickedId((now) => (now === id ? null : id)),
      chooseEmptyDay: nothing,
      dragOverCell: nothing,
      leaveCell: nothing,
      dropOnCell: nothing,
    }),
    [],
  );
  const lit = useMemo(
    () => (pickedId === null ? null : new Set([pickedId])),
    [pickedId],
  );
  const span = dateSpanLabel(dates[0] ?? start, dates.at(-1) ?? end);
  return (
    <div className="board is-week-board has-grid draft-board">
      {onWeeks && shown && (
        <WeekStrip
          weeks={shown.weeks}
          endDate={end}
          coverage={coverage}
          coverageNotice={undefined}
          neighbors={
            nearby.ready ? "ready" : nearby.error ? "failed" : "loading"
          }
          length={weeks}
          onLength={onWeeks}
          onWeek={(first) => {
            // A tile of a long view opens that one week.
            if (weeks > 2) onWeeks(1);
            setAnchor(first);
          }}
        />
      )}
      {nearby.error && (
        <LoadError
          message={`The weeks beside this schedule could not be loaded. ${nearby.error}`}
          onRetry={nearby.reload}
        />
      )}
      {overlay.error && (
        <LoadError
          message={`Time off could not be shown on the board. ${overlay.error}`}
          onRetry={overlay.reload}
        />
      )}
      <WeekGrid
        wrapRef={wrapRef}
        keyboard={keyboard}
        label="Draft"
        caption={`Draft for ${span}. ${roster.rows.filter(isOpen).length} open. Press a shift to lock or unlock it.`}
        corner={
          <label className="sb-find">
            <SearchIcon />
            <input
              type="search"
              value={filterText}
              placeholder="Find staff"
              aria-label="Find staff"
              onChange={(e) => setFilter(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape" || !filterText) return;
                e.preventDefault();
                setFilter("");
              }}
            />
          </label>
        }
        busy={busy}
        compact={false}
        days={days}
        weekFirsts={weekFirsts}
        weeks={weeks}
        totalColumns
        horizon={`${weeks}w`}
        view="employees"
        today={today}
        rows={shownRows}
        beside={beside}
        outsideText={nearby.outsideText}
        coverage={coverage}
        employeesById={roster.employeesById}
        metrics={metrics}
        projected={null}
        issues={undefined}
        fatigue={null}
        ghosts={overlay.ghostMap}
        showAvailable={false}
        focus={focus}
        moves={noMoves}
        markedDate={undefined}
        bands={false}
        pickedId={pickedId}
        litEmployees={lit}
        selectedId=""
        multiSelectedIds={noIds}
        dragging={null}
        dropStatuses={null}
        swapSourceId={undefined}
        canDrag={false}
        canAssign={false}
        canOpen={false}
        canEditDays={false}
        stamping={false}
        onToggleStamps={undefined}
        cards={{
          onSelect: toggle,
          onMultiToggle: undefined,
          onContextMenu: undefined,
          onDragStart: undefined,
          onDragEnd: undefined,
          onDropOnCard: undefined,
          // The board's own arrow keys need the cards to take keys.
          onKeyDown: nothing,
          clickLocks: true,
        }}
        actions={actions}
        onOpenGap={undefined}
        onOpenShift={undefined}
        onDragStartCapture={nothing}
      />
      <TimeLegend staff />
    </div>
  );
}
