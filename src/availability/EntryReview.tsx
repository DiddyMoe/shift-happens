import { displayShiftInterval } from "../lib/localDateTime";
import {
  displayFriendlyDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { shortWeekdays } from "../lib/calendar";
import { positionWithSlot } from "../lib/board";
import { memo, useMemo } from "react";
import { Link } from "react-router";
import type { EntryDraft } from "../lib/availabilityPto";
import type { Employee } from "../lib/employees";
import { isActive } from "../lib/records";
import { scheduleHref } from "../lib/schedules";
import { LoadError } from "../RecordControls";
import { useAnnouncement } from "../lib/announce";
import {
  approvedWindows,
  entryHours,
  intervalPreview,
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
    const active = new Set(employees.filter(isActive).map((e) => e.id));
    return approvedWindows(approved.currentData, (id) => active.has(id));
  }, [employees, approved.currentData]);
  const shifts = impact.visible ? query.currentData?.shifts : undefined;
  const count = shifts
    ? (impact.coworkerCount ??
      (windows && overlappingCoworkers(data, windows, editedId)))
    : null;
  useAnnouncement(shifts ? impactSummary(shifts, count, !!approved.error) : "");
  const checking =
    !impact.visible || query.error
      ? ""
      : !shifts
        ? "Checking shifts and possible replacements…"
        : count === null && !approved.error
          ? "Checking approved time off…"
          : "";
  useAnnouncement(checking);
  if (!impact.visible) return null;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  if (!query.currentData) return <p>{checking}</p>;
  return (
    <section className="roster-review">
      <div className="impact-overlap-row">
        {approved.error ? (
          <LoadError message={approved.error} onRetry={approved.reload} />
        ) : count === null ? (
          <span className="summary-line">{checking}</span>
        ) : (
          <span className={count > 0 ? "tag tag-warn" : "tag tag-ok"}>
            {count === 0
              ? "No coworker is off then"
              : `${count} ${count === 1 ? "coworker" : "coworkers"} off at the same time`}
          </span>
        )}
      </div>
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

/** One spoken line for the review below; waits for the count of coworkers off. */
function impactSummary(
  shifts: NonNullable<ReturnType<typeof useImpact>["query"]["data"]>["shifts"],
  coworkers: number | null,
  overlapFailed: boolean,
) {
  if (coworkers === null && !overlapFailed) return "";
  const overlap =
    coworkers === null
      ? ""
      : coworkers === 0
        ? "No coworker is off then. "
        : `${coworkers} ${coworkers === 1 ? "coworker" : "coworkers"} off at the same time. `;
  const withoutCover = shifts.filter((a) => a.replacements?.count === 0).length;
  return `${overlap}${shifts.length} affected ${shifts.length === 1 ? "shift" : "shifts"}${withoutCover > 0 ? `, ${withoutCover} with no replacement` : ""}.`;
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
      <div className="impact-head">
        <strong>Affected shifts · {shifts.length}</strong>
        {withoutCover > 0 && (
          <strong className="tag tag-warn">
            {withoutCover} with no replacement
          </strong>
        )}
      </div>
      {!shifts.length ? (
        <p className="field-help">No overlapping shifts in active schedules.</p>
      ) : (
        <>
          <p className="field-help">
            Approval leaves shifts unchanged. Options are checked separately on
            each roster and checked again when assigning.
          </p>
          <ul className="impact-list">
            {shifts.map((a) => {
              const roster = labels.get(a.schedule_id) ?? "Schedule";
              const shift =
                displayShiftInterval(a) + " · " + positionWithSlot(a);
              return (
                <li key={a.id} className="impact-item">
                  <div className="impact-item-head">
                    <div className="impact-item-title">
                      <Link
                        aria-label={shift + " · " + roster}
                        onClick={(e) => {
                          e.preventDefault();
                          onLeave(e.currentTarget.hash.slice(1));
                        }}
                        to={`${scheduleHref(a.schedule_id)}&assignment=${encodeURIComponent(a.id)}`}
                      >
                        {shift}
                      </Link>
                      <small>{roster}</small>
                    </div>
                    <Link
                      className="btn btn-sm impact-cover-btn"
                      aria-label={
                        "Cover this shift · " + shift + " · " + roster
                      }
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
                      Cover…
                    </Link>
                  </div>
                  <div className="impact-item-meta">
                    {a.locked ? (
                      <span className="tag tag-warn">
                        Locked · Unlock before replacing
                      </span>
                    ) : !a.replacements ? (
                      <span className="tag tag-muted">
                        Exceeds review limit · Check shift directly
                      </span>
                    ) : a.replacements.count === 0 ? (
                      <strong className="tag tag-warn">
                        No eligible replacement
                      </strong>
                    ) : (
                      <span className="tag tag-ok">
                        {a.replacements.count} possible{" "}
                        {a.replacements.count === 1
                          ? "replacement"
                          : "replacements"}
                      </span>
                    )}
                    {!!a.replacements?.shared && (
                      <span className="tag tag-warn">
                        {a.replacements.shared} shared across overlapping shifts
                      </span>
                    )}
                  </div>
                  {!a.locked && a.replacements && a.replacements.count > 0 && (
                    <details className="impact-replacements">
                      <summary>
                        View{" "}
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

const RANGE_LIMIT = "Choose a range of up to 370 days.";

export function Recurrence({
  series,
  data,
}: {
  series: ReturnType<typeof useRecurrence>;
  data: EntryDraft;
}) {
  const { active, days, matches, skip, selected, setRepeat, setDays, setSkip } =
    series;
  const noDates =
    !data.start_date || !data.end_date || data.start_date > data.end_date;
  const noHours =
    !data.is_full_day &&
    (!data.start_time || !data.end_time || data.start_time === data.end_time);
  // Without dates or hours, the preview says what to choose.
  const summary = !matches
    ? RANGE_LIMIT
    : noDates
      ? intervalPreview(data)
      : `${selected?.length} ${selected?.length === 1 ? "date" : "dates"} · ${noHours ? intervalPreview(data) : entryHours(data)}`;
  useAnnouncement("entry_type" in data && active ? summary : "");
  if (!("entry_type" in data)) return null;
  // `skip` also keeps dates that another range or weekday left out.
  const skipped = matches?.filter((date) => skip.has(date)).length ?? 0;
  return (
    <>
      <label className="choice-line">
        <input
          type="checkbox"
          checked={active}
          onChange={(e) => {
            const checked = e.target.checked;
            setRepeat(checked);
            if (checked && days.length === 0) {
              const parsed = parseLocalDate(data.start_date);
              if (parsed.ok) setDays([localWeekday(parsed.value)]);
            }
          }}
        />
        Repeat on selected weekdays
      </label>
      {active && (
        <div className="roster-review">
          <div className="weekday-choices-bar">
            <div
              className="weekday-choices"
              role="group"
              aria-label="Repeat on"
            >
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
            <div className="cluster" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => setDays([1, 2, 3, 4, 5])}
              >
                Mon–Fri
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => setDays([0, 6])}
              >
                Weekends
              </button>
            </div>
          </div>
          {!matches || noDates ? (
            <p>{summary}</p>
          ) : (
            <>
              <strong>{summary}</strong>
              <p className="field-help">
                Uncheck exceptions. You can edit one saved date or change it and
                the following dates together.
              </p>
              <details className="recurrence-dates-disclosure">
                <summary>
                  Exclude specific dates
                  {skipped > 0 ? ` (${skipped} skipped)` : ""}
                </summary>
                <RecurrenceDates
                  matches={matches}
                  skip={skip}
                  setSkip={setSkip}
                />
              </details>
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
          {displayFriendlyDate(date)}
        </label>
      ))}
    </div>
  );
});
