import { useCommandQuery } from "./hooks/useCommandQuery";
import { LoadError } from "./RecordControls";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import {
  lastTouchedDate,
  previousDate,
  entryHours,
} from "./availability/intervalPreview";
import { MenuChevron, Popover } from "./Popover";
import { listAvailability, listPto } from "./lib/availabilityPto";
import {
  initials,
  boardShiftClock,
  shortPositionCode,
  employeeLabel,
  isOpen,
  positionLabel,
  shiftClock,
} from "./lib/board";
import { formatHours } from "./lib/duration";
import type { Employee } from "./lib/employees";
import { readCommandResult, type Weekday as SettingWeekday } from "./lib/ipc";
import {
  addLocalDays,
  formatLocalDate,
  localDateOrdinal,
  localWeekday,
  parseLocalDate,
} from "./lib/localDate";
import { magnetStyle } from "./lib/magnetColor";
import { getCandidates, type Candidate } from "./lib/scheduleEditor";
import type { Assignment, Schedule } from "./lib/schedules";
import {
  anchoredTwoWeekRange,
  computeFairnessSummary,
  computeStaffWindowMetrics,
  DEFAULT_POLICY,
  WEEKDAY_NUMBERS,
  type SchedulingPolicy,
} from "./lib/schedulingPolicy";
import {
  rememberBoardDensity,
  rememberedBoardDensity,
  applyShiftCardStyle,
  rememberedShiftCardStyle,
  type ShiftCardStyle,
} from "./lib/theme";
const DayHandoffView = lazy(() =>
  import("./schedule/DayHandoffView").then((m) => ({
    default: m.DayHandoffView,
  })),
);
const FairnessView = lazy(() =>
  import("./schedule/FairnessView").then((m) => ({ default: m.FairnessView })),
);

export type BoardView = "employees" | "positions" | "handoff" | "fairness";
export type BoardHorizon = "1w" | "2w" | "4w";
export interface ReassignmentPreview {
  readonly assignment: Assignment;
  readonly targetEmployeeId: string;
  readonly targetDisplayName: string;
  readonly targetWeeklyMinutesBefore: number;
  readonly targetWeeklyMinutesAfter: number;
  readonly targetStatus: "eligible" | "requires_confirmation";
  readonly sourceEmployeeId: string | null;
}
export interface BoardIssueDetail {
  readonly severity: "error" | "warning";
  readonly labels: readonly string[];
  readonly messages: readonly string[];
}

export function ScheduleStatusTag({ schedule }: { schedule: Schedule }) {
  if (schedule.archived_at)
    return <span className="tag tag-archived">Archived</span>;
  return schedule.status === "final" ? (
    <span className="tag tag-final">Final</span>
  ) : (
    <span className="tag tag-draft">Draft</span>
  );
}

const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;
const VIEW_KEY = "shifthappens.boardView";
const HORIZON_KEY = "shifthappens.boardHorizon";
const OVERLAY_KEY = "shifthappens.showAvailabilityOverlay";
const LEGEND_KEY = "shifthappens.showBoardLegend";

function savedView(): BoardView {
  try {
    const v = window.localStorage.getItem(VIEW_KEY);
    if (v === "positions" || v === "handoff" || v === "fairness") return v;
  } catch {
    // ignore
  }
  return "employees";
}
function saveView(view: BoardView) {
  try {
    window.localStorage.setItem(VIEW_KEY, view);
  } catch {
    // ignore
  }
}

function savedHorizon(): BoardHorizon {
  try {
    const v = window.localStorage.getItem(HORIZON_KEY);
    if (v === "1w" || v === "2w" || v === "4w") return v;
  } catch {
    // ignore
  }
  return "2w";
}
function saveHorizon(horizon: BoardHorizon) {
  try {
    window.localStorage.setItem(HORIZON_KEY, horizon);
  } catch {
    // ignore
  }
}

function savedOverlay(): boolean {
  try {
    return window.localStorage.getItem(OVERLAY_KEY) === "1";
  } catch {
    return false;
  }
}
function saveOverlay(show: boolean) {
  try {
    window.localStorage.setItem(OVERLAY_KEY, show ? "1" : "0");
  } catch {
    // ignore
  }
}

function savedLegend(): boolean {
  try {
    return window.localStorage.getItem(LEGEND_KEY) !== "0";
  } catch {
    return true;
  }
}
function saveLegend(show: boolean) {
  try {
    window.localStorage.setItem(LEGEND_KEY, show ? "1" : "0");
  } catch {
    // ignore
  }
}

/** Today's local civil date, used only to mark the matching column. */
function localToday(): string {
  const now = new Date();
  return `${String(now.getFullYear()).padStart(4, "0")}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

const sortKey = (text: string) => text.normalize("NFC").toLowerCase();

interface Row {
  key: string;
  label: string;
  open: boolean;
  order: number;
  items: Assignment[];
}

type CellGhost =
  | { kind: "pto-approved"; label: "PTO"; title: string }
  | { kind: "unavailable"; label: "Unavail"; title: string }
  | { kind: "pto-requested"; label: "PTO?"; title: string }
  | { kind: "available"; label: "Pref" | "Avail"; title: string };

function LockIcon() {
  return (
    <svg className="icon" viewBox="0 0 12 12" aria-hidden="true">
      <rect x="2" y="5.2" width="8" height="5.8" rx="1.2" fill="currentColor" />
      <path
        d="M3.9 5.2V3.9a2.1 2.1 0 0 1 4.2 0v1.3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
    </svg>
  );
}

function NoteIcon() {
  return (
    <svg className="icon" viewBox="0 0 12 12" aria-hidden="true">
      <rect
        x="1.8"
        y="1.8"
        width="8.4"
        height="8.4"
        rx="1.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M3.6 4.5h4.8M3.6 6.8h3.4"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
      />
    </svg>
  );
}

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

export function Magnet({
  assignment,
  view,
  selected,
  disabled,
  compact = false,
  dense = false,
  isPreview = false,
  isMoving = false,
  draggable = false,
  isDragging = false,
  isSwapSource = false,
  issueSeverity,
  issueMessages,
  onSelect,
  onDragStart,
  onDragEnd,
  onDropOnCard,
  onKeyDown,
}: {
  assignment: Assignment;
  view: BoardView;
  selected: boolean;
  disabled?: boolean | undefined;
  compact?: boolean;
  dense?: boolean;
  isPreview?: boolean;
  isMoving?: boolean;
  draggable?: boolean | undefined;
  isDragging?: boolean | undefined;
  isSwapSource?: boolean | undefined;
  issueSeverity?: "error" | "warning" | undefined;
  issueMessages?: readonly string[] | undefined;
  onSelect?: ((assignment: Assignment) => void) | undefined;
  onDragStart?: ((assignment: Assignment) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
  onDropOnCard?: ((target: Assignment) => void) | undefined;
  onKeyDown?:
    ((e: KeyboardEvent<HTMLButtonElement>, a: Assignment) => void) | undefined;
}) {
  const open = !isPreview && isOpen(assignment);
  const noteText = assignment.notes?.trim() ?? "";
  const hasNote = Boolean(noteText);
  const isOvernight =
    assignment.shift_night_snapshot ||
    assignment.coverage_end_offset_snapshot >
      assignment.coverage_start_offset_snapshot;
  const canDragCard = draggable && !disabled && !assignment.locked;
  const title =
    view === "employees"
      ? positionLabel(assignment)
      : open
        ? "Open"
        : employeeLabel(assignment);
  const description = [
    positionLabel(assignment),
    assignment.shift_name_snapshot,
    assignment.shift_name_snapshot.includes(shiftClock(assignment))
      ? null
      : shiftClock(assignment),
    assignment.coverage_start_offset_snapshot === 1 ? "starts next day" : null,
    isOvernight ? "overnight" : null,
    `${dayNames[weekdayOf(assignment.schedule_date)] ?? ""} ${assignment.schedule_date}`,
    open ? "open shift" : employeeLabel(assignment),
    assignment.locked ? "locked" : null,
    hasNote ? "has note" : null,
    issueSeverity === "error"
      ? "has blocking error"
      : issueSeverity === "warning"
        ? "has rule warning"
        : null,
  ]
    .filter(Boolean)
    .join(", ");

  const code = open
    ? "+"
    : view === "employees"
      ? shortPositionCode(assignment)
      : initials(title);
  const clippedNote =
    noteText.length > 110 ? `${noteText.slice(0, 107)}…` : noteText;

  const content = (
    <>
      <span className="magnet-tab" aria-hidden="true" />
      {canDragCard && (
        <span className="magnet-grip" aria-hidden="true">
          ⋮⋮
        </span>
      )}
      <span className="magnet-title">
        <span>{compact ? code : title}</span>
        <span className="magnet-badges" aria-hidden="true">
          {isPreview && !issueSeverity && (
            <span className="preview-check">✓</span>
          )}
          {issueSeverity === "error" && (
            <span
              className="magnet-issue-badge is-error"
              title="Blocking error"
            >
              !
            </span>
          )}
          {issueSeverity === "warning" && (
            <span
              className="magnet-issue-badge is-warning"
              title="Rule warning"
            >
              ▲
            </span>
          )}
          {hasNote && <NoteIcon />}
          {assignment.locked && <LockIcon />}
        </span>
      </span>
      <span className="magnet-time">
        <span>{boardShiftClock(assignment, dense)}</span>
        {isOvernight && (
          <span className="magnet-overnight" title="Overnight / night shift">
            ☾
          </span>
        )}
      </span>
    </>
  );
  const className = [
    "magnet",
    code.length > 2 && "is-long-code",
    isPreview && "is-preview",
    isMoving && "is-preview-moving",
    open ? "is-open" : "",
    issueSeverity && `has-${issueSeverity}`,
    canDragCard ? "is-draggable" : "",
    isDragging ? "is-dragging" : "",
    isSwapSource ? "is-swap-target" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const style = open ? undefined : magnetStyle(assignment.shift_color_snapshot);
  if (!onSelect)
    return (
      <span
        className={className}
        style={style}
        title={
          isPreview
            ? "Preview — click Assign in the inspector to apply"
            : description
        }
      >
        {content}
      </span>
    );
  const buttonEl = (
    <button
      type="button"
      className={className}
      style={style}
      data-assignment-id={assignment.id}
      aria-pressed={selected}
      title={description}
      aria-label={description}
      disabled={disabled}
      draggable={canDragCard}
      onDragStart={(e) => {
        if (!canDragCard) {
          e.preventDefault();
          return;
        }
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData("text/plain", assignment.id);
        onDragStart?.(assignment);
      }}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(e) => {
        if (onDropOnCard && !disabled && !assignment.locked) {
          e.preventDefault();
          e.dataTransfer.dropEffect = "move";
        }
      }}
      onDrop={(e) => {
        if (!onDropOnCard || disabled || assignment.locked) return;
        e.preventDefault();
        e.stopPropagation();
        onDropOnCard(assignment);
      }}
      onKeyDown={onKeyDown ? (e) => onKeyDown(e, assignment) : undefined}
      onClick={() => onSelect(assignment)}
    >
      {content}
    </button>
  );

  return (
    <div
      className="magnet-wrap"
      onMouseEnter={(e) => {
        const wrap = e.currentTarget;
        const card = wrap.querySelector<HTMLElement>(".magnet-hover-card");
        if (!card) return;
        const rect = wrap.getBoundingClientRect();
        card.style.left =
          Math.max(
            6,
            Math.min(window.innerWidth - card.offsetWidth - 8, rect.left),
          ) + "px";
        card.style.top =
          (rect.top > card.offsetHeight + 10
            ? rect.top - card.offsetHeight - 6
            : rect.bottom + 6) + "px";
      }}
    >
      {buttonEl}
      <div className="magnet-hover-card" aria-hidden="true">
        <div className="magnet-hover-head">
          <strong>{assignment.shift_name_snapshot}</strong>
          <span className="display">
            {formatHours(assignment.shift_paid_minutes_snapshot)}
          </span>
        </div>
        <p>
          {positionLabel(assignment)} ·{" "}
          {open ? "Open" : employeeLabel(assignment)}{" "}
          {assignment.locked && <LockIcon />} {hasNote && <NoteIcon />}
        </p>
        <p>
          {assignment.schedule_date} · {boardShiftClock(assignment)}
        </p>
        {issueMessages && issueMessages.length > 0 && (
          <div
            className={`magnet-hover-issue ${issueSeverity === "error" ? "is-error" : "is-warn"}`}
          >
            {issueMessages.slice(0, 2).map((msg, i) => (
              <p key={i}>{msg}</p>
            ))}
            {issueMessages.length > 2 && (
              <p className="magnet-hover-hint">
                +{issueMessages.length - 2} more{" "}
                {issueMessages.length - 2 === 1 ? "issue" : "issues"}
              </p>
            )}
          </div>
        )}
        {hasNote && <p className="magnet-hover-note">“{clippedNote}”</p>}
        <p className="magnet-hover-hint">
          {assignment.locked
            ? "Locked · press L to unlock"
            : open
              ? "Click to assign · drag onto staff row"
              : "Click to edit · drag to reassign or swap"}
        </p>
      </div>
    </div>
  );
}

function weekdayOf(date: string): number {
  const parsed = parseLocalDate(date);
  return parsed.ok ? localWeekday(parsed.value) : -1;
}

/**
 * The schedule staffing board: 1W / 2W / 4W horizons aligned to workweek &
 * two-week pay period anchor, Staff / Position / Fairness views, Y-axis
 * hours/OT meters, pinned daily coverage summary footer, optional availability
 * & PTO ghost overlay, and direct Drag-to-Reassign / Drop-to-Swap.
 */
export function ScheduleBoard({
  scheduleId,
  assignments,
  activeEmployees = [],
  startDate,
  endDate,
  weekStart,
  policy = DEFAULT_POLICY,
  selectedId = "",
  focusDate,
  reassignmentPreview,
  issueMap,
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
  scheduleId?: string | undefined;
  assignments: readonly Assignment[];
  activeEmployees?: readonly Employee[] | undefined;
  startDate: string;
  endDate: string;
  weekStart?: SettingWeekday | null;
  policy?: SchedulingPolicy | undefined;
  selectedId?: string;
  /** A date to show first, for example a selected assignment's date. */
  reassignmentPreview?: ReassignmentPreview | null;
  focusDate?: string | null;
  /** Highest validation severity by assignment ID for subtle board badges. */
  onJumpToNextIssue?: (kind: "error" | "warning" | "open" | "any") => void;
  issueMap?: ReadonlyMap<string, "error" | "warning"> | undefined;
  /** Detailed validation messages by assignment ID for hover previews. */
  issueDetails?: ReadonlyMap<string, BoardIssueDetail> | undefined;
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
  const [view, setView] = useState<BoardView>(savedView);
  const [density, setDensity] = useState(rememberedBoardDensity);
  const [horizon, setHorizon] = useState<BoardHorizon>(savedHorizon);
  const [showOverlay, setShowOverlay] = useState<boolean>(savedOverlay);
  const [showLegend, setShowLegend] = useState<boolean>(savedLegend);
  const [cardStyle, setCardStyle] = useState<ShiftCardStyle>(
    rememberedShiftCardStyle,
  );
  const [quickFilter, setQuickFilter] = useState<"all" | "open" | "issues">(
    "all",
  );
  const [filterText, setFilterText] = useState("");
  const [hideEmpty, setHideEmpty] = useState(false);

  // Drag-and-drop & keyboard swap state
  const [draggingShift, setDraggingShift] = useState<Assignment | null>(null);
  const [dragCandidatesState, setDragCandidatesState] = useState<{
    shiftId: string;
    map: ReadonlyMap<string, Candidate["status"]>;
  } | null>(null);
  const dragCandidates =
    draggingShift && dragCandidatesState?.shiftId === draggingShift.id
      ? dragCandidatesState.map
      : null;
  const [dragOverCell, setDragOverCell] = useState<string | null>(null);
  const [keyboardSwapSource, setKeyboardSwapSource] =
    useState<Assignment | null>(null);

  // Availability & PTO ghost overlay data
  const overlay = useCommandQuery(
    showOverlay && view === "employees"
      ? `overlay:${startDate}:${endDate}`
      : null,
    async () => {
      const filters = {
        employee_id: null,
        filter: "active" as const,
        start_date: previousDate(startDate),
        end_date: endDate,
      };
      const [availability, pto] = await Promise.all([
        listAvailability(filters, null),
        listPto(filters, null),
      ]);
      return {
        status: "success" as const,
        data: {
          availability: readCommandResult(availability),
          pto: readCommandResult(pto),
        },
      };
    },
  );
  const overlayData =
    overlay.loading || overlay.stale || overlay.error ? null : overlay.data;

  // Fetch candidates once when dragging a shift to shade valid/warn/blocked rows
  useEffect(() => {
    if (!draggingShift || !scheduleId || readOnly) return;
    let canceled = false;
    const shiftId = draggingShift.id;
    void getCandidates(scheduleId, shiftId)
      .then(readCommandResult)
      .then((res) => {
        if (canceled) return;
        const map = new Map<string, Candidate["status"]>();
        for (const c of res.candidates) map.set(c.employee_id, c.status);
        setDragCandidatesState({ shiftId, map });
      })
      .catch(() => {
        if (!canceled) setDragCandidatesState(null);
      });
    return () => {
      canceled = true;
    };
  }, [draggingShift, scheduleId, readOnly]);

  const effectiveWorkweekStart: SettingWeekday =
    weekStart ?? policy.workweekStart;
  const today = localToday();

  const gridView = view === "employees" || view === "positions";
  const horizonDays =
    view === "handoff" || horizon === "1w" ? 7 : horizon === "2w" ? 14 : 28;

  const range = useMemo(() => {
    const start = parseLocalDate(startDate);
    const end = parseLocalDate(endDate);
    if (!start.ok || !end.ok) return null;

    let originDate = start.value;
    if (horizonDays === 7) {
      const first = WEEKDAY_NUMBERS[effectiveWorkweekStart];
      const back = (localWeekday(start.value) - first + 7) % 7;
      const shifted = addLocalDays(start.value, -back);
      if (shifted.ok) originDate = shifted.value;
    } else {
      const tw = anchoredTwoWeekRange(
        startDate,
        policy.twoWeekAnchorDate,
        effectiveWorkweekStart,
      );
      if (tw) {
        const parsedTw = parseLocalDate(tw.start);
        if (parsedTw.ok) originDate = parsedTw.value;
      }
    }

    const origin = localDateOrdinal(originDate);
    const span = localDateOrdinal(end.value) - origin;
    if (span < 0) return null;
    const totalDays =
      localDateOrdinal(end.value) - localDateOrdinal(start.value) + 1;
    const pages = Math.max(1, Math.floor(span / horizonDays) + 1);
    return {
      origin,
      originDate,
      pages,
      totalDays,
      start: startDate,
      end: endDate,
    };
  }, [
    startDate,
    endDate,
    horizonDays,
    effectiveWorkweekStart,
    policy.twoWeekAnchorDate,
  ]);

  const pageOf = (date: string | null | undefined) => {
    if (!range || !date) return null;
    const parsed = parseLocalDate(date);
    if (!parsed.ok) return null;
    const offset = localDateOrdinal(parsed.value) - range.origin;
    const p = Math.floor(offset / horizonDays);
    return p >= 0 && p < range.pages ? p : null;
  };

  const [anchor, setAnchor] = useState(() =>
    focusDate && focusDate >= startDate && focusDate <= endDate
      ? focusDate
      : today >= startDate && today <= endDate
        ? today
        : startDate,
  );
  const focusKey = selectedId + ":" + focusDate;
  const [followed, setFollowed] = useState(focusKey);
  if (focusKey !== followed) {
    setFollowed(focusKey);
    if (focusDate && focusDate >= startDate && focusDate <= endDate)
      setAnchor(focusDate);
  }

  const previewAnchor =
    view === "employees"
      ? reassignmentPreview?.assignment.schedule_date
      : undefined;
  const [followedPreview, setFollowedPreview] = useState(previewAnchor);
  if (previewAnchor !== followedPreview) {
    setFollowedPreview(previewAnchor);
    if (previewAnchor) setAnchor(previewAnchor);
  }
  const shownPage = range
    ? Math.min(Math.max(pageOf(anchor) ?? 0, 0), range.pages - 1)
    : 0;

  const jumpToPage = (pageIndex: number) => {
    if (!range) return;
    const clamped = Math.min(Math.max(pageIndex, 0), range.pages - 1);
    const value = addLocalDays(range.originDate, clamped * horizonDays);
    if (value.ok) {
      const iso = formatLocalDate(value.value);
      setAnchor(iso < range.start ? range.start : iso);
    }
  };
  const movePage = (step: number) => jumpToPage(shownPage + step);

  const pageOptions = useMemo(() => {
    if (!range) return [];
    const unit =
      horizonDays === 7 ? "Week" : horizonDays === 14 ? "Period" : "4-Week";
    const list: { index: number; label: string }[] = [];
    for (let p = 0; p < range.pages; p += 1) {
      const firstDay = addLocalDays(range.originDate, p * horizonDays);
      const lastDay = addLocalDays(
        range.originDate,
        p * horizonDays + horizonDays - 1,
      );
      const a = firstDay.ok ? formatLocalDate(firstDay.value) : range.start;
      const b = lastDay.ok ? formatLocalDate(lastDay.value) : range.end;
      list.push({ index: p, label: `${unit} ${p + 1} · ${a} to ${b}` });
    }
    return list;
  }, [range, horizonDays]);

  const todayInRange = today >= startDate && today <= endDate;

  const days = useMemo(() => {
    if (!range) return [];
    const result: { date: string; weekday: number; inRange: boolean }[] = [];
    for (let d = 0; d < horizonDays; d += 1) {
      const value = addLocalDays(range.originDate, shownPage * horizonDays + d);
      if (!value.ok) continue;
      const date = formatLocalDate(value.value);
      result.push({
        date,
        weekday: localWeekday(value.value),
        inRange: date >= range.start && date <= range.end,
      });
    }
    return result;
  }, [range, shownPage, horizonDays]);

  const employeesById = useMemo(() => {
    const map = new Map<string, Employee>();
    for (const e of activeEmployees) map.set(e.id, e);
    return map;
  }, [activeEmployees]);

  const visibleDateStrings = useMemo(() => days.map((d) => d.date), [days]);

  const wrapRef = useRef<HTMLDivElement>(null);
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
            assignments,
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

  // Reuse the board's full workweek and minimum calculations for the two affected people.
  const projected = useMemo(() => {
    if (!preview) return null;
    const changes = assignments
      .filter(
        (a) =>
          a.id === preview.assignment.id ||
          (a.assigned_employee_id &&
            (a.assigned_employee_id === sourceKey ||
              a.assigned_employee_id === targetKey)),
      )
      .map((a) =>
        a.id === preview.assignment.id
          ? {
              ...a,
              open_shift: false,
              assigned_employee_id: preview.targetEmployeeId,
            }
          : a,
      );
    const affected = new Map<string, Employee>();
    for (const id of [sourceKey, targetKey]) {
      const employee = id && employeesById.get(id);
      if (employee) affected.set(employee.id, employee);
    }
    return computeStaffWindowMetrics(
      changes,
      visibleDateStrings,
      affected,
      policy,
      startDate,
      endDate,
    );
  }, [
    preview,
    sourceKey,
    targetKey,
    assignments,
    visibleDateStrings,
    employeesById,
    policy,
    startDate,
    endDate,
  ]);
  const fairnessSummary = useMemo(
    () =>
      view === "fairness"
        ? computeFairnessSummary(
            assignments,
            activeEmployees,
            policy,
            startDate,
            endDate,
          )
        : null,
    [view, assignments, activeEmployees, policy, startDate, endDate],
  );

  // Build lookup map of ghost availability/PTO badges by `${employeeId}|${date}`
  const ghostMap = useMemo(() => {
    const map = new Map<string, CellGhost>();
    if (!showOverlay || !overlayData || view !== "employees") return map;
    const priority = {
      "pto-approved": 4,
      unavailable: 3,
      "pto-requested": 2,
      available: 1,
    } as const;
    const put = (empId: string, date: string, next: CellGhost) => {
      const key = `${empId}|${date}`;
      const prev = map.get(key);
      if (!prev || priority[next.kind] > priority[prev.kind]) {
        map.set(key, next);
      }
    };
    const dateSet = new Set(visibleDateStrings);
    for (const entry of overlayData.pto) {
      if (entry.status !== "approved" && entry.status !== "requested") continue;
      const lastDate = lastTouchedDate(entry);
      for (const d of dateSet) {
        if (d >= entry.start_date && d <= lastDate) {
          put(
            entry.employee_id,
            d,
            entry.status === "approved"
              ? {
                  kind: "pto-approved",
                  label: "PTO",
                  title: `Approved PTO · ${entryHours(entry)}`,
                }
              : {
                  kind: "pto-requested",
                  label: "PTO?",
                  title: `Requested PTO (pending) · ${entryHours(entry)}`,
                },
          );
        }
      }
    }
    for (const entry of overlayData.availability) {
      const lastDate = lastTouchedDate(entry);
      for (const d of dateSet) {
        if (d >= entry.start_date && d <= lastDate) {
          if (
            entry.entry_type === "hard_block" ||
            entry.entry_type === "unavailable"
          ) {
            put(entry.employee_id, d, {
              kind: "unavailable",
              label: "Unavail",
              title:
                entry.entry_type === "hard_block"
                  ? "Hard block (cannot schedule)"
                  : "Marked unavailable",
            });
          } else {
            put(entry.employee_id, d, {
              kind: "available",
              label: entry.entry_type === "preferred" ? "Pref" : "Avail",
              title:
                entry.entry_type === "preferred"
                  ? "Preferred availability"
                  : "Explicitly available",
            });
          }
        }
      }
    }
    return map;
  }, [showOverlay, overlayData, view, visibleDateStrings]);

  // Daily coverage summary per visible date
  const dailyCoverage = useMemo(() => {
    const map = new Map<
      string,
      {
        total: number;
        filled: number;
        open: number;
        firstOpen: Assignment | null;
        errors: number;
        warnings: number;
        firstError: Assignment | null;
        slotTones: ("ok" | "warn" | "error")[];
      }
    >();
    if (!gridView) return map;
    for (const d of visibleDateStrings) {
      map.set(d, {
        total: 0,
        filled: 0,
        open: 0,
        firstOpen: null,
        errors: 0,
        warnings: 0,
        firstError: null,
        slotTones: [],
      });
    }
    for (const a of assignments) {
      const bucket = map.get(a.schedule_date);
      if (!bucket) continue;
      bucket.total += 1;
      const severity = issueDetails?.get(a.id)?.severity ?? issueMap?.get(a.id);
      if (severity === "error") {
        bucket.errors++;
        bucket.firstError ??= a;
      }
      if (severity === "warning") bucket.warnings++;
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
  }, [gridView, assignments, visibleDateStrings, issueDetails, issueMap]);

  const boardRows = useMemo(() => {
    if (view !== "employees" && view !== "positions") return [];
    const map = new Map<string, Row>();
    const openRow: Row = {
      key: "open",
      label: "Open shifts",
      open: true,
      order: -1,
      items: [],
    };
    if (view === "employees") {
      // Seed active employees so zero-shift staff are visible & droppable
      for (const e of activeEmployees) {
        map.set(e.id, {
          key: e.id,
          label: e.display_name,
          open: false,
          order: 0,
          items: [],
        });
      }
    }
    for (const a of assignments) {
      if (view === "employees" && isOpen(a)) {
        openRow.items.push(a);
        continue;
      }
      const key =
        view === "employees"
          ? (a.assigned_employee_id ?? "")
          : a.shift_position_id;
      const rowLabel =
        view === "employees" ? employeeLabel(a) : positionLabel(a);
      const row = map.get(key) ?? {
        key,
        label: rowLabel,
        open: false,
        order: a.coverage_sort_order_snapshot,
        items: [],
      };
      row.order = Math.min(row.order, a.coverage_sort_order_snapshot);
      row.items.push(a);
      map.set(key, row);
    }
    const sorted = [...map.values()].sort((x, y) => {
      if (view === "positions" && x.order !== y.order) return x.order - y.order;
      const a = sortKey(x.label);
      const b = sortKey(y.label);
      return a < b ? -1 : a > b ? 1 : x.key < y.key ? -1 : 1;
    });
    return view === "employees" && openRow.items.length > 0
      ? [openRow, ...sorted]
      : sorted;
  }, [assignments, activeEmployees, view]);

  // Keyboard selection, filtering and replacement previews only need the
  // visible window. Rebuild it when the page or assignments change.
  const windowRows = useMemo(() => {
    const visible = new Set(visibleDateStrings);
    return boardRows.map((row) => ({
      ...row,
      items: row.items.filter((a) => visible.has(a.schedule_date)),
    }));
  }, [boardRows, visibleDateStrings]);

  const rows = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    const matchesQuick = (a: Assignment) => {
      if (quickFilter === "open") return isOpen(a);
      if (quickFilter === "issues")
        return Boolean(issueMap?.has(a.id) || issueDetails?.has(a.id));
      return true;
    };
    const priority = (key: string) =>
      key === sourceKey ? 0 : key === targetKey ? 1 : 2;
    const ordered =
      sourceKey || targetKey
        ? [...windowRows].sort((a, b) => priority(a.key) - priority(b.key))
        : windowRows;
    return ordered
      .map((row) => {
        const weekItems =
          priority(row.key) < 2 || quickFilter === "all"
            ? row.items
            : row.items.filter((a) => a.id === selectedId || matchesQuick(a));
        const byDate = new Map<string, Assignment[]>();
        for (const item of weekItems) {
          const group = byDate.get(item.schedule_date);
          if (group) group.push(item);
          else byDate.set(item.schedule_date, [item]);
        }
        for (const group of byDate.values())
          group.sort((a, b) =>
            a.actual_start_datetime !== b.actual_start_datetime
              ? a.actual_start_datetime < b.actual_start_datetime
                ? -1
                : 1
              : a.coverage_sort_order_snapshot !==
                  b.coverage_sort_order_snapshot
                ? a.coverage_sort_order_snapshot -
                  b.coverage_sort_order_snapshot
                : a.coverage_slot_index_snapshot -
                  b.coverage_slot_index_snapshot,
          );
        return { ...row, weekItems, byDate };
      })
      .filter((row) => {
        if (
          priority(row.key) < 2 ||
          row.weekItems.some((a) => a.id === selectedId)
        )
          return true;
        if ((hideEmpty || quickFilter !== "all") && row.weekItems.length === 0)
          return false;
        if (query && !row.open && !row.label.toLowerCase().includes(query))
          return false;
        return true;
      });
  }, [
    windowRows,
    filterText,
    hideEmpty,
    selectedId,
    sourceKey,
    targetKey,
    quickFilter,
    issueMap,
    issueDetails,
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

  const holidays = useMemo(() => {
    const names = new Map<string, string>();
    if (!gridView) return names;
    for (const a of assignments)
      if (a.holiday_name_snapshot && !names.has(a.schedule_date))
        names.set(a.schedule_date, a.holiday_name_snapshot);
    return names;
  }, [assignments, gridView]);

  const blockerCount = useMemo(() => {
    let errors = 0;
    for (const value of issueMap?.values() ?? [])
      if (value === "error") errors++;
    return errors;
  }, [issueMap]);
  const warningCount = (issueMap?.size ?? 0) - blockerCount;
  if (!range)
    return (
      <p className="notice notice-error" role="alert">
        This schedule&rsquo;s date range could not be read.
      </p>
    );

  const first = days[0]?.date ?? "";
  const last = days.at(-1)?.date ?? "";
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

  function handleCardClick(a: Assignment) {
    if (keyboardSwapSource) {
      if (keyboardSwapSource.id === a.id) {
        setKeyboardSwapSource(null);
        return;
      }
      if (!a.locked && onSwapShifts) {
        const src = keyboardSwapSource;
        setKeyboardSwapSource(null);
        onSwapShifts(src, a);
        return;
      }
      setKeyboardSwapSource(null);
    }
    onSelect?.(a);
  }

  function handleCardKeyDown(
    e: KeyboardEvent<HTMLButtonElement>,
    a: Assignment,
  ) {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const key = e.key.toLowerCase();
    if (key === "escape" && keyboardSwapSource) {
      e.preventDefault();
      setKeyboardSwapSource(null);
      return;
    }
    if (!readOnly && !disabled) {
      if (key === "r") {
        e.preventDefault();
        onSelect?.(a);
        return;
      }
      if (key === "l" && onQuickLockToggle) {
        e.preventDefault();
        onQuickLockToggle(a);
        return;
      }
      if (key === "o" && !a.locked && !a.open_shift && onQuickOpen) {
        e.preventDefault();
        onQuickOpen(a);
        return;
      }
      if (key === "s" && !a.locked && onSwapShifts) {
        e.preventDefault();
        if (!keyboardSwapSource) {
          setKeyboardSwapSource(a);
        } else if (keyboardSwapSource.id === a.id) {
          setKeyboardSwapSource(null);
        } else {
          const src = keyboardSwapSource;
          setKeyboardSwapSource(null);
          onSwapShifts(src, a);
        }
        return;
      }
    }
    // Arrow navigation across cards in the grid
    if (
      e.key === "ArrowRight" ||
      e.key === "ArrowLeft" ||
      e.key === "ArrowDown" ||
      e.key === "ArrowUp"
    ) {
      const td = e.currentTarget.closest("td");
      const tr = td?.closest("tr");
      const tbody = tr?.closest("tbody");
      if (!td || !tr || !tbody) return;
      const colIdx = td.cellIndex;
      const allRows = [...tbody.rows];
      const rowIdx = allRows.indexOf(tr);
      const findCard = (r: number, c: number) =>
        allRows[r]?.cells[c]?.querySelector<HTMLButtonElement>(
          "button.magnet:not(:disabled)",
        );
      if (e.key === "ArrowRight") {
        for (let c = colIdx + 1; c < tr.cells.length; c += 1) {
          const next = findCard(rowIdx, c);
          if (next) {
            e.preventDefault();
            next.focus();
            return;
          }
        }
      } else if (e.key === "ArrowLeft") {
        for (let c = colIdx - 1; c >= 1; c -= 1) {
          const next = findCard(rowIdx, c);
          if (next) {
            e.preventDefault();
            next.focus();
            return;
          }
        }
      } else if (e.key === "ArrowDown") {
        for (let r = rowIdx + 1; r < allRows.length; r += 1) {
          const next = findCard(r, colIdx);
          if (next) {
            e.preventDefault();
            next.focus();
            return;
          }
        }
      } else if (e.key === "ArrowUp") {
        for (let r = rowIdx - 1; r >= 0; r -= 1) {
          const next = findCard(r, colIdx);
          if (next) {
            e.preventDefault();
            next.focus();
            return;
          }
        }
      }
    }
  }

  return (
    <div className={density === "compact" ? "board is-compact-rows" : "board"}>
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
                      onClick={() => {
                        setHorizon(h);
                        saveHorizon(h);
                      }}
                    >
                      {text}
                    </button>
                  ))}
                </div>
              )}{" "}
            </>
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
              onChange={(e) => setFilterText(e.target.value)}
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
              title="Show only shifts with rule errors or warnings in this window"
            >
              Issues ({issuesInWindow})
            </button>
          )}
          {view !== "fairness" && onJumpToNextIssue && (
            <>
              {blockerCount > 0 && (
                <button
                  type="button"
                  className="pill issue-jump is-danger"
                  disabled={disabled}
                  onClick={() => onJumpToNextIssue("error")}
                >
                  ! {blockerCount} blocker{blockerCount === 1 ? "" : "s"} ›
                </button>
              )}
              {warningCount > 0 && (
                <button
                  type="button"
                  className="pill issue-jump is-warn"
                  disabled={disabled}
                  onClick={() => onJumpToNextIssue("warning")}
                >
                  ▲ {warningCount} warning{warningCount === 1 ? "" : "s"} ›
                </button>
              )}
            </>
          )}
          {view === "employees" && (
            <button
              type="button"
              className="pill"
              aria-pressed={showOverlay}
              onClick={() => {
                setShowOverlay((prev) => {
                  saveOverlay(!prev);
                  return !prev;
                });
              }}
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
                  onChange={(e) => {
                    const next = e.target.checked ? "compact" : "comfortable";
                    setDensity(next);
                    rememberBoardDensity(next);
                  }}
                />
                <span>Compact rows</span>
              </label>
              <label className="board-view-check">
                <input
                  type="checkbox"
                  checked={showLegend}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setShowLegend(next);
                    saveLegend(next);
                  }}
                />
                <span>Show board legend &amp; shortcuts</span>
              </label>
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
                    onClick={() => {
                      setCardStyle("tinted");
                      applyShiftCardStyle("tinted");
                    }}
                  >
                    Tinted
                  </button>
                  <button
                    type="button"
                    aria-pressed={cardStyle === "solid"}
                    onClick={() => {
                      setCardStyle("solid");
                      applyShiftCardStyle("solid");
                    }}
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
                setFilterText("");
                setQuickFilter("all");
                setHideEmpty(false);
              }}
            >
              Reset
            </button>
          )}
          <div className="segmented" role="group" aria-label="Board view">
            {(
              [
                ["employees", "By staff"],
                ["positions", "By position"],
                ["handoff", "Day handoff"],
                ["fairness", "Fairness"],
              ] as const
            ).map(([value, text]) => (
              <button
                key={value}
                type="button"
                aria-pressed={view === value}
                onClick={() => {
                  setKeyboardSwapSource(null);
                  if ((view === "positions") !== (value === "positions"))
                    setFilterText("");
                  setView(value);
                  saveView(value);
                }}
              >
                {text}
              </button>
            ))}
          </div>
        </div>
      </div>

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
            onClick={() => setKeyboardSwapSource(null)}
          >
            Cancel swap
          </button>
        </div>
      )}

      {view === "handoff" ? (
        <Suspense fallback={<p role="status">Loading schedule view…</p>}>
          {" "}
          <DayHandoffView
            date={anchor}
            days={days}
            assignments={assignments}
            issues={issueDetails}
            coverageNotice={coverageNotice}
            selectedId={selectedId}
            disabled={disabled}
            onDate={setAnchor}
            onSelect={(a) => {
              setAnchor(a.schedule_date);
              onSelect?.(a);
            }}
            onNext={
              onJumpToNextIssue &&
              (blockerCount + warningCount > 0 || assignments.some(isOpen))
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
            onSelectStaff={(name) => {
              setQuickFilter("all");
              setHideEmpty(false);
              setFilterText(name);
              setView("employees");
              saveView("employees");
            }}
          />
        </Suspense>
      ) : (
        <>
          <div
            className="board-wrap"
            ref={wrapRef}
            tabIndex={0}
            aria-label={label}
            role="region"
          >
            <table
              className={`board-table is-horizon-${horizon}${horizon !== "1w" ? " is-compact" : ""}`}
            >
              <caption className="visually-hidden">
                {label}, {first} to {last},{" "}
                {view === "employees" ? "rows by staff" : "rows by position"}
              </caption>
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
                    const tones = dailyCoverage.get(d.date)?.slotTones ?? [];
                    const showMonth =
                      idx === 0 ||
                      d.date.slice(0, 7) !== days[idx - 1]?.date.slice(0, 7);
                    const monthLabel =
                      monthNames[Number(d.date.slice(5, 7)) - 1] ?? "";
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
                        title={`${dayNames[d.weekday]} ${d.date} ${holidays.get(d.date) ?? ""}`}
                        aria-label={`${dayNames[d.weekday]} ${d.date}${d.date === today ? ", today" : ""}${holidays.has(d.date) ? `, ${holidays.get(d.date)}` : ""}`}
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
                              ? dayNames[d.weekday]?.[0]
                              : dayNames[d.weekday]}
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
                                          : ""
                                    }
                                  />
                                );
                              },
                            )}
                          </span>
                        )}
                        {holidays.has(d.date) && (
                          <span className="board-day-note">
                            {holidays.get(d.date)}
                          </span>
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
                      ? staffMetrics?.get(row.key)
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
                          Math.round(
                            (metrics.visiblePaidMinutes /
                              metrics.targetMinutes) *
                              100,
                          ),
                        )
                      : null;
                  const candStatus =
                    draggingShift && view === "employees" && !row.open
                      ? dragCandidates?.get(row.key)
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
                            {row.open ? (
                              <span className="board-row-meta">
                                {openInWindow} open in view
                              </span>
                            ) : metrics ? (
                              <>
                                <div className="staff-hours-row">
                                  <span>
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
                                      title={`+${formatHours(metrics.overtimeMinutes)} weekly overtime in this window`}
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
                          items.length === 0 &&
                          d.inRange &&
                          view === "employees" &&
                          !row.open
                            ? ghostMap.get(cellKey)
                            : undefined;
                        const canDropHere =
                          canDrag &&
                          draggingShift !== null &&
                          d.inRange &&
                          view === "employees" &&
                          draggingShift.schedule_date === d.date &&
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
                          dragOverCell === cellKey ? "is-drag-over" : "",
                        ]
                          .filter(Boolean)
                          .join(" ");

                        return (
                          <td
                            key={d.date}
                            className={cellClasses || undefined}
                            onDragOver={(e) => {
                              if (canDropHere) {
                                e.preventDefault();
                                e.dataTransfer.dropEffect = "move";
                                if (dragOverCell !== cellKey)
                                  setDragOverCell(cellKey);
                              }
                            }}
                            onDragLeave={() => {
                              if (dragOverCell === cellKey)
                                setDragOverCell(null);
                            }}
                            onDrop={(e) => {
                              if (!canDropHere || !draggingShift) return;
                              e.preventDefault();
                              const src = draggingShift;
                              setDraggingShift(null);
                              setDragOverCell(null);
                              if (row.open) onQuickOpen?.(src);
                              else onQuickAssign?.(src, row.key);
                            }}
                          >
                            {items.length > 0 || proposed ? (
                              <div className="board-cell">
                                {proposed && (
                                  <Magnet
                                    assignment={proposed.assignment}
                                    view={view}
                                    selected={false}
                                    compact={horizon !== "1w"}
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
                                    compact={horizon !== "1w"}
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
                                      issueDetails?.get(a.id)?.severity ??
                                      issueMap?.get(a.id)
                                    }
                                    issueMessages={
                                      issueDetails?.get(a.id)?.messages
                                    }
                                    onSelect={
                                      onSelect ? handleCardClick : undefined
                                    }
                                    onDragStart={(s) => setDraggingShift(s)}
                                    onDragEnd={() => {
                                      setDraggingShift(null);
                                      setDragOverCell(null);
                                    }}
                                    onDropOnCard={
                                      canDrag && onSwapShifts
                                        ? (target) => {
                                            if (
                                              draggingShift &&
                                              draggingShift.id !== target.id
                                            ) {
                                              const src = draggingShift;
                                              setDraggingShift(null);
                                              setDragOverCell(null);
                                              onSwapShifts(src, target);
                                            }
                                          }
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
                    const jump = cov.firstError ?? cov.firstOpen;
                    const summary = `${d.date} · ${cov.filled}/${cov.total} filled · ${cov.errors} blocking · ${cov.open} open · ${cov.warnings} warnings`;
                    return (
                      <td
                        key={d.date}
                        className={isWeekStart ? "is-week-start" : undefined}
                      >
                        <button
                          type="button"
                          className={`cov-foot-btn ${cov.errors ? "is-error" : cov.open ? "is-gap" : "is-ok"}`}
                          disabled={!jump || !onSelect || disabled}
                          title={summary}
                          aria-label={summary}
                          onClick={() => jump && onSelect?.(jump)}
                        >
                          <span>{cov.errors ? "!" : cov.open ? "+" : "✓"}</span>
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
