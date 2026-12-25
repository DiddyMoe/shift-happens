import { useMemo, useRef, useState } from "react";
import { Link } from "react-router";
import { formatLocalTimestamp } from "../lib/fileDetails";
import { scheduleHref, type Schedule } from "../lib/schedules";
import { textSearchKey } from "../lib/text";
import { PlanTags } from "../schedule/PlanTags";
import { ScheduleRowMenu } from "./ScheduleRowMenu";
import { inFilter, listFilters, type ListFilter } from "./listFilters";
import type { ScheduleActions } from "./scheduleActions";
import {
  monthName,
  ownName,
  periodLabelWithYear,
  periodOf,
  sameDateDrafts,
  scheduleWords,
  type Reminder,
  type ShiftCount,
} from "./yearPlan";

/** A dash matches however it is typed or spaced. */
const searchText = (text: string) =>
  textSearchKey(text).replace(/\s*[–—-]\s*/gu, "-");

/** What a search can match: the name, the dates as the row writes them, and
 * each end as a date or a month with its year. */
function searchable(schedule: Schedule) {
  const { name, start_date, end_date } = schedule;
  const ends = [start_date, end_date].flatMap((date) => [
    periodLabelWithYear({ start: date, end: date }),
    `${monthName(date)} ${date.slice(0, 4)}`,
  ]);
  const dates = periodLabelWithYear(periodOf(schedule));
  return searchText([name, dates, start_date, end_date, ...ends].join(" "));
}

/** Every saved schedule, newest dates first, with search and filters. */
export function ScheduleList({
  schedules,
  filter,
  onFilter,
  today,
  reminder,
  counts,
  details,
  currentId,
  actions,
}: {
  schedules: readonly Schedule[];
  filter: ListFilter;
  onFilter: (filter: ListFilter) => void;
  today: string;
  reminder: Reminder;
  counts: ReadonlyMap<string, ShiftCount>;
  details: ReadonlyMap<string, string>;
  currentId: string | null;
  actions: ScheduleActions;
}) {
  const [search, setSearch] = useState("");
  const [sortCol, setSortCol] = useState<"dates" | "state" | "updated">(
    "dates",
  );
  const [sortAsc, setSortAsc] = useState(false);
  const searchField = useRef<HTMLInputElement>(null);
  const sorted = useMemo(() => {
    const dir = sortAsc ? 1 : -1;
    const rank = (s: Schedule) =>
      s.archived_at ? 3 : s.status === "final" ? 2 : 1;
    return [...schedules].sort((a, b) => {
      if (sortCol === "updated") {
        return (
          dir * a.updated_at.localeCompare(b.updated_at) ||
          b.start_date.localeCompare(a.start_date)
        );
      }
      if (sortCol === "state") {
        return (
          dir * (rank(a) - rank(b)) || b.start_date.localeCompare(a.start_date)
        );
      }
      return (
        dir * a.start_date.localeCompare(b.start_date) ||
        dir * a.end_date.localeCompare(b.end_date) ||
        dir * a.created_at.localeCompare(b.created_at)
      );
    });
  }, [schedules, sortCol, sortAsc]);
  function toggleSort(col: "dates" | "state" | "updated") {
    if (sortCol === col) setSortAsc((v) => !v);
    else {
      setSortCol(col);
      setSortAsc(col === "state");
    }
  }
  const matching = sorted.filter((s) => inFilter(s, filter, reminder, today));
  const query = searchText(search.trim());
  const rows = query
    ? matching.filter((s) => searchable(s).includes(query))
    : matching;
  const dueUnknown = reminder.kind === "loading" || reminder.kind === "failed";
  const countOf = (value: ListFilter) =>
    value === "due" && reminder.kind !== "on"
      ? null
      : sorted.filter((s) => inFilter(s, value, reminder, today)).length;

  function help() {
    const orderLabel =
      sortCol === "dates"
        ? sortAsc
          ? "oldest dates first"
          : "newest dates first"
        : sortCol === "state"
          ? sortAsc
            ? "drafts first"
            : "archived first"
          : sortAsc
            ? "oldest edits first"
            : "most recently changed first";
    switch (filter) {
      case "all":
        return `Every saved schedule, ${orderLabel}.`;
      case "non_archived":
        return "Drafts and finals that are not archived.";
      case "draft":
        return "Drafts can still be edited.";
      case "awaiting":
        return "Finals with no publish date. Review any changes, then record when staff received the schedule. Printing or exporting leaves it on this list.";
      case "final": {
        const finals = sorted.filter((s) =>
          inFilter(s, "final", reminder, today),
        );
        const published = finals.filter((s) => s.published_on).length;
        return `${published} of ${finals.length} published.`;
      }
      case "archived":
        return "Read-only records. An archived schedule can’t be made active again.";
      case "due":
        return reminder.kind === "loading"
          ? "Loading the reminder setting…"
          : reminder.kind === "failed"
            ? "The reminder setting isn’t available, so due drafts can’t be shown."
            : reminder.kind === "off"
              ? "Publish reminders are off."
              : "Drafts to publish within 7 days, and late ones that haven’t ended.";
    }
  }

  function emptyText() {
    if (query) return "No schedules match that search.";
    switch (filter) {
      case "due":
        return "No drafts are due in the next 7 days, and none are late.";
      case "awaiting":
        return "No finals are waiting for a publish date.";
      case "archived":
        return "Nothing has been archived.";
      case "final":
        return schedules.some((s) => s.finalized_once)
          ? "No active schedule is final."
          : "No schedule has been made final yet.";
      case "draft":
        return "There are no drafts.";
      case "non_archived":
        if (schedules.length > 0) return "No schedule is active.";
        return "There are no schedules yet.";
      case "all":
        return "There are no schedules yet.";
    }
  }

  return (
    <>
      <div className="yl-bar">
        <div className="pill-row" role="group" aria-label="Show schedules">
          {listFilters.map(({ value, label }) => {
            const count = countOf(value);
            return (
              <button
                key={value}
                type="button"
                className="pill"
                aria-pressed={value === filter}
                onClick={() => onFilter(value)}
              >
                {label}
                {count !== null && <span className="yl-count">{count}</span>}
              </button>
            );
          })}
        </div>
        <input
          ref={searchField}
          type="search"
          className="yl-search"
          aria-label="Search schedules"
          placeholder="Search by name or date"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      <p className="yl-help">
        {help()}
        {filter === "due" && !dueUnknown && (
          <>
            {" "}
            <Link to="/settings?tab=rules">Publication settings</Link>
          </>
        )}
        {query && ` ${rows.length} of ${matching.length} shown.`}
      </p>
      {rows.length === 0 ? (
        (query || filter !== "due" || reminder.kind === "on") && (
          <div className="empty">
            <p>{emptyText()}</p>
            {query ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setSearch("");
                  searchField.current?.focus();
                }}
              >
                Clear search
              </button>
            ) : (
              schedules.length === 0 && (
                <Link className="btn btn-primary" to="/?open=generate">
                  New schedule…
                </Link>
              )
            )}
          </div>
        )
      ) : (
        <div className="table-wrap">
          <table className="data-table yl-table">
            <caption className="visually-hidden">
              Saved schedules,{" "}
              {listFilters.find((item) => item.value === filter)?.label}
            </caption>
            <thead>
              <tr>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "dates"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`hist-sort-btn${sortCol === "dates" ? " is-active" : ""}`}
                    onClick={() => toggleSort("dates")}
                  >
                    Schedule {sortCol === "dates" ? (sortAsc ? "↑" : "↓") : ""}
                  </button>
                </th>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "state"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`hist-sort-btn${sortCol === "state" ? " is-active" : ""}`}
                    onClick={() => toggleSort("state")}
                  >
                    State {sortCol === "state" ? (sortAsc ? "↑" : "↓") : ""}
                  </button>
                </th>
                <th scope="col">Publishing</th>
                <th
                  scope="col"
                  aria-sort={
                    sortCol === "updated"
                      ? sortAsc
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`hist-sort-btn${sortCol === "updated" ? " is-active" : ""}`}
                    onClick={() => toggleSort("updated")}
                  >
                    Last changed{" "}
                    {sortCol === "updated" ? (sortAsc ? "↑" : "↓") : ""}
                  </button>
                </th>
                <th scope="col" className="actions">
                  <span className="visually-hidden">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((schedule) => {
                const archived = schedule.archived_at !== null;
                const count = counts.get(schedule.id);
                const name = ownName(schedule);
                const detail = details.get(schedule.id);
                const dates = periodLabelWithYear(periodOf(schedule));
                const label = [name, dates, detail].filter(Boolean).join(" · ");
                const words = scheduleWords(schedule, reminder, today);
                const record =
                  schedule.status === "final" &&
                  !schedule.published_on &&
                  !archived;
                return (
                  <tr key={schedule.id}>
                    <th scope="row">
                      <Link to={scheduleHref(schedule.id)}>{dates}</Link>
                      {name && <small>{name}</small>}
                      {detail && <small>{detail}</small>}
                    </th>
                    <td>
                      <span className="cluster yl-tags">
                        <PlanTags
                          schedule={schedule}
                          current={schedule.id === currentId}
                        />
                        {count && !archived && schedule.end_date >= today && (
                          <span className="fine-print">
                            {count.total === 0
                              ? "No shifts"
                              : count.open > 0
                                ? `${count.open} open`
                                : "All filled"}
                          </span>
                        )}
                      </span>
                    </td>
                    <td>
                      {archived ? (
                        schedule.published_on ? (
                          words.head
                        ) : (
                          <span className="muted">Not published</span>
                        )
                      ) : (
                        <>
                          <span
                            className={
                              words.tone === "late" ? "yl-late" : undefined
                            }
                          >
                            {words.head}
                          </span>
                          <small>{words.sub}</small>
                        </>
                      )}
                    </td>
                    <td className="muted">
                      {formatLocalTimestamp(schedule.updated_at)}
                    </td>
                    <td className="actions">
                      <span className="yl-actions">
                        {record ? (
                          <button
                            type="button"
                            className="btn btn-sm"
                            aria-haspopup="dialog"
                            aria-label={`Record publication of ${label}`}
                            onClick={() =>
                              actions.changes(schedule, "published")
                            }
                          >
                            Record…
                          </button>
                        ) : (
                          <Link
                            className="btn btn-sm"
                            aria-label={`Open ${label}`}
                            to={scheduleHref(schedule.id)}
                          >
                            Open
                          </Link>
                        )}
                        <ScheduleRowMenu
                          schedule={schedule}
                          label={label}
                          isCurrent={schedule.id === currentId}
                          hasTwin={
                            sameDateDrafts(schedule, schedules).length > 0
                          }
                          actions={actions}
                        />
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
