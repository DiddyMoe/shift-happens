import { useMemo, useState } from "react";
import { useRecordMutation } from "../hooks/useRecordMutation";
import { useAnnouncement } from "../lib/announce";
import type { AttentionSummary } from "../lib/attentionSignals";
import { entryData, updatePto, type PtoEntry } from "../lib/availabilityPto";

/** "requested" is a decision that was undone here. */
type Status = "requested" | "approved" | "denied";
export interface RequestRow {
  readonly entry: PtoEntry;
  readonly employeeName: string;
  readonly status: Status;
}

const spoken: Record<Status, string> = {
  approved: "Approved time off for",
  denied: "Denied time off for",
  requested: "Waiting again: time off for",
};

/** Approve, deny and undo. Each decided request keeps its place and its own
 * Undo until the page closes, and a decision shows at once instead of waiting
 * for the summary to load again. */
export function useRequestDecisions(pending: AttentionSummary["pendingPto"]) {
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  /** In the order they were made. */
  const [decisions, setDecisions] = useState<ReadonlyMap<string, RequestRow>>(
    new Map(),
  );
  const latest = [...decisions.values()].at(-1);
  useAnnouncement(
    latest ? `${spoken[latest.status]} ${latest.employeeName}.` : null,
    "polite",
    latest,
  );

  const rows = useMemo(() => {
    const merged = new Map<string, RequestRow>(
      pending.map(({ entry, employeeName }) => [
        entry.id,
        { entry, employeeName, status: "requested" },
      ]),
    );
    for (const [id, made] of decisions) {
      const listed = merged.get(id);
      // A list read before the decision still has the older revision.
      if (!listed || listed.entry.revision <= made.entry.revision)
        merged.set(id, made);
    }
    return [...merged.values()].sort(
      (a, b) =>
        a.entry.start_date.localeCompare(b.entry.start_date) ||
        a.employeeName.localeCompare(b.employeeName) ||
        a.entry.id.localeCompare(b.entry.id),
    );
  }, [pending, decisions]);

  function change(row: RequestRow, status: Status, onSaved: () => void) {
    void run(() => updatePto(row.entry, { ...entryData(row.entry), status }), {
      // The row itself says what was decided.
      success: null,
      onSuccess: (entry) => {
        setDecisions((current) => {
          const next = new Map(current);
          next.delete(entry.id);
          next.set(entry.id, { ...row, entry, status });
          return next;
        });
        onSaved();
      },
    });
  }

  /** Drops what this page remembers, of one request or of all, so the list
   * shows what is saved. */
  function forget(id?: string) {
    setDecisions((current) =>
      id === undefined
        ? new Map()
        : new Map([...current].filter(([key]) => key !== id)),
    );
    setFeedback(null);
  }

  return {
    rows,
    busy,
    feedback,
    forget,
    change,
    /** The last decision that is still in effect, for the Z key. */
    lastDecided: [...decisions.values()]
      .filter((row) => row.status !== "requested")
      .at(-1),
  };
}
