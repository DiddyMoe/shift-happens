import { useState } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import { useAnnouncement } from "../lib/announce";
import { formatHours } from "../lib/duration";
import { displayLocalDate, formatLocalDate } from "../lib/localDate";
import { parseLocalDateTime } from "../lib/localDateTime";
import { formatLocalTime, localTimeMinutes } from "../lib/localTime";
import {
  dayLabels,
  previewCoverageInterval,
  referenceDate,
  type CoverageIntervalPreview,
  type DayType,
} from "../lib/positionsCoverage";

/** "Monday, Oct 5, 2026" and "0700" for a wire-format local datetime. */
function dateAndTime(value: string, weekday: string) {
  const parsed = parseLocalDateTime(value);
  return parsed.ok
    ? {
        date: `${weekday}, ${displayLocalDate(formatLocalDate(parsed.value.date))}`,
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
      : `${start.date}, ${start.time} → ${end.date}, ${end.time}`;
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
  const summary =
    preview.error || preview.loading || !preview.data
      ? ""
      : describe(preview.data);
  useAnnouncement(preview.error, "assertive");
  useAnnouncement(preview.error ? "" : summary || "Calculating…");
  return (
    <div className="panel-quiet pc-preview">
      <div className="toolbar">
        <label>
          Preview date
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
        <div className="notice notice-error">
          <p>{preview.error}</p>
        </div>
      ) : preview.loading || !preview.data ? (
        <p className="muted">Calculating…</p>
      ) : (
        <div className="pc-interval-visual">
          <p>{summary}</p>
          <IntervalBar preview={preview.data} />
        </div>
      )}
    </div>
  );
}

const DAY_MINUTES = 1440;
/** Shortest segment drawn, so a brief interval stays visible. */
const MIN_SEGMENT = 15;
const dayPercent = (minutes: number) => `${(minutes / DAY_MINUTES) * 100}%`;

/** Places a segment on a 24-hour track and keeps all of it on the track. */
function daySegment(startMinute: number, minutes: number) {
  const width = Math.min(Math.max(minutes, MIN_SEGMENT), DAY_MINUTES);
  const left = Math.min(Math.max(startMinute, 0), DAY_MINUTES - width);
  return { left: dayPercent(left), width: dayPercent(width) };
}

function IntervalBar({ preview }: { preview: CoverageIntervalPreview }) {
  const start = parseLocalDateTime(preview.actual_start);
  const end = parseLocalDateTime(preview.actual_end);
  if (!start.ok || !end.ok) return null;
  const sMin = localTimeMinutes(start.value.time);
  const eMin = localTimeMinutes(end.value.time);
  const startDate = formatLocalDate(start.value.date);
  const endDate = formatLocalDate(end.value.date);
  const sameDay = startDate === endDate;
  // An end at midnight closes the first day, so it draws no second day.
  const oneDay = sameDay || eMin === 0;
  const startLabel = `${dayLabels[preview.actual_start_weekday].slice(0, 3)}, ${displayLocalDate(startDate)}`;
  const endLabel = `${dayLabels[preview.actual_end_weekday].slice(0, 3)}, ${displayLocalDate(endDate)}`;
  return (
    <div
      className={`pc-interval-days${oneDay ? " is-single" : ""}`}
      aria-hidden="true"
    >
      <div className="pc-interval-day">
        <span className="pc-interval-day-label">{startLabel}</span>
        <span className="pc-interval-track">
          <span
            className="pc-interval-seg"
            style={daySegment(sMin, sameDay ? eMin - sMin : DAY_MINUTES - sMin)}
          />
        </span>
        <span className="pc-interval-axis">
          <span>00</span>
          <span>06</span>
          <span>12</span>
          <span>18</span>
          <span>24</span>
        </span>
      </div>
      {!oneDay && (
        <div className="pc-interval-day">
          <span className="pc-interval-day-label">{endLabel} (+1d)</span>
          <span className="pc-interval-track">
            <span className="pc-interval-seg" style={daySegment(0, eMin)} />
          </span>
          <span className="pc-interval-axis">
            <span>00</span>
            <span>06</span>
            <span>12</span>
            <span>18</span>
            <span>24</span>
          </span>
        </div>
      )}
    </div>
  );
}
