import { Fragment, type ReactNode } from "react";
import { Link } from "react-router";
import { CheckIcon, QuestionIcon } from "../components/icons";
import { LoadingLine } from "../components/LoadingLine";
import { formatHours } from "../lib/duration";
import type { AppError } from "../lib/ipc";
import type { GenerationReadiness } from "../lib/generation";
import { dayAndTime, dayTitle } from "../lib/handoffWeeks";
import { inclusiveEnd } from "../lib/localDate";
import { plural } from "../lib/text";
import { HowItWorks, LoadError } from "../RecordControls";
import { periodLabel, shortDate } from "../year/yearPlan";
import { FatalDetails } from "./BuildNotes";
import {
  minimumsAgainstHours,
  peopleList,
  requestsElsewhere,
  shiftsAWeek,
} from "./draftText";

/** "ok" is counted in, "check" is worth a look, "needed" has to be set up. */
type Tone = "ok" | "check" | "needed";

function Item({
  tone,
  title,
  children,
}: {
  tone: Tone;
  title: string;
  children?: ReactNode;
}) {
  return (
    <li className={`is-${tone}`}>
      {tone === "ok" ? <CheckIcon /> : <QuestionIcon />}
      <div>
        <b>
          {tone !== "ok" && (
            <span className="visually-hidden">
              {tone === "check" ? "To check: " : "Needed first: "}
            </span>
          )}
          {title}
        </b>
        {children}
      </div>
    </li>
  );
}

const needsDay = (date: string) => `/positions-coverage?date=${date}`;

/** Shifts that nobody can be left for, however the draft is built. */
function StaysOpen({ ready }: { ready: GenerationReadiness }) {
  const { gaps, daily_shortfalls } = ready.capacity;
  const staff = ready.active_employee_count;
  const open = daily_shortfalls.reduce((sum, day) => sum + day.open, 0);
  const worst = [...gaps].sort((a, b) => b.required - a.required)[0];
  if (staff === 0 || (open === 0 && !worst)) return null;
  return (
    <Item
      tone="check"
      title={
        open > 0
          ? `At least ${plural(open, "shift")} will stay open`
          : "Too few people at the busiest time"
      }
    >
      <span>
        {open > 0
          ? `${plural(daily_shortfalls.length, "day needs", "days need")} more shifts than you have people, and nobody gets two shifts on one day.`
          : `${worst!.required} are needed at once on ${dayAndTime(worst!.at)}, and you have ${staff}.`}
      </span>
      <details>
        <summary>Which days</summary>
        <ul className="draft-days">
          {daily_shortfalls.map((day) => (
            <li key={day.date}>
              <Link to={needsDay(day.date)}>{dayTitle(day.date)}</Link>{" "}
              {day.open + staff} shifts, at least {day.open} open
            </li>
          ))}
          {gaps.map((gap) => (
            <li key={gap.at}>
              {dayAndTime(gap.at)}: {gap.required} needed at once.{" "}
              {gap.coverage_dates.map((date, index) => (
                <Fragment key={date}>
                  {index > 0 && ", "}
                  <Link to={needsDay(date)}>{dayTitle(date)}</Link>
                </Fragment>
              ))}
            </li>
          ))}
        </ul>
      </details>
    </Item>
  );
}

function Shifts({ ready }: { ready: GenerationReadiness }) {
  const changed = ready.adjusted_dates;
  const week = shiftsAWeek(ready.weeks);
  return (
    <Item tone="ok" title={plural(ready.planned_slot_count, "shift")}>
      <span>
        {week && ready.weeks.length > 1
          ? `${week}, from your weekly needs`
          : "From your weekly needs"}
      </span>
      {changed.length > 0 && (
        <details>
          <summary>
            With {plural(changed.length, "date")} changed just for that day
          </summary>
          <ul className="draft-days">
            {changed.map((date) => (
              <li key={date}>
                <Link to={needsDay(date)}>{dayTitle(date)}</Link>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Item>
  );
}

interface Named {
  ready: GenerationReadiness;
  /** What to call each active person in a list. */
  names: ReadonlyMap<string, string>;
}

function People({ ready, names }: Named) {
  const staff = ready.active_employee_count;
  const nights = ready.night_employees;
  if (staff === 0)
    return (
      <Item tone="needed" title="Nobody to schedule">
        <span>
          Every shift would stay open. <Link to="/employees">Add people</Link>
        </span>
      </Item>
    );
  if (ready.night_shift_count > 0 && nights.length === 0)
    return (
      <Item tone="check" title={`${plural(staff, "person", "people")}`}>
        <span>
          Nobody can work nights, so{" "}
          {plural(ready.night_shift_count, "night shift")} will stay open.{" "}
          <Link to="/employees">Open People</Link>
        </span>
      </Item>
    );
  return (
    <Item tone="ok" title={plural(staff, "person", "people")}>
      <span>
        {ready.night_shift_count === 0
          ? "No night shifts on these dates"
          : nights.length === staff
            ? "Everyone can work nights"
            : `${nights.length} can work nights: ${peopleList(nights, names)}`}
      </span>
    </Item>
  );
}

function TimeOff({ ready, names }: Named) {
  const {
    approved_time_off: approved,
    requested_time_off: requested,
    requested_time_off_elsewhere: elsewhere,
  } = ready;
  return (
    <>
      <Item
        tone="ok"
        title={
          approved.entry_count === 0
            ? "No approved time off in these weeks"
            : `Time off for ${plural(approved.employees.length, "person", "people")}`
        }
      >
        <span>
          {approved.entry_count > 0
            ? `${peopleList(approved.employees, names)}. No shifts on those days`
            : requested.entry_count === 0
              ? (requestsElsewhere(elsewhere) ?? "No requests are waiting")
              : null}
        </span>
      </Item>
      {requested.entry_count > 0 && (
        <Item
          tone="check"
          title={plural(
            requested.entry_count,
            "request is waiting",
            "requests are waiting",
          )}
        >
          <span>
            {peopleList(requested.employees, names)}. Avoided where possible,
            but not promised until you answer.{" "}
            <Link to="/availability-pto">Open Time off</Link>
          </span>
        </Item>
      )}
    </>
  );
}

function Minimums({ ready }: { ready: GenerationReadiness }) {
  const words = minimumsAgainstHours(ready);
  const partial = ready.partial_minimum_periods;
  return (
    <>
      {words && (
        <Item tone={words.short ? "check" : "ok"} title={words.title}>
          <span>{words.detail}</span>
        </Item>
      )}
      {partial.length > 0 && (
        <Item tone="ok" title="Some minimum periods are cut off">
          <span>
            They reach past these dates, so their full minimum is not aimed for.
            Limits still count.
          </span>
          <details>
            <summary>Which periods</summary>
            <ul className="draft-days">
              {partial.map((p) => (
                <li key={`${p.period}/${p.start_date}`}>
                  {p.period === "week" ? "Workweek" : "Two weeks"} from{" "}
                  {shortDate(p.start_date)} to{" "}
                  {shortDate(inclusiveEnd(p.end_exclusive) ?? p.end_exclusive)},{" "}
                  {plural(p.employee_count, "person", "people")}
                </li>
              ))}
            </ul>
          </details>
        </Item>
      )}
    </>
  );
}

/** The seam with the schedule before. Nothing is carried over from it. */
function Before({ ready }: { ready: GenerationReadiness }) {
  const before = ready.previous_schedule;
  if (!before || before.gap_days > 6) return null;
  const late = before.late_shift_count;
  return (
    <Item
      tone="check"
      title={`Follows ${periodLabel({ start: before.start_date, end: before.end_date })}`}
    >
      <span>
        Hours, rest and days in a row start from zero here.{" "}
        {late > 0 &&
          `${plural(late, "shift")} from before ${late === 1 ? "runs" : "run"} into the first day. `}
        Check the first days before you keep the draft.
      </span>
    </Item>
  );
}

export function WhatGoesIn({
  ready,
  names,
  error,
  message,
  loading,
  checking,
  onRetry,
}: {
  ready: GenerationReadiness | null;
  names: Named["names"];
  /** A setup problem the check itself found. */
  error: AppError | null;
  /** The check did not finish. */
  message: string;
  /** Nothing to show yet. */
  loading: boolean;
  /** What is shown is being checked again. */
  checking: boolean;
  onRetry: () => void;
}) {
  return (
    <>
      <h2>What goes in</h2>
      {message && <LoadError message={message} onRetry={onRetry} />}
      {error && <FatalDetails error={error} />}
      {loading && (
        <LoadingLine text="Checking your weekly needs, people and rules…" />
      )}
      {ready && (
        <ul
          className={`draft-list${checking ? " is-refreshing" : ""}`}
          aria-busy={checking}
        >
          <Shifts ready={ready} />
          <People ready={ready} names={names} />
          <TimeOff ready={ready} names={names} />
          <Minimums ready={ready} />
          <StaysOpen ready={ready} />
          <Before ready={ready} />
        </ul>
      )}
      {ready && (
        <HowItWorks label="How a draft is built">
          <p>
            Nobody gets two shifts on one day, less rest than your rules ask
            for, or more days in a row than they allow. A shift that cannot be
            filled within the rules stays open for you.
          </p>
          <p>
            Hours, minimums, limits and overtime count this schedule only, not
            other schedules or your payroll system. The shifts hold{" "}
            {formatHours(ready.capacity.paid_minutes)} in all, with{" "}
            {ready.capacity.peak} people needed at the busiest time.
          </p>
          <p>
            Overlap, rest and days in a row use the clock times of the shifts,
            without a correction for daylight saving time.
          </p>
        </HowItWorks>
      )}
    </>
  );
}
