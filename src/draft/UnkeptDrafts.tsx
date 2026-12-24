import { Link } from "react-router";
import { focusNearestHeading } from "../lib/focusNearestHeading";
import { announce } from "../lib/announce";
import type { Schedule } from "../lib/schedules";
import { periodLabel, periodOf } from "../year/yearPlan";
import { forgetUnkept, useUnkeptDrafts } from "./unkeptDrafts";

/** Drafts that were built and then left without keeping or discarding them. */
export function UnkeptDrafts({
  schedules,
}: {
  schedules: readonly Schedule[];
}) {
  return useUnkeptDrafts(schedules).map((schedule) => {
    const dates = periodLabel(periodOf(schedule));
    return (
      <div key={schedule.id} className="notice notice-warn is-dismissible">
        <p>The new draft for {dates} is not kept or discarded yet.</p>
        <div className="cluster">
          <Link
            className="btn btn-sm"
            to={`/?open=generate&id=${encodeURIComponent(schedule.id)}`}
            aria-label={`Open the draft for ${dates}`}
          >
            Open it
          </Link>
          <button
            type="button"
            className="btn btn-sm"
            aria-label={`Keep the draft for ${dates}`}
            onClick={(event) => {
              focusNearestHeading(event);
              forgetUnkept(schedule.id);
              announce(`Kept the draft for ${dates}.`);
            }}
          >
            Keep it
          </button>
        </div>
      </div>
    );
  });
}
