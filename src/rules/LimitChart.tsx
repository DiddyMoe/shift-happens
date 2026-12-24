import type { CSSProperties } from "react";
import { hoursText } from "../lib/duration";
import { plural } from "../lib/text";

const HOURS = 9;

/** The first hour drawn: 8 h to 16 h, or around a rule outside that. */
function firstHour(hours: number) {
  if (hours >= 8 && hours <= 16) return 8;
  return Math.min(40, Math.max(0, Math.floor(hours) - 4));
}

/**
 * How many rests would be too short at each hour, with a band for the rule.
 * Pressing a column sets the rule to that hour.
 */
export function LimitChart({
  rests,
  limit,
  onPick,
}: {
  /** Every rest the rule applies to, in minutes. */
  rests: readonly number[];
  /** The rule, in minutes. */
  limit: number;
  onPick: (minutes: number) => void;
}) {
  const first = firstHour(limit / 60);
  const columns = Array.from({ length: HOURS }, (_, i) => {
    const minutes = (first + i) * 60;
    return { minutes, count: rests.filter((rest) => rest < minutes).length };
  });
  const most = Math.max(1, ...columns.map(({ count }) => count));
  return (
    <figure className="rules-chart">
      <figcaption>Rests shorter than each number of hours</figcaption>
      <div
        className="rules-chart-plot"
        style={
          {
            "--rule-at": limit / 60 - first,
            "--columns": HOURS,
          } as CSSProperties
        }
      >
        <div
          className="rules-chart-rule"
          data-between={limit % 60 !== 0 || undefined}
          aria-hidden="true"
        >
          <span>{hoursText(limit)} h</span>
        </div>
        {columns.map(({ minutes, count }) => (
          <button
            key={minutes}
            type="button"
            className="rules-chart-column"
            aria-pressed={minutes === limit}
            aria-label={`Set to ${plural(minutes / 60, "hour")}. ${count === 1 ? "1 rest is" : `${count} rests are`} shorter.`}
            onClick={() => onPick(minutes)}
          >
            <span className="rules-chart-area">
              <span className="rules-chart-count">{count}</span>
              <span
                className="rules-chart-bar"
                style={{ height: `${(count / most) * 84}%` }}
              />
            </span>
            <span className="rules-chart-label">{minutes / 60} h</span>
          </button>
        ))}
      </div>
    </figure>
  );
}
