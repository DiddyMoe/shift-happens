import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { readCommandResult, type CommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";

/** Decode a single desktop result before exposing it to a screen. */
export function useCommandQuery<T>(
  key: string | null,
  load: () => Promise<CommandResult<T>>,
  delayMs = 0,
) {
  return useAsyncQuery(key, () => load().then(readCommandResult), delayMs);
}

/**
 * Loads data for `key` (null skips loading). A new key or a
 * reload() runs it again; the previous data stays visible until the new
 * result arrives, so reloading never flashes an empty screen. A failed load
 * keeps that data too, beside the error, so a screen can keep open edits.
 * A delayed read marks the old result stale immediately, even during the delay.
 */
export function useAsyncQuery<T>(
  key: string | null,
  load: () => Promise<T>,
  delayMs = 0,
) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    token: object;
    /** The key `data` was loaded for. */
    dataKey: string | null;
    data: T | null;
    error: string;
  } | null>(null);
  // Re-enabling a suspended read must wait for its own response, even when
  // a previous request used the same key (for example, PTO impact review).
  const token = useMemo(
    () => (key === null ? null : { key, version, delayMs }),
    [key, version, delayMs],
  );
  const read = useEffectEvent(load);
  useEffect(() => {
    if (token === null) return;
    let canceled = false;
    const start = async () => {
      try {
        const data = await read();
        if (!canceled)
          setResult({ token, dataKey: token.key, data, error: "" });
      } catch (error) {
        if (!canceled)
          setResult((previous) => ({
            token,
            dataKey: previous?.dataKey ?? null,
            data: previous?.data ?? null,
            error: errorText(error),
          }));
      }
    };
    const timer =
      token.delayMs > 0 ? window.setTimeout(start, token.delayMs) : undefined;
    if (timer === undefined) void start();
    return () => {
      window.clearTimeout(timer);
      canceled = true;
    };
  }, [token]);
  const reload = useCallback(() => setVersion((v) => v + 1), []);
  const settled = result !== null && result.token === token;
  return {
    /** Last successful read, including while refreshing or after failure. */
    data: result?.data ?? null,
    /** Only the successful response for this request. Use for decisions and previews. */
    currentData: settled && !result.error ? result.data : null,
    error: settled ? result.error : "",
    loading: token !== null && !settled,
    /** True while `data` belongs to an earlier key, such as another filter. */
    stale: result !== null && result.data !== null && result.dataKey !== key,
    reload,
  };
}
