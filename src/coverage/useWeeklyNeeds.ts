import { useState } from "react";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { sundayFirst } from "../lib/calendar";
import {
  readCommandResult,
  type CommandResult,
  type Weekday,
} from "../lib/ipc";
import {
  archiveCoverageItem,
  createCoverageItem,
  listCoverageItems,
  updateCoverageItem,
  type CoverageItem,
  type CoverageTemplate,
  type Position,
} from "../lib/positionsCoverage";
import { isActive } from "../lib/records";
import { errorText } from "../lib/recordFeedback";
import {
  cellKey,
  cellOf,
  fingerprint,
  saveSteps,
  savedLines,
  type DayPlan,
  type Edits,
  type NeedLine,
  type SaveStep,
  type WeekPlans,
} from "./weeklyNeeds";

const noEdits: Edits = new Map();
const noLines: readonly NeedLine[] = [];

/** Why a cell wasn't saved. */
export interface CellFailure {
  readonly key: string;
  readonly message: string;
}
export interface SaveOutcome {
  readonly saved: number;
  readonly failures: readonly CellFailure[];
}

async function readDay(template: CoverageTemplate): Promise<DayPlan> {
  try {
    const items = readCommandResult(
      await listCoverageItems(template.id, "active"),
    );
    return { template, items, error: "" };
  } catch (error) {
    return { template, items: [], error: errorText(error) };
  }
}

function send(step: SaveStep): Promise<CommandResult<CoverageItem>> {
  switch (step.kind) {
    case "create":
      return createCoverageItem(step.data);
    case "update":
      return updateCoverageItem(step.row, step.data);
    case "archive":
      return archiveCoverageItem(step.row);
  }
}

async function runStep(step: SaveStep): Promise<CoverageItem> {
  const result = await send(step);
  if (result.status === "stale_revision")
    throw new Error(
      "It was changed somewhere else. The latest number is loaded now.",
    );
  return readCommandResult(result);
}

/**
 * The normal week and its unsaved changes. The page holds this, so changes
 * stay in place while one of its other views is open.
 */
export function useWeeklyNeeds({
  templates,
  version,
}: {
  templates: readonly CoverageTemplate[] | null;
  /** Goes up with every refresh of the page's records. */
  version: number;
}) {
  const defaults = sundayFirst.map(
    (day) =>
      templates?.find(
        (t) => t.day_type === day && t.is_default && isActive(t),
      ) ?? null,
  );
  const query = useAsyncQuery(
    templates
      ? JSON.stringify([version, defaults.map((t) => t?.id ?? null)])
      : null,
    async () => {
      const days = await Promise.all(
        defaults.map((template) =>
          template ? readDay(template) : Promise.resolve(null),
        ),
      );
      return Object.fromEntries(
        sundayFirst.map((day, i) => [day, days[i] ?? null]),
      ) as WeekPlans;
    },
  );
  // Saved rows count at once. The read that follows a save replaces them.
  const [written, setWritten] = useState<{
    over: WeekPlans;
    week: WeekPlans;
  } | null>(null);
  const week =
    written && written.over === query.data ? written.week : query.data;
  const [edits, setEdits] = useState<Edits>(noEdits);
  const [saving, setSaving] = useState(false);

  const saved: ReadonlyMap<string, readonly NeedLine[]> = week
    ? savedLines(week)
    : new Map<string, readonly NeedLine[]>();
  const savedAt = (key: string) => saved.get(key) ?? noLines;
  // A cell that couldn't be read keeps its change, which can't be compared.
  const changed: Edits = new Map(
    [...edits].filter(
      ([key, edit]) => fingerprint(edit.lines) !== fingerprint(savedAt(key)),
    ),
  );
  /** Cells that someone else saved after they were changed here. */
  const overtaken = [...changed]
    .filter(([key, edit]) => {
      const plan = week?.[cellOf(key).day];
      return plan && !plan.error && edit.base !== fingerprint(savedAt(key));
    })
    .map(([key]) => key);
  const current = new Map(saved);
  for (const [key, edit] of changed) current.set(key, edit.lines);

  function edit(cells: ReadonlyMap<string, readonly NeedLine[]>) {
    if (saving) return;
    setEdits((previous) => {
      const next = new Map(previous);
      for (const [key, lines] of cells) {
        const base = fingerprint(savedAt(key));
        if (fingerprint(lines) === base) next.delete(key);
        else next.set(key, { lines, base });
      }
      return next;
    });
  }

  /** Saves cell by cell. A cell that fails stays changed. */
  async function save(
    positions: ReadonlyMap<string, Position>,
  ): Promise<SaveOutcome> {
    if (!week || !query.data) return { saved: 0, failures: [] };
    const steps = saveSteps(week, changed, positions);
    setSaving(true);
    const failures = new Map<string, string>();
    const rows = new Map<Weekday, CoverageItem[]>();
    for (const step of steps) {
      if (failures.has(step.key)) continue;
      const { day } = cellOf(step.key);
      try {
        const row = await runStep(step);
        const others = (rows.get(day) ?? week[day]?.items ?? []).filter(
          (item) => item.id !== row.id,
        );
        rows.set(day, isActive(row) ? [...others, row] : others);
      } catch (error) {
        failures.set(step.key, errorText(error));
      }
    }
    const next: Record<Weekday, DayPlan | null> = { ...week };
    for (const [day, items] of rows) {
      const plan = week[day];
      if (plan) next[day] = { ...plan, items };
    }
    setWritten({ over: query.data, week: next });
    // Part of a failed cell may be saved. That part is its new start, so the
    // cell doesn't look like someone else changed it.
    const now = savedLines(next);
    setEdits(
      (previous) =>
        new Map(
          [...previous].flatMap(([key, { lines }]) =>
            failures.has(key)
              ? [[key, { lines, base: fingerprint(now.get(key) ?? noLines) }]]
              : [],
          ),
        ),
    );
    setSaving(false);
    return {
      saved: changed.size - failures.size,
      failures: [...failures].map(([key, message]) => ({ key, message })),
    };
  }

  return {
    week,
    saved,
    current,
    changed,
    overtaken,
    saving,
    /** Every day has been read since the last refresh, so a save is safe. */
    ready:
      query.currentData !== null &&
      sundayFirst.every((day) => !query.currentData?.[day]?.error),
    error: query.error,
    reload: query.reload,
    /** A new name arrives after the read that its save started, so it comes
     * from the list of plans and not from that read. */
    planName: (day: Weekday) => {
      const plan = week?.[day]?.template;
      return (templates?.find((t) => t.id === plan?.id) ?? plan)?.name ?? "";
    },
    linesAt: (day: Weekday, positionId: string) =>
      current.get(cellKey({ day, positionId })) ?? noLines,
    edit,
    putBack: () => setEdits(noEdits),
    save,
  };
}

export type WeeklyNeeds = ReturnType<typeof useWeeklyNeeds>;
