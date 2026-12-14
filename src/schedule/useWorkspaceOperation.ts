import { useLayoutEffect, useRef, useState } from "react";

export type IsCurrent = () => boolean;
export type RunOperation = (
  work: (isCurrent: IsCurrent) => Promise<void>,
) => Promise<void>;

// Schedule lifecycle changes and shift edits share a single write guard. A
// response for an old selection must not update a newly opened inspector.
export function useWorkspaceOperation(scheduleId: string, selectedId: string) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const operation = useRef(0);
  useLayoutEffect(() => {
    operation.current += 1;
    return () => {
      operation.current += 1;
    };
  }, [scheduleId, selectedId]);

  const run: RunOperation = async (work) => {
    if (active.current) return;
    active.current = true;
    const serial = operation.current;
    setBusy(true);
    try {
      await work(() => operation.current === serial);
    } finally {
      active.current = false;
      setBusy(false);
    }
  };

  return { busy, run };
}
