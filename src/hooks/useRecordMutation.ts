import { useCallback, useRef, useState } from "react";
import type { CommandResult } from "../lib/ipc";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "../lib/recordFeedback";

export interface MutationOptions<T> {
  /** Use null when saving switches to a different record. */
  success: string | null | ((data: T) => string);
  onSuccess?: (data: T) => void;
  /** Called when the change did not go through, e.g. to close a dialog. */
  onFailure?: () => void;
}

/** Runs one record change at a time and keeps its outcome as feedback. */
export function useRecordMutation(onBusyChange?: (busy: boolean) => void) {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const inFlight = useRef(false);
  const run = useCallback(
    async <T>(
      operation: () => Promise<CommandResult<T>>,
      options: MutationOptions<T>,
    ): Promise<CommandResult<T> | null> => {
      if (inFlight.current) return null;
      inFlight.current = true;
      setBusy(true);
      onBusyChange?.(true);
      setFeedback(null);
      try {
        const result = await operation();
        mutationFeedback(
          result,
          options.onSuccess,
          setFeedback,
          options.success,
        );
        if (result.status !== "success" && result.status !== "no_change")
          options.onFailure?.();
        return result;
      } catch (error) {
        options.onFailure?.();
        setFeedback({ message: errorText(error), stale: false, failed: true });
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
        onBusyChange?.(false);
      }
    },
    [onBusyChange],
  );
  return { busy, feedback, setFeedback, run };
}
