import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { MenuChevron, Popover } from "../Popover";
import { displayLocalDate } from "../lib/localDate";
import { scheduleHref, type Schedule } from "../lib/schedules";
import { textSearchKey } from "../lib/text";
import { PlanTags } from "./PlanTags";

/** Switches the workspace to another draft or final plan. Archived plans are
 * listed in All schedules. */
export function PlanPicker({
  schedules,
  details,
  openId,
  currentId,
  onSwitch,
  onGenerate,
  onImport,
  triggerLabel,
  triggerTitle,
  triggerClassName,
}: {
  schedules: readonly Schedule[];
  details: ReadonlyMap<string, string>;
  openId: string | null;
  currentId: string | null;
  onSwitch: () => void;
  onGenerate?: (() => void) | undefined;
  onImport?: (() => void) | undefined;
  triggerLabel?: ReactNode;
  triggerTitle?: string;
  triggerClassName?: string;
}) {
  const [query, setQuery] = useState("");
  const needle = textSearchKey(query);
  const { drafts, finals } = useMemo(() => {
    const matches = needle
      ? schedules.filter((schedule) => {
          const hay = textSearchKey(
            [
              schedule.name,
              displayLocalDate(schedule.start_date),
              displayLocalDate(schedule.end_date),
              details.get(schedule.id) ?? "",
            ].join(" "),
          );
          return hay.includes(needle);
        })
      : schedules;
    return {
      drafts: matches.filter((s) => s.status === "draft"),
      finals: matches.filter((s) => s.status !== "draft"),
    };
  }, [schedules, details, needle]);

  const showSearch = schedules.length >= 4;
  const showGroupHeadings = drafts.length > 0 && finals.length > 0;
  const renderList = (items: readonly Schedule[]) => (
    <ul className="plan-picker-list">
      {items.map((schedule) => (
        <li key={schedule.id}>
          <Link
            className="plan-picker-item"
            to={scheduleHref(schedule.id)}
            aria-current={schedule.id === openId ? "true" : undefined}
            onClick={(event) => {
              setQuery("");
              // With one of these keys held, the link doesn't switch the plan.
              const modified =
                event.ctrlKey ||
                event.shiftKey ||
                event.altKey ||
                event.metaKey;
              if (schedule.id !== openId && !modified) onSwitch();
            }}
          >
            <span className="plan-picker-name">{schedule.name}</span>
            <span className="plan-picker-meta">
              <span className="display">
                {displayLocalDate(schedule.start_date)} to{" "}
                {displayLocalDate(schedule.end_date)}
              </span>
              <PlanTags
                schedule={schedule}
                current={schedule.id === currentId}
              />
            </span>
            {details.has(schedule.id) && (
              <span className="plan-picker-meta">
                {details.get(schedule.id)}
              </span>
            )}
          </Link>
        </li>
      ))}
    </ul>
  );

  return (
    <Popover
      label={
        triggerLabel ?? (
          <>
            Switch schedule
            <MenuChevron />
          </>
        )
      }
      ariaLabel={
        triggerTitle ? `${triggerTitle} · Switch schedule` : "Switch schedule"
      }
      title={triggerTitle}
      align="left"
      className={triggerClassName}
      panelLabel="Schedules"
      panelClassName="menu plan-picker"
    >
      <>
        {showSearch && (
          <div className="plan-picker-search" data-popover-keep-open="true">
            <input
              type="search"
              aria-label="Filter schedules"
              placeholder="Filter schedules…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        )}
        <div className="plan-picker-scroll">
          {schedules.length === 0 && (
            <p className="menu-note">No draft or final schedules.</p>
          )}
          {schedules.length > 0 &&
            drafts.length === 0 &&
            finals.length === 0 && (
              <p className="menu-note">No schedules match "{query.trim()}".</p>
            )}
          {drafts.length > 0 && (
            <>
              {showGroupHeadings && (
                <span className="menu-group-label">Drafts</span>
              )}
              {renderList(drafts)}
            </>
          )}
          {finals.length > 0 && (
            <>
              {showGroupHeadings && (
                <span className="menu-group-label">Final</span>
              )}
              {renderList(finals)}
            </>
          )}
        </div>
        <div className="plan-picker-footer">
          {onGenerate && (
            <button
              type="button"
              className="menu-item"
              onClick={() => {
                setQuery("");
                onGenerate();
              }}
            >
              + New schedule…
            </button>
          )}
          {onImport && (
            <button
              type="button"
              className="menu-item"
              aria-haspopup="dialog"
              onClick={() => {
                setQuery("");
                onImport();
              }}
            >
              Import schedule…
            </button>
          )}
          <Link
            className="menu-item"
            to="/schedules"
            onClick={() => setQuery("")}
          >
            All schedules
          </Link>
        </div>
      </>
    </Popover>
  );
}
