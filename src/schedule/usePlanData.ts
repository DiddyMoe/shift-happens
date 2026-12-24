import { useEffect, useEffectEvent, useMemo, useState } from "react";
import { useOtherScreenChanges } from "../hooks/useOtherScreenChanges";
import { indexAssignments } from "../lib/board";
import { listEmployees } from "../lib/employees";
import { getSettings, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
import { getHistory, type EditorOutcome } from "../lib/scheduleEditor";
import {
  listAssignments,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { shiftsBeside } from "./besideShifts";

// History and schedule share a database snapshot. The potentially large
// assignment list is read outside the write coordinator at that revision.
// A neighboring schedule that cannot be read does not keep this one closed.
async function readEditor(scheduleId: string, signal: AbortSignal) {
  const { schedule, ...history } = readCommandResult(
    await getHistory(scheduleId),
  );
  signal.throwIfAborted();
  const [rows, beside] = await Promise.all([
    listAssignments(scheduleId, undefined, schedule.revision).then(
      readCommandResult,
    ),
    shiftsBeside(schedule).then(
      (shifts) => ({ shifts, error: "" }),
      (error: unknown) => ({ shifts: [], error: errorText(error) }),
    ),
  ]);
  return { schedule, history, rows, beside };
}

async function readPlan(scheduleId: string, signal: AbortSignal) {
  const [editor, employees, settings] = await Promise.all([
    readEditor(scheduleId, signal),
    listEmployees("active", null, "", { omit_notes: true }),
    getSettings(),
  ]);
  return {
    ...editor,
    employees: readCommandResult(employees),
    policy: policyFromSettings(readCommandResult(settings)),
  };
}

type LoadedPlan = Awaited<ReturnType<typeof readPlan>> & { refresh: number };

/** A workspace keeps the previous board visible during a reload. Candidate
 * decisions and validation must wait for the new roster and policy together. */
export function usePlanData(
  /** Null reads nothing. */
  scheduleId: string | null,
  onStart: () => void,
  onLoaded: (rows: readonly Assignment[]) => void,
) {
  const [refresh, setRefresh] = useState(0);
  const [loaded, setLoaded] = useState<LoadedPlan | null>(null);
  const [failure, setFailure] = useState<{
    refresh: number;
    message: string;
  } | null>(null);
  const started = useEffectEvent(onStart);
  const received = useEffectEvent(onLoaded);
  const reload = () => setRefresh((value) => value + 1);
  useOtherScreenChanges(reload);

  useEffect(() => {
    if (scheduleId === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      started();
      try {
        const plan = await readPlan(scheduleId!, signal);
        if (signal.aborted) return;
        received(plan.rows);
        setLoaded({ refresh, ...plan });
        setFailure(null);
      } catch (error) {
        if (signal.aborted) return;
        setLoaded(null);
        setFailure({ refresh, message: errorText(error) });
      }
    }
    void load();
    return () => controller.abort();
  }, [scheduleId, refresh]);

  const rows = loaded?.rows;
  const employees = loaded?.employees;
  const beside = loaded?.beside;
  const roster = useMemo(
    () =>
      rows && employees && beside
        ? indexAssignments(rows, employees, beside.shifts)
        : null,
    [rows, employees, beside],
  );
  const detail = useMemo(
    () =>
      loaded?.schedule.id === scheduleId && roster
        ? {
            schedule: loaded.schedule,
            history: loaded.history,
            policy: loaded.policy,
            roster,
            besideError: loaded.beside.error,
          }
        : null,
    [loaded, roster, scheduleId],
  );

  function applyEdit(expectedRevision: number, data: EditorOutcome) {
    // Edits return every changed slot in the transaction. Slot ordering and
    // weekday labels are immutable. Never replace a newer load with a late edit.
    setLoaded((current) => {
      if (
        !current ||
        current.schedule.id !== data.schedule.id ||
        current.schedule.revision !== expectedRevision
      )
        return current;
      const { schedule, history, assignment, secondary_assignment } = data;
      const changed = new Map(
        [
          assignment,
          ...(secondary_assignment ? [secondary_assignment] : []),
          ...(data.replay?.rebuild?.other_assignments ?? []),
        ].map((row) => [row.id, row]),
      );
      const rows = current.rows.map((item) => {
        const saved = changed.get(item.id);
        return saved
          ? { ...saved, operational_day_label: item.operational_day_label }
          : item;
      });
      return { ...current, schedule, history, rows };
    });
  }

  function finalize(schedule: Schedule, historyUnavailable?: boolean) {
    setLoaded((current) =>
      current?.schedule.id === schedule.id
        ? {
            ...current,
            schedule,
            history: {
              undo: null,
              redo: null,
              undo_count: 0,
              redo_count: 0,
              unavailable: historyUnavailable ?? current.history.unavailable,
            },
          }
        : current,
    );
  }

  const ready = detail !== null && loaded?.refresh === refresh;
  return {
    detail,
    currentRefresh: ready ? refresh : null,
    loading: scheduleId !== null && !ready && failure?.refresh !== refresh,
    error: failure?.message ?? "",
    reload,
    applyEdit,
    finalize,
  };
}
