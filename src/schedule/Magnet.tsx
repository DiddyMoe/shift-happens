import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import {
  initials,
  boardShiftClock,
  shortPositionCode,
  employeeLabel,
  isOpen,
  positionLabel,
  positionWithSlot,
  shiftClock,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import { displayFriendlyDate } from "../lib/localDate";
import { timeOfDayClass, timeOfDayOf } from "../lib/timeOfDay";
import { magnetStyle } from "../lib/magnetColor";
import type { Assignment } from "../lib/schedules";
import type { FatigueHighlight } from "../lib/schedulingPolicy";
import type { BoardView, BoardHorizon } from "./useBoardPreferences";

export function LockIcon() {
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

export function NoteIcon() {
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

// Mount only the active card's details. A full board can contain hundreds of
// shifts. They sit outside the table, because anything added inside a cell
// makes the browser lay out every row of it again.
function ShiftDetails({
  id,
  anchor,
  children,
  dismiss,
}: {
  id: string;
  anchor: RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
  dismiss: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const card = ref.current;
    const wrap = anchor.current;
    if (!card || !wrap) return;
    let frame = 0;
    function position() {
      frame = 0;
      if (!card || !wrap) return;
      const rect = wrap.getBoundingClientRect();
      // Sticky headers, staff names and coverage can cover a shift even
      // while its rectangle is still inside the board's scroll area.
      const center = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      if (!wrap.contains(center)) {
        dismiss();
        return;
      }
      const height = card.offsetHeight;
      const left = Math.min(
        window.innerWidth - card.offsetWidth - 8,
        rect.left,
      );
      const above = rect.top - height - 6;
      const below = rect.bottom + 6;
      card.style.left = Math.max(8, left) + "px";
      card.style.top =
        Math.max(
          8,
          above >= 8 ? above : Math.min(below, window.innerHeight - height - 8),
        ) + "px";
    }
    position();
    function reposition() {
      if (!frame) frame = requestAnimationFrame(position);
    }
    function escape(event: KeyboardEvent) {
      if (
        event.key === "Escape" &&
        !document.querySelector("dialog[open], :popover-open")
      ) {
        event.preventDefault();
        dismiss();
      }
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("dragstart", dismiss);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("dragstart", dismiss);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [anchor, dismiss]);
  return createPortal(
    <div ref={ref} id={id} role="tooltip" className="magnet-hover-card">
      {children}
    </div>,
    document.body,
  );
}

export const Magnet = memo(function Magnet({
  assignment,
  view,
  selected,
  multiSelected = false,
  horizon = "1w",
  dense = false,
  isPreview = false,
  isMoving = false,
  draggable = false,
  isDragging = false,
  isSwapSource = false,
  issueSeverity,
  issueLabel,
  issueMessages,
  fatigueHighlight,
  circadianBridge,
  onSelect,
  onMultiToggle,
  onContextMenu,
  onDragStart,
  onDragEnd,
  onDropOnCard,
  onDropBenchEmployee,
  onKeyDown,
  byTime = false,
  ring,
  stamping = false,
  outside,
  clickLocks,
}: {
  assignment: Assignment;
  view: BoardView;
  selected: boolean;
  multiSelected?: boolean | undefined;
  horizon?: BoardHorizon;
  dense?: boolean;
  isPreview?: boolean;
  isMoving?: boolean;
  draggable?: boolean | undefined;
  isDragging?: boolean | undefined;
  isSwapSource?: boolean | undefined;
  issueSeverity?: "error" | "warning" | undefined;
  issueLabel?: string | undefined;
  issueMessages?: readonly string[] | undefined;
  fatigueHighlight?: FatigueHighlight | undefined;
  /** B3: Inter-shift circadian bridge pill when Fatigue Lens is active. */
  circadianBridge?:
    | {
        readonly label: string;
        readonly severity: "safe" | "quick" | "whiplash";
      }
    | undefined;
  onSelect?: ((assignment: Assignment) => void) | undefined;
  onMultiToggle?: ((assignment: Assignment) => void) | undefined;
  onContextMenu?:
    | ((e: React.MouseEvent<HTMLButtonElement>, a: Assignment) => void)
    | undefined;
  onDragStart?: ((assignment: Assignment) => void) | undefined;
  onDragEnd?: (() => void) | undefined;
  onDropOnCard?: ((target: Assignment) => void) | undefined;
  onDropBenchEmployee?:
    ((shift: Assignment, employeeId: string) => void) | undefined;
  onKeyDown?:
    | ((e: ReactKeyboardEvent<HTMLButtonElement>, a: Assignment) => void)
    | undefined;
  /** The new layout: color says day, evening or night and nothing else. */
  byTime?: boolean;
  /** Needs a look (new layout only), or just changed. */
  ring?: "flag" | "changed" | undefined;
  /** A click just put this card under the pointer, and the next one follows. */
  stamping?: boolean;
  /** Why a shift of another schedule cannot be changed on this board. */
  outside?: string | undefined;
  /** A click locks or unlocks the shift, on a board where it does not open it. */
  clickLocks?: boolean | undefined;
}) {
  const [showDetails, setShowDetails] = useState(false);
  const tooltipId = useId();
  const wrap = useRef<HTMLDivElement>(null);
  const open = !isPreview && isOpen(assignment);
  const noteText = assignment.notes?.trim() ?? "";
  const hasNote = Boolean(noteText);
  const crossesMidnight =
    assignment.coverage_end_offset_snapshot >
    assignment.coverage_start_offset_snapshot;
  const isNight = assignment.shift_night_snapshot || crossesMidnight;
  const canDragCard = draggable && !assignment.locked;
  const position = positionLabel(assignment);
  const staffName = employeeLabel(assignment);
  const clock = shiftClock(assignment);
  const showPosition = view === "employees" || open;
  const title = showPosition ? position : staffName;
  const description = [
    positionWithSlot(assignment),
    assignment.shift_name_snapshot,
    assignment.shift_name_snapshot.includes(clock) ? null : clock,
    assignment.coverage_start_offset_snapshot === 1 ? "starts next day" : null,
    crossesMidnight ? "overnight" : isNight ? "night shift" : null,
    dayTitle(assignment.schedule_date),
    open ? "open shift" : staffName,
    assignment.locked ? "locked" : null,
    hasNote ? "has note" : null,
    outside,
    isPreview ? "proposed" : isMoving ? "would move" : null,
    ring === "changed" ? "just changed" : null,
    multiSelected ? "in the selection" : null,
    issueSeverity === "error"
      ? "has blocking error"
      : issueSeverity === "warning"
        ? "has rule warning"
        : ring === "flag"
          ? "needs a look"
          : null,
  ]
    .filter(Boolean)
    .join(", ");

  let label = title;
  if (showPosition) {
    // Keep short manager-defined labels intact before abbreviating longer names.
    if ((horizon === "4w" || horizon === "6w") && position.length > 3)
      label = shortPositionCode(assignment);
    else if (horizon === "2w" && position.length > 5)
      label = shortPositionCode(assignment);
  } else if (horizon !== "1w") label = initials(title);
  const shiftName = showDetails
    ? assignment.shift_name_snapshot.replace(clock, "").trim()
    : "";
  const clippedNote =
    noteText.length > 110 ? `${noteText.slice(0, 107)}…` : noteText;
  // Only roomy 1W cards have space for a line saying why a card is flagged.
  const showCause = horizon === "1w" && !dense;
  const errorCause =
    showCause && issueSeverity === "error" ? issueLabel : undefined;

  // Locks of another schedule say nothing here, where it cannot be changed.
  const locked = assignment.locked && !outside;
  const mark =
    issueSeverity === "error"
      ? "!"
      : issueSeverity === "warning"
        ? "▲"
        : multiSelected
          ? "✓"
          : null;
  const cardMarks =
    byTime && (mark || hasNote || (locked && !clickLocks)) ? (
      <span className="sb-card-marks" aria-hidden="true">
        {mark && (
          <span
            className={`sb-card-mark${issueSeverity ? ` is-${issueSeverity}` : ""}`}
          >
            {mark}
          </span>
        )}
        {hasNote && <NoteIcon />}
        {locked && !clickLocks && <LockIcon />}
      </span>
    ) : null;
  const content = byTime ? (
    <>
      <b>
        {isMoving && horizon !== "4w" && horizon !== "6w" && (
          <span className="sb-was">was </span>
        )}
        {label}
      </b>
      {(horizon === "1w" || horizon === "2w") && <small>{clock}</small>}
      {circadianBridge && (horizon === "1w" || horizon === "2w") && (
        <span
          className={`sb-bridge-pill is-${circadianBridge.severity}`}
          title={`Circadian gap: ${circadianBridge.label}`}
        >
          {circadianBridge.label}
        </span>
      )}
    </>
  ) : (
    <>
      <span className="magnet-tab" aria-hidden="true" />
      {canDragCard && (
        <span className="magnet-grip" aria-hidden="true">
          ⋮⋮
        </span>
      )}
      <span className="magnet-title">
        <span>{label}</span>
        <span className="magnet-badges" aria-hidden="true">
          {multiSelected && <span className="magnet-multi-check">✓</span>}
          {isPreview && !issueSeverity && (
            <span className="preview-check">✓</span>
          )}
          {open && horizon === "1w" && !dense && (
            <span className="magnet-open-cta">+ Fill</span>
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
          {hasNote && (
            <span
              className="magnet-note-icon"
              title={clippedNote}
              aria-label={`Shift note: ${clippedNote}`}
            >
              <NoteIcon />
            </span>
          )}
        </span>
      </span>
      {errorCause ? (
        <span className="magnet-error-cause">{errorCause}</span>
      ) : (
        <>
          <span className="magnet-time">
            <span>
              {boardShiftClock(assignment, !dense && horizon !== "2w")}
            </span>
          </span>
          {/* Its own line under the time, so neither is cut short. */}
          {showCause && fatigueHighlight && (
            <span
              className={`magnet-fatigue-cause is-${fatigueHighlight.kind}`}
              title={fatigueHighlight.detail}
            >
              {fatigueHighlight.label}
            </span>
          )}
        </>
      )}
    </>
  );
  const className = (
    byTime
      ? [
          "sb-card tod-card",
          timeOfDayClass[timeOfDayOf(assignment)],
          isPreview && "is-preview",
          isMoving && "is-moving",
          open && "is-open",
          outside && "is-elsewhere",
          locked && "is-locked",
          (issueSeverity || ring === "flag") && "is-flagged",
          ring === "changed" && "is-changed",
          multiSelected && "is-multi-selected",
          fatigueHighlight && "is-fatigue",
          canDragCard && "is-draggable",
          isDragging && "is-dragging",
          isSwapSource && "is-swap-target",
        ]
      : [
          "magnet",
          label.length > 2 && "is-long-code",
          isPreview && "is-preview",
          isMoving && "is-preview-moving",
          open ? "is-open" : "",
          issueSeverity && `has-${issueSeverity}`,
          ring === "changed" ? "is-changed" : "",
          multiSelected ? "is-multi-selected" : "",
          fatigueHighlight ? `is-fatigue-${fatigueHighlight.kind}` : "",
          canDragCard ? "is-draggable" : "",
          isDragging ? "is-dragging" : "",
          isSwapSource ? "is-swap-target" : "",
        ]
  )
    .filter(Boolean)
    .join(" ");
  const style =
    open || byTime ? undefined : magnetStyle(assignment.shift_color_snapshot);
  if (!onSelect && !outside)
    return (
      <div className={byTime ? "sb-card-wrap" : "magnet-wrap"}>
        <span
          className={className}
          style={style}
          title={
            isPreview
              ? byTime
                ? `Proposed: ${description}`
                : "Preview. Select Assign in the shift panel to save it."
              : description
          }
        >
          {content}
        </span>
        {cardMarks}
      </div>
    );
  const buttonEl = (
    <button
      type="button"
      className={className}
      style={style}
      data-assignment-id={assignment.id}
      data-board-key={
        onKeyDown || outside ? "shift-" + assignment.id : undefined
      }
      tabIndex={onKeyDown || outside ? -1 : undefined}
      aria-pressed={
        outside ? undefined : clickLocks ? assignment.locked : selected
      }
      aria-disabled={outside ? true : undefined}
      aria-label={description}
      aria-describedby={showDetails ? tooltipId : undefined}
      onFocus={(event) => {
        if (event.currentTarget.matches(":focus-visible")) setShowDetails(true);
      }}
      onBlur={() => setShowDetails(false)}
      draggable={canDragCard}
      onDragStart={(e) => {
        if (!canDragCard) {
          e.preventDefault();
          return;
        }
        setShowDetails(false);
        e.dataTransfer.effectAllowed = "move";
        e.dataTransfer.setData(
          "application/x-shifthappens-shift",
          assignment.id,
        );
        onDragStart?.(assignment);
      }}
      onDragEnd={() => onDragEnd?.()}
      onDragOver={(e) => {
        if (
          open &&
          !assignment.locked &&
          onDropBenchEmployee &&
          e.dataTransfer.types.includes(
            "application/x-shifthappens-bench-employee",
          )
        ) {
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = "copy";
          e.currentTarget.setAttribute("data-bench-over", "true");
          return;
        }
        // A card is a swap target. Never fall through to the cell's
        // single-shift reassignment when a swap isn't possible.
        e.stopPropagation();
        if (!onDropOnCard || assignment.locked) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
      }}
      onDragLeave={(e) => {
        e.currentTarget.removeAttribute("data-bench-over");
      }}
      onDrop={(e) => {
        e.currentTarget.removeAttribute("data-bench-over");
        if (open && !assignment.locked && onDropBenchEmployee) {
          const empId = e.dataTransfer.getData(
            "application/x-shifthappens-bench-employee",
          );
          if (empId) {
            e.preventDefault();
            e.stopPropagation();
            onDropBenchEmployee(assignment, empId);
            return;
          }
        }
        e.preventDefault();
        e.stopPropagation();
        if (!onDropOnCard || assignment.locked) return;
        onDropOnCard(assignment);
      }}
      onKeyDown={onKeyDown ? (e) => onKeyDown(e, assignment) : undefined}
      onContextMenu={
        onContextMenu
          ? (e) => {
              setShowDetails(false);
              onContextMenu(e, assignment);
            }
          : undefined
      }
      onClick={(e) => {
        setShowDetails(false);
        if ((e.ctrlKey || e.metaKey || e.shiftKey) && onMultiToggle) {
          e.preventDefault();
          onMultiToggle(assignment);
          return;
        }
        onSelect?.(assignment);
      }}
    >
      {content}
    </button>
  );

  return (
    <div
      ref={wrap}
      className={byTime ? "sb-card-wrap" : "magnet-wrap"}
      onMouseEnter={(event) => {
        if (!event.buttons && !(stamping && ring === "changed"))
          setShowDetails(true);
      }}
      onMouseLeave={() => setShowDetails(false)}
    >
      {buttonEl}
      {cardMarks}
      {showDetails && !isDragging && (
        <ShiftDetails
          id={tooltipId}
          anchor={wrap}
          dismiss={() => setShowDetails(false)}
        >
          <div className="magnet-hover-head">
            <strong>
              {positionWithSlot(assignment)} · {open ? "Open shift" : staffName}
            </strong>
            <span className="display">
              {formatHours(assignment.shift_paid_minutes_snapshot)}
            </span>
          </div>
          {shiftName && shiftName !== position && <p>{shiftName}</p>}
          {assignment.position_name_snapshot !== position &&
            assignment.position_name_snapshot !== shiftName && (
              <p>{assignment.position_name_snapshot}</p>
            )}
          <p className="magnet-hover-date">
            {displayFriendlyDate(assignment.schedule_date)} ·{" "}
            {boardShiftClock(assignment, !byTime)}
          </p>
          {isMoving && <p>Would move</p>}
          {assignment.locked && <p>Locked</p>}
          {issueSeverity && issueMessages && issueMessages.length > 0 && (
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
          {fatigueHighlight && (
            <div
              className={`magnet-hover-issue ${fatigueHighlight.kind === "clopening" ? "is-error" : "is-warn"}`}
            >
              <p>{fatigueHighlight.detail}</p>
            </div>
          )}
          {hasNote && <p className="magnet-hover-note">“{clippedNote}”</p>}
          <p className="magnet-hover-hint">
            {outside
              ? `${outside}. Open that schedule to change it.`
              : clickLocks
                ? assignment.locked
                  ? "Click to unlock"
                  : "Click to lock"
                : !draggable
                  ? "Click to view shift"
                  : assignment.locked
                    ? "Locked · press L to unlock"
                    : open
                      ? "Click to assign · drag onto staff row"
                      : "Click to edit · drag to reassign or swap"}
          </p>
        </ShiftDetails>
      )}
    </div>
  );
});
