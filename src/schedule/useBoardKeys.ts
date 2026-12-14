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
  movePage: (step: number) => void,
) {
  const last = useRef("");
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
    const next =
      focused ??
      (last.current
        ? root.querySelector<HTMLButtonElement>(
            `button[data-board-key="${CSS.escape(last.current)}"]:enabled`,
          )
        : null) ??
      root.querySelector<HTMLButtonElement>(enabled);
    mark(next);
    // A scrollable, empty board is still keyboard accessible.
    root.setAttribute("tabindex", next ? "-1" : "0");
    if (
      inside.current &&
      !disabled &&
      (active === document.body || active === root) &&
      !document.querySelector("dialog[open]")
    ) {
      (next ?? root).focus();
    }
  }, [wrap, rows, coverage, disabled, interactive, page]);

  function onFocusCapture(event: FocusEvent<HTMLDivElement>) {
    inside.current = true;
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || !button.dataset.boardKey)
      return;
    last.current = button.dataset.boardKey;
    mark(button);
    button.scrollIntoView({ block: "nearest", inline: "nearest" });
  }
  function onBlurCapture(event: FocusEvent<HTMLDivElement>) {
    if (
      event.relatedTarget ||
      (event.target.isConnected && !event.target.matches(":disabled"))
    )
      inside.current = false;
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
      buttons[buttons.indexOf(button) + step]?.focus();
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
