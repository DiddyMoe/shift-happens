import { useId, useMemo } from "react";
import { shortWeekdays, sundayFirst, weekdayNames } from "../lib/calendar";
import type {
  EmployeeData,
  EmployeeRestriction,
  TimeOfDay,
} from "../lib/employees";
import type { Assignment } from "../lib/schedules";
import type { ShiftTemplate } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { timeOfDayClass, TIMES_OF_DAY, timeOfDayTitle } from "../lib/timeOfDay";
import { MATRIX_BANDS, matrixCell } from "./restrictionWeek";
import { usualWeek } from "./scheduleStats";

const worksField = {
  day: "can_work_day_shift",
  evening: "can_work_evening_shift",
  night: "can_work_night_shift",
} as const satisfies Record<TimeOfDay, keyof EmployeeData>;

/**
 * How often they work each part of the week in the schedule, and the parts
 * their record rules out.
 */
export function UsualWeek({
  data,
  shifts,
  rules,
  templates,
  caption,
}: {
  data: EmployeeData;
  /** Null while the shifts are not known, so no cell claims there are none. */
  shifts: readonly Assignment[] | null;
  /** Null while the restrictions are not known. */
  rules: readonly EmployeeRestriction[] | null;
  templates: readonly ShiftTemplate[];
  /** What the numbers count, e.g. "shifts on each day, Jan 3–30". */
  caption: string;
}) {
  const titleId = useId();
  const counts = useMemo(() => (shifts ? usualWeek(shifts) : null), [shifts]);
  const rows = TIMES_OF_DAY.map((time) => {
    const band = MATRIX_BANDS.find((b) => b.id === time);
    return {
      time,
      cells: sundayFirst.map((weekday, index) => {
        const weekend = index === 0 || index === 6;
        const blocked =
          band && rules ? matrixCell(rules, templates, weekday, band) : null;
        const why = !data[worksField[time]]
          ? `Does not work ${timeOfDayTitle[time].toLowerCase()}s`
          : weekend && !data.can_work_weekends
            ? "Does not work weekends"
            : blocked?.state === "blocked"
              ? `Blocked: ${blocked.blockedBy || "restriction"}`
              : "";
        const partly =
          !why && blocked?.state === "partly"
            ? `Partly blocked: ${blocked.blockedBy}`
            : "";
        // A condition does not rule the day out, so it is said in words only.
        const only =
          !why && !weekend && !data.can_work_weekdays
            ? "Only when entered as available"
            : "";
        return {
          weekday,
          name: weekdayNames[index],
          count: counts?.[time][index] ?? null,
          why,
          notes: [why, partly, only].filter(Boolean),
        };
      }),
    };
  });
  const cells = rows.flatMap((row) => row.cells);
  const anyBlocked = cells.some((cell) => cell.why && !cell.count);
  const anyAgainst = cells.some((cell) => cell.why && cell.count);
  return (
    <section className="person-week" aria-labelledby={titleId}>
      <h3 id={titleId}>
        A usual week <small>{caption}</small>
      </h3>
      <table aria-labelledby={titleId}>
        <thead>
          <tr>
            <td />
            {shortWeekdays.map((day) => (
              <th key={day} scope="col">
                {day}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ time, cells }) => (
            <tr key={time}>
              <th scope="row">{timeOfDayTitle[time]}</th>
              {cells.map(({ weekday, name, count, why, notes }) => {
                const words = [
                  ...(count === null
                    ? []
                    : [count ? plural(count, "shift") : "No shifts"]),
                  ...notes,
                ].join(". ");
                return (
                  <td key={weekday}>
                    <span
                      className={
                        count
                          ? `person-cell is-worked ${timeOfDayClass[time]}${why ? " is-against" : ""}`
                          : `person-cell${why ? " is-never hatch-off" : ""}`
                      }
                      title={`${name} ${timeOfDayTitle[time].toLowerCase()}: ${words || "loading"}`}
                    >
                      {count ? <b aria-hidden="true">{count}</b> : null}
                      <span className="visually-hidden">{words}</span>
                    </span>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {(anyBlocked || anyAgainst) && (
        <p className="person-legend">
          {anyBlocked && (
            <span>
              <i className="hatch-off" aria-hidden="true" />
              Does not work these
            </span>
          )}
          {anyAgainst && (
            <span>
              <i className="is-against" aria-hidden="true" />
              Worked, although this page says they do not
            </span>
          )}
        </p>
      )}
    </section>
  );
}
