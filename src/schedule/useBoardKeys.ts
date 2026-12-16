import {
  useLayoutEffect,
  useRef,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

const enabled = "button[data-board-key]:enabled";

// Move the tab stop on the actual button. Arrowing across a large window
// should not rerender every cell or move focus away from the filter input.
export function useBoardKeys(
  wrap: RefObject<HTMLDivElement | null>,
  rows: readonly unknown[],
  coverage: ReadonlyMap<string, unknown>,
  disabled: boolean | undefined,
  interactive: boolean,
  page: number,
  /** Changes whenever the board shows a different set of day columns. */
  layout: string,
  movePage: (step: number) => void,
) {
  const last = useRef("");
  /** Row and column of the cell that last held focus. */
  const cell = useRef<readonly [number, number] | null>(null);
  const view = useRef("");
  const stop = useRef<HTMLButtonElement | null>(null);
  const inside = useRef(false);
  const order = useRef<HTMLButtonElement[] | null>(null);

  function mark(button: HTMLButtonElement | null) {
    if (stop.current && stop.current !== button) stop.current.tabIndex = -1;
    if (button) button.tabIndex = 0;
    stop.current = button;
  }

  useLayoutEffect(() => {
    order.current = null;
    // The remembered cell only means something on the page it was seen on.
    const shown = `${page} ${layout}`;
    if (view.current !== shown) cell.current = null;
    view.current = shown;
    const root = wrap.current;
    if (!root) {
      stop.current = null;
      inside.current = false;
      return;
    }
    const active = document.activeElement;
    const focused =
      active instanceof HTMLButtonElement &&
      root.contains(active) &&
      active.matches(enabled)
        ? active
        : null;
    const same = last.current
      ? root.querySelector<HTMLButtonElement>(
          `button[data-board-key="${CSS.escape(last.current)}"]:enabled`,
        )
      : null;
    const next =
      focused ?? same ?? root.querySelector<HTMLButtonElement>(enabled);
    mark(next);
    // A scrollable, empty board is still keyboard accessible.
    root.setAttribute("tabindex", next ? "-1" : "0");
    if (
      inside.current &&
      !disabled &&
      (active === document.body || active === root) &&
      !document.querySelector("dialog[open]")
    ) {
      // A removed shift leaves an empty cell: stay there, not at the top.
      const emptied =
        same || !cell.current
          ? null
          : root
              .querySelector("table")
              ?.rows[cell.current[0]]?.cells[
                cell.current[1]
              ]?.querySelector<HTMLButtonElement>("button:enabled");
      (emptied ?? next ?? root).focus();
    }
  }, [wrap, rows, coverage, disabled, interactive, page, layout]);

  function onFocusCapture(event: FocusEvent<HTMLDivElement>) {
    inside.current = true;
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || !button.dataset.boardKey)
      return;
    last.current = button.dataset.boardKey;
    const td = button.closest("td");
    const tr = td?.closest("tr");
    cell.current = td && tr ? [tr.rowIndex, td.cellIndex] : null;
    mark(button);
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function onBlurCapture(event: FocusEvent<HTMLDivElement>) {
    // A cell that loses focus by being disabled or removed held the focus,
    // even when its arrival was not seen: a closing menu hands focus back
    // while React is not listening.
    inside.current =
      !event.relatedTarget &&
      (!event.target.isConnected || event.target.matches(":disabled"));
  }
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.defaultPrevented ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    const key = event.key;
    if (key === "PageUp" || key === "PageDown") {
      event.preventDefault();
      movePage(key === "PageUp" ? -1 : 1);
      return;
    }
    const button = event.target;
    if (!(button instanceof HTMLButtonElement)) return;
    const td = button.closest("td"),
      tr = td?.closest("tr"),
      table = tr?.closest("table");
    if (!td || !tr || !table) return;
    if (key === "Home" || key === "End") {
      event.preventDefault();
      const buttons = (order.current ??= [
        ...table.querySelectorAll<HTMLButtonElement>(enabled),
      ]);
      buttons[key === "Home" ? 0 : buttons.length - 1]?.focus();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(key))
      return;
    event.preventDefault();
    const step = key === "ArrowLeft" || key === "ArrowUp" ? -1 : 1;
    if (key === "ArrowLeft" || key === "ArrowRight") {
      // Reading order also reaches isolated shifts in sparse weeks and the footer.
      const buttons = (order.current ??= [
        ...table.querySelectorAll<HTMLButtonElement>(enabled),
      ]);
      // An empty cell is its own tab stop and has no place in this order.
      const at = buttons.indexOf(button);
      if (at >= 0) buttons[at + step]?.focus();
      return;
    }
    const stack = [...td.querySelectorAll<HTMLButtonElement>(enabled)];
    const sibling = stack[stack.indexOf(button) + step];
    if (sibling) {
      sibling.focus();
      return;
    }
    for (
      let r = tr.rowIndex + step;
      r >= 0 && r < table.rows.length;
      r += step
    ) {
      const group =
        table.rows[r]?.cells[td.cellIndex]?.querySelectorAll<HTMLButtonElement>(
          enabled,
        );
      if (group?.length) {
        group[step === 1 ? 0 : group.length - 1]?.focus();
        return;
      }
    }
  }
  return { onFocusCapture, onBlurCapture, onKeyDown };
}
