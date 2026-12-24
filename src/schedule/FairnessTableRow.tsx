import { memo } from "react";
import { boardShiftClock, shortPositionCode } from "../lib/board";
import { hoursText } from "../lib/duration";
import { employmentLabels } from "../lib/employees";
import {
  isShortInPart,
  isUnderMinimum,
  minimumTitle,
  preferredPct,
  type FairnessColumn,
  type FairnessDay,
  type FairnessPerson,
} from "../lib/fairnessTable";
import { dayTitle } from "../lib/handoffWeeks";
import type { Assignment } from "../lib/schedules";
import { plural } from "../lib/text";
import {
  TIMES_OF_DAY,
  timeOfDayClass,
  timeOfDayOf,
  timeOfDayTitle,
} from "../lib/timeOfDay";

function shiftText(a: Assignment) {
  return `${timeOfDayTitle[timeOfDayOf(a)]} ${boardShiftClock(a)} ${shortPositionCode(a)}`;
}

function DayCell({
  day,
  shifts,
  off,
}: {
  day: FairnessDay;
  shifts: readonly Assignment[] | undefined;
  off: boolean;
}) {
  const [first, second] = shifts ?? [];
  const state = first
    ? shifts!.map(shiftText).join(", ")
    : !day.counted
      ? "No schedule"
      : off
        ? "Off"
        : "No shift";
  return (
    <i
      className={[
        first
          ? timeOfDayClass[timeOfDayOf(first)]
          : !day.counted
            ? "is-blank"
            : off
              ? "hatch-off"
              : "",
        day.cut ? "is-cut" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      title={`${dayTitle(day.date)} · ${state}`}
    >
      {second && <s className={timeOfDayClass[timeOfDayOf(second)]} />}
    </i>
  );
}

function stripLabel(person: FairnessPerson, daysOff: number) {
  const counts = { day: 0, evening: 0, night: 0 };
  for (const shifts of person.byDate.values())
    for (const a of shifts) counts[timeOfDayOf(a)]++;
  const parts = TIMES_OF_DAY.filter((t) => counts[t]).map((t) =>
    plural(counts[t], `${t} shift`),
  );
  if (daysOff) parts.push(plural(daysOff, "day") + " off");
  return parts.join(", ") || "No shifts";
}

/** A number with one mark for each shift behind it. */
function Count({
  value,
  kind,
  cannot,
}: {
  value: number | null;
  kind: "weekend" | "evening" | "night";
  cannot: string;
}) {
  if (value === null)
    return (
      <span className="fairness-none" title={cannot}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{cannot}</span>
      </span>
    );
  return (
    <span className="fairness-count">
      <b className={value ? undefined : "is-zero"}>{value}</b>
      {value > 0 && (
        <span className={`fairness-marks is-${kind}`} aria-hidden="true">
          {Array.from({ length: value }, (_, i) => (
            <i key={i} />
          ))}
        </span>
      )}
    </span>
  );
}

export const FairnessTableRow = memo(function FairnessTableRow({
  person,
  weeks,
  timeOff,
  column,
  onSelect,
}: {
  person: FairnessPerson;
  /** The shown days in rows of seven. */
  weeks: readonly (readonly FairnessDay[])[];
  /** Holds "employee|date" for approved time off. */
  timeOff: ReadonlySet<string>;
  column: FairnessColumn;
  onSelect: (person: FairnessPerson) => void;
}) {
  const { minimum } = person;
  const isOff = (day: FairnessDay) =>
    day.counted && timeOff.has(`${person.employeeId}|${day.date}`);
  const daysOff = weeks
    .flat()
    .filter((d) => isOff(d) && !person.byDate.has(d.date)).length;
  const low = isUnderMinimum(minimum) || isShortInPart(minimum);
  const on = (c: FairnessColumn) => (column === c ? "is-on" : undefined);
  return (
    <tr onClick={() => onSelect(person)}>
      <th scope="row" className={on("name")}>
        <button
          type="button"
          title={`Show ${person.displayName}’s shifts on the board`}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(person);
          }}
        >
          {person.displayName}
        </button>
        <small>
          {person.employmentType
            ? employmentLabels[person.employmentType]
            : "Former staff"}
        </small>
      </th>
      <td>
        <div
          className="fairness-strip"
          role="img"
          aria-label={stripLabel(person, daysOff)}
        >
          {weeks.map((week) => (
            <span key={week[0]!.date}>
              {week.map((day) => (
                <DayCell
                  key={day.date}
                  day={day}
                  shifts={person.byDate.get(day.date)}
                  off={isOff(day)}
                />
              ))}
            </span>
          ))}
        </div>
      </td>
      <td className={on("hours")}>
        <div className="fairness-hours" title={minimumTitle(person)}>
          <span
            className={`fairness-track${minimum ? "" : " is-none"}`}
            aria-hidden="true"
          >
            {minimum && (
              <s
                style={{
                  width: `${Math.min(100, (minimum.done / minimum.goal) * 100)}%`,
                }}
              />
            )}
          </span>
          <b className={low ? "is-low" : undefined} aria-hidden="true">
            {hoursText(person.minutes)}
          </b>
          <span className="visually-hidden">{minimumTitle(person)}</span>
          {minimum && !minimum.hours ? (
            <small aria-hidden="true">
              {minimum.done}/{Math.round(minimum.goal * 10) / 10} shifts
            </small>
          ) : (
            isShortInPart(minimum) && (
              <small className="is-low" aria-hidden="true">
                {minimum!.short} {minimum!.weekly ? "wk" : "2-wk"} short
              </small>
            )
          )}
        </div>
      </td>
      <td className={on("weekends")}>
        <Count
          value={person.weekends}
          kind="weekend"
          cannot="Does not work weekends"
        />
      </td>
      <td className={on("evenings")}>
        <Count
          value={person.evenings}
          kind="evening"
          cannot="Does not work evenings"
        />
      </td>
      <td className={on("nights")}>
        <Count
          value={person.nights}
          kind="night"
          cannot="Does not work nights"
        />
      </td>
      <td className={on("preferred")}>
        {person.preferred ? (
          <span
            title={`${person.preferred.matched} of ${plural(person.preferred.of, "shift")}`}
          >
            {preferredPct(person.preferred)}%
          </span>
        ) : (
          <span className="fairness-none">
            <span aria-hidden="true">–</span>
            <span className="visually-hidden">
              {person.shifts ? "No preferred time of day" : "No shifts"}
            </span>
          </span>
        )}
      </td>
    </tr>
  );
});
