import { useCallback, useState } from "react";
import { useRecordMutation } from "../hooks/useRecordMutation";
import {
  archiveEntry,
  entryData,
  getEntry,
  saveEntry,
  type AvailabilityType,
  type Entry,
  type EntryDraft,
  type Occurrence,
} from "../lib/availabilityPto";

export function newEntry(
  kind: "availability" | "pto",
  type: AvailabilityType,
  employeeId: string,
  start: string,
  end: string,
): EntryDraft {
  const base = {
    employee_id: employeeId,
    start_date: start,
    end_date: end,
    is_full_day: true,
    start_time: null,
    end_time: null,
    active_status: "active" as const,
    notes: null,
  };
  return kind === "availability"
    ? { ...base, entry_type: type }
    : { ...base, status: "requested" };
}

export function useEntryEditor(refresh: () => void) {
  const [draft, setDraft] = useState<{
    row: Entry | null;
    data: EntryDraft;
  } | null>(null);
  const [confirmation, setConfirmation] = useState<Entry | null>(null);
  const mutation = useRecordMutation();
  const { run, setFeedback } = mutation;
  const open = useCallback(
    (row: Entry | null, data: EntryDraft) => {
      setDraft({ row, data });
      setFeedback(null);
    },
    [setFeedback],
  );

  function close() {
    setDraft(null);
    setFeedback(null);
  }

  function show(row: Entry) {
    setDraft({ row, data: entryData(row) });
    refresh();
  }

  function reload() {
    const row = draft?.row;
    if (row)
      void run(() => getEntry(row), {
        success: "Loaded the latest saved version.",
        onSuccess: show,
      });
  }

  function save(
    data: EntryDraft,
    dates?: readonly string[],
    following?: readonly Occurrence[],
  ) {
    const series = following ?? dates;
    const label = "entry_type" in data ? "Availability" : "PTO";
    void run(() => saveEntry(draft?.row ?? null, data, dates, following), {
      success: series
        ? `${following ? "Updated" : "Saved"} availability for ${series.length} ${series.length === 1 ? "date" : "dates"}.`
        : `${label} entry saved.`,
      onSuccess: (saved) => {
        if (!series) return show(saved);
        close();
        refresh();
      },
    });
  }

  function archive() {
    if (!confirmation) return;
    void run(() => archiveEntry(confirmation), {
      success:
        "entry_type" in confirmation
          ? "Availability entry archived."
          : "PTO entry archived.",
      onSuccess: () => {
        setConfirmation(null);
        close();
        refresh();
      },
      onFailure: () => setConfirmation(null),
    });
  }
  return {
    ...mutation,
    draft,
    open,
    close,
    reload,
    save,
    confirmation,
    setConfirmation,
    archive,
  };
}
