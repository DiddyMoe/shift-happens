import { useEffect, useLayoutEffect, useRef } from "react";
import {
  boardShiftClock,
  employeeLabel,
  isOpen,
  positionWithSlot,
} from "../lib/board";
import { displayLocalDate } from "../lib/localDate";
import type { Assignment } from "../lib/schedules";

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

/**
 * Cursor-anchored context menu for shifts, staff rows, and empty cells.
 * Stays inside the viewport, closes on Escape, Tab, or an outside click, and
 * shows the card shortcuts beside the matching actions.
 */
export function BoardContextMenu({
  menu,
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
}: {
  menu: BoardMenuState;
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
}) {
  const ref = useRef<HTMLDivElement>(null);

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
    const top = Math.max(8, Math.min(menu.y, window.innerHeight - h - 8));
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [menu]);

  // Keys follow the WAI-ARIA menu pattern. The listener runs first (window,
  // capture) and stops every key it handles, so the board's single-key
  // shortcuts ("b", "f", "/") don't fire behind the open menu.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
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
                  <span>Mark shift open</span>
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
                  <span>Remove added shift</span>
                </button>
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
            <button
              type="button"
              role="menuitem"
              className="board-ctx-item"
              onClick={() => act(() => onOpenPto(menu.employeeId))}
            >
              <span>Availability &amp; PTO…</span>
            </button>
          </>
        )}

        {menu.kind === "empty" && (
          <>
            <div className="board-ctx-head">
              {menu.employeeName} · {displayLocalDate(menu.date)}
            </div>
            {!readOnly &&
              onQuickAssign &&
              menu.openOnDay.slice(0, 5).map((slot) => (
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
                    Fill open: {positionWithSlot(slot)} (
                    {boardShiftClock(slot, true)})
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
