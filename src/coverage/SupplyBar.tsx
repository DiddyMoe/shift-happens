import type { ReactNode } from "react";
import { LoadError } from "../RecordControls";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { listEmployees } from "../lib/employees";
import { minimumsTotal } from "./weeklyNeeds";

/**
 * The hours in the week's shifts beside the hours the staff's weekly minimums
 * add up to. A gap here can't be closed by any schedule.
 */
export function SupplyBar({
  minutes,
  shifts,
  complete,
  version,
}: {
  minutes: number;
  shifts: number;
  /** False while a day of the week is unread, so nothing can be compared. */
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
  const spare = minutes - needed;
  const scale = Math.max(minutes, needed, 1);
  const uncounted = minimums?.countedInShifts ?? 0;
  return (
    <section
      className={`wn-supply${known && spare < 0 ? " is-short" : ""}`}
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
              />
            )}
          </>
        )}
      </div>
      <p className="wn-supply-amount">
        <b>{minimums ? formatHours(needed) : "–"}</b> to give everyone their
        minimum
      </p>
      <p className="wn-supply-line">
        {known ? (
          needed > 0 ? (
            <strong>{verdict(spare)}</strong>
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
        )}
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
