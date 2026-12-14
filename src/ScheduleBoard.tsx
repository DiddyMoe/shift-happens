import type { AssignmentIssue } from "./lib/validation";
import { shortWeekdays, shortMonths } from "./lib/calendar";
import { useBoardKeys } from "./schedule/useBoardKeys";
import {
  useBoardPreferences,
  type BoardView,
} from "./schedule/useBoardPreferences";
import { useBoardNavigation } from "./schedule/useBoardNavigation";
import { useBoardInteractions } from "./schedule/useBoardInteractions";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { listPositions } from "./lib/positionsCoverage";
import { useBoardRows } from "./schedule/useBoardRows";
import { useAvailabilityOverlay } from "./schedule/useAvailabilityOverlay";
import { Magnet } from "./schedule/Magnet";
import { LoadError } from "./RecordControls";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useMemo,
  useState,
} from "react";
import { MenuChevron, Popover } from "./Popover";
import {
  type AssignmentIndex,
  assignmentsInRange,
  initials,
  employeeLabel,
  isOpen,
  positionLabel,
  shiftClock,
} from "./lib/board";
import { formatHours } from "./lib/duration";
import type { Employee } from "./lib/employees";
import { magnetStyle } from "./lib/magnetColor";
import type { Assignment, Schedule } from "./lib/schedules";
import {
  computeFairnessSummary,
  computeStaffWindowMetrics,
  type SchedulingPolicy,
  type StaffWindowMetrics,
} from "./lib/schedulingPolicy";
const DayHandoffView = lazy(() =>
  import("./schedule/DayHandoffView").then((m) => ({
    default: m.DayHandoffView,
  })),
);
const FairnessView = lazy(() =>
  import("./schedule/FairnessView").then((m) => ({ default: m.FairnessView })),
);

export type { BoardView, BoardHorizon } from "./schedule/useBoardPreferences";
export interface ReassignmentPreview {
  readonly assignment: Assignment;
  readonly targetEmployeeId: string;
  readonly targetDisplayName: string;
  readonly targetWeeklyMinutesBefore: number;
  readonly targetWeeklyMinutesAfter: number;
  readonly targetStatus: "eligible" | "requires_confirmation";
  readonly sourceEmployeeId: string | null;
}
// A former employee may have historical shifts only on another page.
const noHours: StaffWindowMetrics = {
  visiblePaidMinutes: 0,
  visibleShiftCount: 0,
  targetMinutes: null,
  overtimeMinutes: 0,
  underMinimum: false,
};

function StaffHoursRing({
  name,
  pct,
  tone,
}: {
  name: string;
  pct: number;
  tone: string;
}) {
  return (
    <svg
      className="staff-ring"
      width="30"
      height="30"
      viewBox="0 0 30 30"
      aria-hidden="true"
    >
      <circle cx="15" cy="15" r="13" stroke="var(--rule)" />
      <circle
        cx="15"
        cy="15"
        r="13"
        pathLength="100"
        stroke={`var(--${tone})`}
        strokeDasharray={`${pct} 100`}
        transform="rotate(-90 15 15)"
      />
      <text x="15" y="19" textAnchor="middle">
        {initials(name)}
      </text>
    </svg>
  );
}

/**
 * The schedule staffing board: 1W / 2W / 4W horizons aligned to workweek &
 * two-week pay period anchor, Staff / Position / Fairness views, Y-axis
 * hours/OT meters, pinned daily coverage summary footer, optional availability
 * & PTO ghost overlay, and direct Drag-to-Reassign / Drop-to-Swap.
 */
export function ScheduleBoard({
  schedules = [],
  schedule,
  candidateRefresh,
  roster,
  policy,
  selectedId = "",
  focusShift,
  reassignmentPreview,
  onJumpToNextIssue,
  issueDetails,
  coverageNotice,
  onSelect,
  onQuickAssign,
  onQuickOpen,
  onQuickLockToggle,
  onSwapShifts,
  readOnly = true,
  disabled = false,
  label,
}: {
  schedules?: readonly Schedule[];
  schedule: Schedule;
  candidateRefresh: number | null;
  roster: AssignmentIndex;
  policy: SchedulingPolicy;
  selectedId?: string;
  reassignmentPreview?: ReassignmentPreview | null;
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
  onSwapShifts?: ((first: Assignment, second: Assignment) => void) | undefined;
  readOnly?: boolean | undefined;
  disabled?: boolean;
  label: string;
}) {
  const { start_date: startDate, end_date: endDate } = schedule;
  const { rows: assignments, employeesById } = roster;
  const boardRef = useRef<HTMLDivElement>(null);
  const [compactTools, setCompactTools] = useState(false);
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
    setShowOverlay,
    showLegend,
    setShowLegend,
    density,
    setDensity,
    cardStyle,
    setCardStyle,
  } = useBoardPreferences();
  const wrapRef = useRef<HTMLDivElement>(null);
  const {
    draggingShift,
    dragCandidates,
    keyboardSwapSource,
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
  const {
    today,
    todayInRange,
    range,
    shownPage,
    jumpToPage,
    movePage,
    pageOptions,
    anchor,
    setAnchor,
    clockMode,
    setClockMode,
    days,
    firstVisible,
    lastVisible,
    handoffAssignments,
  } = useBoardNavigation({
    assignments,
    startDate,
    endDate,
    view,
    horizon,
    effectiveWorkweekStart: policy.workweekStart,
    twoWeekAnchorDate: policy.twoWeekAnchorDate,
    selectedId,
    focusShift,
    previewAnchor,
  });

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
  }, [preview, horizon, selectedId, view]);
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

  // Daily coverage summary per visible date
  const dailyCoverage = useMemo(() => {
    const map = new Map<
      string,
      {
        total: number;
        filled: number;
        open: number;
        holiday: string | null;
        firstOpen: Assignment | null;
        errors: number;
        warnings: number;
        firstError: Assignment | null;
        firstWarning: Assignment | null;
        slotTones: ("ok" | "warn" | "error")[];
      }
    >();
    if (!gridView) return map;
    for (const d of visibleDateStrings) {
      map.set(d, {
        total: 0,
        filled: 0,
        open: 0,
        holiday: null,
        firstOpen: null,
        errors: 0,
        warnings: 0,
        firstError: null,
        firstWarning: null,
        slotTones: [],
      });
    }
    for (const a of assignmentsInRange(
      assignments,
      firstVisible,
      lastVisible,
    )) {
      const bucket = map.get(a.schedule_date);
      if (!bucket) continue;
      bucket.holiday ??= a.holiday_name_snapshot;
      bucket.total += 1;
      const severity = issueDetails?.get(a.id)?.severity;
      if (severity === "error") {
        bucket.errors++;
        bucket.firstError ??= a;
      }
      if (severity === "warning") {
        bucket.warnings++;
        bucket.firstWarning ??= a;
      }
      bucket.slotTones.push(
        severity === "error" ? "error" : isOpen(a) || severity ? "warn" : "ok",
      );
      if (isOpen(a)) {
        bucket.open += 1;
        if (!bucket.firstOpen) bucket.firstOpen = a;
      } else {
        bucket.filled += 1;
      }
    }
    return map;
  }, [
    gridView,
    assignments,
    firstVisible,
    lastVisible,
    visibleDateStrings,
    issueDetails,
  ]);

  const {
    rows,
    matchingStaff,
    filterText,
    exactStaffId,
    setFilter,
    quickFilter,
    setQuickFilter,
    hideEmpty,
    setHideEmpty,
  } = useBoardRows({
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

  const legendTemplates = useMemo(() => {
    if (!showLegend || !gridView) return [];
    const seen = new Map<
      string,
      { name: string; clock: string; color: string | null }
    >();
    for (const a of assignments) {
      if (isOpen(a)) continue;
      const key = `${a.shift_name_snapshot}|${a.shift_color_snapshot ?? ""}`;
      if (!seen.has(key)) {
        seen.set(key, {
          name: a.shift_name_snapshot,
          clock: shiftClock(a),
          color: a.shift_color_snapshot,
        });
      }
    }
    return [...seen.values()];
  }, [assignments, showLegend, gridView]);

  const blockerCount = useMemo(() => {
    let errors = 0;
    for (const value of issueDetails?.values() ?? [])
      if (value.severity === "error") errors++;
    return errors;
  }, [issueDetails]);
  const warningCount = (issueDetails?.size ?? 0) - blockerCount;
  const keyboard = useBoardKeys(
    wrapRef,
    rows,
    dailyCoverage,
    disabled,
    !!onSelect,
    shownPage,
    movePage,
  );
  if (!range)
    return (
      <p className="notice notice-error" role="alert">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
  const caption = `${label}, ${first} to ${last}, rows by ${view === "employees" ? "staff" : "position"}`;
  let openInWindow = 0;
  let issuesInWindow = 0;
  for (const day of dailyCoverage.values()) {
    openInWindow += day.open;
    issuesInWindow += day.errors + day.warnings;
  }
  const hasBoardFilters =
    filterText.trim() !== "" || quickFilter !== "all" || hideEmpty;

  const canDrag =
    !readOnly && !disabled && Boolean(onQuickAssign || onSwapShifts);

  const views = [
    ["employees", "By staff"],
    ["positions", "By position"],
    ["handoff", "Day handoff"],
    ["fairness", "Fairness"],
  ] as const;
  function changeView(value: BoardView) {
    cancelSwap();
    if (
      (view === "positions") !== (value === "positions") ||
      (exactStaffId && value !== "employees")
    )
      setFilter("");
    setView(value);
  }
  const keyGuide = (
    <>
      <strong>Board shortcuts</strong>
      <p>
        <kbd>Tab</kbd> or <kbd>Shift+Tab</kbd> enters or leaves the board.
      </p>
      <p>
        <kbd>←</kbd> <kbd>→</kbd> move through shifts and daily coverage in
        reading order. <kbd>↑</kbd> <kbd>↓</kbd> stay on the same day.
      </p>
      <p>
        <kbd>Home</kbd> / <kbd>End</kbd> jump to the first or last control.{" "}
        <kbd>PgUp</kbd> / <kbd>PgDn</kbd> change periods.
      </p>
      <p>
        <kbd>Enter</kbd> opens a shift.
        {!readOnly &&
          " R reassigns, S starts or completes a swap, L toggles the lock and O marks a shift open. Escape cancels a swap."}
      </p>
      <p>
        <kbd>F1</kbd> opens Help.
      </p>
    </>
  );
  const overlayControl = view === "employees" && (
    <button
      type="button"
      className="pill"
      aria-pressed={showOverlay}
      onClick={() => setShowOverlay(!showOverlay)}
      title="Show approved/requested PTO and availability overlays on empty cells"
    >
      {overlay.loading
        ? "Loading availability…"
        : overlay.error
          ? "Availability unavailable"
          : showOverlay
            ? "✓ Availability"
            : "Availability"}
    </button>
  );
  return (
    <div
      ref={boardRef}
      className={`board${density === "compact" ? " is-compact-rows" : ""}${compactTools ? " compact-tools" : ""}`}
    >
      <div className="board-toolbar">
        <div className="week-pager">
          {view !== "fairness" && (
            <>
              <button
                type="button"
                className="btn btn-sm"
                disabled={shownPage === 0}
                onClick={() => movePage(-1)}
                aria-label="Previous period"
              >
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="M10 3 5 8l5 5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              {range.pages > 1 ? (
                <select
                  className="week-select"
                  aria-label="Choose date window"
                  value={shownPage}
                  onChange={(e) => jumpToPage(Number(e.target.value))}
                >
                  {pageOptions.map((opt) => (
                    <option key={opt.index} value={opt.index}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              ) : (
                <p className="week-label" aria-live="polite">
                  {first} to {last}
                </p>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={shownPage >= range.pages - 1}
                onClick={() => movePage(1)}
                aria-label="Next period"
              >
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path
                    d="m6 3 5 5-5 5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
              {todayInRange && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => setAnchor(today)}
                >
                  Today
                </button>
              )}
              {gridView && (
                <div
                  className="segmented"
                  role="group"
                  aria-label="Board time horizon"
                >
                  {(
                    [
                      ["1w", "1W"],
                      ["2w", "2W"],
                      ["4w", "4W"],
                    ] as const
                  ).map(([h, text]) => (
                    <button
                      key={h}
                      type="button"
                      aria-pressed={horizon === h}
                      onClick={() => setHorizon(h)}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              )}{" "}
            </>
          )}
          {compactTools && (
            <select
              aria-label="Board view"
              className="board-view-select"
              value={view}
              onChange={(e) => changeView(e.target.value as BoardView)}
            >
              {views.map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="board-controls">
          {view !== "handoff" && (
            <input
              type="search"
              className="board-filter-input"
              aria-label={
                view === "positions" ? "Filter positions" : "Filter staff"
              }
              placeholder={
                view === "positions" ? "Filter positions…" : "Filter staff…"
              }
              value={filterText}
              onChange={(e) => setFilter(e.target.value)}
            />
          )}
          {gridView && (openInWindow > 0 || quickFilter === "open") && (
            <button
              type="button"
              className="pill"
              aria-pressed={quickFilter === "open"}
              onClick={() =>
                setQuickFilter((prev) => (prev === "open" ? "all" : "open"))
              }
              title="Show only open shifts in this window"
            >
              Open ({openInWindow})
            </button>
          )}
          {gridView && (issuesInWindow > 0 || quickFilter === "issues") && (
            <button
              type="button"
              className="pill"
              aria-pressed={quickFilter === "issues"}
              onClick={() =>
                setQuickFilter((prev) => (prev === "issues" ? "all" : "issues"))
              }
              title="Filter to distinct shifts with findings in these dates. Review issues includes employee and schedule findings too."
              aria-label={`Flagged shifts in view (${issuesInWindow})`}
            >
              Flagged in view ({issuesInWindow})
            </button>
          )}
          {view !== "fairness" && onJumpToNextIssue && (
            <>
              {blockerCount > 0 && (
                <button
                  type="button"
                  className="pill issue-jump is-danger"
                  title={`Next blocked shift · ${blockerCount} across the schedule`}
                  aria-label={`Next blocked shift · ${blockerCount} across the schedule`}
                  disabled={disabled}
                  onClick={() => {
                    cancelSwap();
                    onJumpToNextIssue("error");
                  }}
                >
                  Next blocked shift ›
                </button>
              )}
              {warningCount > 0 && (
                <button
                  type="button"
                  className="pill issue-jump is-warn"
                  title={`Next shift with a warning · ${warningCount} across the schedule`}
                  aria-label={`${blockerCount ? "Next shift with a warning" : "Next flagged shift"} · ${warningCount} across the schedule`}
                  disabled={disabled}
                  onClick={() => {
                    cancelSwap();
                    onJumpToNextIssue("warning");
                  }}
                >
                  {blockerCount
                    ? "Next shift with a warning"
                    : "Next flagged shift"}{" "}
                  ›
                </button>
              )}
            </>
          )}
          {!compactTools && overlayControl}
          {gridView && !compactTools && (
            <Popover
              label="Keys"
              ariaLabel="Board keyboard shortcuts"
              className="btn btn-sm btn-quiet"
              panelLabel="Board keyboard shortcuts"
              panelClassName="board-key-guide"
            >
              {keyGuide}
            </Popover>
          )}
          {gridView && (
            <Popover
              label={
                <>
                  View{hideEmpty ? " •" : ""}
                  <MenuChevron />
                </>
              }
              ariaLabel="Board view options"
              className="btn btn-sm btn-quiet"
              panelLabel="Board view options"
              panelClassName="board-view-menu"
            >
              <label className="board-view-check">
                <input
                  type="checkbox"
                  checked={hideEmpty}
                  onChange={(e) => setHideEmpty(e.target.checked)}
                />
                <span>Hide unscheduled rows</span>
              </label>
              <label className="board-view-check">
                <input
                  type="checkbox"
                  checked={density === "compact"}
                  onChange={(e) =>
                    setDensity(e.target.checked ? "compact" : "comfortable")
                  }
                />
                <span>Compact rows</span>
              </label>
              <label className="board-view-check">
                <input
                  type="checkbox"
                  checked={showLegend}
                  onChange={(e) => setShowLegend(e.target.checked)}
                />
                <span>Show board legend &amp; shortcuts</span>
              </label>
              {compactTools && (
                <>
                  {overlayControl}
                  <details className="board-key-guide">
                    <summary>Keyboard shortcuts</summary>
                    {keyGuide}
                  </details>
                </>
              )}
              <hr className="menu-sep" />
              <div className="board-view-style-row">
                <span className="board-view-style-label">Shift cards</span>
                <div
                  className="segmented"
                  role="group"
                  aria-label="Shift card style"
                >
                  <button
                    type="button"
                    aria-pressed={cardStyle === "tinted"}
                    onClick={() => setCardStyle("tinted")}
                  >
                    Tinted
                  </button>
                  <button
                    type="button"
                    aria-pressed={cardStyle === "solid"}
                    onClick={() => setCardStyle("solid")}
                  >
                    Solid
                  </button>
                </div>
              </div>
            </Popover>
          )}
          {hasBoardFilters && gridView && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => {
                setFilter("");
                setQuickFilter("all");
                setHideEmpty(false);
              }}
            >
              Reset
            </button>
          )}
          {!compactTools && (
            <div className="segmented" role="group" aria-label="Board view">
              {views.map(([value, text]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={view === value}
                  onClick={() => changeView(value)}
                >
                  {text}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {gridView && coverageNotice && (
        <p className="board-coverage-notice" role="status">
          {coverageNotice}
        </p>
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

      {keyboardSwapSource && (
        <div className="notice notice-info board-swap-banner" role="status">
          <span>
            Swap mode: select a second unlocked shift to swap with{" "}
            <strong>
              {keyboardSwapSource.open_shift
                ? "Open shift"
                : employeeLabel(keyboardSwapSource)}
            </strong>{" "}
            ({positionLabel(keyboardSwapSource)},{" "}
            {keyboardSwapSource.schedule_date}).
          </span>
          <button
            type="button"
            className="btn btn-sm"
            ref={cancelButton}
            onClick={cancelSwap}
          >
            Cancel swap
          </button>
        </div>
      )}

      {view === "handoff" ? (
        <Suspense fallback={<p role="status">Loading schedule view…</p>}>
          {" "}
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
            disabled={disabled}
            onDate={setAnchor}
            onSelect={(a) => {
              if (!clockMode) setAnchor(a.schedule_date);
              onSelect?.(a);
            }}
            onNext={
              onJumpToNextIssue &&
              (blockerCount + warningCount > 0 || roster.openRows.length > 0)
                ? () => onJumpToNextIssue("any")
                : undefined
            }
          />
        </Suspense>
      ) : view === "fairness" && fairnessSummary ? (
        <Suspense fallback={<p role="status">Loading schedule view…</p>}>
          {" "}
          <FairnessView
            summary={fairnessSummary}
            startDate={startDate}
            endDate={endDate}
            totalDays={range.totalDays}
            filterText={filterText}
            matchingStaff={matchingStaff}
            onSelectStaff={({ employeeId, displayName }) => {
              setQuickFilter("all");
              setHideEmpty(false);
              setFilter({ employeeId, displayName });
              setView("employees");
            }}
          />
        </Suspense>
      ) : (
        <>
          <div
            className="board-wrap"
            ref={wrapRef}
            {...keyboard}
            tabIndex={-1}
            aria-label={label}
            role="region"
          >
            <table
              aria-label={caption}
              className={`board-table is-horizon-${horizon}${horizon !== "1w" ? " is-compact" : ""}`}
            >
              <caption className="visually-hidden">{caption}</caption>
              <colgroup>
                <col className="board-row-col" />
                {days.map((d) => (
                  <col key={d.date} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="board-corner">
                    {view === "employees" ? "Staff & hours" : "Position"}
                  </th>
                  {days.map((d, idx) => {
                    const isWeekStart =
                      horizon !== "1w" && idx > 0 && idx % 7 === 0;
                    const weekNum = Math.floor(idx / 7) + 1;
                    const coverage = dailyCoverage.get(d.date);
                    const tones = coverage?.slotTones ?? [];
                    const holiday = coverage?.holiday;
                    const showMonth =
                      idx === 0 ||
                      d.date.slice(0, 7) !== days[idx - 1]?.date.slice(0, 7);
                    const monthLabel =
                      shortMonths[Number(d.date.slice(5, 7)) - 1] ?? "";
                    return (
                      <th
                        key={d.date}
                        scope="col"
                        className={[
                          d.weekday === 0 || d.weekday === 6
                            ? "is-weekend"
                            : "",
                          d.date === previewDate ? "is-focused-col" : "",
                          d.date === today ? "is-today" : "",
                          isWeekStart ? "is-week-start" : "",
                        ]
                          .filter(Boolean)
                          .join(" ")}
                        title={`${shortWeekdays[d.weekday]} ${d.date} ${holiday ?? ""}`}
                        aria-label={`${shortWeekdays[d.weekday]} ${d.date}${d.date === today ? ", today" : ""}${holiday ? `, ${holiday}` : ""}`}
                      >
                        <span className="board-day-eyebrow">
                          {showMonth ? (
                            <span className="board-month-pill">
                              {monthLabel}
                            </span>
                          ) : null}
                          {isWeekStart ? (
                            <span className="board-week-tag">Wk {weekNum}</span>
                          ) : null}
                        </span>
                        <span className="board-day">
                          <span className="board-day-name">
                            {horizon === "4w"
                              ? shortWeekdays[d.weekday]?.[0]
                              : shortWeekdays[d.weekday]}
                          </span>
                          <span className="board-day-num">
                            {d.date.slice(8)}
                          </span>
                        </span>
                        {horizon !== "4w" && (
                          <span
                            className="day-coverage-ticks"
                            aria-hidden="true"
                          >
                            {Array.from(
                              { length: Math.min(12, tones.length) },
                              (_, i) => {
                                const group =
                                  tones.length <= 12
                                    ? [tones[i]]
                                    : tones.slice(
                                        Math.floor((i * tones.length) / 12),
                                        Math.floor(
                                          ((i + 1) * tones.length) / 12,
                                        ),
                                      );
                                return (
                                  <span
                                    key={i}
                                    className={
                                      group.includes("error")
                                        ? "is-error"
                                        : group.includes("warn")
                                          ? "is-warn"
                                          : coverageNotice
                                            ? "is-pending"
                                            : ""
                                    }
                                  />
                                );
                              },
                            )}
                          </span>
                        )}
                        {holiday && (
                          <span className="board-day-note">{holiday}</span>
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const original =
                    view === "employees" && !row.open
                      ? (staffMetrics?.get(row.key) ?? noHours)
                      : undefined;
                  const moving = row.key === sourceKey;
                  const receiving = row.key === targetKey;
                  const affected = moving || receiving;
                  const metrics =
                    affected && original
                      ? (projected?.get(row.key) ?? original)
                      : original;
                  const pct =
                    metrics?.targetMinutes && metrics.targetMinutes > 0
                      ? Math.min(
                          100,
                          Math.floor(
                            (metrics.visiblePaidMinutes /
                              metrics.targetMinutes) *
                              100,
                          ),
                        )
                      : null;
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
                  return (
                    <tr
                      key={row.key}
                      className={[
                        row.open ? "is-open-row" : "",
                        moving
                          ? "is-preview-source"
                          : receiving
                            ? "is-preview-target"
                            : "",
                        rowDragClass,
                      ]
                        .filter(Boolean)
                        .join(" ")}
                    >
                      <th scope="row">
                        <div className="staff-row-head">
                          {metrics && (
                            <StaffHoursRing
                              name={row.label}
                              pct={pct ?? 0}
                              tone={
                                affected
                                  ? "highlight"
                                  : metrics.overtimeMinutes
                                    ? "danger"
                                    : metrics.underMinimum
                                      ? "warn"
                                      : pct === 100
                                        ? "ok"
                                        : "marker"
                              }
                            />
                          )}
                          <div className="staff-label">
                            <div className="staff-row-top">
                              <span
                                className="staff-row-name"
                                title={row.label}
                              >
                                {row.label}
                              </span>
                            </div>
                            {row.copyNames && (
                              <span
                                className="board-row-meta"
                                title={[...row.copyNames].join(" / ")}
                              >
                                Staff copy · {[...row.copyNames].join(" / ")}
                              </span>
                            )}
                            {row.open ? (
                              <span className="board-row-meta">
                                {openInWindow} open in view
                              </span>
                            ) : metrics ? (
                              <>
                                <div className="staff-hours-row">
                                  <span title="Paid hours in view. Minimum targets appear only for whole workweeks or pay periods.">
                                    {affected && original && (
                                      <span
                                        className={
                                          metrics.overtimeMinutes
                                            ? "delta-ot"
                                            : "delta"
                                        }
                                      >
                                        {formatHours(
                                          original.visiblePaidMinutes,
                                        )}{" "}
                                        →{" "}
                                      </span>
                                    )}
                                    {formatHours(metrics.visiblePaidMinutes)}
                                    {!affected && metrics.targetMinutes !== null
                                      ? ` / ${formatHours(metrics.targetMinutes)}`
                                      : ""}
                                  </span>
                                  {metrics.overtimeMinutes > 0 ? (
                                    <span
                                      className="staff-ot-badge"
                                      title={`${formatHours(metrics.overtimeMinutes)} overtime across workweeks touching this view, including scheduled days outside the view`}
                                    >
                                      OT
                                    </span>
                                  ) : metrics.underMinimum ? (
                                    <span
                                      className="staff-under-badge"
                                      title="Below minimum target in a complete period"
                                    >
                                      Low
                                    </span>
                                  ) : null}
                                </div>
                              </>
                            ) : (
                              <span className="board-row-meta">
                                {row.weekItems.length}{" "}
                                {row.weekItems.length === 1
                                  ? "shift"
                                  : "shifts"}
                              </span>
                            )}
                          </div>
                        </div>
                      </th>
                      {days.map((d, idx) => {
                        const isWeekStart =
                          horizon !== "1w" && idx > 0 && idx % 7 === 0;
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
                              Boolean(onQuickAssign));
                        const cellClasses = [
                          d.date === previewDate ? "is-focused-col" : "",
                          !d.inRange
                            ? "is-outside"
                            : d.weekday === 0 || d.weekday === 6
                              ? "is-weekend"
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
                              canDropHere ? dragOverTarget : undefined
                            }
                            onDragLeave={canDropHere ? leaveTarget : undefined}
                            onDrop={
                              canDropHere
                                ? (e) => {
                                    e.preventDefault();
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
                                    horizon={horizon}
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
                                {items.map((a) => (
                                  <Magnet
                                    key={a.id}
                                    isMoving={
                                      moving && preview?.assignment.id === a.id
                                    }
                                    assignment={a}
                                    horizon={horizon}
                                    dense={density === "compact"}
                                    view={view}
                                    selected={a.id === selectedId}
                                    disabled={disabled}
                                    draggable={canDrag}
                                    isDragging={draggingShift?.id === a.id}
                                    isSwapSource={
                                      keyboardSwapSource?.id === a.id
                                    }
                                    issueSeverity={
                                      isOpen(a) &&
                                      issueDetails?.get(a.id)?.openOnly
                                        ? undefined
                                        : issueDetails?.get(a.id)?.severity
                                    }
                                    issueMessages={
                                      issueDetails?.get(a.id)?.messages
                                    }
                                    onSelect={
                                      onSelect ? handleCardClick : undefined
                                    }
                                    onDragStart={startCardDrag}
                                    onDragEnd={endCardDrag}
                                    onDropOnCard={
                                      canDrag && draggingShift && onSwapShifts
                                        ? dropOnCard
                                        : undefined
                                    }
                                    onKeyDown={handleCardKeyDown}
                                  />
                                ))}
                              </div>
                            ) : ghost ? (
                              <span
                                className={`cell-ghost-tag is-${ghost.kind}`}
                                title={ghost.title}
                              >
                                {horizon === "4w"
                                  ? {
                                      "pto-approved": "P",
                                      "pto-requested": "?",
                                      unavailable: "U",
                                      available: "✓",
                                    }[ghost.kind]
                                  : ghost.label}
                              </span>
                            ) : null}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Daily coverage</th>
                  {days.map((d, idx) => {
                    const isWeekStart =
                      horizon !== "1w" && idx > 0 && idx % 7 === 0;
                    const cov = dailyCoverage.get(d.date);
                    if (!d.inRange || !cov || cov.total === 0) {
                      return (
                        <td
                          key={d.date}
                          className={`muted${isWeekStart ? " is-week-start" : ""}`}
                        >
                          —
                        </td>
                      );
                    }
                    const jump =
                      cov.firstError ?? cov.firstOpen ?? cov.firstWarning;
                    const state = cov.errors
                      ? "error"
                      : cov.open
                        ? "gap"
                        : cov.warnings
                          ? "warning"
                          : coverageNotice
                            ? "pending"
                            : "ok";
                    const symbol = {
                      error: "!",
                      gap: "+",
                      warning: "▲",
                      pending: "…",
                      ok: "✓",
                    }[state];
                    const summary = [
                      d.date,
                      cov.filled + "/" + cov.total + " filled",
                      cov.errors + " blocking",
                      cov.open + " open",
                      cov.warnings +
                        (cov.warnings === 1 ? " warning" : " warnings"),
                      coverageNotice,
                      jump &&
                        (cov.errors
                          ? "Review first blocker"
                          : cov.open
                            ? "Review first opening"
                            : "Review first warning"),
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <td
                        key={d.date}
                        className={isWeekStart ? "is-week-start" : undefined}
                      >
                        <button
                          type="button"
                          className={`cov-foot-btn is-${state}`}
                          data-board-key={"coverage-" + d.date}
                          tabIndex={-1}
                          disabled={!jump || !onSelect || disabled}
                          title={summary}
                          aria-label={summary}
                          onClick={() => {
                            cancelSwap();
                            if (jump) onSelect?.(jump);
                          }}
                        >
                          <span aria-hidden="true">{symbol}</span>
                          <span>
                            {cov.filled}/{cov.total}
                          </span>
                        </button>
                      </td>
                    );
                  })}
                </tr>
              </tfoot>
            </table>
          </div>
          {showLegend && assignments.length > 0 && (
            <div
              className="board-legend"
              aria-label="Board legend and shortcuts"
            >
              <div className="board-legend-items">
                {legendTemplates.slice(0, 6).map((tpl) => (
                  <span
                    key={`${tpl.name}|${tpl.color ?? ""}`}
                    className="board-legend-chip"
                    title={`${tpl.name} (${tpl.clock})`}
                  >
                    <span
                      className="board-legend-swatch"
                      style={magnetStyle(tpl.color)}
                      aria-hidden="true"
                    />
                    <span>{tpl.name}</span>
                  </span>
                ))}
                {legendTemplates.length > 6 && (
                  <span className="board-legend-more">
                    +{legendTemplates.length - 6} more
                  </span>
                )}
                <span className="board-legend-sep" aria-hidden="true" />
                <span className="board-legend-chip">
                  <span
                    className="magnet-issue-badge is-error"
                    aria-hidden="true"
                  >
                    !
                  </span>
                  <span>Error</span>
                </span>
                <span className="board-legend-chip">
                  <span
                    className="magnet-issue-badge is-warning"
                    aria-hidden="true"
                  >
                    ▲
                  </span>
                  <span>Warning</span>
                </span>
                <span className="board-legend-chip">
                  <span aria-hidden="true">☾</span>
                  <span>Night</span>
                </span>
                <span className="board-legend-chip">
                  <span className="board-legend-open" aria-hidden="true" />
                  <span>Open</span>
                </span>
              </div>
              {!readOnly && (
                <div className="board-legend-keys">
                  <span>
                    <kbd>R</kbd> Reassign
                  </span>
                  <span>
                    <kbd>S</kbd> Swap
                  </span>
                  <span>
                    <kbd>L</kbd> Lock
                  </span>
                  <span>
                    <kbd>O</kbd> Open
                  </span>
                  <span className="board-legend-drag-hint">
                    · Drag to move or swap
                  </span>
                </div>
              )}
            </div>
          )}
          {assignments.length === 0 ? (
            <p className="status-line">This schedule has no shifts.</p>
          ) : (
            rows.length === 0 && (
              <p className="status-line">
                No rows match your current filter. Clear the filter or show
                unscheduled rows.
              </p>
            )
          )}
        </>
      )}
    </div>
  );
}
