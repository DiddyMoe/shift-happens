import type { ReactNode } from "react";
import { Link } from "react-router";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { listEmployees, type Employee } from "../lib/employees";
import { minimumsTotal } from "./weeklyNeeds";

/** Straight-time weekly capacity across active staff (uses explicit max or 40h cap). */
function straightTimeCapacityMinutes(staff: readonly Employee[]) {
  let total = 0;
  for (const e of staff) {
    if (e.maximum_period === "week" && e.maximum_paid_minutes !== null) {
      total += Math.min(2400, e.maximum_paid_minutes);
    } else if (
      e.maximum_period === "two_week" &&
      e.maximum_paid_minutes !== null
    ) {
      total += Math.min(2400, Math.round(e.maximum_paid_minutes / 2));
    } else if (e.employment_type === "full_time") {
      total += 2400;
    } else if (e.employment_type === "part_time") {
      total +=
        e.minimum_period === "week" && e.minimum_paid_minutes
          ? Math.max(e.minimum_paid_minutes, 1440)
          : 1440;
    } else {
      total += 960;
    }
  }
  return total;
}

/**
 * The hours in the week's shifts beside the hours the staff's weekly minimums
 * add up to, plus straight-time bench capacity.
 */
export function SupplyBar({
  minutes,
  shifts,
  complete,
  version,
}: {
  minutes: number;
  shifts: number;
  complete: boolean;
  version: number;
}) {
  const staff = useCommandQuery(String(version), () =>
    listEmployees("active", null, "", { omit_notes: true }),
  );
  const minimums = staff.data && minimumsTotal(staff.data);
  if (staff.error)
    return (
      <LoadError
        message={`The staff's weekly minimums couldn't be loaded. ${staff.error}`}
        onRetry={staff.reload}
      />
    );
  const known = complete && minimums !== null;
  const needed = minimums?.minutes ?? 0;
  const capacity = staff.data ? straightTimeCapacityMinutes(staff.data) : null;
  const spare = minutes - needed;
  const overCapacity = capacity !== null && minutes > capacity;
  const scale = Math.max(minutes, needed, capacity ?? 0, 1);
  const uncounted = minimums?.countedInShifts ?? 0;
  return (
    <section
      className={`wn-supply${known && (spare < 0 || overCapacity) ? " is-short" : ""}`}
      aria-label="Hours in the week"
    >
      <p className="wn-supply-amount">
        <b>{complete ? formatHours(minutes) : "–"}</b> in {shifts}{" "}
        {shifts === 1 ? "shift" : "shifts"}
      </p>
      <div className="wn-meter" aria-hidden="true">
        {known && (
          <>
            <span
              className="wn-meter-fill"
              style={{ width: `${(minutes / scale) * 100}%` }}
            />
            {spare < 0 && <span className="wn-meter-gap" />}
            {spare > 0 && needed > 0 && (
              <span
                className="wn-meter-mark"
                style={{ left: `${(needed / scale) * 100}%` }}
                title="Staff weekly minimums"
              />
            )}
            {capacity !== null && capacity > 0 && (
              <span
                className="wn-meter-cap"
                style={{ left: `${Math.min(100, (capacity / scale) * 100)}%` }}
                title="Straight-time capacity"
              />
            )}
          </>
        )}
      </div>
      <p className="wn-supply-amount">
        <b>{minimums ? formatHours(needed) : "–"}</b> min
        {capacity !== null && (
          <>
            {" · "}
            <b>{formatHours(capacity)}</b> straight-time cap
          </>
        )}
      </p>
      <p className="wn-supply-line">
        {known ? (
          needed > 0 ? (
            <strong>
              {verdict(spare)}
              {overCapacity && capacity !== null
                ? ` Exceeds straight-time capacity by ${formatHours(minutes - capacity)}.`
                : ""}
            </strong>
          ) : (
            "Nobody has a weekly minimum in hours."
          )
        ) : complete ? (
          "Reading everyone's weekly minimum…"
        ) : (
          "These can be compared once every day has loaded."
        )}
        {uncounted > 0 && (
          <Note>
            {uncounted === 1
              ? "1 person's minimum is a number of shifts, so it isn't in the hours."
              : `${uncounted} people's minimums are a number of shifts, so they aren't in the hours.`}
          </Note>
        )}{" "}
        <Link className="btn-link" to="/employees">
          Review staff hours →
        </Link>
      </p>
    </section>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <span className="wn-supply-note"> {children}</span>;
}

function verdict(spare: number) {
  if (spare < 0)
    return `${formatHours(-spare)} short. Someone will be under their minimum every week.`;
  if (spare === 0) return "Exactly enough for every minimum.";
  return `Enough for every minimum, with ${formatHours(spare)} to spare.`;
}
