import { Fragment } from "react";
import type { CollisionPreview } from "../lib/holidays";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { useAnnouncement } from "../lib/announce";

/** Dates in the year that more than one active holiday falls on. */
export function CollisionList({
  year,
  collisions,
  disabled = false,
  onSelectHoliday,
}: {
  year: number;
  collisions: CollisionPreview;
  disabled?: boolean | undefined;
  onSelectHoliday?: ((holidayId: string) => void) | undefined;
}) {
  const count = collisions.collision_count;
  const unlisted = collisions.omitted_diagnostic_count;
  const summary = `${count} ${count === 1 ? "date has" : "dates have"} more than one active holiday. Resolve each before generating a schedule.`;
  useAnnouncement(count === 0 ? `No collisions in ${year}` : summary);
  return (
    <section className="hol-collision-block" aria-labelledby="collisions-title">
      <h2 id="collisions-title" className="visually-hidden">
        Holiday collisions
      </h2>
      {count === 0 ? (
        <span className="tag tag-ok">✓ No collisions in {year}</span>
      ) : (
        <div className="notice notice-warn">
          <p>
            <span className="display">{count}</span>{" "}
            {count === 1 ? "date has" : "dates have"} more than one active
            holiday. Resolve each before generating a schedule.
          </p>
          <ul className="bullets hol-collisions">
            {collisions.collisions.map((c) => (
              <li key={c.date}>
                <strong className="display">
                  {displayLocalDateWithWeekday(c.date)}
                </strong>
                :{" "}
                {c.holidays.map((h, i) => (
                  <Fragment key={h.id}>
                    {i > 0 && ", "}
                    {onSelectHoliday ? (
                      <button
                        type="button"
                        className="btn-link"
                        disabled={disabled}
                        onClick={() => onSelectHoliday(h.id)}
                      >
                        {h.name}
                      </button>
                    ) : (
                      h.name
                    )}
                  </Fragment>
                ))}
                {c.omitted_source_id_count > 0 &&
                  ` and ${c.omitted_source_id_count} more`}
              </li>
            ))}
          </ul>
          {unlisted > 0 && (
            <p>
              {unlisted} more {unlisted === 1 ? "date isn’t" : "dates aren’t"}{" "}
              listed. Resolve these first, then check again.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
