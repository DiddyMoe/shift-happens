import type { KeyboardEvent } from "react";

/** Props for one tab. Give it an `id` so its panel can name it. */
export function tabProps(selected: boolean, id?: string) {
  return {
    id,
    role: "tab",
    "aria-selected": selected,
    tabIndex: selected ? 0 : -1,
  };
}

/** Props for the panel that shows the selected tab's content, named by that
 * tab's `id`. */
export function panelProps(tabId: string) {
  return { role: "tabpanel", "aria-labelledby": tabId };
}

/**
 * Standard WAI-ARIA Tabs keyboard navigation (ArrowLeft, ArrowRight, Home, End)
 * for any horizontal `role="tablist"` container.
 */
export function useTablistKeys<T extends string>(
  tabs: readonly T[],
  active: T,
  onSelect: (tab: T) => void,
) {
  return (event: KeyboardEvent<HTMLElement>) => {
    if (
      event.defaultPrevented ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      !["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)
    )
      return;
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const enabled = buttons.flatMap((button, index) => {
      const tab = tabs[index];
      return button.disabled || tab === undefined ? [] : [{ button, tab }];
    });
    const focused = enabled.findIndex(({ button }) => button === event.target);
    const idx =
      focused < 0 ? enabled.findIndex(({ tab }) => tab === active) : focused;
    if (idx < 0) return;
    event.preventDefault();
    const count = enabled.length;
    const nextIdx =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? count - 1
          : (idx + (event.key === "ArrowRight" ? 1 : -1) + count) % count;
    const next = enabled[nextIdx];
    if (!next) return;
    next.button.focus();
    if (next.tab !== active) onSelect(next.tab);
  };
}
