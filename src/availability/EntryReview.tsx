import { displayShiftInterval } from "../lib/localDateTime";
import { shortWeekdays } from "../lib/calendar";
import { positionWithSlot } from "../lib/board";
import { memo, useMemo } from "react";
import { Link } from "react-router";
import type { EntryDraft } from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { LoadError } from "../RecordControls";
import {
  approvedWindows,
  entryHours,
  overlappingCoworkers,
} from "./intervalPreview";
import type { useImpact, useRecurrence } from "./useEntryReview";
export function ImpactPreview({
  impact,
  data,
  editedId,
  employees,
  onLeave,
}: {
  onLeave: (to: string) => void;
  impact: ReturnType<typeof useImpact>;
  data: EntryDraft;
  editedId: string | undefined;
  employees: readonly Employee[];
}) {
  const { query, approved } = impact;
  const windows = useMemo(() => {
    if (!approved.currentData) return null;
    const active = new Set(
      employees
        .filter((e) => !e.archived_at && e.active_status === "active")
        .map((e) => e.id),
    );
    return approvedWindows(approved.currentData, (id) => active.has(id));
  }, [employees, approved.currentData]);
  if (!impact.visible) return null;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  if (!query.currentData)
    return <p role="status">Checking shifts and possible replacements…</p>;
  const count =
    impact.coworkerCount ??
    (windows && overlappingCoworkers(data, windows, editedId));
  return (
    <section className="roster-review" aria-live="polite">
      {approved.error ? (
        <LoadError message={approved.error} onRetry={approved.reload} />
      ) : count === null ? (
        <p>Checking approved PTO…</p>
      ) : (
        <p className="field-help">
          {count} {count === 1 ? "coworker has" : "coworkers have"} overlapping
          approved PTO.
        </p>
      )}
      <AffectedShifts
        shifts={query.currentData.shifts}
        labels={impact.labels}
        employeeId={data.employee_id}
        employees={employees}
        onLeave={onLeave}
      />
    </section>
  );
}

// Notes and approval status do not change the replacement review.
const AffectedShifts = memo(function AffectedShifts({
  shifts,
  labels,
  employeeId,
  employees,
  onLeave,
}: {
  shifts: NonNullable<ReturnType<typeof useImpact>["query"]["data"]>["shifts"];
  labels: ReadonlyMap<string, string>;
  employeeId: string;
  employees: readonly Employee[];
  onLeave: (to: string) => void;
}) {
  const names = new Map(employees.map((e) => [e.id, e.display_name]));
  const withoutCover = shifts.filter((a) => a.replacements?.count === 0).length;
  return (
    <>
      <strong>Affected shifts · {shifts.length}</strong>
      {!shifts.length ? (
        <p>No overlapping shifts in active schedules.</p>
      ) : (
        <>
          {withoutCover > 0 && (
            <strong className="tag tag-warn">
              {withoutCover} with no replacement
            </strong>
          )}
          <p>
            Approval leaves shifts unchanged. Options are checked separately on
            each roster and checked again when assigning.
          </p>
          <ul className="impact-list">
            {shifts.map((a) => {
              const roster = labels.get(a.schedule_id) ?? "Schedule";
              const shift =
                displayShiftInterval(a) + " · " + positionWithSlot(a);
              return (
                <li key={a.id}>
                  <Link
                    aria-label={shift + " · " + roster}
                    onClick={(e) => {
                      e.preventDefault();
                      onLeave(e.currentTarget.hash.slice(1));
                    }}
                    to={`/?id=${encodeURIComponent(a.schedule_id)}&assignment=${encodeURIComponent(a.id)}`}
                  >
                    {shift}
                  </Link>
                  <small>{roster}</small>
                  {a.locked ? (
                    <strong>Locked · Unlock before replacing</strong>
                  ) : !a.replacements ? (
                    <strong>
                      This review exceeds the analysis limit. Check the shift
                      directly.
                    </strong>
                  ) : a.replacements.count === 0 ? (
                    <strong className="tag tag-warn">
                      No eligible replacement
                    </strong>
                  ) : (
                    <details>
                      <summary>
                        {a.replacements.count} possible{" "}
                        {a.replacements.count === 1
                          ? "replacement"
                          : "replacements"}
                      </summary>
                      <ul>
                        {a.replacements.preview.map((option) => (
                          <li key={option.employee_id}>
                            {names.get(option.employee_id) ?? "Employee"}
                            {option.review && " · Review rules"}
                            {option.shared && " · Shared"}
                          </li>
                        ))}
                      </ul>
                      {a.replacements.count > a.replacements.preview.length && (
                        <small>
                          Showing {a.replacements.preview.length}. Open the
                          shift for the full list.
                        </small>
                      )}
                    </details>
                  )}
                  {!!a.replacements?.shared && (
                    <span className="tag tag-warn">
                      {a.replacements.shared} also listed for overlapping shifts
                    </span>
                  )}
                  <Link
                    aria-label={"Cover this shift · " + shift + " · " + roster}
                    onClick={(e) => {
                      e.preventDefault();
                      onLeave(e.currentTarget.hash.slice(1));
                    }}
                    to={
                      "/?" +
                      new URLSearchParams({
                        id: a.schedule_id,
                        open: "calloff",
                        assignment: a.id,
                        absent: employeeId,
                      }).toString()
                    }
                  >
                    Cover this shift…
                  </Link>
                </li>
              );
            })}
          </ul>
          <small>Save any changes before opening a shift.</small>
        </>
      )}
    </>
  );
});

export function Recurrence({
  series,
  data,
}: {
  series: ReturnType<typeof useRecurrence>;
  data: EntryDraft;
}) {
  if (!("entry_type" in data)) return null;
  const { active, days, matches, skip, selected, setRepeat, setDays, setSkip } =
    series;
  return (
    <>
      <label className="choice-line">
        <input
          type="checkbox"
          checked={active}
          onChange={(e) => setRepeat(e.target.checked)}
        />
        Repeat on selected weekdays
      </label>
      {active && (
        <div className="roster-review">
          <div className="weekday-choices" role="group" aria-label="Repeat on">
            {shortWeekdays.map((day, i) => (
              <button
                key={day}
                className="btn btn-sm"
                type="button"
                aria-pressed={days.includes(i)}
                onClick={() =>
                  setDays((current) =>
                    current.includes(i)
                      ? current.filter((d) => d !== i)
                      : [...current, i],
                  )
                }
              >
                {day}
              </button>
            ))}
          </div>
          {!matches ? (
            <p role="alert">Choose a range of up to 370 days.</p>
          ) : (
            <>
              <strong role="status">
                {selected?.length} {selected?.length === 1 ? "date" : "dates"} ·{" "}
                {entryHours(data)}
              </strong>
              <p className="field-help">
                Uncheck exceptions. You can edit one saved date or change it and
                the following dates together.
              </p>
              <RecurrenceDates
                matches={matches}
                skip={skip}
                setSkip={setSkip}
              />
            </>
          )}
        </div>
      )}
    </>
  );
}

// Editing notes or hours leaves the (potentially year-long) date list intact.
const RecurrenceDates = memo(function RecurrenceDates({
  matches,
  skip,
  setSkip,
}: Pick<ReturnType<typeof useRecurrence>, "skip" | "setSkip"> & {
  matches: string[];
}) {
  return (
    <div className="recurrence-dates">
      {matches.map((date) => (
        <label key={date} className="choice-line">
          <input
            type="checkbox"
            checked={!skip.has(date)}
            onChange={(e) => {
              const next = new Set(skip);
              if (e.target.checked) next.delete(date);
              else next.add(date);
              setSkip(next);
            }}
          />
          {date}
        </label>
      ))}
    </div>
  );
});
