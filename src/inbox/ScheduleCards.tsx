import { useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import type { AttentionSummary } from "../lib/attentionSignals";
import { weekSpanLabel } from "../lib/board";
import { desktopInvoke, readCommandResult } from "../lib/ipc";
import { errorText } from "../lib/recordFeedback";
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
  selectedKey,
}: {
  items: AttentionSummary["dueDrafts"];
  today: string;
  selectedKey?: string | null | undefined;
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
  const anyOverdue = items.some((item) => item.overdue);
  return (
    <section
      className={`inbox-card ${anyOverdue ? "is-tier-danger" : "is-tier-warn"}`}
      aria-labelledby="inbox-due"
    >
      <h3 id="inbox-due">{dueTitle(items)}</h3>
      {items.map(({ schedule, deadline, overdue }) => {
        // Null once the read is over without a count for it.
        const count = counts.error
          ? null
          : (counts.data?.get(schedule.id) ??
            (counts.loading ? undefined : null));
        const started = schedule.start_date <= today;
        const filled = count ? count.total - count.open : 0;
        const lateDays = overdue
          ? Math.max(1, -daysBetween(today, deadline))
          : 0;
        return (
          <div
            key={schedule.id}
            className={`inbox-row${selectedKey === `draft:${schedule.id}` ? " is-selected" : ""}`}
            data-inbox-row={`draft:${schedule.id}`}
            role="group"
            aria-label={schedule.name}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <ScheduleName schedule={schedule} />
                {overdue ? (
                  <span className="tag tag-danger">Overdue {lateDays}d</span>
                ) : (
                  <span className="tag tag-warn">Due soon</span>
                )}
              </div>
              <small>
                {startText(schedule.start_date, today)}. {countText(count)},{" "}
                {targetText(deadline, today)}
              </small>
            </div>
            {count && count.total > 0 && (
              <span
                className="inbox-progress-group"
                title={`${filled}/${count.total} shifts filled`}
              >
                <span className="inbox-progress" aria-hidden="true">
                  <span style={{ flexGrow: filled }} />
                  {count.open > 0 && <i style={{ flexGrow: count.open }} />}
                </span>
                <span className="inbox-ratio num">
                  {filled}/{count.total}
                </span>
              </span>
            )}
            <div className="inbox-row-actions">
              <Link
                className={`btn${overdue || !started ? " btn-primary" : ""}`}
                to={scheduleHref(schedule.id) + (started ? "" : "&open=issues")}
                aria-label={`${started ? "Open" : "Review"} ${schedule.name}`}
                data-inbox-open
              >
                {overdue ? "Review & fix" : started ? "Open" : "Review"}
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
  selectedKey,
  onPublished,
}: {
  schedules: readonly Schedule[];
  today: string;
  selectedKey?: string | null | undefined;
  onPublished: () => void;
}) {
  const [savingId, setSavingId] = useState<string | null>(null);
  const [publishedLocally, setPublishedLocally] = useState<readonly Schedule[]>(
    [],
  );
  const [pubError, setPubError] = useState("");

  const savedIds = new Set(publishedLocally.map((s) => s.id));
  const combined = [
    ...schedules,
    ...publishedLocally.filter(
      (saved) => !schedules.some((s) => s.id === saved.id),
    ),
  ];
  if (!combined.length) return null;

  async function publishToday(schedule: Schedule) {
    if (savingId !== null) return;
    setSavingId(schedule.id);
    setPubError("");
    try {
      readCommandResult(
        await desktopInvoke<string | null>("update_roster_publication", {
          request: {
            schedule_id: schedule.id,
            published_on: today,
          },
        }),
      );
      setPublishedLocally((prev) =>
        prev.some((s) => s.id === schedule.id) ? prev : [...prev, schedule],
      );
      onPublished();
    } catch (error: unknown) {
      setPubError(errorText(error));
    } finally {
      setSavingId(null);
    }
  }

  async function undoPublish(schedule: Schedule) {
    if (savingId !== null) return;
    setSavingId(schedule.id);
    setPubError("");
    try {
      readCommandResult(
        await desktopInvoke<string | null>("update_roster_publication", {
          request: {
            schedule_id: schedule.id,
            published_on: null,
          },
        }),
      );
      setPublishedLocally((prev) => prev.filter((s) => s.id !== schedule.id));
      onPublished();
    } catch (error: unknown) {
      setPubError(errorText(error));
    } finally {
      setSavingId(null);
    }
  }

  const remaining = combined.filter((s) => !savedIds.has(s.id)).length;

  return (
    <section
      className="inbox-card is-tier-warn"
      aria-labelledby="inbox-publish"
    >
      <h3 id="inbox-publish">
        {remaining === 0
          ? "Publication recorded"
          : `${countWord(remaining)} ${remaining === 1 ? "schedule is" : "schedules are"} final but not published`}
      </h3>
      {pubError && <p className="notice notice-error">{pubError}</p>}
      {combined.map((schedule) => {
        const done = savedIds.has(schedule.id);
        const busy = savingId === schedule.id;
        return (
          <div
            key={schedule.id}
            className={`inbox-row${done ? " is-decided" : ""}${selectedKey === `publish:${schedule.id}` ? " is-selected" : ""}`}
            data-inbox-row={`publish:${schedule.id}`}
            role="group"
            aria-label={schedule.name}
            tabIndex={-1}
          >
            <div className="inbox-row-text">
              <div className="inbox-row-titleline">
                <ScheduleName schedule={schedule} />
                {done ? (
                  <span className="tag tag-ok">Published today</span>
                ) : (
                  <span className="tag tag-warn">Awaiting publish</span>
                )}
              </div>
              <small>
                {startText(schedule.start_date, today)}.{" "}
                {done
                  ? `Publication date recorded for ${monthDay(today)}.`
                  : "No publish date recorded"}
              </small>
            </div>
            <div className="inbox-row-actions">
              {done ? (
                <button
                  type="button"
                  className="btn btn-quiet"
                  aria-disabled={savingId !== null || undefined}
                  onClick={() => void undoPublish(schedule)}
                >
                  {busy ? "Undoing…" : "Undo"}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  aria-disabled={savingId !== null || undefined}
                  onClick={() => void publishToday(schedule)}
                >
                  {busy ? "Saving…" : "Published today"}
                </button>
              )}
              <Link
                className="btn btn-quiet"
                to="/schedules?show=awaiting"
                aria-label={`Choose publish date for ${schedule.name}`}
                data-inbox-open
              >
                Other date…
              </Link>
            </div>
          </div>
        );
      })}
    </section>
  );
}
