import { useCallback, useRef } from "react";

/** The schedule's title, for moving focus to. The top row is built again once
 * the schedule has loaded. Focus that was in the old row would fall back to
 * the page, so the new title takes it. */
export function useTitleFocus() {
  const title = useRef<HTMLHeadingElement>(null);
  const hadFocus = useRef(false);
  const titleRef = useCallback((node: HTMLHeadingElement) => {
    title.current = node;
    if (hadFocus.current && document.activeElement === document.body)
      node.focus();
    hadFocus.current = false;
    return () => {
      const row = node.closest("header") ?? node;
      hadFocus.current = row.contains(document.activeElement);
      title.current = null;
    };
  }, []);
  return { title, titleRef };
}
