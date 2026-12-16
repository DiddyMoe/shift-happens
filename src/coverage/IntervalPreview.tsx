import { useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { formatHours } from "../lib/duration";
import { formatLocalDate } from "../lib/localDate";
import { parseLocalDateTime } from "../lib/localDateTime";
import { formatLocalTime, localTimeMinutes } from "../lib/localTime";
import {
  dayLabels,
  previewCoverageInterval,
  referenceDate,
  type CoverageIntervalPreview,
  type DayType,
} from "../lib/positionsCoverage";

/** "Monday 2026-10-05" and "0700" for a wire-format local datetime. */
function dateAndTime(value: string, weekday: string) {
  const parsed = parseLocalDateTime(value);
  return parsed.ok
    ? {
        date: `${weekday} ${formatLocalDate(parsed.value.date)}`,
        time: formatLocalTime(parsed.value.time),
      }
    : { date: weekday, time: value };
}

function describe(preview: CoverageIntervalPreview) {
  const start = dateAndTime(
    preview.actual_start,
    dayLabels[preview.actual_start_weekday],
  );
  const end = dateAndTime(
    preview.actual_end,
    dayLabels[preview.actual_end_weekday],
  );
  const span =
    start.date === end.date
      ? `${start.date}, ${start.time}–${end.time}`
      : `${start.date} ${start.time} → ${end.date} ${end.time}`;
  return `Works ${span} · ${formatHours(preview.elapsed_minutes)}`;
}

/** When a coverage item's shift actually runs for one operational date. */
export function IntervalPreview({
  shiftId,
  startOffset,
  endOffset,
  dayType,
  busy,
}: {
  shiftId: string;
  startOffset: number;
  endOffset: number;
  /** The item's operational day; the preview date starts on one. */
  dayType: DayType;
  busy: boolean;
}) {
  const [date, setDate] = useState(() => referenceDate(dayType));
  const [seenDay, setSeenDay] = useState(dayType);
  if (seenDay !== dayType) {
    setSeenDay(dayType);
    setDate(referenceDate(dayType));
  }
  const preview = useCommandQuery(
    JSON.stringify([shiftId, date, startOffset, endOffset]),
    () => previewCoverageInterval(shiftId, date, startOffset, endOffset),
  );
  return (
    <div className="panel-quiet pc-preview">
      <div className="toolbar">
        <label>
          Preview operational date
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            value={date}
            disabled={busy}
            // A cleared field keeps the last date instead of asking for none.
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
      </div>
      {preview.error ? (
        <div className="notice notice-error" role="alert">
          <p>{preview.error}</p>
        </div>
      ) : preview.loading || !preview.data ? (
        <p className="muted" role="status">
          Calculating…
        </p>
      ) : (
        <div className="pc-interval-visual">
          <p role="status">{describe(preview.data)}</p>
          <IntervalBar preview={preview.data} />
        </div>
      )}
    </div>
  );
}

const dayPercent = (minutes: number) => `${(minutes / 1440) * 100}%`;

function IntervalBar({ preview }: { preview: CoverageIntervalPreview }) {
  const start = parseLocalDateTime(preview.actual_start);
  const end = parseLocalDateTime(preview.actual_end);
  if (!start.ok || !end.ok) return null;
  const sMin = localTimeMinutes(start.value.time);
  const eMin = localTimeMinutes(end.value.time);
  const startDate = formatLocalDate(start.value.date);
  const endDate = formatLocalDate(end.value.date);
  const sameDay = startDate === endDate;
  const startLabel = `${dayLabels[preview.actual_start_weekday].slice(0, 3)} ${startDate}`;
  const endLabel = `${dayLabels[preview.actual_end_weekday].slice(0, 3)} ${endDate}`;
  return (
    <div
      className={`pc-interval-days${sameDay ? " is-single" : ""}`}
      aria-hidden="true"
    >
      <div className="pc-interval-day">
        <span className="pc-interval-day-label">{startLabel}</span>
        <span className="pc-interval-track">
          <span
            className="pc-interval-seg"
            style={{
              left: dayPercent(sMin),
              width: dayPercent(
                sameDay ? Math.max(15, eMin - sMin) : 1440 - sMin,
              ),
            }}
          />
        </span>
      </div>
      {!sameDay && (
        <div className="pc-interval-day">
          <span className="pc-interval-day-label">{endLabel} (+1d)</span>
          <span className="pc-interval-track">
            <span
              className="pc-interval-seg"
              style={{
                left: "0%",
                width: dayPercent(Math.max(15, eMin)),
              }}
            />
          </span>
        </div>
      )}
    </div>
  );
}
