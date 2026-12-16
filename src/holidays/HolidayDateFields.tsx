import {
  mondayFirst as weekdays,
  MONTH_NAMES as months,
  weekdayLabels,
} from "../lib/calendar";
import { useId } from "react";
import { useCommandQuery } from "../hooks/useCommandQuery";
import {
  previewHolidayDate,
  type DateKind,
  type HolidayData,
  type RotationPreview,
} from "../lib/holidays";
import { displayLocalDateWithWeekday } from "../lib/localDate";
import { groupLabel } from "./labels";

const dateRules: readonly { value: DateKind; label: string }[] = [
  { value: "fixed", label: "Same date every year" },
  { value: "nth_weekday", label: "Weekday of the month" },
  { value: "last_weekday", label: "Last weekday of the month" },
  { value: "exact_date", label: "One-time date" },
];
const occurrences = ["First", "Second", "Third", "Fourth"];

/** The holiday's date rule, with the date it falls on in the chosen year. */
export function HolidayDateFields({
  data,
  year,
  rotation,
  onChange,
}: {
  data: HolidayData;
  year: number;
  rotation?: RotationPreview | undefined;
  onChange: (data: HolidayData) => void;
}) {
  const helpId = useId();
  const workingGroup =
    rotation && data.holiday_set === "a"
      ? groupLabel(rotation.set_a_group)
      : rotation && data.holiday_set === "b"
        ? groupLabel(rotation.set_b_group)
        : null;
  // Keep unrelated fields out of both the request and its refresh key.
  const rule: HolidayData = {
    name: "Holiday preview",
    holiday_set: "none",
    date_kind: data.date_kind,
    month: data.month,
    day_of_month: data.day_of_month,
    weekday: data.weekday,
    nth: data.nth,
    exact_date: data.exact_date,
    coverage_behavior: "normal",
    custom_coverage_template_id: null,
    active_status: "active",
    notes: null,
  };
  const { currentData, error } = useCommandQuery(
    JSON.stringify([rule, year]),
    () => previewHolidayDate(rule, year),
    250,
  );
  function changeKind(kind: DateKind) {
    onChange({
      ...data,
      date_kind: kind,
      month: kind === "exact_date" ? null : 1,
      day_of_month: kind === "fixed" ? 1 : null,
      weekday:
        kind === "nth_weekday" || kind === "last_weekday" ? "monday" : null,
      nth: kind === "nth_weekday" ? 1 : null,
      exact_date:
        kind === "exact_date" ? `${String(year).padStart(4, "0")}-01-01` : null,
    });
  }
  return (
    <>
      <div className="fields">
        <label>
          Date rule
          <select
            value={data.date_kind}
            aria-describedby={helpId}
            onChange={(e) => {
              const rule = dateRules.find((r) => r.value === e.target.value);
              if (rule) changeKind(rule.value);
            }}
          >
            {dateRules.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label}
              </option>
            ))}
          </select>
        </label>
        {data.date_kind !== "exact_date" && (
          <label>
            Month
            <select
              value={data.month ?? ""}
              onChange={(e) =>
                onChange({ ...data, month: Number(e.target.value) })
              }
            >
              {months.map((m, i) => (
                <option key={m} value={i + 1}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        )}
        {data.date_kind === "fixed" && (
          <label>
            Day of month
            <input
              required
              type="number"
              min="1"
              max="31"
              step="1"
              value={data.day_of_month ?? ""}
              onChange={(e) =>
                onChange({
                  ...data,
                  day_of_month:
                    e.target.value === "" ? null : Number(e.target.value),
                })
              }
            />
          </label>
        )}
        {(data.date_kind === "nth_weekday" ||
          data.date_kind === "last_weekday") && (
          <label>
            Weekday
            <select
              value={data.weekday ?? ""}
              onChange={(e) => {
                const weekday = weekdays.find((w) => w === e.target.value);
                if (weekday) onChange({ ...data, weekday });
              }}
            >
              {weekdays.map((w) => (
                <option key={w} value={w}>
                  {weekdayLabels[w]}
                </option>
              ))}
            </select>
          </label>
        )}
        {data.date_kind === "nth_weekday" && (
          <label>
            Occurrence
            <select
              value={data.nth ?? ""}
              onChange={(e) =>
                onChange({ ...data, nth: Number(e.target.value) })
              }
            >
              {occurrences.map((label, i) => (
                <option key={label} value={i + 1}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        )}
        {data.date_kind === "exact_date" && (
          <label>
            Date
            <input
              required
              type="date"
              min="0001-01-01"
              max="9999-12-31"
              value={data.exact_date ?? ""}
              onChange={(e) =>
                onChange({ ...data, exact_date: e.target.value || null })
              }
            />
          </label>
        )}
      </div>
      <p className="field-help" id={helpId}>
        For February 29, use a one-time date. Observed or substitute days
        aren&rsquo;t added.
      </p>
      {error ? (
        <div className="notice notice-error" role="alert">
          <p>{error}</p>
        </div>
      ) : (
        <div className="panel-quiet hol-date-preview" role="status">
          <p>
            {!currentData ? (
              <>Calculating the date in {year}…</>
            ) : currentData.resolved_date ? (
              <>
                In {year}:{" "}
                <strong className="display">
                  {displayLocalDateWithWeekday(currentData.resolved_date)}
                </strong>
                {workingGroup && (
                  <>
                    {" "}
                    ·{" "}
                    <span
                      className={
                        data.holiday_set === "a"
                          ? "tag tag-set-a"
                          : "tag tag-set-b"
                      }
                    >
                      Worked by Group {workingGroup}
                    </span>
                  </>
                )}
              </>
            ) : (
              <>No date in {year}.</>
            )}
          </p>
        </div>
      )}
    </>
  );
}
