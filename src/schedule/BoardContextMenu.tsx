import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
  type AssignmentIndex,
} from "../lib/board";
import {
  hoursChange,
  rankCandidates,
  type RankedCandidate,
} from "../lib/candidateRanking";
import { dayTitle } from "../lib/handoffWeeks";
import { readCommandResult } from "../lib/ipc";
import { getCandidates } from "../lib/scheduleEditor";
import type { Assignment, Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { coverageAfter } from "./editSentence";

export type BoardMenuState =
  | {
      kind: "shift";
      x: number;
      y: number;
      assignment: Assignment;
    }
  | {
      kind: "staff";
      x: number;
      y: number;
      employeeId: string;
      employeeName: string;
    }
  | {
      kind: "empty";
      x: number;
      y: number;
      employeeId: string;
      employeeName: string;
      date: string;
      openOnDay: readonly Assignment[];
    };

/** ": evening on Tue Jan 12 would be 2/3", after the name of a choice. */
function Result(props: {
  rows: readonly Assignment[];
  shift: Assignment;
  change: 1 | -1;
}) {
  if (props.rows.length === 0) return null;
  return (
    <span className="board-ctx-result">
      : {coverageAfter(props.rows, props.shift, props.change)}
    </span>
  );
}

/**
 * Cursor-anchored context menu for shifts, staff rows, and empty cells.
 * Stays inside the viewport, closes on Escape, Tab, or an outside click, and
 * shows the card shortcuts beside the matching actions.
 */
export function BoardContextMenu({
  menu,
  rows = [],
  schedule,
  roster,
  policy,
  readOnly,
  disabled,
  onClose,
  onInspect,
  onStartSwap,
  onQuickOpen,
  onQuickLockToggle,
  onQuickAssign,
  onCallOff,
  onAddShift,
  onRemoveShift,
  onFocusStaff,
  onOpenPto,
  onOpenPerson,
}: {
  menu: BoardMenuState;
  /** All shifts of the schedule, to say what a choice would do to the day. */
  rows?: readonly Assignment[];
  schedule?: Schedule | undefined;
  roster?: AssignmentIndex | undefined;
  policy?: SchedulingPolicy | undefined;
  readOnly: boolean;
  disabled: boolean;
  onClose: () => void;
  onInspect: (a: Assignment) => void;
  onStartSwap: (a: Assignment) => void;
  onQuickOpen?: ((a: Assignment) => void) | undefined;
  onQuickLockToggle?: ((a: Assignment) => void) | undefined;
  onQuickAssign?: ((a: Assignment, employeeId: string) => void) | undefined;
  onCallOff?: ((employeeId: string, shiftId?: string) => void) | undefined;
  onAddShift?: ((date: string, employeeId: string) => void) | undefined;
  onRemoveShift?: ((a: Assignment) => void) | undefined;
  onFocusStaff: (employeeId: string, displayName: string) => void;
  onOpenPto: (employeeId: string) => void;
  onOpenPerson?: ((employeeId: string) => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Anchored Floating Micro-Inspector: fetch top 3 clean covers inline for unlocked draft shifts.
  const [coverResult, setCoverResult] = useState<{
    targetId: string;
    items: readonly RankedCandidate[];
  } | null>(null);

  const shiftMenuTarget =
    menu.kind === "shift" &&
    !readOnly &&
    !menu.assignment.locked &&
    Boolean(onQuickAssign) &&
    schedule &&
    roster &&
    policy
      ? menu.assignment
      : null;

  const coversLoading =
    shiftMenuTarget !== null && coverResult?.targetId !== shiftMenuTarget.id;
  const quickCovers =
    shiftMenuTarget !== null && coverResult?.targetId === shiftMenuTarget.id
      ? coverResult.items
      : [];

  useEffect(() => {
    if (!shiftMenuTarget || !schedule || !roster || !policy) return;
    let cancelled = false;
    const targetId = shiftMenuTarget.id;
    void getCandidates(schedule.id, targetId)
      .then((res) => {
        if (cancelled) return;
        const data = readCommandResult(res);
        const top3 = rankCandidates(
          data.candidates.filter(
            (c) => c.employee_id !== shiftMenuTarget.assigned_employee_id,
          ),
          shiftMenuTarget,
          roster,
          policy,
        )
          .filter((c) => c.tone === "ready" && c.assignable)
          .slice(0, 3);
        setCoverResult({ targetId, items: top3 });
      })
      .catch(() => {
        if (!cancelled) setCoverResult({ targetId, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [shiftMenuTarget, schedule, roster, policy]);

  // Closing hands focus back to the cell or button that opened the menu.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const el = ref.current;
    return () => {
      const active = document.activeElement;
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (active === null || active === document.body || el?.contains(active))
      )
        opener.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(menu.x, window.innerWidth - w - 8));
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - h - 38));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [menu, coverResult]);

  useLayoutEffect(() => {
    ref.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, [menu]);

  // Keys follow the WAI-ARIA menu pattern. The listener runs first (window,
  // capture) and stops every key it handles, so the board's single-key
  // shortcuts ("b", "f", "/") don't fire behind the open menu.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // An app shortcut (F1, Ctrl+K) opens a dialog over the menu. Close the
      // menu first, so it neither takes the dialog's keys nor stays behind it,
      // and the dialog later returns focus to the card.
      const shortcut =
        /^F\d+$/.test(e.key) ||
        ((e.ctrlKey || e.altKey || e.metaKey) &&
          !["Control", "Alt", "AltGraph", "Meta", "Shift"].includes(e.key));
      if (shortcut || document.querySelector("dialog[open]")) {
        onClose();
        return;
      }
      if (e.key === "Escape" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      const typeahead =
        !e.ctrlKey && !e.altKey && !e.metaKey && /^\S$/u.test(e.key);
      if (
        !typeahead &&
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)
      )
        return;
      e.preventDefault();
      e.stopPropagation();
      const items = [
        ...(ref.current?.querySelectorAll<HTMLButtonElement>(
          "button:not(:disabled)",
        ) ?? []),
      ];
      const at = items.findIndex((item) => item === document.activeElement);
      if (typeahead) {
        // Next item whose label starts with the typed character, wrapping.
        const key = e.key.toLocaleLowerCase();
        const label = (item: HTMLButtonElement) =>
          (item.querySelector("span")?.textContent ?? "")
            .replace(/^[^\p{L}\p{N}]+/u, "")
            .toLocaleLowerCase();
        for (let step = 1; step <= items.length; step++) {
          const item = items[(at + step) % items.length];
          if (item && label(item).startsWith(key)) {
            item.focus();
            break;
          }
        }
        return;
      }
      const next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? items.length - 1
            : e.key === "ArrowDown"
              ? (at + 1) % items.length
              : (Math.max(at, 0) - 1 + items.length) % items.length;
      items[next]?.focus();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const act = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <>
      <div
        className="board-ctx-backdrop"
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={ref}
        className="board-ctx-menu"
        role="menu"
        aria-label="Board actions"
        style={{ left: menu.x, top: menu.y }}
      >
        {menu.kind === "shift" && (
          <>
            <div className="board-ctx-head">
              {positionWithSlot(menu.assignment)} ·{" "}
              {isOpen(menu.assignment)
                ? "Open shift"
                : employeeLabel(menu.assignment)}{" "}
              ({boardShiftClock(menu.assignment)})
            </div>
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              disabled={disabled}
              onClick={() => act(() => onInspect(menu.assignment))}
            >
              <span>
                {readOnly
                  ? "View shift details"
                  : isOpen(menu.assignment)
                    ? "Fill open shift…"
                    : "Reassign / inspect…"}
              </span>
              <kbd>R</kbd>
            </button>
            {!readOnly && !menu.assignment.locked && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                disabled={disabled}
                onClick={() => act(() => onStartSwap(menu.assignment))}
              >
                <span>Swap with another shift…</span>
                <kbd>S</kbd>
              </button>
            )}
            {!readOnly && onQuickLockToggle && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                disabled={disabled}
                onClick={() => act(() => onQuickLockToggle(menu.assignment))}
              >
                <span>
                  {menu.assignment.locked ? "Unlock shift" : "Lock shift"}
                </span>
                <kbd>L</kbd>
              </button>
            )}
            {!readOnly &&
              !menu.assignment.locked &&
              !isOpen(menu.assignment) &&
              onQuickOpen && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item"
                  disabled={disabled}
                  onClick={() => act(() => onQuickOpen(menu.assignment))}
                >
                  <span>
                    Mark open
                    <Result rows={rows} shift={menu.assignment} change={-1} />
                  </span>
                  <kbd>O</kbd>
                </button>
              )}
            {!isOpen(menu.assignment) &&
              menu.assignment.assigned_employee_id &&
              onCallOff && (
                <>
                  <hr className="menu-sep" />
                  <button
                    type="button"
                    role="menuitem"
                    className="board-ctx-item is-danger"
                    disabled={disabled}
                    onClick={() =>
                      act(() =>
                        onCallOff(
                          menu.assignment.assigned_employee_id!,
                          menu.assignment.id,
                        ),
                      )
                    }
                  >
                    <span>
                      Cover call-off for {employeeLabel(menu.assignment)}…
                    </span>
                  </button>
                </>
              )}
            {!readOnly &&
              !menu.assignment.locked &&
              menu.assignment.coverage_item_id === null &&
              onRemoveShift && (
                <button
                  type="button"
                  role="menuitem"
                  className="board-ctx-item is-danger"
                  disabled={disabled}
                  onClick={() => act(() => onRemoveShift(menu.assignment))}
                >
                  <span>Remove added shift…</span>
                </button>
              )}
            {shiftMenuTarget && onQuickAssign && (
              <>
                <hr className="menu-sep" />
                <div className="board-ctx-subhead">
                  {coversLoading
                    ? "Checking clean covers…"
                    : "Quick-assign (clean)"}
                </div>
                {quickCovers.map((person) => (
                  <button
                    key={person.employeeId}
                    type="button"
                    role="menuitem"
                    className="board-ctx-item is-accent"
                    disabled={disabled}
                    title={person.summary}
                    onClick={() =>
                      act(() =>
                        onQuickAssign(menu.assignment, person.employeeId),
                      )
                    }
                  >
                    <span>
                      Assign {person.name}{" "}
                      <span className="board-ctx-result">
                        ({hoursChange(person)})
                      </span>
                    </span>
                  </button>
                ))}
                {!coversLoading && quickCovers.length === 0 && (
                  <div className="board-ctx-empty">
                    No clean cover — inspect for trade-offs
                  </div>
                )}
              </>
            )}
          </>
        )}

        {menu.kind === "staff" && (
          <>
            <div className="board-ctx-head">{menu.employeeName}</div>
            {onCallOff && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item is-danger"
                disabled={disabled}
                onClick={() => act(() => onCallOff(menu.employeeId))}
              >
                <span>Cover a call-off…</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() =>
                act(() => onFocusStaff(menu.employeeId, menu.employeeName))
              }
            >
              <span>Focus only {menu.employeeName}</span>
            </button>
            {onOpenPerson && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                onClick={() => act(() => onOpenPerson(menu.employeeId))}
              >
                <span>Open {menu.employeeName}’s page</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() => act(() => onOpenPto(menu.employeeId))}
            >
              <span>Time off…</span>
            </button>
          </>
        )}

        {menu.kind === "empty" && (
          <>
            <div className="board-ctx-head">
              {menu.employeeName} · {dayTitle(menu.date)}
            </div>
            {!readOnly &&
              onQuickAssign &&
              menu.openOnDay.map((slot) => (
                <button
                  key={slot.id}
                  type="button"
                  role="menuitem"
                  className="board-ctx-item is-accent"
                  disabled={disabled}
                  onClick={() =>
                    act(() => onQuickAssign(slot, menu.employeeId))
                  }
                >
                  <span>
                    Fill open: {positionWithSlot(slot)} ({boardShiftClock(slot)}
                    )
                    <Result rows={rows} shift={slot} change={1} />
                  </span>
                </button>
              ))}
            {!readOnly && onAddShift && (
              <button
                type="button"
                role="menuitem"
                className="board-ctx-item"
                disabled={disabled}
                onClick={() =>
                  act(() => onAddShift(menu.date, menu.employeeId))
                }
              >
                <span>+ Add extra shift…</span>
              </button>
            )}
            {!readOnly &&
              (onAddShift || (onQuickAssign && menu.openOnDay.length > 0)) && (
                <hr className="menu-sep" />
              )}
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() => act(() => onOpenPto(menu.employeeId))}
            >
              <span>Mark PTO or unavailable…</span>
            </button>
          </>
        )}
      </div>
    </>
  );
}
