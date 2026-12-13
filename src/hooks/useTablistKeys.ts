import type { KeyboardEvent } from "react";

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
    const idx = tabs.indexOf(active);
    if (idx < 0 || tabs.length === 0) return;
    let nextIdx: number | null = null;
    if (event.key === "ArrowRight") nextIdx = (idx + 1) % tabs.length;
    else if (event.key === "ArrowLeft")
      nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") nextIdx = 0;
    else if (event.key === "End") nextIdx = tabs.length - 1;
    if (nextIdx === null) return;
    event.preventDefault();
    const nextTab = tabs[nextIdx];
    if (nextTab === undefined) return;
    onSelect(nextTab);
    const buttons =
      event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons[nextIdx]?.focus();
  };
}
