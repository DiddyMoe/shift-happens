import { useMemo, useRef, useState, type ComponentProps } from "react";
import { Link } from "react-router";
import { SearchIcon } from "../components/icons";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import {
  assignmentsInRange,
  boardShiftClock,
  dateSpanLabel,
  isOpen,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import { rankCandidates, whyNot } from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import { readCommandResult } from "../lib/ipc";
import type { PeriodWeeks } from "../lib/periods";
import { listPositions } from "../lib/positionsCoverage";
import { getCandidates } from "../lib/scheduleEditor";
import { scheduleHref, type Assignment, type Schedule } from "../lib/schedules";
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
import { forgetUnkept } from "./unkeptDrafts";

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
  const [inspectedOpenId, setInspectedOpenId] = useState<string | null>(null);
  const inspectedOpen = useMemo(() => {
    if (!inspectedOpenId) return null;
    const found = roster.get(inspectedOpenId);
    return found && isOpen(found) ? found : null;
  }, [inspectedOpenId, roster]);

  const openCheck = useAsyncQuery(
    inspectedOpen
      ? `draft-open:${schedule.id}:${schedule.revision}:${inspectedOpen.id}`
      : null,
    async () =>
      readCommandResult(await getCandidates(schedule.id, inspectedOpen!.id)),
  );
  const openExplainer = useMemo(() => {
    if (!inspectedOpen || !openCheck.data) return null;
    const ranked = rankCandidates(
      openCheck.data.candidates,
      inspectedOpen,
      roster,
      policy,
    );
    const readyCount = ranked.filter((c) => c.tone === "ready").length;
    const cautionCount = ranked.filter((c) => c.tone === "caution").length;
    const reasonTotals = new Map<string, number>();
    for (const c of ranked) {
      if (c.tone === "ready") continue;
      const reason = c.reasons[0]?.tag ?? whyNot(c);
      reasonTotals.set(reason, (reasonTotals.get(reason) ?? 0) + 1);
    }
    const topReasons = [...reasonTotals.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4);
    const sampleBlocked = ranked.slice(0, 4);
    return { readyCount, cautionCount, topReasons, sampleBlocked };
  }, [inspectedOpen, openCheck.data, roster, policy]);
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
    if (busy) return;
    if (isOpen(shift)) {
      setInspectedOpenId((now) => (now === shift.id ? null : shift.id));
      return;
    }
    onToggle(shift);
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
      {inspectedOpen && (
        <div className="draft-conflict-bar" role="status">
          <div className="draft-conflict-head">
            <div>
              <strong>
                Why {positionWithSlot(inspectedOpen)} (
                {dayTitle(inspectedOpen.schedule_date)}{" "}
                {boardShiftClock(inspectedOpen)}) is open
              </strong>
              {openCheck.loading && (
                <span className="muted"> — Checking staff rules…</span>
              )}
              {openExplainer && (
                <span className="fine-print">
                  {" "}
                  ·{" "}
                  {openExplainer.readyCount > 0
                    ? `${openExplainer.readyCount} clean staff free now`
                    : openExplainer.cautionCount > 0
                      ? `0 clean, ${openExplainer.cautionCount} available with a warning`
                      : "All active staff are blocked or already working"}
                </span>
              )}
            </div>
            <div className="cluster">
              <Link
                className="btn btn-sm btn-primary"
                to={`${scheduleHref(schedule.id)}&assignment=${encodeURIComponent(inspectedOpen.id)}`}
                onClick={() => forgetUnkept(schedule.id)}
              >
                Open to fill / swap →
              </Link>
              <button
                type="button"
                className="btn btn-sm"
                aria-disabled={busy}
                onClick={() => {
                  if (!busy) onToggle(inspectedOpen);
                }}
              >
                {inspectedOpen.locked ? "Unlock open shift" : "Lock as open"}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setInspectedOpenId(null)}
              >
                Close
              </button>
            </div>
          </div>
          {openExplainer && openExplainer.topReasons.length > 0 && (
            <div className="draft-conflict-tags">
              {openExplainer.topReasons.map(([reason, count]) => (
                <span key={reason} className="tag tag-warn">
                  {reason} ({count})
                </span>
              ))}
            </div>
          )}
          {openExplainer && openExplainer.sampleBlocked.length > 0 && (
            <ul className="draft-conflict-list">
              {openExplainer.sampleBlocked.map((c) => (
                <li key={c.employeeId}>
                  <b>{c.name}</b>:{" "}
                  {c.tone === "ready"
                    ? `Clean (${c.summary})`
                    : c.tone === "caution"
                      ? `Warning — ${c.summary}`
                      : whyNot(c)}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <WeekGrid
        wrapRef={wrapRef}
        keyboard={keyboard}
        label="Draft"
        caption={`Draft for ${span}. ${roster.rows.filter(isOpen).length} open. Click an assigned shift to lock or unlock it, or click an open shift to inspect why it stayed open.`}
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
