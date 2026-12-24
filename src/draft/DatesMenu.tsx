import { useState } from "react";
import { calendarMonthRange, moveDate } from "../lib/localDate";
import { useAnnouncement } from "../lib/announce";
import { PERIOD_WEEKS } from "../lib/periods";
import { MenuChevron, Popover } from "../Popover";
import { moveMonth, periodLabelWithYear, type Period } from "../year/yearPlan";
import { MOST_DAYS, validPeriod } from "./draftText";

const samePeriod = (a: Period, b: Period) =>
  a.start === b.start && a.end === b.end;

/** The dates as a button, with a menu to pick any others. */
export function DatesMenu({
  period,
  suggested,
  replaces,
  disabled,
  onPick,
}: {
  period: Period;
  /** The first dates nothing covers yet. */
  suggested: Period | null;
  /** Other dates build a new draft in place of the one on screen. */
  replaces: boolean;
  disabled: boolean;
  onPick: (period: Period) => void;
}) {
  // What is typed belongs to the dates it started from.
  const [draft, setDraft] = useState({ from: period, to: period });
  const typed = samePeriod(draft.from, period) ? draft.to : period;
  const valid = validPeriod(typed);
  const message = `Choose dates spanning 1–${MOST_DAYS} days.`;
  useAnnouncement(valid ? null : message);
  const type = (to: Period) => setDraft({ from: period, to });
  const month = moveMonth(typed.start.slice(0, 7), 1);
  const nextMonth = calendarMonthRange(month);
  return (
    <Popover
      className="btn draft-pick"
      align="left"
      disabled={disabled}
      panelLabel="Dates of the schedule"
      panelClassName="draft-dates"
      label={
        <>
          <b className="display">{periodLabelWithYear(period)}</b>
          <MenuChevron />
        </>
      }
    >
      <div data-popover-keep-open className="draft-dates-fields">
        <div className="fields-2">
          <label>
            First day
            <input
              type="date"
              value={typed.start}
              onChange={(e) => type({ ...typed, start: e.target.value })}
            />
          </label>
          <label>
            Last day
            <input
              type="date"
              value={typed.end}
              min={typed.start}
              max={moveDate(typed.start, MOST_DAYS - 1)}
              aria-invalid={valid ? undefined : true}
              onChange={(e) => type({ ...typed, end: e.target.value })}
            />
          </label>
        </div>
        <div className="cluster">
          {suggested && !samePeriod(suggested, typed) && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => type(suggested)}
            >
              First open dates
            </button>
          )}
          {PERIOD_WEEKS.map((weeks) => {
            const end = moveDate(typed.start, weeks * 7 - 1);
            return (
              <button
                key={weeks}
                type="button"
                className="btn btn-sm"
                disabled={!end}
                onClick={() => type({ ...typed, end })}
              >
                {weeks === 1 ? "1 week" : `${weeks} weeks`}
              </button>
            );
          })}
          {nextMonth.ok && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                type({
                  start: nextMonth.value.start_date,
                  end: nextMonth.value.end_date,
                })
              }
            >
              Next whole month
            </button>
          )}
        </div>
      </div>
      {!valid && <p className="field-error">{message}</p>}
      {replaces && (
        <p className="fine-print">
          Other dates build a new draft in place of this one.
        </p>
      )}
      <button
        type="button"
        className="btn btn-primary"
        disabled={!valid || samePeriod(typed, period)}
        onClick={() => onPick(typed)}
      >
        Use these dates
      </button>
    </Popover>
  );
}
