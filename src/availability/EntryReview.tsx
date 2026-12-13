import { Link } from "react-router";
import type { EntryDraft } from "../lib/availabilityPto";
import { LoadError } from "../RecordControls";
import { entryHours } from "./intervalPreview";
import type { useImpact, useRecurrence } from "./useEntryReview";
export function ImpactPreview({
  impact,
  onLeave,
}: {
  onLeave: (to: string) => void;
  impact: ReturnType<typeof useImpact>;
}) {
  if (!impact.visible) return null;
  const { query } = impact;
  if (query.error)
    return <LoadError message={query.error} onRetry={query.reload} />;
  if (query.loading || query.stale || !query.data)
    return <p role="status">Checking assigned shifts…</p>;
  return (
    <section className="roster-review" aria-live="polite">
      <strong>Affected shifts · {query.data.length}</strong>
      {!query.data.length ? (
        <p>No overlapping shifts in active schedules.</p>
      ) : (
        <>
          <p>
            Review these assignments before approving. Approval leaves every
            shift unchanged.
          </p>
          <ul className="impact-list">
            {query.data.map((a) => (
              <li key={a.id}>
                <Link
                  onClick={(e) => {
                    e.preventDefault();
                    onLeave(e.currentTarget.hash.slice(1));
                  }}
                  to={`/?id=${encodeURIComponent(a.schedule_id)}&assignment=${encodeURIComponent(a.id)}`}
                >
                  {a.actual_start_datetime.replace("T", " ").slice(0, 16)} –{" "}
                  {a.actual_end_datetime.slice(0, 10) ===
                  a.actual_start_datetime.slice(0, 10)
                    ? a.actual_end_datetime.slice(11, 16)
                    : a.actual_end_datetime.replace("T", " ").slice(0, 16)}{" "}
                  · {a.position}
                </Link>
                <small>
                  {a.schedule_name} · {a.status === "draft" ? "Draft" : "Final"}
                </small>
                <Link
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
                    }).toString()
                  }
                >
                  Cover this shift…
                </Link>
              </li>
            ))}
          </ul>
          <small>Save any changes before opening a shift.</small>
        </>
      )}
    </section>
  );
}

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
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
            {weekdays.map((day, i) => (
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
                Uncheck exceptions. Each checked date becomes a separate entry
                you can change later.
              </p>
              <div className="recurrence-dates">
                {matches.map((date) => (
                  <label key={date} className="choice-line">
                    <input
                      type="checkbox"
                      checked={!skip.includes(date)}
                      onChange={(e) =>
                        setSkip(
                          e.target.checked
                            ? skip.filter((d) => d !== date)
                            : [...skip, date],
                        )
                      }
                    />
                    {date}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
