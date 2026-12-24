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
import { boardCellKey, type BoardFocus } from "./schedule/boardFocus";
import { neighboringSchedules } from "./schedule/boardWeeks";
import { useNeighborShifts } from "./schedule/useNeighborShifts";
import { useBesideRows } from "./schedule/useBesideRows";
import { useStableHandler } from "./schedule/useStableHandler";
import { CellMark, TimeLegend, WeekGrid } from "./schedule/WeekGrid";
import { WeekStrip } from "./schedule/WeekStrip";
import { SearchIcon } from "./components/icons";
import { useLayoutPreference } from "./lib/layout";
import { useBoardNavigation } from "./schedule/useBoardNavigation";
import { useBoardInteractions } from "./schedule/useBoardInteractions";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { listPositions } from "./lib/positionsCoverage";
import { useBoardRows } from "./schedule/useBoardRows";
import { useAvailabilityOverlay } from "./schedule/useAvailabilityOverlay";
import { Magnet } from "./schedule/Magnet";
import { LoadingLine } from "./components/LoadingLine";
import { LoadError } from "./RecordControls";
import { useAnnouncement } from "./lib/announce";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { BoardToolbar } from "./schedule/BoardToolbar";
import {
  type AssignmentIndex,
  assignmentsInRange,
  batchEditApplies,
  employeeLabel,
  isOpen,
  positionWithSlot,
  weekSpanLabel,
} from "./lib/board";
import type { Employee } from "./lib/employees";
import type { Assignment, Schedule } from "./lib/schedules";
import type { Candidates } from "./lib/scheduleEditor";
import {
  computeFatigueHighlights,
  computeStaffWindowMetrics,
  type SchedulingPolicy,
} from "./lib/schedulingPolicy";
import { dayTitle } from "./lib/handoffWeeks";
import type { TimeOfDay } from "./lib/employees";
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
 * The bar over the bottom of the board. It owns the row under a dragged shift,
 * so moving across rows updates only this bar and not the whole board.
 */
function BoardDock({
  ref,
  summarize,
  children,
}: {
  ref: Ref<React.Dispatch<React.SetStateAction<string | null>>>;
  /** Text for a drop on this row. Null when nothing can be dropped on a row. */
  summarize: ((rowKey: string) => string | null) | null;
  children: ReactNode;
}) {
  const [rowKey, setRowKey] = useState<string | null>(null);
  useImperativeHandle(ref, () => setRowKey, []);
  // A drag can end on a card or outside a target without a dragleave on the
  // last cell. Clear the row so the next drag does not start with it.
  if (!summarize && rowKey !== null) setRowKey(null);
  const summary = summarize && rowKey !== null ? summarize(rowKey) : null;
  if (!summary && !children) return null;
  return (
    <div className="board-floating-dock-anchor">
      {summary ? (
        // Shown while dragging, so it follows the pointer silently.
        <div className="board-floating-dock">
          <span className="board-floating-dock-label">{summary}</span>
        </div>
      ) : (
        children
      )}
    </div>
  );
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
  besideFailed = false,
  policy,
  selectedId = "",
  focusRequest = 0,
  focusShift,
  focus = null,
  onOpenGap,
  onGapHidden,
  reassignmentPreview,
  inspectorOpen = false,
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
  onOpenCallOff,
  stamping = false,
  onToggleStamps,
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
  /** The page already says that the neighboring schedules cannot be read. */
  besideFailed?: boolean;
  policy: SchedulingPolicy;
  selectedId?: string;
  focusRequest?: number;
  reassignmentPreview?: ReassignmentPreview | null;
  inspectorOpen?: boolean | undefined;
  focusShift?: Assignment | undefined;
  /** What a tool outside the board draws on it, in the new layout. */
  focus?: BoardFocus | null | undefined;
  /** A short day or time of day in the bottom row was chosen. */
  onOpenGap?: ((date: string, period: TimeOfDay) => void) | undefined;
  /** The day of the open shift asked about went out of view. */
  onGapHidden?: (() => void) | undefined;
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
  onOpenCallOff?: (() => void) | undefined;
  stamping?: boolean | undefined;
  /** Starts and ends the stamps mode. Undefined where it cannot be used. */
  onToggleStamps?: (() => void) | undefined;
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
  const [multiSelectedIds, setMultiSelectedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [openRowCollapsed, setOpenRowCollapsed] = useState(false);
  /** The person whose name was clicked. Everyone else is dimmed. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const newLook = useLayoutPreference() === "new";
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
    weeks,
    setWeeks,
    fillByTime,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = preferences;
  const wrapRef = useRef<HTMLDivElement>(null);
  const theadRef = useRef<HTMLTableSectionElement>(null);
  const openRowRef = useRef<HTMLTableRowElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const [headHeight, setHeadHeight] = useState(74);
  const [openRowHeight, setOpenRowHeight] = useState(0);
  const dockRow =
    useRef<React.Dispatch<React.SetStateAction<string | null>>>(null);
  const focusAfterRender = useFocusAfterRender();
  // Every save sets `disabled` for a moment. Disabling thousands of cells for
  // it is slow and drops focus, so the handlers refuse the action instead.
  const disabledRef = useRef(disabled);
  useLayoutEffect(() => {
    disabledRef.current = disabled;
  });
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
    highlightColumn,
  } = useBoardInteractions({
    boardRef,
    roster,
    view,
    schedule,
    candidateRefresh,
    reviewedCandidates,
    readOnly,
    disabledRef,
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
  const neighbors = useMemo(
    () => neighboringSchedules(newLook ? schedules : [], schedule),
    [newLook, schedules, schedule],
  );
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
    // A typed change shows its days before it is saved, and an open shift that
    // is asked about stays in view with any number of weeks.
    previewAnchor:
      previewAnchor ??
      (newLook && (focus?.source === "type-it" || focus?.source === "gap")
        ? focus.date
        : undefined),
    stripWeeks: newLook ? weeks : null,
    neighbors,
  });

  const {
    today,
    todayInRange,
    range,
    shownPage,
    movePage,
    anchor,
    setAnchor,
    clockMode,
    setClockMode,
    dayOpen,
    setDayOpen,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
    strip,
    showWeek,
  } = navigation;
  const nearby = useNeighborShifts(strip?.weeks, neighbors, besideFailed);
  const gapHidden =
    focus?.source === "gap" && !days.some((d) => d.date === focus.date);
  useEffect(() => {
    if (gapHidden) onGapHidden?.();
  }, [gapHidden, onGapHidden]);
  const visibleDateStrings = useMemo(
    () => days.filter((d) => d.inRange).map((d) => d.date),
    [days],
  );

  // Time off is part of the new board. The classic one shows it on request.
  const overlayDates = useMemo(
    () =>
      newLook
        ? days.filter((d) => d.inRange || d.side !== null).map((d) => d.date)
        : visibleDateStrings,
    [newLook, days, visibleDateStrings],
  );
  const overlay = useAvailabilityOverlay(
    (newLook || showOverlay) && view === "employees",
    overlayDates,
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
          .querySelector<HTMLElement>(
            'button.magnet[aria-pressed="true"], button.sb-card[aria-pressed="true"]',
          )
          ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
      return;
    }
    const ghost = wrap.querySelector<HTMLElement>(
      ".magnet.is-preview, .sb-card.is-preview",
    );
    if (!ghost) return;
    // The classic board moves both rows to the top.
    if (!newLook)
      wrap.scrollTo({
        top: 0,
        behavior,
      });
    ghost.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior,
    });
  }, [preview, horizon, selectedId, focusRequest, view, newLook]);
  // Who can take a shift is no answer while their marks are out of view.
  const answered =
    focus?.source === "gap" && focus.marks
      ? `${focus.date} ${focus.period}`
      : null;
  useEffect(() => {
    if (answered)
      wrapRef.current
        ?.querySelector(".sb-mark")
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [answered, horizon]);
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

  const fatigueHighlights = useMemo(
    () =>
      fatigueLens && view === "employees"
        ? computeFatigueHighlights(roster.byPerson, policy)
        : null,
    [fatigueLens, view, roster.byPerson, policy],
  );

  // The strip counts every week it has a tile for, in all four views.
  const coverageDates = useMemo(
    () =>
      strip
        ? strip.weeks
            .flatMap((week) => week.dates)
            .filter((date) => date >= startDate && date <= endDate)
        : gridView
          ? visibleDateStrings
          : [],
    [strip, startDate, endDate, gridView, visibleDateStrings],
  );
  const ownCoverage = useMemo(
    () => boardCoverage(assignments, coverageDates, issueDetails),
    [assignments, coverageDates, issueDetails],
  );
  const dailyCoverage = useMemo(() => {
    if (!strip || !nearby.assignments.length) return ownCoverage;
    const outside = strip.weeks
      .flatMap((week) => week.dates)
      .filter((date) => date < startDate || date > endDate);
    return new Map([
      ...boardCoverage(nearby.assignments, outside, undefined),
      ...ownCoverage,
    ]);
  }, [strip, nearby.assignments, ownCoverage, startDate, endDate]);

  const openByDate = useMemo(() => {
    const map = new Map<string, Assignment[]>();
    for (const row of roster.openRows) {
      // A locked shift must be unlocked before anyone can be assigned.
      if (row.locked) continue;
      const list = map.get(row.schedule_date);
      if (list) list.push(row);
      else map.set(row.schedule_date, [row]);
    }
    return map;
  }, [roster.openRows]);

  const isMultiWeek = horizon === "4w" || horizon === "6w";
  const showPatternOverview =
    !newLook && gridView && isMultiWeek && multiWeekLayout === "overview";
  const showFocusContext =
    !newLook && gridView && isMultiWeek && multiWeekLayout === "focus";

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

  // Stable card handlers let memo(Magnet) skip unchanged cards when a save
  // runs or the menu or selection changes.
  const selectCard = useCallback(
    (shift: Assignment) => {
      if (disabledRef.current) return;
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
      // The menu would keep the shift as it was before the save.
      if (disabledRef.current) return;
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
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view]);

  const weekSpan = Math.max(1, Math.round(days.length / 7));
  const otThresholdMinutes = policy.weeklyOvertimeThresholdMinutes * weekSpan;

  // The board's own workweek, minimum and shared-time rules for the people a
  // move affects.
  const metricsAfterMoves = useCallback(
    (
      moved: readonly {
        readonly assignment: Assignment;
        /** "open" gives the shift to nobody. */
        readonly to: string;
      }[],
      ids: ReadonlySet<string>,
    ) => {
      const movedIds = new Set(moved.map((move) => move.assignment.id));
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
            .filter((a) => !movedIds.has(a.id));
          for (const { assignment, to } of moved)
            if (to !== "open")
              changes.push({
                ...assignment,
                open_shift: false,
                assigned_employee_id: to,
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
    },
    [roster, visibleDateStrings, employeesById, policy, startDate, endDate],
  );

  function dropSummary(shift: Assignment, rowKey: string) {
    if (rowKey === "open")
      return `Release to move ${positionWithSlot(shift)} to Open shifts`;
    const emp = employeesById.get(rowKey);
    const before = staffMetrics?.get(rowKey);
    const after = metricsAfterMoves(
      [{ assignment: shift, to: rowKey }],
      new Set([rowKey]),
    ).get(rowKey);
    if (!emp || !before || !after) return null;
    const addedMin = after.visiblePaidMinutes - before.visiblePaidMinutes;
    const addedOt = after.overtimeMinutes - before.overtimeMinutes;
    const status = dragCandidates?.get(rowKey);
    const note =
      addedOt > 0
        ? ` · adds ${formatHours(addedOt)} overtime`
        : status === "requires_confirmation"
          ? " · has a trade-off"
          : status === "eligible"
            ? " · ready"
            : "";
    return `${emp.display_name}: ${formatHours(before.visiblePaidMinutes)} → ${formatHours(after.visiblePaidMinutes)} (+${formatHours(addedMin)})${note}`;
  }

  const focusWeeks = useMemo(() => {
    if (!showFocusContext) return [];
    const chunks: (typeof days)[] = [];
    for (let i = 0; i < days.length; i += 7) {
      chunks.push(days.slice(i, i + 7));
    }
    return chunks;
  }, [showFocusContext, days]);

  // The anchor follows selections, issue jumps, previews, Today, and paging.
  const activeFocusWeek = Math.max(
    0,
    focusWeeks.findIndex((week) => week.some((d) => d.date === anchor)),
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

  // What a tool or the assign panel would change, drawn in its new place.
  const moves = useMemo(() => {
    const list: { assignment: Assignment; to: string; caution: boolean }[] = [];
    if (preview)
      list.push({
        assignment: preview.assignment,
        to: preview.targetEmployeeId,
        caution: preview.targetStatus === "requires_confirmation",
      });
    if (!newLook || view !== "employees") return list;
    for (const [id, holder] of focus?.moves ?? []) {
      const assignment = roster.get(id);
      const to = holder ?? "open";
      if (
        !assignment ||
        preview?.assignment.id === id ||
        (holder !== null && !roster.employeeNames.has(holder)) ||
        to === (isOpen(assignment) ? "open" : assignment.assigned_employee_id)
      )
        continue;
      list.push({ assignment, to, caution: false });
    }
    return list;
  }, [preview, newLook, view, focus?.moves, roster]);

  // Whoever could take the shift may have none yet, so everyone is listed.
  const asksWho = focus?.source === "gap";
  const listsEveryone = asksWho || focus?.source === "stamps";
  const shownFilter = listsEveryone ? "all" : quickFilter;
  const hidesEmpty = hideEmpty && !listsEveryone;
  // A typed change is drawn before it is saved, so no filter may hide its rows.
  const typedRows = useMemo(() => {
    if (!newLook || view !== "employees" || focus?.source !== "type-it")
      return null;
    const keys = new Set(focus.litEmployees);
    for (const { employeeId } of focus.timeOff ?? []) keys.add(employeeId);
    for (const { assignment, to } of moves) {
      keys.add(to);
      keys.add(
        (!isOpen(assignment) && assignment.assigned_employee_id) || "open",
      );
    }
    // The marks say who can take an open shift.
    if (focus.marks) keys.add("open");
    return keys;
  }, [newLook, view, focus, moves]);
  /** Whoever was found by name. The row stays once the typed text is gone. */
  const [foundId, setFoundId] = useState<string | null>(null);
  const keepRows = useMemo(
    () => (foundId ? new Set([foundId, ...(typedRows ?? [])]) : typedRows),
    [foundId, typedRows],
  );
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
    quickFilter: shownFilter,
    hideEmpty: hidesEmpty,
    keepOrder: newLook,
    keepOpenRow: moves.some((move) => move.to === "open"),
    keepRows,
  });

  const { matchingStaff, filterText, exactStaffId, setFilter } = boardRows;
  const filters = `${view}|${shownFilter}|${hidesEmpty}|${filterText}`;
  const [foundWith, setFoundWith] = useState(filters);
  if (filters !== foundWith) {
    setFoundWith(filters);
    setFoundId(null);
  }
  const [listedEveryone, setListedEveryone] = useState(listsEveryone);
  if (listsEveryone !== listedEveryone) {
    setListedEveryone(listsEveryone);
    if (listsEveryone) {
      setPickedId(null);
      setFilter("");
    }
  }
  const { rows, beside } = useBesideRows(
    boardRows.rows,
    nearby.assignments,
    view,
    days[0]?.date,
    days.at(-1)?.date,
    filterText.trim() !== "" || shownFilter !== "all" || hidesEmpty,
    shownFilter === "all" && !hidesEmpty ? exactStaffId : null,
  );
  const projected = useMemo(() => {
    if (!moves.length) return null;
    const ids = new Set<string>();
    for (const { assignment, to } of moves) {
      if (to !== "open") ids.add(to);
      if (assignment.assigned_employee_id && !isOpen(assignment))
        ids.add(assignment.assigned_employee_id);
    }
    return metricsAfterMoves(moves, ids);
  }, [moves, metricsAfterMoves]);
  const litEmployees = useMemo(() => {
    if (view !== "employees") return null;
    // A shift nobody can take leaves everyone dimmed.
    if (focus?.source === "stamps") return focus.litEmployees ?? null;
    if (!newLook) return null;
    const known = (ids: ReadonlySet<string> | undefined) =>
      ids && rows.some((row) => ids.has(row.key)) ? ids : null;
    return (
      (pickedId && known(new Set([pickedId]))) || known(focus?.litEmployees)
    );
  }, [newLook, view, rows, pickedId, focus]);

  // Escape ends a selection first. Listening on the document
  // puts this ahead of the workspace's "close inspector" on the window.
  // Each counts only while it shows. Handoff and Fairness have no bar for a
  // selection, and a filter or another week can hide the picked person.
  const selecting = gridView && effectiveMultiSelected.length > 0;
  const picking =
    newLook && view === "employees" && rows.some((row) => row.key === pickedId);
  useEffect(() => {
    if (!selecting && !picking) return;
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.defaultPrevented ||
        document.querySelector("dialog[open], :popover-open")
      )
        return;
      event.preventDefault();
      if (selecting) setMultiSelectedIds(new Set());
      else setPickedId(null);
    }
    document.addEventListener("keydown", escape);
    return () => document.removeEventListener("keydown", escape);
  }, [selecting, picking]);

  // The classic board draws only the stamps. Other tools need the new one.
  const classicStamps =
    !newLook && view === "employees" && focus?.source === "stamps"
      ? focus
      : null;
  const markedDate = previewDate ?? (newLook ? focus : classicStamps)?.date;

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

  // Sections put the people in another order.
  const order = useMemo(
    () => focus?.sections?.map((s) => s.employeeIds.join()).join("|") ?? "",
    [focus?.sections],
  );
  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    dailyCoverage,
    disabled,
    !!onSelect,
    shownPage,
    `${view}|${newLook}|${tableDays[0]?.date ?? ""}|${tableDays.length}|${showPatternOverview}|${openRowCollapsed}|${fillByTime || asksWho}|${listsEveryone}|${order}`,
    movePage,
    focus?.marks,
    moves,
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
        } (${positionWithSlot(keyboardSwapSource)} · ${dayTitle(
          keyboardSwapSource.schedule_date,
        )}). Choose the shift to swap with, or press Escape to cancel.`
      : null,
  );
  const weekFirsts = useMemo(
    () =>
      strip?.weeks
        .filter((week) => week.shown)
        .flatMap((week) => week.dates.map(() => week.first)) ?? [],
    [strip],
  );
  const handoffShifts = useMemo(() => {
    const [from, to] = [days[0]?.date, days.at(-1)?.date];
    const near = nearby.assignments.filter(
      (a) => from && to && a.schedule_date >= from && a.schedule_date <= to,
    );
    return near.length
      ? [
          ...near.filter((a) => a.schedule_date < startDate),
          ...handoffAssignments,
          ...near.filter((a) => a.schedule_date >= startDate),
        ]
      : handoffAssignments;
  }, [nearby.assignments, days, startDate, handoffAssignments]);

  function chooseEmptyDay(
    e: React.MouseEvent<HTMLButtonElement>,
    row: { readonly key: string; readonly label: string },
    date: string,
  ) {
    if (disabledRef.current) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setContextMenu({
      kind: "empty",
      x: rect.left,
      y: rect.bottom + 4,
      employeeId: row.key,
      employeeName: row.label,
      date,
      openOnDay: openByDate.get(date) ?? [],
    });
  }
  function openStaffMenu(
    e: React.MouseEvent<HTMLElement>,
    employeeId: string,
    employeeName: string,
  ) {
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
      employeeId,
      employeeName,
    });
  }
  function dragOverCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    dragOverTarget(e);
    dockRow.current?.(rowKey);
  }
  function leaveCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    // Still in this cell, unless it is on a card, which takes a swap instead.
    const to = e.relatedTarget;
    if (
      to instanceof Element &&
      e.currentTarget.contains(to) &&
      !to.closest(".magnet, .sb-card")
    )
      return;
    leaveTarget(e);
    dockRow.current?.((key) => (key === rowKey ? null : key));
  }
  function dropOnCell(e: React.DragEvent<HTMLElement>, rowKey: string) {
    e.preventDefault();
    dockRow.current?.(null);
    endCardDrag();
    if (disabledRef.current || !draggingShift) return;
    if (rowKey === "open") onQuickOpen?.(draggingShift);
    else onQuickAssign?.(draggingShift, rowKey);
  }
  function openFromSummary(shift: Assignment) {
    if (disabledRef.current) return;
    cancelSwap();
    onSelect?.(shift);
  }
  function holdFoundRow(e: React.FocusEvent<HTMLElement>) {
    // The focus goes to whoever was found just before the typed text is gone.
    const key = e.target.dataset.boardKey;
    const id = key?.startsWith("name-") ? key.slice("name-".length) : null;
    if (id && typedRows?.has(id)) setFoundId(id);
  }
  function blockCardDrag(e: React.DragEvent<HTMLElement>) {
    if (!disabledRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }
  // The new layout keeps the open row while a name matches nobody.
  const nothingFound =
    rows.length === 0 ||
    (newLook && filterText.trim() !== "" && rows.every((row) => row.open));
  const emptyNotice =
    assignments.length === 0 ? (
      <p className="status-line">This schedule has no shifts.</p>
    ) : (
      nothingFound && (
        <div className="board-filter-empty">
          <p className="status-line">No rows match your current filter.</p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setFilter("");
              setQuickFilter("all");
              setHideEmpty(false);
              // This button goes away with the filters. The board moves focus
              // on to its first shift.
              wrapRef.current?.focus({ preventScroll: true });
            }}
          >
            Reset filters
          </button>
        </div>
      )
    );
  const pickPerson = useStableHandler((id: string) =>
    setPickedId((picked) => (picked === id ? null : id)),
  );
  const onEmptyDay = useStableHandler(chooseEmptyDay);
  const onStaffMenu = useStableHandler(openStaffMenu);
  const onDragOverCell = useStableHandler(dragOverCell);
  const onLeaveCell = useStableHandler(leaveCell);
  const onDropOnCell = useStableHandler(dropOnCell);
  // Handoff and Fairness draw hundreds of memoized rows with these.
  const selectHandoffShift = useStableHandler((shift: Assignment) => {
    if (disabledRef.current) return;
    if (!clockMode) setAnchor(shift.schedule_date);
    onSelect?.(shift);
  });
  const selectFairnessStaff = useStableHandler(
    (person: { readonly employeeId: string; readonly displayName: string }) => {
      const shifts = roster.byPerson.get(person.employeeId);
      if (
        shifts?.length &&
        !assignmentsInRange(shifts, firstVisible, lastVisible).length
      )
        setAnchor(shifts[0]!.schedule_date);
      setQuickFilter("all");
      setHideEmpty(false);
      setFilter(person);
      setView("employees");
    },
  );
  const actions = useMemo(
    () => ({
      pickPerson,
      chooseEmptyDay: onEmptyDay,
      openStaffMenu: onStaffMenu,
      dragOverCell: onDragOverCell,
      leaveCell: onLeaveCell,
      dropOnCell: onDropOnCell,
    }),
    [
      pickPerson,
      onEmptyDay,
      onStaffMenu,
      onDragOverCell,
      onLeaveCell,
      onDropOnCell,
    ],
  );
  if (!range)
    return (
      <p className="notice notice-error">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const caption = `${label}, ${dayTitle(first)} to ${dayTitle(last)}, rows by ${view === "employees" ? "staff" : "position"}`;
  let openInWindow = 0;
  for (const day of dailyCoverage.values()) {
    openInWindow += day.open;
  }

  const canDrag = !readOnly && Boolean(onQuickAssign || onSwapShifts);
  const dock = (
    <BoardDock
      ref={dockRow}
      summarize={
        draggingShift && view === "employees"
          ? (rowKey) => dropSummary(draggingShift, rowKey)
          : null
      }
    >
      {keyboardSwapSource ? (
        <div className="board-floating-dock is-swap">
          <span className="board-floating-dock-label">
            ⇄ Swap with{" "}
            {keyboardSwapSource.open_shift
              ? "Open shift"
              : employeeLabel(keyboardSwapSource)}{" "}
            ({positionWithSlot(keyboardSwapSource)} ·{" "}
            {dayTitle(keyboardSwapSource.schedule_date)})
          </span>
          <span className="board-floating-dock-sep" aria-hidden="true" />
          <button
            type="button"
            className="btn btn-sm"
            ref={cancelButton}
            onClick={cancelSwap}
          >
            Cancel swap (Esc)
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
            <span className="board-floating-dock-sep" aria-hidden="true" />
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
              onClick={(event) => {
                setMultiSelectedIds(new Set());
                // This bar goes away with the selection. From the keyboard,
                // continue on the board.
                if (event.detail === 0)
                  wrapRef.current
                    ?.querySelector<HTMLButtonElement>(
                      'button[data-board-key][tabindex="0"]',
                    )
                    ?.focus();
              }}
            >
              Clear
            </button>
          </div>
        )
      )}
    </BoardDock>
  );

  return (
    <div
      ref={boardRef}
      className={`board${newLook ? " is-week-board" : ""}${gridView && !showPatternOverview ? " has-grid" : ""}${density === "compact" ? " is-compact-rows" : ""}${compactTools ? " compact-tools" : ""}`}
      onFocus={holdFoundRow}
    >
      {strip && (
        <WeekStrip
          weeks={strip.weeks}
          endDate={endDate}
          coverage={dailyCoverage}
          coverageNotice={coverageNotice}
          neighbors={
            nearby.ready ? "ready" : nearby.error ? "failed" : "loading"
          }
          length={weeks}
          onLength={setWeeks}
          onWeek={(firstDay) => {
            // A tile of a long view opens that one week.
            if (weeks > 2) setWeeks(1);
            showWeek(firstDay);
          }}
        />
      )}
      {!newLook && view !== "fairness" && (
        <BoardToolbar
          preferences={preferences}
          navigation={navigation}
          filters={boardRows}
          gridView={gridView}
          overlay={overlay}
          filterInputRef={filterInputRef}
          stamping={stamping}
          onToggleStamps={onToggleStamps}
          benchOpen={benchOpen}
          onToggleBench={onToggleBench}
          onOpenCallOff={onOpenCallOff}
        />
      )}

      {gridView && coverageNotice && (
        <p className="board-coverage-notice">{coverageNotice}</p>
      )}
      {strip && nearby.error && !besideFailed && (
        <LoadError
          message={`The weeks beside this schedule could not be loaded. ${nearby.error}`}
          onRetry={nearby.reload}
        />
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
        <Suspense fallback={<LoadingLine text="Loading schedule view…" />}>
          <DayHandoffView
            scheduleId={schedule.id}
            positionRank={positionRank}
            clockMode={clockMode}
            onClockMode={setClockMode}
            dayOpen={dayOpen}
            onDayOpen={setDayOpen}
            startDate={startDate}
            endDate={endDate}
            today={today}
            todayInRange={todayInRange}
            schedules={schedules}
            date={anchor}
            days={days}
            assignments={handoffShifts}
            {...(newLook && days.length > 0
              ? {
                  weeks,
                  firstDate: days[0]!.date,
                  lastDate: days.at(-1)!.date,
                }
              : undefined)}
            issues={issueDetails}
            coverageNotice={coverageNotice}
            selectedId={selectedId}
            focusRequest={focusRequest}
            onDate={setAnchor}
            onSelect={onSelect ? selectHandoffShift : undefined}
            onNext={
              onJumpToNextIssue &&
              ((issueDetails?.size ?? 0) > 0 || roster.openRows.length > 0)
                ? () => {
                    if (!disabledRef.current) onJumpToNextIssue("any");
                  }
                : undefined
            }
          />
        </Suspense>
      ) : view === "fairness" ? (
        <Suspense fallback={<LoadingLine text="Loading schedule view…" />}>
          <FairnessView
            roster={roster}
            neighborShifts={nearby.assignments}
            policy={policy}
            startDate={startDate}
            endDate={endDate}
            weeks={newLook ? weeks : undefined}
            firstDate={newLook ? days[0]?.date : undefined}
            lastDate={newLook ? days.at(-1)?.date : undefined}
            filterText={filterText}
            onFilterChange={setFilter}
            filterInputRef={filterInputRef}
            matchingStaff={matchingStaff}
            onSelectStaff={selectFairnessStaff}
          />
        </Suspense>
      ) : showPatternOverview ? (
        <>
          <MultiWeekOverview
            days={days}
            rows={rows}
            view={view}
            dailyCoverage={dailyCoverage}
            coverageNotice={coverageNotice}
            issueDetails={issueDetails}
            openInWindow={openInWindow}
            staffMetrics={staffMetrics}
            ghostMap={ghostMap}
            showOverlay={showOverlay}
            busy={disabled}
            inspectorOpen={inspectorOpen}
            otThresholdMinutes={otThresholdMinutes}
            maxConsecutiveLimit={policy.maxConsecutiveWorkdays}
            onSelectShift={onSelect ? handleCardClick : undefined}
            onZoomToWeek={zoomToWeek}
          />
          {dock}
        </>
      ) : newLook ? (
        <>
          <WeekGrid
            wrapRef={wrapRef}
            keyboard={keyboard}
            label={label}
            caption={caption}
            corner={
              <label className="sb-find">
                <SearchIcon />
                <input
                  ref={filterInputRef}
                  type="search"
                  value={filterText}
                  placeholder={
                    view === "employees" ? "Find staff" : "Find position"
                  }
                  aria-label={
                    view === "employees" ? "Find staff" : "Find position"
                  }
                  onChange={(e) => setFilter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key !== "Escape" || !filterText) return;
                    e.preventDefault();
                    setFilter("");
                  }}
                />
              </label>
            }
            busy={disabled}
            compact={density === "compact"}
            days={days}
            weekFirsts={weekFirsts}
            weeks={weeks}
            horizon={`${weeks}w`}
            view={view}
            today={today}
            rows={rows}
            beside={beside}
            outsideText={nearby.outsideText}
            besideSchedules={nearby.schedules}
            coverage={dailyCoverage}
            employeesById={employeesById}
            metrics={staffMetrics}
            projected={projected}
            issues={issueDetails}
            fatigue={fatigueHighlights}
            ghosts={ghostMap}
            showAvailable={showOverlay}
            focus={focus}
            moves={moves}
            markedDate={markedDate}
            bands={fillByTime || asksWho}
            pickedId={pickedId}
            litEmployees={litEmployees}
            selectedId={selectedId}
            multiSelectedIds={multiSelectedIds}
            dragging={draggingShift}
            dropStatuses={dragCandidates}
            swapSourceId={keyboardSwapSource?.id}
            canDrag={canDrag}
            canAssign={Boolean(onQuickAssign)}
            canOpen={Boolean(onQuickOpen)}
            canEditDays={!readOnly && view === "employees"}
            stamping={stamping}
            onToggleStamps={onToggleStamps}
            cards={{
              onSelect: onSelect ? selectCard : undefined,
              onMultiToggle:
                !readOnly && onBatchEdit ? toggleMultiSelected : undefined,
              onContextMenu: openShiftMenu,
              onDragStart: startCardDrag,
              onDragEnd: endCardDrag,
              onDropOnCard:
                canDrag && draggingShift && onSwapShifts
                  ? dropOnCard
                  : undefined,
              onKeyDown: handleCardKeyDown,
            }}
            actions={actions}
            onOpenGap={view === "employees" ? onOpenGap : undefined}
            onOpenShift={onSelect ? openFromSummary : undefined}
            onDragStartCapture={blockCardDrag}
          />
          {dock}
          {showLegend && assignments.length > 0 && (
            <TimeLegend staff={view === "employees"} />
          )}
          {emptyNotice}
        </>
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
                let weekTotal = 0;
                for (const d of week) {
                  if (!d.inRange) continue;
                  const cov = dailyCoverage.get(d.date);
                  if (!cov) continue;
                  weekOpen += cov.open;
                  weekErrors += cov.errors;
                  weekTotal += cov.total;
                }
                const isSelected = idx === activeFocusWeek;
                const firstDate = week.find((d) => d.inRange)?.date;
                return (
                  <button
                    key={startD?.date ?? idx}
                    type="button"
                    className={`fc-week-btn${isSelected ? " is-active" : ""}`}
                    aria-pressed={isSelected}
                    disabled={!firstDate}
                    onClick={() => firstDate && setAnchor(firstDate)}
                  >
                    <span className="fc-week-top">
                      {startD && startD.week !== null && (
                        <span className="fc-week-title">Wk {startD.week}</span>
                      )}
                      <span className="fc-week-dates">{dateLabel}</span>
                      {firstDate &&
                        (weekErrors > 0 ? (
                          <span className="fc-week-badge is-error">
                            {weekErrors} err
                          </span>
                        ) : weekOpen > 0 ? (
                          <span className="fc-week-badge is-warn">
                            {weekOpen} open
                          </span>
                        ) : weekTotal === 0 ? (
                          <span className="fc-week-badge" title="No shifts">
                            <span aria-hidden="true">—</span>
                            <span className="visually-hidden">No shifts</span>
                          </span>
                        ) : coverageNotice ? (
                          <span
                            className="fc-week-badge"
                            title={coverageNotice}
                          >
                            <span aria-hidden="true">…</span>
                            <span className="visually-hidden">Provisional</span>
                          </span>
                        ) : (
                          <span className="fc-week-badge is-ok">OK</span>
                        ))}
                    </span>
                    <span className="fc-week-pips" aria-hidden="true">
                      {week.map((d) => {
                        const cov = dailyCoverage.get(d.date);
                        const pipClass =
                          !d.inRange || !cov || cov.total === 0
                            ? "is-outside"
                            : cov.errors > 0
                              ? "is-error"
                              : cov.open > 0 || cov.warnings > 0
                                ? "is-warn"
                                : coverageNotice
                                  ? "is-pending"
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
            aria-busy={disabled || undefined}
            role="region"
            style={
              {
                "--board-head-h": `${headHeight}px`,
                "--board-open-h": `${tableHorizon === "1w" || tableHorizon === "2w" ? openRowHeight : 0}px`,
              } as React.CSSProperties
            }
            onMouseLeave={() => highlightColumn(null)}
            onDragStartCapture={blockCardDrag}
          >
            <table
              aria-label={caption}
              className={`board-table is-horizon-${tableHorizon}${tableIsMultiWeek ? " is-compact" : tableHorizon === "2w" ? " is-mid-density" : ""}${tableIsMultiWeek ? " has-week-bands" : ""}`}
              onMouseOver={(e) =>
                highlightColumn(
                  tableIsMultiWeek && e.target instanceof Element
                    ? e.target.closest<HTMLTableCellElement>("tbody td")
                    : null,
                )
              }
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
                previewDate={markedDate}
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
                  const isDimmed =
                    view === "employees" &&
                    !row.open &&
                    litEmployees !== null &&
                    !litEmployees.has(row.key);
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
                        isDimmed ? "is-dimmed" : "",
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
                            ? openStaffMenu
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
                        const cellKey = boardCellKey(row.key, d.date);
                        const stamp = classicStamps?.marks?.get(cellKey);
                        const stampMark = stamp && (
                          <CellMark
                            mark={stamp}
                            boardKey={`mark-${cellKey}`}
                            short={tableIsMultiWeek}
                          />
                        );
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
                        // A filter can hide a shift the person works that day.
                        const canClickEmpty =
                          !readOnly &&
                          d.inRange &&
                          view === "employees" &&
                          !row.open &&
                          !row.allByDate.has(d.date) &&
                          !proposed &&
                          employeesById.has(row.key);
                        const emptyLabel = canClickEmpty
                          ? `Assign or add shift for ${row.label} on ${dayTitle(d.date)}${ghost ? `\n${ghost.title}` : ""}`
                          : undefined;
                        const ghostTag = ghost && (
                          <span
                            className={`cell-ghost-tag is-${ghost.kind}`}
                            title={canClickEmpty ? undefined : ghost.title}
                          >
                            {tableIsMultiWeek
                              ? ghostCodes[ghost.kind]
                              : ghost.label}
                          </span>
                        );
                        const cellClasses = [
                          d.date === markedDate ? "is-focused-col" : "",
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
                            onDragOver={
                              canDropHere
                                ? (e) => dragOverCell(e, row.key)
                                : undefined
                            }
                            onDragLeave={
                              canDropHere
                                ? (e) => leaveCell(e, row.key)
                                : undefined
                            }
                            onDrop={
                              canDropHere
                                ? (e) => dropOnCell(e, row.key)
                                : undefined
                            }
                          >
                            {items.length > 0 || proposed || stamp ? (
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
                                        title={`${items.length} open ${items.length === 1 ? "shift" : "shifts"} — click to expand open row`}
                                        onClick={(e) => {
                                          const cell =
                                            e.currentTarget.closest("td");
                                          setOpenRowCollapsed(false);
                                          focusAfterRender(() =>
                                            cell?.querySelector("button"),
                                          );
                                        }}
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
                                          ring={
                                            focus?.changed?.has(a.id)
                                              ? "changed"
                                              : undefined
                                          }
                                          stamping={stamping}
                                          multiSelected={multiSelectedIds.has(
                                            a.id,
                                          )}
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
                                            !readOnly && onBatchEdit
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
                                {stampMark}
                              </div>
                            ) : canClickEmpty ? (
                              <button
                                type="button"
                                className={`board-empty-btn${ghost ? " has-ghost" : ""}`}
                                aria-haspopup="menu"
                                aria-label={emptyLabel}
                                title={emptyLabel}
                                onClick={(e) => chooseEmptyDay(e, row, d.date)}
                              >
                                {ghostTag ??
                                  (tableHorizon === "1w" ? "+ Assign" : "+")}
                              </button>
                            ) : (
                              ghostTag
                            )}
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
                onSelect={onSelect ? openFromSummary : undefined}
              />
            </table>
          </div>
          {dock}
          {showLegend && assignments.length > 0 && (
            <BoardLegend assignments={assignments} readOnly={readOnly} />
          )}
          {emptyNotice}
        </>
      )}
      {contextMenu && (
        <BoardContextMenu
          menu={contextMenu}
          rows={roster.rows}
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
          onOpenPerson={(employeeId) => {
            void navigate(
              `/employees?employee=${encodeURIComponent(employeeId)}`,
            );
          }}
        />
      )}
    </div>
  );
}
