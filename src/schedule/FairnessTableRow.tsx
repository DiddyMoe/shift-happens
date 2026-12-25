import { memo } from "react";
import {
  boardShiftClock,
  positionLabel,
  shortPositionCode,
} from "../lib/board";
import { formatHours, hoursText } from "../lib/duration";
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

export interface FairnessColumnStats {
  readonly weekends: { readonly max: number; readonly median: number };
  readonly evenings: { readonly max: number; readonly median: number };
  readonly nights: { readonly max: number; readonly median: number };
  readonly otCapMinutes: number;
}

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

/** Bounded proportional bar with a peer-median tick so large counts never overflow. */
function Count({
  value,
  kind,
  cannot,
  stats,
}: {
  value: number | null;
  kind: "weekend" | "evening" | "night";
  cannot: string;
  stats: { readonly max: number; readonly median: number };
}) {
  if (value === null)
    return (
      <span className="fairness-none" title={cannot}>
        <span aria-hidden="true">–</span>
        <span className="visually-hidden">{cannot}</span>
      </span>
    );
  const pct = Math.min(100, Math.round((value / Math.max(1, stats.max)) * 100));
  const medPct = Math.min(
    100,
    Math.round((stats.median / Math.max(1, stats.max)) * 100),
  );
  return (
    <span
      className="fairness-count"
      title={`${value} (peer median ${Math.round(stats.median * 10) / 10})`}
    >
      <b className={value ? undefined : "is-zero"}>{value}</b>
      <span className={`fairness-prop-track is-${kind}`} aria-hidden="true">
        {value > 0 && (
          <span className="fairness-prop-fill" style={{ width: `${pct}%` }} />
        )}
        {stats.median > 0 && (
          <i className="fairness-prop-median" style={{ left: `${medPct}%` }} />
        )}
      </span>
    </span>
  );
}

export const FairnessTableRow = memo(function FairnessTableRow({
  person,
  weeks,
  timeOff,
  column,
  columnStats,
  expanded,
  onToggleExpand,
  onSelect,
  onSelectShift,
}: {
  person: FairnessPerson;
  /** The shown days in rows of seven. */
  weeks: readonly (readonly FairnessDay[])[];
  /** Holds "employee|date" for approved time off. */
  timeOff: ReadonlySet<string>;
  column: FairnessColumn;
  columnStats: FairnessColumnStats;
  expanded: boolean;
  onToggleExpand: (employeeId: string) => void;
  onSelect: (person: FairnessPerson) => void;
  onSelectShift?: ((shift: Assignment) => void) | undefined;
}) {
  const { minimum } = person;
  const isOff = (day: FairnessDay) =>
    day.counted && timeOff.has(`${person.employeeId}|${day.date}`);
  const daysOff = weeks
    .flat()
    .filter((d) => isOff(d) && !person.byDate.has(d.date)).length;
  const low = isUnderMinimum(minimum) || isShortInPart(minimum);
  const on = (c: FairnessColumn) => (column === c ? "is-on" : undefined);

  // Stephen Few bullet bar geometry using true per-workweek overtime
  const goalMinutes = minimum?.hours ? minimum.goal : 0;
  const otCap = columnStats.otCapMinutes;
  const scaleMax = Math.max(
    1,
    person.minutes,
    goalMinutes,
    otCap > 0 ? otCap : 0,
  );
  const overMinutes = person.overtimeMinutes;
  const regularMinutes = Math.max(0, person.minutes - overMinutes);
  const allShifts = expanded
    ? weeks
        .flat()
        .flatMap((d) =>
          (person.byDate.get(d.date) ?? []).map((a) => ({ day: d, a })),
        )
    : [];

  return (
    <>
      <tr
        data-fairness-person={person.employeeId}
        className={expanded ? "is-expanded" : undefined}
        onClick={() => onToggleExpand(person.employeeId)}
      >
        <th scope="row" className={on("name")}>
          <button
            type="button"
            aria-expanded={expanded}
            title={`Inspect ${person.displayName}’s shifts in this window`}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(person.employeeId);
            }}
          >
            <span className="fairness-chevron" aria-hidden="true">
              {expanded ? "▾" : "▸"}
            </span>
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
              className={`fairness-track${!minimum && person.minutes === 0 ? " is-none" : ""}`}
              aria-hidden="true"
            >
              <s
                className={low ? "is-low" : undefined}
                style={{
                  width: `${Math.min(100, (regularMinutes / scaleMax) * 100)}%`,
                }}
              />
              {overMinutes > 0 && (
                <u
                  className="fairness-track-ot"
                  style={{
                    left: `${Math.min(100, (regularMinutes / scaleMax) * 100)}%`,
                    width: `${Math.min(100, (overMinutes / scaleMax) * 100)}%`,
                  }}
                />
              )}
              {goalMinutes > 0 && (
                <i
                  className="fairness-track-goal"
                  style={{
                    left: `${Math.min(100, (goalMinutes / scaleMax) * 100)}%`,
                  }}
                />
              )}
            </span>
            <b
              className={overMinutes > 0 ? "is-ot" : low ? "is-low" : undefined}
              aria-hidden="true"
            >
              {hoursText(person.minutes)}
              {goalMinutes > 0 ? (
                <span className="fairness-goal-num">
                  /{hoursText(goalMinutes)}
                </span>
              ) : (
                "h"
              )}
            </b>
            <span className="visually-hidden">
              {minimumTitle(person)}
              {overMinutes > 0
                ? ` Includes ${formatHours(overMinutes)} weekly overtime.`
                : ""}
            </span>
            {overMinutes > 0 ? (
              <small className="is-ot" aria-hidden="true">
                +{formatHours(overMinutes)} OT
              </small>
            ) : minimum && !minimum.hours ? (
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
            stats={columnStats.weekends}
          />
        </td>
        <td className={on("evenings")}>
          <Count
            value={person.evenings}
            kind="evening"
            cannot="Does not work evenings"
            stats={columnStats.evenings}
          />
        </td>
        <td className={on("nights")}>
          <Count
            value={person.nights}
            kind="night"
            cannot="Does not work nights"
            stats={columnStats.nights}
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
      {expanded && (
        <tr className="fairness-detail-row">
          <td colSpan={7}>
            <div className="fairness-detail-box">
              <div className="fairness-detail-head">
                <strong>
                  {person.displayName} · {plural(person.shifts, "shift")} (
                  {formatHours(person.minutes)})
                </strong>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(person);
                  }}
                >
                  Show on board →
                </button>
              </div>
              {allShifts.length > 0 ? (
                <ul className="fairness-detail-shifts">
                  {allShifts.map(({ day, a }) => (
                    <li key={a.id}>
                      {onSelectShift ? (
                        <button
                          type="button"
                          className={`tod-chip fairness-shift-btn ${timeOfDayClass[timeOfDayOf(a)]}`}
                          title={`Open ${positionLabel(a)} on ${dayTitle(day.date)}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelectShift(a);
                          }}
                        >
                          {dayTitle(day.date)} · {positionLabel(a)}{" "}
                          {boardShiftClock(a)}
                        </button>
                      ) : (
                        <span
                          className={`tod-chip ${timeOfDayClass[timeOfDayOf(a)]}`}
                        >
                          {dayTitle(day.date)} · {positionLabel(a)}{" "}
                          {boardShiftClock(a)}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="fine-print">
                  No scheduled shifts in this window.
                </p>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
});
