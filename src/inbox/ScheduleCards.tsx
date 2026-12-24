import { Link } from "react-router";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { AttentionSummary } from "../lib/attentionSignals";
import { weekSpanLabel } from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import {
  getShiftCounts,
  scheduleHref,
  type SavedShiftCount,
  type Schedule,
} from "../lib/schedules";
import { plural } from "../lib/text";
import { ownName } from "../year/yearPlan";
import { countWord, daysBetween, monthDay, weekdayText } from "./words";

/** "Started Sunday", "Starts in 10 days" */
function startText(start: string, today: string) {
  const days = daysBetween(today, start);
  if (days === 0) return "Starts today";
  if (days === 1) return "Starts tomorrow";
  if (days > 1) return `Starts in ${days} days`;
  return days > -7
    ? `Started ${weekdayText(start)}`
    : `Started ${monthDay(start)}`;
}

/** "target was Dec 20, 4 days ago" */
function targetText(deadline: string, today: string) {
  const days = daysBetween(today, deadline);
  if (days === 0) return "target is today";
  return days < 0
    ? `target was ${monthDay(deadline)}, ${plural(-days, "day")} ago`
    : `target is ${monthDay(deadline)}, in ${plural(days, "day")}`;
}

/** A schedule's name, with its dates when the name doesn't say them. */
function ScheduleName({ schedule }: { schedule: Schedule }) {
  const span = weekSpanLabel(schedule.start_date, schedule.end_date);
  const plain = (text: string) => text.replace(/[\s–—-]+/gu, "");
  const named =
    ownName(schedule) === null ||
    [span, monthDay(schedule.start_date) + monthDay(schedule.end_date)]
      .map(plain)
      .includes(plain(schedule.name));
  return (
    <p>
      <b>{schedule.name}</b>
      {!named && <span> {span}</span>}
    </p>
  );
}

function dueTitle(items: AttentionSummary["dueDrafts"]) {
  const late = items.filter((item) => item.overdue).length;
  const one = items.length === 1;
  const state =
    late === items.length
      ? "past"
      : late === 0
        ? "close to"
        : "past or close to";
  return `${countWord(items.length)} ${one ? "schedule is" : "schedules are"} ${state} ${one ? "its" : "their"} publish target`;
}

function countText(count: SavedShiftCount | null | undefined) {
  if (count === undefined) return "Counting shifts…";
  if (count === null) return "Couldn't count the open shifts";
  if (count.total === 0) return "No shifts in it yet";
  return count.open === 0
    ? "Every shift is filled"
    : `${plural(count.open, "shift")} open`;
}

export function DueSchedules({
  items,
  today,
}: {
  items: AttentionSummary["dueDrafts"];
  today: string;
}) {
  const counts = useAsyncQuery(
    items.length
      ? items.map(({ schedule: s }) => `${s.id}:${s.revision}`).join("|")
      : null,
    async () =>
      new Map(
        readCommandResult(
          await getShiftCounts(items.map(({ schedule }) => schedule.id)),
        ).map((count) => [count.schedule_id, count]),
      ),
  );
  if (!items.length) return null;
  return (
    <section className="inbox-card" aria-labelledby="inbox-due">
      <h3 id="inbox-due">{dueTitle(items)}</h3>
      {items.map(({ schedule, deadline }) => {
        // Null once the read is over without a count for it.
        const count = counts.error
          ? null
          : (counts.data?.get(schedule.id) ??
            (counts.loading ? undefined : null));
        const started = schedule.start_date <= today;
        return (
          <div
            key={schedule.id}
            className="inbox-row"
            data-inbox-row={`draft:${schedule.id}`}
            role="group"
            aria-label={schedule.name}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <ScheduleName schedule={schedule} />
              <small>
                {startText(schedule.start_date, today)}. {countText(count)},{" "}
                {targetText(deadline, today)}
              </small>
            </div>
            {/* Repeats the sentence beside it. */}
            {count && count.total > 0 && (
              <span
                className="inbox-progress"
                aria-hidden="true"
                title={`${count.total - count.open}/${count.total} shifts filled`}
              >
                <span
                  style={{
                    flexGrow: count.total - count.open,
                  }}
                />
                {count.open > 0 && <i style={{ flexGrow: count.open }} />}
              </span>
            )}
            <div className="inbox-row-actions">
              <Link
                className={`btn${started ? "" : " btn-primary"}`}
                to={scheduleHref(schedule.id) + (started ? "" : "&open=issues")}
                aria-label={`${started ? "Open" : "Review"} ${schedule.name}`}
                data-inbox-open
              >
                {started ? "Open" : "Review"}
              </Link>
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function AwaitingPublication({
  schedules,
  today,
}: {
  schedules: readonly Schedule[];
  today: string;
}) {
  if (!schedules.length) return null;
  return (
    <section className="inbox-card" aria-labelledby="inbox-publish">
      <h3 id="inbox-publish">
        {countWord(schedules.length)}{" "}
        {schedules.length === 1 ? "schedule is" : "schedules are"} final but not
        published
      </h3>
      {schedules.map((schedule) => (
        <div
          key={schedule.id}
          className="inbox-row"
          data-inbox-row={`publish:${schedule.id}`}
          role="group"
          aria-label={schedule.name}
          tabIndex={-1}
        >
          <div className="inbox-row-text">
            <ScheduleName schedule={schedule} />
            <small>
              {startText(schedule.start_date, today)}. No publish date recorded
            </small>
          </div>
          <div className="inbox-row-actions">
            <Link
              className="btn"
              to="/schedules?show=awaiting"
              aria-label={`Record publication of ${schedule.name}`}
              data-inbox-open
            >
              Record publication
            </Link>
          </div>
        </div>
      ))}
    </section>
  );
}
