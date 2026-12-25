import { useNavigate } from "react-router";
import type { AssignmentIssue } from "./lib/validation";
import { boardCoverage } from "./schedule/boardCoverage";
import {
  BoardContextMenu,
  type BoardMenuState,
} from "./schedule/BoardContextMenu";
import { useBoardKeys } from "./schedule/useBoardKeys";
import {
  type BoardLens,
  type useBoardPreferences,
} from "./schedule/useBoardPreferences";
import { type BoardFocus } from "./schedule/boardFocus";
import { neighboringSchedules } from "./schedule/boardWeeks";
import { useNeighborShifts } from "./schedule/useNeighborShifts";
import { useBesideRows } from "./schedule/useBesideRows";
import { useStableHandler } from "./schedule/useStableHandler";
import { TimeLegend, WeekGrid } from "./schedule/WeekGrid";
import {
  evaluateStaffCircadian,
  type StaffCircadianProfile,
} from "./lib/circadian";
import { BoardLensTelemetry } from "./schedule/SemanticZoomBar";
import { WeekStrip } from "./schedule/WeekStrip";
import { SearchIcon } from "./components/icons";
import { useBoardNavigation } from "./schedule/useBoardNavigation";
import { useBoardInteractions } from "./schedule/useBoardInteractions";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { listPositions } from "./lib/positionsCoverage";
import { useBoardRows } from "./schedule/useBoardRows";
import { useAvailabilityOverlay } from "./schedule/useAvailabilityOverlay";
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
import {
  type AssignmentIndex,
  assignmentsInRange,
  batchEditApplies,
  employeeLabel,
  isOpen,
  positionWithSlot,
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
  if (!summarize && rowKey !== null) setRowKey(null);
  const summary = summarize && rowKey !== null ? summarize(rowKey) : null;
  if (!summary && !children) return null;
  return (
    <div className="board-floating-dock-anchor">
      {summary ? (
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
 * Unified schedule staffing board: 1W / 2W / 4W / 6W horizons aligned to
 * workweek & pay period anchor, optional Focus+Context table lens, Floating
 * Lens Dock, Staff / Position / Handoff / Fairness views, Y-axis hours/OT
 * meters, pinned daily coverage footer, and direct Drag-to-Reassign / Swap.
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
  onOpenHours,
  onOpenTypeIt,
  historyOpen = false,
  historyCount = 0,
  onToggleHistory,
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
  /** What a tool outside the board draws on it. */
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
  onOpenHours?: (() => void) | undefined;
  onOpenTypeIt?: (() => void) | undefined;
  historyOpen?: boolean | undefined;
  historyCount?: number | undefined;
  onToggleHistory?: (() => void) | undefined;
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
  /** The person whose name was clicked. Everyone else is dimmed. */
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [openCollapsed, setOpenCollapsed] = useState(false);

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
    showOverlay,
    boardLens,
    fatigueLens,
    focusContext,
    showLegend,
    density,
    weeks,
    setWeeks,
    fillByTime,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = preferences;
  const effectiveLens: BoardLens =
    view === "employees"
      ? boardLens
      : boardLens === "coverage"
        ? "coverage"
        : "shifts";
  const modalToolActive =
    focus?.source === "gap" ||
    focus?.source === "stamps" ||
    focus?.source === "type-it";

  const wrapRef = useRef<HTMLDivElement>(null);
  const filterInputRef = useRef<HTMLInputElement>(null);
  const dockRow =
    useRef<React.Dispatch<React.SetStateAction<string | null>>>(null);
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
    () => neighboringSchedules(schedules, schedule),
    [schedules, schedule],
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
    previewAnchor:
      previewAnchor ??
      (focus?.source === "type-it" || focus?.source === "gap"
        ? focus.date
        : undefined),
    stripWeeks: weeks,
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
  const overlayDates = useMemo(
    () => days.filter((d) => d.inRange || d.side !== null).map((d) => d.date),
    [days],
  );
  const overlay = useAvailabilityOverlay(view === "employees", overlayDates);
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
          .querySelector<HTMLElement>('button.sb-card[aria-pressed="true"]')
          ?.scrollIntoView({ block: "nearest", inline: "nearest", behavior });
      return;
    }
    const ghost = wrap.querySelector<HTMLElement>(".sb-card.is-preview");
    if (!ghost) return;
    ghost.scrollIntoView({
      block: "nearest",
      inline: "nearest",
      behavior,
    });
  }, [preview, horizon, selectedId, focusRequest, view]);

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

  const circadianProfiles = useMemo<ReadonlyMap<
    string,
    StaffCircadianProfile
  > | null>(() => {
    if (!fatigueLens) return null;
    const map = new Map<string, StaffCircadianProfile>();
    for (const id of employeesById.keys()) {
      const own = roster.byPerson.get(id) ?? [];
      const near = roster.beside.get(id) ?? [];
      map.set(
        id,
        evaluateStaffCircadian([...own, ...near], policy.minimumRestMinutes),
      );
    }
    return map;
  }, [fatigueLens, employeesById, roster, policy.minimumRestMinutes]);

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
      if (row.locked) continue;
      const list = map.get(row.schedule_date);
      if (list) list.push(row);
      else map.set(row.schedule_date, [row]);
    }
    return map;
  }, [roster.openRows]);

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

  const metricsAfterMoves = useCallback(
    (
      moved: readonly {
        readonly assignment: Assignment;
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

  const moves = useMemo(() => {
    const list: { assignment: Assignment; to: string; caution: boolean }[] = [];
    if (preview)
      list.push({
        assignment: preview.assignment,
        to: preview.targetEmployeeId,
        caution: preview.targetStatus === "requires_confirmation",
      });
    if (view !== "employees") return list;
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
  }, [preview, view, focus?.moves, roster]);

  const asksWho = focus?.source === "gap";
  const listsEveryone = asksWho || focus?.source === "stamps";
  const shownFilter = listsEveryone ? "all" : quickFilter;
  const hidesEmpty = hideEmpty && !listsEveryone;

  const typedRows = useMemo(() => {
    if (view !== "employees" || focus?.source !== "type-it") return null;
    const keys = new Set(focus.litEmployees);
    for (const { employeeId } of focus.timeOff ?? []) keys.add(employeeId);
    for (const { assignment, to } of moves) {
      keys.add(to);
      keys.add(
        (!isOpen(assignment) && assignment.assigned_employee_id) || "open",
      );
    }
    if (focus.marks) keys.add("open");
    return keys;
  }, [view, focus, moves]);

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
    keepOrder: true,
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
    if (focus?.source === "stamps") return focus.litEmployees ?? null;
    const known = (ids: ReadonlySet<string> | undefined) =>
      ids && rows.some((row) => ids.has(row.key)) ? ids : null;
    return (
      (pickedId && known(new Set([pickedId]))) || known(focus?.litEmployees)
    );
  }, [view, rows, pickedId, focus]);

  const selecting = gridView && effectiveMultiSelected.length > 0;
  const picking =
    view === "employees" && rows.some((row) => row.key === pickedId);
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

  const markedDate = previewDate ?? focus?.date;

  const order = useMemo(
    () => focus?.sections?.map((s) => s.employeeIds.join()).join("|") ?? "",
    [focus?.sections],
  );
  const effectiveBands = fillByTime || asksWho || effectiveLens === "coverage";
  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    dailyCoverage,
    disabled,
    !!onSelect,
    shownPage,
    `${view}|${days[0]?.date ?? ""}|${days.length}|${effectiveBands}|${listsEveryone}|${focusContext}|${openCollapsed}|${order}`,
    movePage,
    focus?.marks,
    moves,
  );
  useAnnouncement(
    range ? null : "This schedule’s date range could not be read.",
    "assertive",
  );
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

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const handoffShifts = useMemo(() => {
    const near = nearby.assignments.filter(
      (a) => a.schedule_date >= first && a.schedule_date <= last,
    );
    return near.length
      ? [
          ...near.filter((a) => a.schedule_date < startDate),
          ...handoffAssignments,
          ...near.filter((a) => a.schedule_date >= startDate),
        ]
      : handoffAssignments;
  }, [nearby.assignments, first, last, startDate, handoffAssignments]);

  // Focused week index inside `days` when Focus+Context lens is active.
  const focusedWeekIdx = useMemo(() => {
    if (!focusContext || weeks <= 1) return -1;
    const idx = days.findIndex((d) => d.date === anchor);
    return idx >= 0 ? Math.floor(idx / 7) : 0;
  }, [focusContext, weeks, days, anchor]);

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
    const to = e.relatedTarget;
    if (
      to instanceof Element &&
      e.currentTarget.contains(to) &&
      !to.closest(".sb-card")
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
    const key = e.target.dataset.boardKey;
    const id = key?.startsWith("name-") ? key.slice("name-".length) : null;
    if (id && typedRows?.has(id)) setFoundId(id);
  }
  function blockCardDrag(e: React.DragEvent<HTMLElement>) {
    if (!disabledRef.current) return;
    e.preventDefault();
    e.stopPropagation();
  }

  const nothingFound =
    rows.length === 0 ||
    (filterText.trim() !== "" && rows.every((row) => row.open));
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

  const caption = `${label}, ${dayTitle(first)} to ${dayTitle(last)}, rows by ${view === "employees" ? "staff" : "position"}`;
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

  const lensControls = gridView && !modalToolActive && (
    <BoardLensTelemetry
      scheduleStart={startDate}
      scheduleEnd={endDate}
      roster={roster}
      policy={policy}
      preferences={preferences}
      effectiveLens={effectiveLens}
      weeks={weeks}
      todayInRange={todayInRange}
      benchOpen={benchOpen}
      historyOpen={historyOpen}
      historyCount={historyCount}
      onToday={() => {
        if (todayInRange) setAnchor(today);
      }}
      onOpenHours={() => onOpenHours?.()}
      onToggleBench={onToggleBench}
      onToggleHistory={onToggleHistory}
      onOpenTypeIt={onOpenTypeIt}
    />
  );

  return (
    <div
      ref={boardRef}
      className={`board is-week-board${gridView ? " has-grid" : ""}${inspectorOpen ? " has-inspector" : ""}${density === "compact" ? " is-compact-rows" : ""}${compactTools ? " compact-tools" : ""}${effectiveBands ? " has-three-bands" : ""}`}
      onFocus={holdFoundRow}
    >
      {strip && !(view === "handoff" && dayOpen) ? (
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
            if (focusContext && weeks > 1) {
              // In Focus+Context mode, clicking a week expands that week in place.
              setAnchor(firstDay);
            } else {
              if (weeks > 2) setWeeks(1);
              showWeek(firstDay);
            }
          }}
        >
          {lensControls}
        </WeekStrip>
      ) : (
        lensControls && <div className="week-bar sb-weeks">{lensControls}</div>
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
            {...(days.length > 0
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
            weeks={weeks}
            firstDate={days[0]?.date}
            lastDate={days.at(-1)?.date}
            filterText={filterText}
            onFilterChange={setFilter}
            filterInputRef={filterInputRef}
            matchingStaff={matchingStaff}
            onSelectStaff={selectFairnessStaff}
            onSelectShift={onSelect ? selectHandoffShift : undefined}
          />
        </Suspense>
      ) : (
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
            weeks={weeks}
            totalColumns={effectiveLens === "hours"}
            boardLens={effectiveLens}
            openCollapsed={openCollapsed}
            onToggleOpenCollapsed={() => setOpenCollapsed((v) => !v)}
            focusedWeekIdx={focusedWeekIdx}
            onFocusWeek={(date) => setAnchor(date)}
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
            circadian={circadianProfiles}
            ghosts={ghostMap}
            showAvailable={showOverlay || effectiveLens === "preferences"}
            focus={focus}
            moves={moves}
            markedDate={markedDate}
            bands={effectiveBands}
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
            onDropBenchEmployee={
              !readOnly && onQuickAssign ? onQuickAssign : undefined
            }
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
      )}

      {contextMenu && (
        <BoardContextMenu
          menu={contextMenu}
          rows={roster.rows}
          schedule={schedule}
          roster={roster}
          policy={policy}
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
