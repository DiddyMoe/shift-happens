import { useMemo, useState } from "react";
import { previousDate } from "../availability/intervalPreview";
import { useCommandQuery } from "../hooks/useCommandQuery";
import {
  assignmentsInRange,
  boardShiftClock,
  positionWithSlot,
} from "../lib/board";
import { formatHours } from "../lib/duration";
import { desktopInvoke } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import type { Assignment, Schedule } from "../lib/schedules";
import type { Finding, ValidationResult } from "../lib/validation";
import { LoadError } from "../RecordControls";

interface Opening {
  employee_id: string;
  assignment_id: string;
  status: "eligible" | "requires_confirmation";
  remaining: number;
}
interface Page {
  checked: number;
  total: number;
  matches: Opening[];
}
interface Period {
  start: string;
  end: string;
  people: Map<string, Finding>;
}

export function Shortfalls({
  shortfalls,
  result,
  employeeNames,
  assignments,
  schedule,
  onOpenAssignment,
  returnFocus,
}: {
  shortfalls: readonly Finding[];
  result: ValidationResult;
  employeeNames: ReadonlyMap<string, string>;
  assignments: readonly Assignment[];
  schedule: Schedule | null;
  onOpenAssignment: (focus: string, id: string, employeeId: string) => void;
  returnFocus: string | null;
}) {
  const [, initialPeriod, initialOffset, returnEmployee] =
    returnFocus?.split(":") ?? [];
  const [selection, setSelection] = useState({
    period: initialPeriod,
    offset: Number(initialOffset) || 0,
  });
  const [pageHistory, setPageHistory] = useState<number[]>([]);
  // Expand the returning employee so a match past the first three can take focus.
  const [expandedStaff, setExpandedStaff] = useState<ReadonlySet<string>>(
    () => new Set(returnEmployee ? [returnEmployee] : []),
  );
  const { periods, keys, key, group, people, openings, locked } =
    useMemo(() => {
      const periods = new Map<string, Period>();
      for (const finding of shortfalls) {
        const { period_start: start, period_end_exclusive: end } =
          finding.context;
        if (
          !finding.employee_id ||
          typeof start !== "string" ||
          typeof end !== "string"
        )
          continue;
        const key = start + "/" + end;
        const period = periods.get(key) ?? {
          start,
          end,
          people: new Map<string, Finding>(),
        };
        period.people.set(finding.employee_id, finding);
        periods.set(key, period);
      }
      const keys = [...periods.keys()].sort();

      const key =
        selection.period && periods.has(selection.period)
          ? selection.period
          : keys[0];
      const group = key ? periods.get(key) : undefined;
      const people = [...(group?.people.keys() ?? [])].sort((a, b) =>
        (employeeNames.get(a) ?? a).localeCompare(employeeNames.get(b) ?? b),
      );

      const openings = new Map<string, Assignment>();
      let locked = 0;
      if (group)
        for (const row of assignmentsInRange(
          assignments,
          group.start,
          previousDate(group.end),
        )) {
          if (!row.open_shift || row.assigned_employee_id) continue;
          if (row.locked) locked++;
          else openings.set(row.id, row);
        }
      return { periods, keys, key, group, people, openings, locked };
    }, [assignments, shortfalls, selection.period, employeeNames]);
  const offset =
    selection.period === key && selection.offset < openings.size
      ? selection.offset
      : 0;
  const editable = schedule?.status === "draft" && !schedule.archived_at;
  const request =
    group && editable && openings.size && result.complete
      ? {
          schedule_id: schedule.id,
          expected_revision: schedule.revision,
          employee_ids: people,
          period_start: group.start,
          period_end_exclusive: group.end,
          offset,
        }
      : null;
  const query = useCommandQuery(request ? JSON.stringify(request) : null, () =>
    desktopInvoke<Page>("get_shortfall_matches", { request }),
  );
  const page = query.currentData;
  const partial = page && (offset > 0 || page.checked < page.total);
  const matches = new Map<string, Opening[]>();
  for (const match of page?.matches ?? []) {
    const list = matches.get(match.employee_id) ?? [];
    list.push(match);
    matches.set(match.employee_id, list);
  }
  // A recheck stops at the same output limit, so show what was found.
  if (!result.complete && !result.truncated)
    return (
      <p className="notice notice-error">
        Recheck the schedule to finish evaluating minimums.
      </p>
    );
  if (!group)
    return (
      <p className="muted">
        {result.truncated
          ? "The issue list is incomplete."
          : "No shortfalls in complete periods."}
      </p>
    );
  return (
    <div className="stack">
      {result.truncated && (
        <p className="notice notice-warn">
          Only shortfalls from the displayed findings are included.
        </p>
      )}
      <label>
        Minimum period
        <select
          value={key}
          onChange={(e) => {
            setPageHistory([]);
            setSelection({ period: e.target.value, offset: 0 });
          }}
        >
          {keys.map((k) => {
            const period = periods.get(k)!;
            return (
              <option value={k} key={k}>
                {displayLocalDate(period.start)} –{" "}
                {displayLocalDate(previousDate(period.end))} (
                {period.people.size})
              </option>
            );
          })}
        </select>
      </label>
      <p className="field-help" role="status">
        {!editable
          ? "Open a draft to review possible assignments."
          : !openings.size
            ? locked
              ? "All openings in this period are locked."
              : "No open shifts in this period."
            : query.loading
              ? "Checking open shifts against assignment rules…"
              : page && (
                  <>
                    {" "}
                    {partial
                      ? `Openings ${offset + 1}–${offset + page.checked} of ${page.total}. `
                      : ""}
                    {page.matches.length
                      ? "Choose a match to review it before assigning. Each option is evaluated separately."
                      : partial
                        ? "No suitable matches on this page."
                        : "No suitable openings for this group."}
                  </>
                )}
      </p>
      {query.error && (
        <LoadError message={query.error} onRetry={query.reload} />
      )}
      {page && partial && (
        <div className="cluster">
          <button
            type="button"
            className="btn btn-sm"
            disabled={!offset}
            onClick={() => {
              setPageHistory([]);
              setSelection({ period: key, offset: 0 });
            }}
          >
            First
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!offset}
            onClick={() => {
              const prevOffset =
                pageHistory.length > 0
                  ? pageHistory[pageHistory.length - 1]!
                  : Math.max(0, offset - Math.max(1, page.checked));
              setPageHistory((h) => h.slice(0, -1));
              setSelection({ period: key, offset: prevOffset });
            }}
          >
            ‹ Previous
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={!page.checked || offset + page.checked >= page.total}
            onClick={() => {
              setPageHistory((h) => [...h, offset]);
              setSelection({ period: key, offset: offset + page.checked });
            }}
          >
            Next ›
          </button>
        </div>
      )}
      <ul className="ruled-list">
        {people.map((id) => {
          const { metric, total, threshold, shortfall } =
            group.people.get(id)!.context;
          const amount = (n: unknown) =>
            metric === "paid_minutes"
              ? formatHours(Number(n))
              : `${Number(n)} shift${n === 1 ? "" : "s"}`;
          const totalNum = Number(total) || 0;
          const thresholdNum = Math.max(1, Number(threshold) || 1);
          const pct = Math.min(
            100,
            Math.round((totalNum / thresholdNum) * 100),
          );
          const sortedList = [...(matches.get(id) ?? [])].sort(
            (a, b) =>
              a.status.localeCompare(b.status) || a.remaining - b.remaining,
          );
          const isExpanded = expandedStaff.has(id);
          const visibleMatches = isExpanded
            ? sortedList
            : sortedList.slice(0, 3);
          const hiddenCount = sortedList.length - visibleMatches.length;
          return (
            <li key={id} className="shortfall-card">
              <div className="shortfall-head">
                <strong>{employeeNames.get(id) ?? "Unknown employee"}</strong>
                <span className="tag tag-warn display">
                  −{amount(shortfall)} ({amount(total)} / {amount(threshold)})
                </span>
              </div>
              <div className="shortfall-track" aria-hidden="true">
                <div className="shortfall-bar" style={{ width: `${pct}%` }} />
              </div>
              {page && !sortedList.length && page.matches.length > 0 && (
                <p className="field-help">
                  {partial ? "No match on this page." : "No suitable opening."}
                </p>
              )}
              {visibleMatches.map((m) => {
                const row = openings.get(m.assignment_id);
                if (!row) return null;
                const focus =
                  "minimum:" + key + ":" + offset + ":" + id + ":" + row.id;
                const clean = m.status === "eligible";
                return (
                  <button
                    key={row.id}
                    type="button"
                    className="minimum-match"
                    autoFocus={returnFocus === focus}
                    data-finding-id={focus}
                    onClick={() => onOpenAssignment(focus, row.id, id)}
                  >
                    <strong>
                      {positionWithSlot(row)} ·{" "}
                      {displayLocalDate(row.schedule_date)} ·{" "}
                      {boardShiftClock(row)}
                    </strong>
                    <span className="shortfall-match-meta">
                      <span className={`tag ${clean ? "tag-ok" : "tag-warn"}`}>
                        {clean ? "✓ Eligible" : "▲ Needs confirmation"}
                      </span>
                      <span>
                        {m.remaining
                          ? amount(m.remaining) + " still needed"
                          : "Meets minimum"}{" "}
                        →
                      </span>
                    </span>
                  </button>
                );
              })}
              {sortedList.length > 3 && (
                <button
                  type="button"
                  className="btn-link shortfall-more-btn"
                  onClick={() =>
                    setExpandedStaff((prev) => {
                      const next = new Set(prev);
                      if (next.has(id)) next.delete(id);
                      else next.add(id);
                      return next;
                    })
                  }
                >
                  {isExpanded
                    ? "Show fewer openings"
                    : `Show ${hiddenCount} more ${hiddenCount === 1 ? "opening" : "openings"}`}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
