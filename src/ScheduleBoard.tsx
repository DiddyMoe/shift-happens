import { useNavigate } from "react-router";
import type { AssignmentIssue } from "./lib/validation";
import { boardCoverage } from "./schedule/boardCoverage";
import {
  BoardHeader,
  BoardFooter,
  BoardRowHeader,
  BoardLegend,
} from "./schedule/BoardGrid";
import {
  BoardContextMenu,
  type BoardMenuState,
} from "./schedule/BoardContextMenu";
import { MultiWeekOverview } from "./schedule/MultiWeekOverview";
import { useBoardKeys } from "./schedule/useBoardKeys";
import { type useBoardPreferences } from "./schedule/useBoardPreferences";
import { useBoardNavigation } from "./schedule/useBoardNavigation";
import { useBoardInteractions } from "./schedule/useBoardInteractions";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { listPositions } from "./lib/positionsCoverage";
import { useBoardRows } from "./schedule/useBoardRows";
import { useAvailabilityOverlay } from "./schedule/useAvailabilityOverlay";
import { Magnet } from "./schedule/Magnet";
import { LoadError } from "./RecordControls";
import { useAnnouncement } from "./lib/announce";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import { BoardToolbar, type BrushOption } from "./schedule/BoardToolbar";
import {
  type AssignmentIndex,
  assignmentsInRange,
  batchEditApplies,
  employeeLabel,
  isOpen,
  positionLabel,
  positionWithSlot,
  weekSpanLabel,
} from "./lib/board";
import type { Employee } from "./lib/employees";
import type { Assignment, Schedule } from "./lib/schedules";
import type { Candidates } from "./lib/scheduleEditor";
import {
  computeFairnessSummary,
  computeFatigueHighlights,
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "./lib/schedulingPolicy";
import { displayLocalDate } from "./lib/localDate";
import { formatHours } from "./lib/duration";
import { isTypingTarget } from "./lib/dialogFocus";
const DayHandoffView = lazy(() =>
  import("./schedule/DayHandoffView").then((m) => ({
    default: m.DayHandoffView,
  })),
);
const FairnessView = lazy(() =>
  import("./schedule/FairnessView").then((m) => ({ default: m.FairnessView })),
);
const batchActions = [
  ["lock", "Lock"],
  ["unlock", "Unlock"],
  ["open", "Mark open"],
] as const;
// The brush matches open slots by position and shift template.
const brushKey = (slot: Assignment) =>
  `${slot.shift_position_id}|${slot.shift_template_id}`;
// One-letter availability tags for the narrow multi-week cells.
const ghostCodes = {
  "pto-approved": "P",
  "pto-requested": "?",
  unavailable: "U",
  available: "✓",
} as const;

export interface ReassignmentPreview {
  readonly assignment: Assignment;
  readonly targetEmployeeId: string;
  readonly targetDisplayName: string;
  readonly targetWeeklyMinutesBefore: number;
  readonly targetWeeklyMinutesAfter: number;
  readonly targetStatus: "eligible" | "requires_confirmation";
  readonly sourceEmployeeId: string | null;
}
/**
 * The schedule staffing board: 1W / 2W / 4W horizons aligned to workweek &
 * two-week pay period anchor, Staff / Position / Fairness views, Y-axis
 * hours/OT meters, pinned daily coverage summary footer, optional availability
 * & PTO ghost overlay, and direct Drag-to-Reassign / Drop-to-Swap.
 */
export function ScheduleBoard({
  preferences,
  schedules = [],
  schedule,
  candidateRefresh,
  reviewedCandidates,
  roster,
  policy,
  selectedId = "",
  focusRequest = 0,
  focusShift,
  reassignmentPreview,
  inspectorOpen = false,
  callOffFocus = null,
  onJumpToNextIssue,
  issueDetails,
  coverageNotice,
  onSelect,
  onQuickAssign,
  onQuickOpen,
  onQuickLockToggle,
  onBatchEdit,
  onSwapShifts,
  onCallOff,
  onAddShiftAt,
  onRemoveShift,
  benchOpen = false,
  onToggleBench,
  callOffOpen = false,
  onOpenCallOff,
  readOnly = true,
  disabled = false,
  label,
}: {
  preferences: ReturnType<typeof useBoardPreferences>;
  schedules?: readonly Schedule[];
  schedule: Schedule;
  candidateRefresh: number | null;
  reviewedCandidates: () => Candidates | null;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  selectedId?: string;
  focusRequest?: number;
  reassignmentPreview?: ReassignmentPreview | null;
  inspectorOpen?: boolean | undefined;
  callOffFocus?:
    | {
        readonly employeeId: string;
        readonly affectedIds: ReadonlySet<string>;
      }
    | null
    | undefined;
  focusShift?: Assignment | undefined;
  onJumpToNextIssue?: (kind: "error" | "warning" | "open" | "any") => void;
  /** Detailed validation messages by assignment ID for hover previews. */
  issueDetails?: ReadonlyMap<string, AssignmentIssue> | undefined;
  coverageNotice?: string | undefined;
  onSelect?: (assignment: Assignment) => void;
  onQuickAssign?:
    ((assignment: Assignment, employeeId: string) => void) | undefined;
  onQuickOpen?: ((assignment: Assignment) => void) | undefined;
  onQuickLockToggle?: ((assignment: Assignment) => void) | undefined;
  onBatchEdit?:
    | ((
        targets: readonly Assignment[],
        kind: "lock" | "unlock" | "open",
      ) => void)
    | undefined;
  onSwapShifts?: ((first: Assignment, second: Assignment) => void) | undefined;
  onCallOff?: ((employeeId: string, shiftId?: string) => void) | undefined;
  onAddShiftAt?: ((date: string, employeeId: string) => void) | undefined;
  onRemoveShift?: ((assignment: Assignment) => void) | undefined;
  benchOpen?: boolean | undefined;
  onToggleBench?: (() => void) | undefined;
  callOffOpen?: boolean | undefined;
  onOpenCallOff?: (() => void) | undefined;
  readOnly?: boolean | undefined;
  disabled?: boolean;
  label: string;
}) {
  const navigate = useNavigate();
  const { start_date: startDate, end_date: endDate } = schedule;
  const { rows: assignments, employeesById } = roster;
  const boardRef = useRef<HTMLDivElement>(null);
  const [compactTools, setCompactTools] = useState(false);
  const [contextMenu, setContextMenu] = useState<BoardMenuState | null>(null);
  const [hoverDate, setHoverDate] = useState<string | undefined>(undefined);
  const [multiSelectedIds, setMultiSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [brushMode, setBrushMode] = useState<string | null>(null);
  const [brushNotice, setBrushNotice] = useState("");
  const [openRowCollapsed, setOpenRowCollapsed] = useState(false);
  useLayoutEffect(() => {
    const board = boardRef.current;
    if (!board) return;
    const short = window.matchMedia("(max-height: 700px)");
    const measure = () =>
      setCompactTools(short.matches || board.clientWidth < 1080);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(board);
    short.addEventListener("change", measure);
    return () => {
      resize.disconnect();
      short.removeEventListener("change", measure);
    };
  }, []);
  const {
    view,
    setView,
    horizon,
    setHorizon,
    showOverlay,
    fatigueLens,
    showLegend,
    density,
    multiWeekLayout,
  } = preferences;
  const wrapRef = useRef<HTMLDivElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const openRowRef = useRef<HTMLTableRowElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const [headHeight, setHeadHeight] = useState(74);
  const [openRowHeight, setOpenRowHeight] = useState(0);
  const [focusWeekIndex, setFocusWeekIndex] = useState(0);
  const [focusAnchorSeen, setFocusAnchorSeen] = useState<string | undefined>(
    undefined,
  );
  const {
    draggingShift,
    dragCandidates,
    keyboardSwapSource,
    startSwap,
    cancelButton,
    cancelSwap,
    handleCardClick,
    handleCardKeyDown,
    startCardDrag,
    endCardDrag,
    dragOverTarget,
    leaveTarget,
    dropOnCard,
  } = useBoardInteractions({
    wrapRef,
    roster,
    view,
    schedule,
    candidateRefresh,
    reviewedCandidates,
    readOnly,
    disabled,
    onSelect,
    onQuickOpen,
    onQuickLockToggle,
    onSwapShifts,
  });

  // Use the same ordering as Coverage, including its name and ID tie breaks.
  // Names and shift details still come from the schedule snapshots.
  const showPositions = view === "positions" || view === "handoff";
  const positions = useCommandQuery(
    showPositions && candidateRefresh !== null
      ? String(candidateRefresh)
      : null,
    () => listPositions(),
  );
  const positionRank = useMemo(() => {
    const order = new Map(
      positions.data?.map((position, i) => [position.id, i]),
    );
    return (id: string) => order.get(id) ?? Number.MAX_SAFE_INTEGER;
  }, [positions.data]);
  const gridView = view === "employees" || view === "positions";
  const previewAnchor =
    view === "employees"
      ? reassignmentPreview?.assignment.schedule_date
      : undefined;
  const navigation = useBoardNavigation({
    assignments,
    startDate,
    endDate,
    view,
    horizon,
    effectiveWorkweekStart: policy.workweekStart,
    twoWeekAnchorDate: policy.twoWeekAnchorDate,
    selectedId,
    focusRequest,
    focusShift,
    previewAnchor,
  });

  const {
    today,
    range,
    shownPage,
    movePage,
    anchor,
    setAnchor,
    clockMode,
    setClockMode,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
  } = navigation;
  const visibleDateStrings = useMemo(
    () => days.filter((d) => d.inRange).map((d) => d.date),
    [days],
  );

  const overlay = useAvailabilityOverlay(
    showOverlay && view === "employees",
    visibleDateStrings,
  );
  const { ghostMap } = overlay;
  const preview =
    view === "employees" &&
    previewAnchor &&
    visibleDateStrings.includes(previewAnchor)
      ? reassignmentPreview
      : null;
  const sourceKey = preview ? (preview.sourceEmployeeId ?? "open") : null;
  const targetKey = preview?.targetEmployeeId;
  const previewDate = preview?.assignment.schedule_date;
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)")
      .matches
      ? "instant"
      : "smooth";
    if (!preview) {
      if (selectedId)
        wrap
          .querySelector<HTMLElement>('button.magnet[aria-pressed="true"]')
          ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
      return;
    }
    const ghost = wrap.querySelector<HTMLElement>(".magnet.is-preview");
    if (!ghost) return;
    wrap.scrollTo({
      top: 0,
      behavior,
    });
    ghost.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior,
    });
  }, [preview, horizon, selectedId, focusRequest, view]);
  const staffMetrics = useMemo(
    () =>
      view !== "employees"
        ? null
        : computeStaffWindowMetrics(
            (first, last) => assignmentsInRange(assignments, first, last),
            visibleDateStrings,
            employeesById,
            policy,
            startDate,
            endDate,
          ),
    [
      view,
      assignments,
      visibleDateStrings,
      employeesById,
      policy,
      startDate,
      endDate,
    ],
  );

  const fairnessSummary = useMemo(
    () =>
      view === "fairness"
        ? computeFairnessSummary(roster, policy, startDate, endDate)
        : null,
    [view, roster, policy, startDate, endDate],
  );

  const fatigueHighlights = useMemo(
    () =>
      fatigueLens && view === "employees"
        ? computeFatigueHighlights(roster.byPerson, policy)
        : null,
    [fatigueLens, view, roster.byPerson, policy],
  );

  const dailyCoverage = useMemo(
    () =>
      boardCoverage(
        assignments,
        gridView ? visibleDateStrings : [],
        issueDetails,
      ),
    [gridView, assignments, visibleDateStrings, issueDetails],
  );

  const openByDate = useMemo(() => {
    const map = new Map<string, Assignment[]>();
    for (const row of roster.openRows) {
      const list = map.get(row.schedule_date);
      if (list) list.push(row);
      else map.set(row.schedule_date, [row]);
    }
    return map;
  }, [roster.openRows]);

  const brushOptions = useMemo<readonly BrushOption[]>(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const date of visibleDateStrings) {
      for (const slot of openByDate.get(date) ?? []) {
        const key = brushKey(slot);
        const existing = counts.get(key);
        if (existing) existing.count += 1;
        else
          counts.set(key, {
            label: `${positionLabel(slot)} · ${slot.shift_name_snapshot}`,
            count: 1,
          });
      }
    }
    return [...counts.entries()]
      .map(([key, v]) => ({ key, ...v }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }, [openByDate, visibleDateStrings]);

  const activeBrush = !readOnly && view === "employees" ? brushMode : null;
  const [dragHoverRowKey, setDragHoverRowKey] = useState<string | null>(null);
  // A drag can end on a card or outside a target without a dragleave on the
  // last cell. Clear the row so the next drag does not start with it.
  if (!draggingShift && dragHoverRowKey !== null) setDragHoverRowKey(null);

  const effectiveMultiSelected = useMemo(() => {
    if (readOnly || !multiSelectedIds.size) return [] as Assignment[];
    const list: Assignment[] = [];
    for (const id of multiSelectedIds) {
      const a = roster.get(id);
      if (a) list.push(a);
    }
    return list;
  }, [readOnly, multiSelectedIds, roster]);

  const effectiveMultiSelectedMinutes = useMemo(
    () =>
      effectiveMultiSelected.reduce(
        (sum, s) => sum + (s.shift_paid_minutes_snapshot ?? 0),
        0,
      ),
    [effectiveMultiSelected],
  );

  // Stable card handlers let memo(Magnet) skip unchanged cards when the
  // hover column, menu, brush, or selection changes.
  const selectCard = useCallback(
    (shift: Assignment) => {
      setMultiSelectedIds((prev) => (prev.size > 0 ? new Set() : prev));
      handleCardClick(shift);
    },
    [handleCardClick],
  );
  const toggleMultiSelected = useCallback((shift: Assignment) => {
    setMultiSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(shift.id)) next.delete(shift.id);
      else next.add(shift.id);
      return next;
    });
  }, []);
  const openShiftMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>, target: Assignment) => {
      e.preventDefault();
      setContextMenu({
        kind: "shift",
        x: e.clientX,
        y: e.clientY,
        assignment: target,
      });
    },
    [],
  );

  useEffect(() => {
    if (!brushNotice) return;
    const timer = window.setTimeout(() => setBrushNotice(""), 3000);
    return () => window.clearTimeout(timer);
  }, [brushNotice]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key === "/" &&
        view !== "handoff"
      ) {
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        filterInputRef.current?.focus();
        filterInputRef.current?.select();
        return;
      }
      if (readOnly) return;
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        event.key.toLowerCase() === "b" &&
        view === "employees"
      ) {
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        setBrushMode((prev) =>
          prev !== null ? null : (brushOptions[0]?.key ?? "__any__"),
        );
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readOnly, view, brushOptions]);

  // Escape ends a brush or a selection first. Listening on the document
  // puts this ahead of the workspace's "close inspector" on the window.
  const selecting = multiSelectedIds.size > 0;
  useEffect(() => {
    if (readOnly || (activeBrush === null && !selecting)) return;
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      if (activeBrush !== null) {
        setBrushMode(null);
        setBrushNotice("");
      } else setMultiSelectedIds(new Set());
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [readOnly, activeBrush, selecting]);

  const weekSpan = Math.max(1, Math.round(days.length / 7));
  const otThresholdMinutes = policy.weeklyOvertimeThresholdMinutes * weekSpan;

  const dragPreviewSummary = useMemo(() => {
    if (!draggingShift || !dragHoverRowKey || view !== "employees") return null;
    if (dragHoverRowKey === "open") {
      return `Release to move ${positionWithSlot(draggingShift)} to Open shifts`;
    }
    const emp = employeesById.get(dragHoverRowKey);
    if (!emp) return null;
    const metric = staffMetrics?.get(dragHoverRowKey);
    const currentMin = metric?.visiblePaidMinutes ?? 0;
    const addedMin = draggingShift.shift_paid_minutes_snapshot ?? 0;
    const nextMin = currentMin + addedMin;
    const overOt = otThresholdMinutes > 0 && nextMin > otThresholdMinutes;
    const status = dragCandidates?.get(dragHoverRowKey);
    const note = overOt
      ? " · enters overtime"
      : status === "requires_confirmation"
        ? " · needs confirmation"
        : status === "eligible"
          ? " · ready"
          : "";
    return `${emp.display_name}: ${formatHours(currentMin)} → ${formatHours(nextMin)} (+${formatHours(addedMin)})${note}`;
  }, [
    draggingShift,
    dragHoverRowKey,
    view,
    employeesById,
    staffMetrics,
    otThresholdMinutes,
    dragCandidates,
  ]);

  const isMultiWeek = horizon === "4w" || horizon === "6w";
  const showPatternOverview =
    gridView && isMultiWeek && multiWeekLayout === "overview";
  const showFocusContext =
    gridView && isMultiWeek && multiWeekLayout === "focus";

  const focusWeeks = useMemo(() => {
    if (!showFocusContext) return [];
    const chunks: (typeof days)[] = [];
    for (let i = 0; i < days.length; i += 7) {
      chunks.push(days.slice(i, i + 7));
    }
    return chunks;
  }, [showFocusContext, days]);

  const focusTargetDate = showFocusContext
    ? (previewDate ?? focusShift?.schedule_date)
    : undefined;
  if (focusTargetDate !== focusAnchorSeen) {
    setFocusAnchorSeen(focusTargetDate);
    if (focusTargetDate) {
      const idx = focusWeeks.findIndex((week) =>
        week.some((d) => d.date === focusTargetDate),
      );
      if (idx >= 0 && idx !== focusWeekIndex) setFocusWeekIndex(idx);
    }
  }

  const activeFocusWeek = Math.min(
    focusWeekIndex,
    Math.max(0, focusWeeks.length - 1),
  );

  const tableDays = showFocusContext
    ? (focusWeeks[activeFocusWeek] ?? days.slice(0, 7))
    : days;
  const tableHorizon = showFocusContext ? "1w" : horizon;
  const tableIsMultiWeek = isMultiWeek && !showFocusContext;

  function zoomToWeek(date: string) {
    setAnchor(date);
    setHorizon("1w");
  }

  const boardRows = useBoardRows({
    view,
    positionRank,
    roster,
    firstVisible,
    lastVisible,
    selectedId,
    sourceKey,
    targetKey,
    issueDetails,
    showDropTargets: view === "employees" && draggingShift !== null,
    canOpen: Boolean(onQuickOpen),
  });

  const {
    rows,
    matchingStaff,
    filterText,
    setFilter,
    setQuickFilter,
    setHideEmpty,
  } = boardRows;
  // Reuse the board's full workweek and minimum calculations for the two affected people.
  const projected = useMemo(() => {
    if (!preview) return null;
    const ids = new Set([preview.targetEmployeeId]);
    if (preview.sourceEmployeeId) ids.add(preview.sourceEmployeeId);
    const affected = new Map<string, Employee>();
    for (const id of ids) {
      const employee = employeesById.get(id);
      if (employee) affected.set(employee.id, employee);
    }
    return computeStaffWindowMetrics(
      (first, last) => {
        const changes = [...ids]
          .flatMap((id) =>
            assignmentsInRange(roster.byPerson.get(id) ?? [], first, last),
          )
          .filter((a) => a.id !== preview.assignment.id);
        changes.push({
          ...preview.assignment,
          open_shift: false,
          assigned_employee_id: preview.targetEmployeeId,
          // A reassigned shift is saved as manager-added.
          assignment_source: "manual",
        });
        return changes;
      },
      visibleDateStrings,
      affected,
      policy,
      startDate,
      endDate,
    );
  }, [
    preview,
    roster,
    visibleDateStrings,
    employeesById,
    policy,
    startDate,
    endDate,
  ]);

  // The sticky open row comes and goes with the first open shift.
  const hasOpenRow = rows.some((row) => row.open);
  useLayoutEffect(() => {
    const thead = theadRef.current;
    const openRow = openRowRef.current;
    const sync = () => {
      const h = thead ? Math.round(thead.getBoundingClientRect().height) : 0;
      if (h > 0) setHeadHeight(h);
      const oh = openRow
        ? Math.round(openRow.getBoundingClientRect().height)
        : 0;
      setOpenRowHeight(oh);
    };
    sync();
    const ro = new ResizeObserver(sync);
    if (thead) ro.observe(thead);
    if (openRow) ro.observe(openRow);
    return () => ro.disconnect();
  }, [horizon, view, multiWeekLayout, hasOpenRow]);

  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    dailyCoverage,
    disabled,
    !!onSelect,
    shownPage,
    `${view}|${tableDays[0]?.date ?? ""}|${tableDays.length}`,
    movePage,
  );
  useAnnouncement(
    range ? null : "This schedule’s date range could not be read.",
    "assertive",
  );
  // The docks below show these modes; announcing them on entry tells a
  // screen reader user what the next choice on the board will do.
  useAnnouncement(
    keyboardSwapSource
      ? `Swap with ${
          keyboardSwapSource.open_shift
            ? "open shift"
            : employeeLabel(keyboardSwapSource)
        } (${positionWithSlot(keyboardSwapSource)} · ${displayLocalDate(
          keyboardSwapSource.schedule_date,
        )}). Choose the shift to swap with, or press Escape to cancel.`
      : null,
  );
  useAnnouncement(
    activeBrush
      ? "Quick-fill on. Choose an empty day in a staff row to fill an open shift. Press Escape when done."
      : null,
  );
  useAnnouncement(brushNotice || null);
  if (!range)
    return (
      <p className="notice notice-error">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const caption = `${label}, ${first} to ${last}, rows by ${view === "employees" ? "staff" : "position"}`;
  let openInWindow = 0;
  for (const day of dailyCoverage.values()) {
    openInWindow += day.open;
  }

  const canDrag =
    !readOnly && !disabled && Boolean(onQuickAssign || onSwapShifts);

  return (
    <div
      ref={boardRef}
      className={`board${density === "compact" ? " is-compact-rows" : ""}${compactTools ? " compact-tools" : ""}`}
    >
      {view !== "fairness" && (
        <BoardToolbar
          preferences={preferences}
          navigation={navigation}
          filters={boardRows}
          gridView={gridView}
          readOnly={readOnly}
          overlay={overlay}
          filterInputRef={filterInputRef}
          brushMode={activeBrush}
          brushOptions={brushOptions}
          onBrushChange={
            !readOnly && view === "employees"
              ? (next) => {
                  setBrushMode(next);
                  setBrushNotice("");
                }
              : undefined
          }
          benchOpen={benchOpen}
          onToggleBench={onToggleBench}
          callOffOpen={callOffOpen}
          onOpenCallOff={onOpenCallOff}
          handoffClockMode={clockMode}
          onHandoffClockMode={setClockMode}
        />
      )}

      {gridView && coverageNotice && (
        <p className="board-coverage-notice">{coverageNotice}</p>
      )}
      {showPositions && positions.error && (
        <LoadError
          message={`Position order could not be refreshed. ${positions.error}`}
          onRetry={positions.reload}
        />
      )}
      {overlay.error && (
        <LoadError
          message={`Availability and PTO could not be displayed. ${overlay.error}`}
          onRetry={overlay.reload}
        />
      )}

      {view === "handoff" ? (
        <Suspense
          fallback={
            <p className="status-line" role="status">
              Loading schedule view…
            </p>
          }
        >
          <DayHandoffView
            positionRank={positionRank}
            clockMode={clockMode}
            onClockMode={setClockMode}
            startDate={startDate}
            endDate={endDate}
            schedules={schedules}
            date={anchor}
            days={days}
            assignments={handoffAssignments}
            issues={issueDetails}
            coverageNotice={coverageNotice}
            selectedId={selectedId}
            focusRequest={focusRequest}
            disabled={disabled}
            onDate={setAnchor}
            onSelect={(a) => {
              if (!clockMode) setAnchor(a.schedule_date);
              onSelect?.(a);
            }}
            onNext={
              onJumpToNextIssue &&
              ((issueDetails?.size ?? 0) > 0 || roster.openRows.length > 0)
                ? () => onJumpToNextIssue("any")
                : undefined
            }
          />
        </Suspense>
      ) : view === "fairness" && fairnessSummary ? (
        <Suspense
          fallback={
            <p className="status-line" role="status">
              Loading schedule view…
            </p>
          }
        >
          <FairnessView
            summary={fairnessSummary}
            startDate={startDate}
            endDate={endDate}
            totalDays={range.totalDays}
            filterText={filterText}
            onFilterChange={setFilter}
            filterInputRef={filterInputRef}
            matchingStaff={matchingStaff}
            onSelectStaff={({ employeeId, displayName }) => {
              const shifts = roster.byPerson.get(employeeId);
              if (
                shifts?.length &&
                !assignmentsInRange(shifts, firstVisible, lastVisible).length
              ) {
                setAnchor(shifts[0]!.schedule_date);
              }
              setQuickFilter("all");
              setHideEmpty(false);
              setFilter({ employeeId, displayName });
              setView("employees");
            }}
          />
        </Suspense>
      ) : showPatternOverview ? (
        <MultiWeekOverview
          days={days}
          rows={rows}
          view={view}
          dailyCoverage={dailyCoverage}
          issueDetails={issueDetails}
          openInWindow={openInWindow}
          staffMetrics={staffMetrics}
          ghostMap={ghostMap}
          showOverlay={showOverlay}
          disabled={disabled}
          inspectorOpen={inspectorOpen}
          otThresholdMinutes={otThresholdMinutes}
          maxConsecutiveLimit={policy.maxConsecutiveWorkdays}
          onSelectShift={onSelect ? handleCardClick : undefined}
          onZoomToWeek={zoomToWeek}
        />
      ) : (
        <>
          {showFocusContext && focusWeeks.length > 0 && (
            <div
              className="fc-macro-strip"
              role="region"
              aria-label={`${focusWeeks.length}-week focus and context overview`}
            >
              {focusWeeks.map((week, idx) => {
                const startD = week[0];
                const dateLabel = weekSpanLabel(
                  startD?.date ?? "",
                  week.at(-1)?.date ?? "",
                );
                let weekOpen = 0;
                let weekErrors = 0;
                for (const d of week) {
                  if (!d.inRange) continue;
                  const cov = dailyCoverage.get(d.date);
                  if (!cov) continue;
                  weekOpen += cov.open;
                  weekErrors += cov.errors;
                }
                const isSelected = idx === activeFocusWeek;
                return (
                  <button
                    key={startD?.date ?? idx}
                    type="button"
                    className={`fc-week-btn${isSelected ? " is-active" : ""}`}
                    aria-pressed={isSelected}
                    onClick={() => setFocusWeekIndex(idx)}
                  >
                    <span className="fc-week-top">
                      <span className="fc-week-title">Wk {idx + 1}</span>
                      <span className="fc-week-dates">{dateLabel}</span>
                      <span
                        className={`fc-week-badge${weekErrors > 0 ? " is-error" : weekOpen > 0 ? " is-warn" : " is-ok"}`}
                      >
                        {weekErrors > 0
                          ? `${weekErrors} err`
                          : weekOpen > 0
                            ? `${weekOpen} open`
                            : "OK"}
                      </span>
                    </span>
                    <span className="fc-week-pips" aria-hidden="true">
                      {week.map((d) => {
                        const cov = dailyCoverage.get(d.date);
                        const pipClass = !d.inRange
                          ? "is-outside"
                          : cov && cov.errors > 0
                            ? "is-error"
                            : cov && (cov.open > 0 || cov.warnings > 0)
                              ? "is-warn"
                              : "is-ok";
                        return (
                          <span
                            key={d.date}
                            className={`fc-day-pip ${pipClass}`}
                          />
                        );
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          <div
            className="board-wrap"
            ref={wrapRef}
            {...keyboard}
            tabIndex={-1}
            aria-label={label}
            role="region"
            style={
              {
                "--board-head-h": `${headHeight}px`,
                "--board-open-h": `${tableHorizon === "1w" || tableHorizon === "2w" ? openRowHeight : 0}px`,
              } as React.CSSProperties
            }
            onMouseLeave={() => setHoverDate(undefined)}
          >
            <table
              aria-label={caption}
              className={`board-table is-horizon-${tableHorizon}${tableIsMultiWeek ? " is-compact" : tableHorizon === "2w" ? " is-mid-density" : ""}${tableIsMultiWeek ? " has-week-bands" : ""}`}
            >
              <caption className="visually-hidden">{caption}</caption>
              <colgroup>
                <col className="board-row-col" />
                {tableDays.map((d) => (
                  <col key={d.date} />
                ))}
              </colgroup>
              <BoardHeader
                days={tableDays}
                horizon={tableHorizon}
                view={view}
                today={today}
                previewDate={previewDate}
                hoverDate={tableIsMultiWeek ? hoverDate : undefined}
                dailyCoverage={dailyCoverage}
                coverageNotice={coverageNotice}
                onZoomToWeek={tableIsMultiWeek ? zoomToWeek : undefined}
                theadRef={theadRef}
              />
              <tbody>
                {rows.map((row) => {
                  const moving = row.key === sourceKey;
                  const receiving = row.key === targetKey;
                  const candStatus =
                    draggingShift && view === "employees" && dragCandidates
                      ? (dragCandidates.get(row.key) ?? "blocked")
                      : undefined;
                  const rowDragClass =
                    candStatus === "eligible"
                      ? "is-drop-valid"
                      : candStatus === "requires_confirmation"
                        ? "is-drop-warn"
                        : candStatus === "blocked"
                          ? "is-drop-blocked"
                          : "";
                  const isCallOffAbsent =
                    callOffFocus !== null &&
                    view === "employees" &&
                    row.key === callOffFocus.employeeId;
                  const isCallOffDimmed =
                    callOffFocus !== null &&
                    view === "employees" &&
                    !row.open &&
                    row.key !== callOffFocus.employeeId;
                  return (
                    <tr
                      key={row.key}
                      ref={row.open ? openRowRef : undefined}
                      className={[
                        row.open ? "is-open-row" : "",
                        row.open && openRowCollapsed ? "is-open-collapsed" : "",
                        moving
                          ? "is-preview-source"
                          : receiving
                            ? "is-preview-target"
                            : "",
                        isCallOffAbsent ? "is-calloff-row" : "",
                        isCallOffDimmed ? "is-calloff-dimmed" : "",
                        rowDragClass,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <BoardRowHeader
                        row={row}
                        view={view}
                        openInWindow={openInWindow}
                        openRowCollapsed={row.open ? openRowCollapsed : false}
                        onToggleOpenRow={
                          row.open
                            ? () => setOpenRowCollapsed((v) => !v)
                            : undefined
                        }
                        affected={moving || receiving}
                        staffMetrics={staffMetrics}
                        projected={projected}
                        otThresholdMinutes={otThresholdMinutes}
                        maxConsecutiveLimit={policy.maxConsecutiveWorkdays}
                        onRowContextMenu={
                          view === "employees" && !row.open
                            ? (e, empId, empName) => {
                                e.preventDefault();
                                // A click made from the keyboard has no pointer position.
                                const box =
                                  e.type === "click" && e.detail === 0
                                    ? e.currentTarget.getBoundingClientRect()
                                    : null;
                                setContextMenu({
                                  kind: "staff",
                                  x: box ? box.left : e.clientX,
                                  y: box ? box.bottom + 4 : e.clientY,
                                  employeeId: empId,
                                  employeeName: empName,
                                });
                              }
                            : undefined
                        }
                      />
                      {tableDays.map((d, dayIdx) => {
                        const isWeekStart = d.startsWeek;
                        const weekEven =
                          tableIsMultiWeek &&
                          (Math.floor(dayIdx / 7) + 1) % 2 === 0;
                        const items = row.byDate.get(d.date) ?? [];
                        const proposed =
                          receiving && previewDate === d.date ? preview : null;
                        const cellKey = `${row.key}|${d.date}`;
                        const ghost =
                          showOverlay &&
                          d.inRange &&
                          view === "employees" &&
                          !row.open &&
                          !row.allByDate.has(d.date)
                            ? ghostMap.get(cellKey)
                            : undefined;
                        const canDropHere =
                          canDrag &&
                          draggingShift !== null &&
                          d.inRange &&
                          view === "employees" &&
                          draggingShift.schedule_date === d.date &&
                          candStatus !== "blocked" &&
                          (row.open
                            ? !draggingShift.open_shift && Boolean(onQuickOpen)
                            : draggingShift.assigned_employee_id !== row.key &&
                              employeesById.has(row.key) &&
                              Boolean(onQuickAssign));
                        const canClickEmpty =
                          !readOnly &&
                          !disabled &&
                          d.inRange &&
                          view === "employees" &&
                          !row.open &&
                          items.length === 0 &&
                          !proposed &&
                          employeesById.has(row.key);
                        const cellClasses = [
                          d.date === previewDate ? "is-focused-col" : "",
                          tableIsMultiWeek && d.date === hoverDate
                            ? "is-hover-col"
                            : "",
                          !d.inRange
                            ? "is-outside"
                            : d.weekday === 0 || d.weekday === 6
                              ? "is-weekend"
                              : weekEven
                                ? "is-week-even"
                                : "",
                          isWeekStart ? "is-week-start" : "",
                          ghost ? `cell-${ghost.kind}` : "",
                          canDropHere ? "is-drop-target" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");

                        return (
                          <td
                            key={d.date}
                            className={cellClasses || undefined}
                            onMouseEnter={
                              tableIsMultiWeek
                                ? () => setHoverDate(d.date)
                                : undefined
                            }
                            onDragOver={
                              canDropHere
                                ? (e) => {
                                    dragOverTarget(e);
                                    setDragHoverRowKey(row.key);
                                  }
                                : undefined
                            }
                            onDragLeave={
                              canDropHere
                                ? (e) => {
                                    leaveTarget(e);
                                    setDragHoverRowKey((key) =>
                                      key === row.key ? null : key,
                                    );
                                  }
                                : undefined
                            }
                            onDrop={
                              canDropHere
                                ? (e) => {
                                    e.preventDefault();
                                    setDragHoverRowKey(null);
                                    endCardDrag();
                                    if (row.open) onQuickOpen?.(draggingShift);
                                    else
                                      onQuickAssign?.(draggingShift, row.key);
                                  }
                                : undefined
                            }
                          >
                            {items.length > 0 || proposed ? (
                              <div className="board-cell">
                                {proposed && (
                                  <Magnet
                                    assignment={proposed.assignment}
                                    view={view}
                                    selected={false}
                                    horizon={tableHorizon}
                                    dense={density === "compact"}
                                    isPreview
                                    issueSeverity={
                                      proposed.targetStatus ===
                                      "requires_confirmation"
                                        ? "warning"
                                        : undefined
                                    }
                                  />
                                )}
                                {row.open && openRowCollapsed
                                  ? items.length > 0 && (
                                      <button
                                        type="button"
                                        className="open-row-summary-pill"
                                        disabled={disabled}
                                        title={`${items.length} open ${items.length === 1 ? "shift" : "shifts"} — click to expand open row`}
                                        onClick={() =>
                                          setOpenRowCollapsed(false)
                                        }
                                      >
                                        {items.length} open
                                      </button>
                                    )
                                  : items.map((a) => {
                                      const issue = issueDetails?.get(a.id);
                                      return (
                                        <Magnet
                                          key={a.id}
                                          isMoving={
                                            moving &&
                                            preview?.assignment.id === a.id
                                          }
                                          assignment={a}
                                          horizon={tableHorizon}
                                          dense={density === "compact"}
                                          view={view}
                                          selected={a.id === selectedId}
                                          multiSelected={multiSelectedIds.has(
                                            a.id,
                                          )}
                                          callOffAffected={
                                            callOffFocus?.affectedIds.has(
                                              a.id,
                                            ) ?? false
                                          }
                                          disabled={disabled}
                                          draggable={canDrag}
                                          isDragging={
                                            draggingShift?.id === a.id
                                          }
                                          isSwapSource={
                                            keyboardSwapSource?.id === a.id
                                          }
                                          issueSeverity={
                                            isOpen(a) && issue?.openOnly
                                              ? undefined
                                              : issue?.severity
                                          }
                                          issueLabel={issue?.labels[0]}
                                          issueMessages={issue?.messages}
                                          fatigueHighlight={fatigueHighlights?.get(
                                            a.id,
                                          )}
                                          onSelect={
                                            onSelect ? selectCard : undefined
                                          }
                                          onMultiToggle={
                                            !readOnly &&
                                            !disabled &&
                                            onBatchEdit
                                              ? toggleMultiSelected
                                              : undefined
                                          }
                                          onContextMenu={openShiftMenu}
                                          onDragStart={startCardDrag}
                                          onDragEnd={endCardDrag}
                                          onDropOnCard={
                                            canDrag &&
                                            draggingShift &&
                                            onSwapShifts
                                              ? dropOnCard
                                              : undefined
                                          }
                                          onKeyDown={handleCardKeyDown}
                                        />
                                      );
                                    })}
                              </div>
                            ) : ghost ? (
                              <span
                                className={`cell-ghost-tag is-${ghost.kind}${activeBrush && (ghost.kind === "pto-approved" || ghost.kind === "unavailable") ? " is-brush-blocked" : ""}`}
                                title={
                                  activeBrush && ghost.kind === "pto-approved"
                                    ? `${ghost.title} — Quick-fill blocked by approved PTO`
                                    : ghost.title
                                }
                                onClick={
                                  activeBrush &&
                                  (ghost.kind === "pto-approved" ||
                                    ghost.kind === "unavailable")
                                    ? () =>
                                        setBrushNotice(
                                          `Blocked: ${row.label} has ${ghost.label} on ${displayLocalDate(d.date)}`,
                                        )
                                    : undefined
                                }
                              >
                                {tableIsMultiWeek
                                  ? ghostCodes[ghost.kind]
                                  : ghost.label}
                                {activeBrush &&
                                  ghost.kind === "pto-approved" &&
                                  " ⊘"}
                              </span>
                            ) : canClickEmpty ? (
                              <button
                                type="button"
                                className={`board-empty-btn${activeBrush ? " is-brush-ready" : ""}`}
                                aria-haspopup={activeBrush ? undefined : "menu"}
                                aria-label={
                                  activeBrush
                                    ? `Stamp shift for ${row.label} on ${displayLocalDate(d.date)}`
                                    : `Assign or add shift for ${row.label} on ${displayLocalDate(d.date)}`
                                }
                                title={
                                  activeBrush
                                    ? `Click to stamp shift for ${row.label} on ${displayLocalDate(d.date)}`
                                    : `Click to assign or add shift for ${row.label} on ${displayLocalDate(d.date)}`
                                }
                                onClick={(e) => {
                                  if (activeBrush) {
                                    const openToday =
                                      openByDate.get(d.date) ?? [];
                                    const match =
                                      activeBrush === "__any__"
                                        ? openToday[0]
                                        : openToday.find(
                                            (slot) =>
                                              brushKey(slot) === activeBrush,
                                          );
                                    if (match && onQuickAssign) {
                                      setBrushNotice("");
                                      onQuickAssign(match, row.key);
                                      return;
                                    }
                                    if (onAddShiftAt) {
                                      onAddShiftAt(d.date, row.key);
                                      return;
                                    }
                                  }
                                  const rect =
                                    e.currentTarget.getBoundingClientRect();
                                  setContextMenu({
                                    kind: "empty",
                                    x: rect.left,
                                    y: rect.bottom + 4,
                                    employeeId: row.key,
                                    employeeName: row.label,
                                    date: d.date,
                                    openOnDay: openByDate.get(d.date) ?? [],
                                  });
                                }}
                              >
                                {activeBrush
                                  ? tableHorizon === "1w"
                                    ? "+ Stamp"
                                    : "+"
                                  : tableHorizon === "1w"
                                    ? "+ Assign"
                                    : "+"}
                              </button>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
              <BoardFooter
                days={tableDays}
                dailyCoverage={dailyCoverage}
                coverageNotice={coverageNotice}
                disabled={disabled}
                onSelect={onSelect}
                cancelSwap={cancelSwap}
              />
            </table>
          </div>
          {(dragPreviewSummary ||
            keyboardSwapSource ||
            activeBrush ||
            (effectiveMultiSelected.length > 0 && onBatchEdit)) && (
            <div className="board-floating-dock-anchor">
              {dragPreviewSummary ? (
                // Shown while dragging, so it follows the pointer silently.
                <div className="board-floating-dock">
                  <span className="board-floating-dock-label">
                    {dragPreviewSummary}
                  </span>
                </div>
              ) : keyboardSwapSource ? (
                <div className="board-floating-dock is-swap">
                  <span className="board-floating-dock-label">
                    ⇄ Swap with{" "}
                    {keyboardSwapSource.open_shift
                      ? "Open shift"
                      : employeeLabel(keyboardSwapSource)}{" "}
                    ({positionWithSlot(keyboardSwapSource)} ·{" "}
                    {displayLocalDate(keyboardSwapSource.schedule_date)})
                  </span>
                  <span
                    className="board-floating-dock-sep"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    className="btn btn-sm"
                    ref={cancelButton}
                    onClick={cancelSwap}
                  >
                    Cancel swap (Esc)
                  </button>
                </div>
              ) : activeBrush ? (
                <div className="board-floating-dock is-brush">
                  <span className="board-floating-dock-label">Quick-fill</span>
                  <select
                    className="board-brush-select"
                    aria-label="Choose shift to quick-fill"
                    value={activeBrush}
                    onChange={(e) => {
                      setBrushMode(e.target.value);
                      setBrushNotice("");
                    }}
                  >
                    <option value="__any__">Any open slot</option>
                    {brushOptions.map((opt) => (
                      <option key={opt.key} value={opt.key}>
                        {opt.label} ({opt.count} open)
                      </option>
                    ))}
                  </select>
                  {brushNotice && (
                    <span className="board-brush-guardrail">{brushNotice}</span>
                  )}
                  <span
                    className="board-floating-dock-sep"
                    aria-hidden="true"
                  />
                  <button
                    type="button"
                    className="btn btn-sm btn-quiet"
                    onClick={() => {
                      setBrushMode(null);
                      setBrushNotice("");
                    }}
                  >
                    Done (Esc)
                  </button>
                </div>
              ) : (
                effectiveMultiSelected.length > 0 &&
                onBatchEdit && (
                  <div
                    className="board-floating-dock is-batch"
                    role="region"
                    aria-label="Batch shift actions"
                  >
                    <span className="board-batch-count">
                      {effectiveMultiSelected.length} selected ·{" "}
                      {formatHours(effectiveMultiSelectedMinutes)}
                    </span>
                    <span
                      className="board-floating-dock-sep"
                      aria-hidden="true"
                    />
                    {batchActions.map(
                      ([kind, text]) =>
                        effectiveMultiSelected.some((s) =>
                          batchEditApplies(kind, s),
                        ) && (
                          <button
                            key={kind}
                            type="button"
                            className="btn btn-sm"
                            disabled={disabled}
                            onClick={() => {
                              onBatchEdit(effectiveMultiSelected, kind);
                              setMultiSelectedIds(new Set());
                            }}
                          >
                            {text}
                          </button>
                        ),
                    )}
                    <button
                      type="button"
                      className="btn btn-sm btn-quiet"
                      onClick={() => setMultiSelectedIds(new Set())}
                    >
                      Clear
                    </button>
                  </div>
                )
              )}
            </div>
          )}
          {showLegend && assignments.length > 0 && (
            <BoardLegend assignments={assignments} readOnly={readOnly} />
          )}
          {assignments.length === 0 ? (
            <p className="status-line">This schedule has no shifts.</p>
          ) : (
            rows.length === 0 && (
              <div className="board-filter-empty">
                <p className="status-line">
                  No rows match your current filter.
                </p>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setFilter("");
                    setQuickFilter("all");
                    setHideEmpty(false);
                  }}
                >
                  Reset filters
                </button>
              </div>
            )
          )}
        </>
      )}
      {contextMenu && (
        <BoardContextMenu
          menu={contextMenu}
          readOnly={readOnly}
          disabled={disabled}
          onClose={() => setContextMenu(null)}
          onInspect={(a) => onSelect?.(a)}
          onStartSwap={(a) => startSwap(a)}
          onQuickOpen={onQuickOpen}
          onQuickLockToggle={onQuickLockToggle}
          onQuickAssign={onQuickAssign}
          onCallOff={onCallOff}
          onAddShift={onAddShiftAt}
          onRemoveShift={onRemoveShift}
          onFocusStaff={(employeeId, displayName) => {
            setView("employees");
            setFilter({ employeeId, displayName });
          }}
          onOpenPto={(employeeId) => {
            void navigate(
              `/availability-pto?employee=${encodeURIComponent(employeeId)}`,
            );
          }}
        />
      )}
    </div>
  );
}
