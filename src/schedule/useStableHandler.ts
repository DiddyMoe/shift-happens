import { useCallback, useLayoutEffect, useRef } from "react";

/** A handler whose identity never changes but that always runs the latest
 * code, so memoized rows redraw only for what they show. */
export function useStableHandler<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
) {
  const latest = useRef(handler);
  useLayoutEffect(() => {
    latest.current = handler;
  });
  return useCallback((...args: Args) => latest.current(...args), []);
}
