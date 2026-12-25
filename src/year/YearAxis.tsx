import { useState, type CSSProperties } from "react";
import { Link } from "react-router";
import { scheduleHref, type Schedule } from "../lib/schedules";
import { plural } from "../lib/text";
import { ScheduleRowMenu } from "./ScheduleRowMenu";
import type { ScheduleActions } from "./scheduleActions";
import {
  dayNumber,
  holidayMarks,
  overlapWords,
  ownName,
  periodLabel,
  periodOf,
  place,
  publishTarget,
  publishWords,
  sameDateDrafts,
  scheduleWords,
  shortDate,
  span,
  startHref,
  stateWords,
  type Axis,
  type HolidayMark,
  type OpenPeriod,
  type Period,
  type PublishWords,
  type Reminder,
  type ShiftCount,
} from "./yearPlan";

/** More rows than this of dates with no schedule read as overdue work. */
const OPEN_ROWS = 6;

type Row = Period & { readonly key: string } & (
    | { readonly schedule: Schedule; readonly open?: undefined }
    | { readonly open: OpenPeriod; readonly schedule?: undefined }
  );

/** Month lines and today, drawn in every row so they read as one line. */
function AxisLines({ axis, today }: { axis: Axis; today: number }) {
  return (
    <>
      {axis.months.map((month) => (
        <i
          key={month.key}
          className="yr-rule"
          style={{ left: `${place(axis, month.start)}%` }}
        />
      ))}
      {today >= axis.start && today < axis.end && (
        <i className="yr-now" style={{ left: `${place(axis, today)}%` }} />
      )}
    </>
  );
}

function Stars({ axis, marks }: { axis: Axis; marks: readonly HolidayMark[] }) {
  return marks.map((mark) => (
    <i
      key={mark.day}
      className="yr-star"
      style={{ left: `${place(axis, mark.day + 0.5)}%` }}
      title={mark.label}
    >
      ★
    </i>
  ));
}

function Words({ words }: { words: PublishWords }) {
  return (
    <p className={words.tone === "late" ? "yr-words is-late" : "yr-words"}>
      <b>{words.head}</b>
      <small>{words.sub}</small>
    </p>
  );
}

/** The publish-by date, and the days staff have to read the schedule. */
function PublishMark({
  axis,
  day,
  start,
  kind,
  title,
}: {
  axis: Axis;
  day: number;
  start: number;
  kind: "target" | "late" | "done";
  title: string;
}) {
  const lead = span(axis, day, start);
  return (
    <>
      {lead && <i className="yr-lead" style={lead} />}
      {day >= axis.start && day < axis.end && (
        <i
          className={`yr-mark is-${kind}`}
          style={{ left: `${place(axis, day)}%` }}
          title={title}
        />
      )}
    </>
  );
}

export function YearAxis({
  axis,
  today,
  schedules,
  periods,
  holidays,
  reminder,
  counts,
  details,
  currentId,
  actions,
}: {
  axis: Axis;
  today: string;
  /** Every active schedule, on screen or not. */
  schedules: readonly Schedule[];
  /** Dates still without a schedule; the first one is next to start. */
  periods: readonly OpenPeriod[];
  holidays: readonly HolidayMark[];
  reminder: Reminder;
  counts: ReadonlyMap<string, ShiftCount>;
  details: ReadonlyMap<string, string>;
  currentId: string | null;
  actions: ScheduleActions;
}) {
  const [allOpen, setAllOpen] = useState(false);
  const todayNumber = dayNumber(today);
  const onAxis = ({ start, end }: Period) =>
    dayNumber(start) < axis.end && dayNumber(end) >= axis.start;
  // A period cut by the right edge comes up whole on the next months.
  const open = periods.filter((p) => onAxis(p) && dayNumber(p.end) < axis.end);
  const shownOpen = allOpen ? open : open.slice(0, OPEN_ROWS);
  const hidden = open.length - shownOpen.length;
  const rows: Row[] = [
    ...schedules
      .map((schedule) => ({
        ...periodOf(schedule),
        key: schedule.id,
        schedule,
      }))
      .filter(onAxis),
    ...shownOpen.map((period) => ({
      start: period.start,
      end: period.end,
      key: `open-${period.start}`,
      open: period,
    })),
  ].sort(
    (a, b) =>
      a.start.localeCompare(b.start) ||
      a.end.localeCompare(b.end) ||
      // Of several drafts for the same dates, the current one comes first.
      Number(b.key === currentId) - Number(a.key === currentId),
  );
  const inside = (mark: HolidayMark, { start, end }: Period) =>
    mark.day >= dayNumber(start) && mark.day <= dayNumber(end);
  const visible = holidays.filter(
    (mark) => mark.day >= axis.start && mark.day < axis.end,
  );
  const loose = holidayMarks(
    visible.filter((mark) => !rows.some((row) => inside(mark, row))),
  );
  const anyPublished = rows.some((row) => row.schedule?.published_on);
  const next = periods[0];

  function bar(row: Row) {
    const box = span(axis, dayNumber(row.start), dayNumber(row.end) + 1);
    if (!box) return null;
    const label = periodLabel(row);
    if (row.open)
      return (
        <Link
          className="yr-bar is-open"
          style={box}
          to={startHref(row)}
          title={`${label} · Not started (click to start a new draft)`}
          tabIndex={-1}
        />
      );
    const count = counts.get(row.schedule.id);
    const share =
      count?.total && count.open > 0 ? (count.open / count.total) * 100 : 0;
    const barTip = [
      ownName(row.schedule),
      label,
      stateWords(row.schedule, count),
    ]
      .filter(Boolean)
      .join(" · ");
    const isUnpubFinal =
      row.schedule.status === "final" && !row.schedule.published_on;
    const isPubFinal =
      row.schedule.status === "final" && Boolean(row.schedule.published_on);
    return (
      <Link
        className={`yr-bar is-${row.schedule.status}${isUnpubFinal ? " is-unpub" : isPubFinal ? " is-pub" : ""}`}
        style={{ ...box, "--open": `${share}%` } as CSSProperties}
        to={scheduleHref(row.schedule.id)}
        title={barTip}
        tabIndex={-1}
      >
        {share > 0 && <i />}
      </Link>
    );
  }

  function mark(row: Row) {
    const start = dayNumber(row.start);
    const published = row.schedule?.published_on;
    if (published)
      return (
        <PublishMark
          axis={axis}
          day={dayNumber(published)}
          start={start}
          kind="done"
          title={`Published ${shortDate(published)}`}
        />
      );
    const target = publishTarget(row.start, reminder);
    if (target === null || (row.schedule && row.end < today)) return null;
    return (
      <PublishMark
        axis={axis}
        day={dayNumber(target)}
        start={start}
        kind={target < today ? "late" : "target"}
        title={`Publish target ${shortDate(target)}`}
      />
    );
  }

  return (
    <div className="yr">
      <div
        className={loose.length > 0 ? "yr-head has-stars" : "yr-head"}
        aria-hidden="true"
      >
        <div className="yr-track">
          <AxisLines axis={axis} today={todayNumber} />
          {axis.months.map((month) => (
            <span
              key={month.key}
              style={{ left: `${place(axis, month.start)}%` }}
            >
              {month.label}
              {month.year !== null && <b className="yr-year"> {month.year}</b>}
            </span>
          ))}
          <Stars axis={axis} marks={loose} />
        </div>
      </div>
      {loose.length > 0 && (
        <p className="visually-hidden">
          Holidays outside these schedules:{" "}
          {loose.map((item) => item.label).join(", ")}
        </p>
      )}
      <ul className="yr-rows">
        {rows.map((row) => {
          const label = periodLabel(row);
          const marks = holidayMarks(
            visible.filter((item) => inside(item, row)),
          );
          const { schedule } = row;
          const isNext = row.open !== undefined && row.open === next;
          const name = schedule && ownName(schedule);
          const detail = schedule && details.get(schedule.id);
          const overlap = schedule && overlapWords(schedule, schedules);
          const fullLabel = [name, label, detail].filter(Boolean).join(" · ");
          const record = schedule?.status === "final" && !schedule.published_on;
          return (
            <li key={row.key} className={isNext ? "yr-row is-next" : "yr-row"}>
              <div className="yr-name">
                {schedule ? (
                  <Link to={scheduleHref(schedule.id)}>
                    <b>{label}</b>
                    {schedule.id === currentId && (
                      <span className="tag tag-current">Current</span>
                    )}
                  </Link>
                ) : (
                  <b>{label}</b>
                )}
                {name && (
                  <small className="yr-own" title={name}>
                    {name}
                  </small>
                )}
                <small>
                  {schedule
                    ? stateWords(schedule, counts.get(schedule.id))
                    : row.open.gap
                      ? "Not started, fills a gap"
                      : "Not started"}
                </small>
                {detail && <small>{detail}</small>}
                {overlap && <small>{overlap}</small>}
                {marks.length > 0 && (
                  <span className="visually-hidden">
                    Holidays: {marks.map((item) => item.label).join(", ")}
                  </span>
                )}
              </div>
              <div className="yr-track" aria-hidden="true">
                <AxisLines axis={axis} today={todayNumber} />
                {mark(row)}
                {bar(row)}
                <Stars axis={axis} marks={marks} />
              </div>
              <div className="yr-do">
                <Words
                  words={
                    schedule
                      ? scheduleWords(schedule, reminder, today)
                      : publishWords(row.start, reminder, today)
                  }
                />
                <div className="yr-do-actions">
                  {!schedule ? (
                    <Link
                      className={isNext ? "btn btn-primary" : "btn btn-quiet"}
                      aria-label={`${isNext ? "Start" : "Plan"} ${label}`}
                      to={startHref(row)}
                    >
                      {isNext ? "Start" : "Plan"}
                    </Link>
                  ) : record ? (
                    <>
                      <button
                        type="button"
                        className="btn"
                        aria-haspopup="dialog"
                        aria-label={`Record publication of ${fullLabel}`}
                        onClick={() => actions.changes(schedule, "published")}
                      >
                        Record…
                      </button>
                      <Link
                        className="btn btn-quiet"
                        aria-label={`Open ${fullLabel}`}
                        to={scheduleHref(schedule.id)}
                      >
                        Open
                      </Link>
                    </>
                  ) : (
                    <Link
                      className="btn"
                      aria-label={`Open ${fullLabel}`}
                      to={scheduleHref(schedule.id)}
                    >
                      Open
                    </Link>
                  )}
                  {schedule && (
                    <ScheduleRowMenu
                      schedule={schedule}
                      label={fullLabel}
                      isCurrent={schedule.id === currentId}
                      hasTwin={sameDateDrafts(schedule, schedules).length > 0}
                      actions={actions}
                    />
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 && (
        <p className="yr-none">No active schedules in these months.</p>
      )}
      <div className="yr-foot">
        <div className="yr-track" aria-hidden="true">
          {todayNumber >= axis.start &&
            todayNumber < axis.end &&
            (() => {
              const pct = place(axis, todayNumber);
              return (
                <b
                  className={`yr-today${pct > 86 ? " is-right" : ""}`}
                  style={{ left: `${pct}%` }}
                >
                  Today
                </b>
              );
            })()}
        </div>
        {(hidden > 0 || (allOpen && open.length > OPEN_ROWS)) && (
          <button
            type="button"
            className="btn btn-sm btn-quiet yr-rest"
            aria-expanded={allOpen}
            onClick={() => setAllOpen(!allOpen)}
          >
            {allOpen
              ? "Show fewer not started"
              : `Show ${hidden} more not started`}
          </button>
        )}
      </div>
      <p className="yr-legend">
        <span>
          <i className="yr-swatch is-final is-pub" aria-hidden="true" />
          Published final
        </span>
        <span>
          <i className="yr-swatch is-final is-unpub" aria-hidden="true" />
          Final (unpublished)
        </span>
        <span>
          <i className="yr-swatch is-draft" aria-hidden="true" />
          Draft
        </span>
        <span>
          <i className="yr-swatch is-open-share" aria-hidden="true" />
          Open shifts
        </span>
        <span>
          <i className="yr-swatch is-unstarted" aria-hidden="true" />
          Not started
        </span>
        {reminder.kind === "on" ? (
          <>
            <span>
              <i className="yr-mark is-target" aria-hidden="true" />
              {reminder.lead === 0
                ? "Publish target, start day"
                : `Publish target (${plural(reminder.lead, "day")} lead)`}
            </span>
            <span>
              <i className="yr-mark is-late" aria-hidden="true" />
              Past target
            </span>
            <span>
              <i className="yr-lead" aria-hidden="true" />
              Staff lead time
            </span>
          </>
        ) : (
          reminder.kind === "off" && (
            <span>
              Publish reminders are off.{" "}
              <Link to="/settings?tab=rules">Publication settings</Link>
            </span>
          )
        )}
        {anyPublished && (
          <span>
            <i className="yr-mark is-done" aria-hidden="true" />
            Published
          </span>
        )}
        {visible.length > 0 && (
          <span>
            <i className="yr-star" aria-hidden="true">
              ★
            </i>
            Holiday
          </span>
        )}
      </p>
    </div>
  );
}
