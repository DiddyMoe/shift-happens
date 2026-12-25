import { Link } from "react-router";
import type { CSSProperties } from "react";
import { LoadError } from "../RecordControls";
import { shortWeekdays } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import {
  addLocalDays,
  formatLocalDate,
  localWeekday,
  parseLocalDate,
} from "../lib/localDate";
import { scheduleHref, type Schedule } from "../lib/schedules";
import type { SchedulingPolicy } from "../lib/schedulingPolicy";
import { plural } from "../lib/text";
import {
  ownName,
  periodLabel,
  periodOf,
  publishWords,
  scheduleWords,
  type Reminder,
} from "../year/yearPlan";
import {
  nextToPublish,
  peopleCount,
  restText,
  runText,
  tooLong,
  tooShort,
  unique,
  type PeriodCheck,
  type PeriodProblem,
  type Rest,
  type Run,
} from "./effects";
import { EffectList, EffectPanel, type EffectItem } from "./EffectPanel";
import { LimitChart } from "./LimitChart";
import type { Roster } from "./useCurrentRoster";

/** With nothing over the limit, the few that come closest. */
const NEAREST = 3;

const whenText = (roster: Roster, changed: boolean) =>
  `In ${roster.dates}, ${changed ? "if you save this" : "as it is now"}`;

/** Which shifts were counted, and what the counts cannot promise. */
function limitNotes(roster: Roster) {
  const { before, after, dates, schedule } = roster;
  const beside =
    before === "counted" && after === "counted"
      ? " and the shifts just before and after it"
      : before === "counted"
        ? " and the shifts just before it"
        : after === "counted"
          ? " and the shifts just after it"
          : "";
  const notes = [
    `This counts only ${dates}${beside}. A rule that changes nothing here can still matter in another month.`,
  ];
  const first = dayTitle(schedule.start_date);
  const last = dayTitle(schedule.end_date);
  if (before === "several")
    notes.push(
      `More than one final schedule ends just before ${first}, so their shifts are not counted.`,
    );
  if (after === "several")
    notes.push(
      `More than one final schedule starts just after ${last}, so their shifts are not counted.`,
    );
  if (before === "failed")
    notes.push(
      `The shifts just before ${first} could not be loaded, so they are not counted.`,
    );
  if (after === "failed")
    notes.push(
      `The shifts just after ${last} could not be loaded, so they are not counted.`,
    );
  return notes;
}

const personHref = (scheduleId: string, personName: string) =>
  `/?id=${encodeURIComponent(scheduleId)}&q=${encodeURIComponent(personName)}`;

const restItem =
  (scheduleId: string) =>
  (rest: Rest): EffectItem => ({
    id: `${rest.person.id}:${rest.next.actual_start_datetime}`,
    name: rest.person.name,
    detail: restText(rest),
    to: personHref(scheduleId, rest.person.name),
  });

export function RestEffect({
  roster,
  rests,
  savedRests,
  limit,
  savedLimit,
  savedRule,
  changed,
  onPick,
}: {
  roster: Roster;
  /** Every rest the rule applies to, as it is now set. */
  rests: readonly Rest[];
  savedRests: readonly Rest[];
  limit: number;
  savedLimit: number;
  /** What is saved today, such as "10 hours after every shift". */
  savedRule: string;
  changed: boolean;
  onPick: (minutes: number) => void;
}) {
  const short = tooShort(rests, limit);
  const before = tooShort(savedRests, savedLimit).length;
  const notes = limitNotes(roster);
  if (roster.byHand)
    notes.push(
      `The rest rule does not check shifts placed by hand (${roster.byHand} here).`,
    );
  return (
    <EffectPanel
      when={whenText(roster, changed)}
      title={
        !rests.length
          ? "No rests to check"
          : short.length
            ? `${plural(short.length, "rest")} shorter than ${formatHours(limit)}`
            : `No rest is shorter than ${formatHours(limit)}`
      }
      notes={notes}
    >
      {changed && (
        <p>
          {`Your rule today is ${savedRule}, and ${
            before === 0
              ? "no rest is"
              : before === 1
                ? "1 rest is"
                : `${before} rests are`
          } shorter than that.`}
        </p>
      )}
      {rests.length > 0 && (
        <LimitChart
          rests={rests.map(({ minutes }) => minutes)}
          limit={limit}
          onPick={onPick}
        />
      )}
      {short.length > 0 ? (
        <EffectList items={short.map(restItem(roster.schedule.id))} />
      ) : (
        rests.length > 0 && (
          <>
            <h3>The shortest now</h3>
            <EffectList
              items={rests.slice(0, NEAREST).map(restItem(roster.schedule.id))}
            />
          </>
        )
      )}
    </EffectPanel>
  );
}

const runItem =
  (scheduleId: string) =>
  (run: Run): EffectItem => ({
    id: `${run.person.id}:${run.start}`,
    name: run.person.name,
    detail: runText(run),
    to: personHref(scheduleId, run.person.name),
  });

function RunsChart({
  runs,
  limit,
  onPick,
}: {
  runs: readonly Run[];
  limit: number;
  onPick: (days: number) => void;
}) {
  const first =
    limit >= 3 && limit <= 9 ? 3 : Math.min(25, Math.max(1, limit - 3));
  const countCols = 7;
  const columns = Array.from({ length: countCols }, (_, i) => {
    const days = first + i;
    return { days, count: runs.filter((run) => run.days > days).length };
  });
  const most = Math.max(1, ...columns.map(({ count }) => count));
  return (
    <figure className="rules-chart">
      <figcaption>Stretches longer than each number of days</figcaption>
      <div
        className="rules-chart-plot"
        style={
          {
            "--rule-at": limit - first,
            "--columns": countCols,
          } as CSSProperties
        }
      >
        <div className="rules-chart-rule" aria-hidden="true">
          <span>{limit} d</span>
        </div>
        {columns.map(({ days, count }) => (
          <button
            key={days}
            type="button"
            className="rules-chart-column"
            aria-pressed={days === limit}
            aria-label={`Set limit to ${plural(days, "day")}. ${count === 1 ? "1 stretch is" : `${count} stretches are`} longer.`}
            onClick={() => onPick(days)}
          >
            <span className="rules-chart-area">
              <span className="rules-chart-count">{count}</span>
              <span
                className="rules-chart-bar"
                style={{ height: `${(count / most) * 84}%` }}
              />
            </span>
            <span className="rules-chart-label">{days} d</span>
          </button>
        ))}
      </div>
    </figure>
  );
}

export function RunsEffect({
  roster,
  runs,
  limit,
  savedLimit,
  onPick,
}: {
  roster: Roster;
  runs: readonly Run[];
  limit: number;
  savedLimit: number;
  onPick: (days: number) => void;
}) {
  const long = tooLong(runs, limit);
  const before = tooLong(runs, savedLimit).length;
  const changed = limit !== savedLimit;
  return (
    <EffectPanel
      when={whenText(roster, changed)}
      title={
        long.length
          ? `${plural(long.length, "stretch", "stretches")} longer than ${plural(limit, "day")}`
          : `Nobody works more than ${plural(limit, "day")} in a row`
      }
      notes={limitNotes(roster)}
    >
      {changed && (
        <p>
          {`Your rule today is ${plural(savedLimit, "day")}, and ${
            before === 0
              ? "nobody works longer than that"
              : before === 1
                ? "1 stretch is longer than that"
                : `${before} stretches are longer than that`
          }.`}
        </p>
      )}
      {runs.length > 0 && (
        <RunsChart runs={runs} limit={limit} onPick={onPick} />
      )}
      {long.length > 0 ? (
        <EffectList items={long.map(runItem(roster.schedule.id))} />
      ) : (
        runs.length > 0 && (
          <>
            <h3>The longest now</h3>
            <EffectList
              items={runs.slice(0, NEAREST).map(runItem(roster.schedule.id))}
            />
          </>
        )
      )}
    </EffectPanel>
  );
}

export function PublishEffect({
  schedules,
  reminder,
  savedLead,
  changed,
  today,
}: {
  schedules: readonly Schedule[];
  reminder: Reminder;
  savedLead: number | null;
  changed: boolean;
  today: string;
}) {
  const next = nextToPublish(schedules, today);
  const words = next && publishWords(next.start, reminder, today);
  const listed = schedules
    .filter((s) => !s.archived_at && s.end_date >= today)
    .sort((a, b) => a.start_date.localeCompare(b.start_date));
  return (
    <EffectPanel
      when={changed ? "If you save this" : "As it is now"}
      title={
        reminder.kind === "off"
          ? "No reminders to publish"
          : words
            ? `Next: ${words.head.charAt(0).toLowerCase()}${words.head.slice(1)}`
            : "No schedule to publish yet"
      }
      notes={["This is only a reminder. It never stops you."]}
    >
      {reminder.kind === "on" && next && words && (
        <p>
          {`${words.tone === "late" ? `${words.sub},` : "That is"} ${plural(reminder.lead, "day")} before ${dayTitle(next.start)}, when ${next.name} starts.`}
        </p>
      )}
      {changed && (
        <p>
          {savedLead === null
            ? "Reminders are off today."
            : `Your rule today is ${plural(savedLead, "day")}.`}
        </p>
      )}
      {listed.length > 0 && (
        <EffectList
          items={listed.map((schedule) => {
            const { head, sub } = scheduleWords(schedule, reminder, today);
            const name = ownName(schedule);
            return {
              id: schedule.id,
              name: `${periodLabel(periodOf(schedule))}${name ? `, ${name}` : ""}`,
              detail: `${head}. ${sub}.`,
              to: scheduleHref(schedule.id),
            };
          })}
        />
      )}
    </EffectPanel>
  );
}

export interface HoursCheck {
  readonly check: PeriodCheck | null;
  readonly error: string;
  readonly retry: () => void;
}

/** People over or under their hours by week, or by two-week pay period. */
export function HoursEffect({
  roster,
  period,
  now,
  saved,
  policy,
  savedRule,
  changed,
}: {
  roster: Roster;
  period: PeriodProblem["period"];
  now: HoursCheck;
  saved: PeriodCheck | null;
  policy: SchedulingPolicy;
  /** What is saved today, such as "Sunday". */
  savedRule: string;
  changed: boolean;
}) {
  const week = period === "week";
  const when = whenText(roster, changed);
  if (!week && !policy.twoWeekAnchorDate)
    return (
      <EffectPanel when={when} title="No pay periods yet">
        <p>
          Enter the first day of any pay period to see who is over or under
          their two-week hours.
        </p>
      </EffectPanel>
    );
  if (!now.check)
    return (
      <EffectPanel
        when={when}
        title={now.error ? "Hours not checked" : "Checking hours…"}
      >
        {now.error && <LoadError message={now.error} onRetry={now.retry} />}
      </EffectPanel>
    );
  const overtime = formatHours(policy.weeklyOvertimeThresholdMinutes);
  const counted = ({ problems }: PeriodCheck) =>
    problems.filter((p) => p.period === period);
  const headline = (found: readonly PeriodProblem[]) => {
    const people = unique(
      found
        .filter(({ kind }) => !week || kind === "overtime")
        .map(({ person }) => person),
    ).length;
    const what = week
      ? `over ${overtime} in a week`
      : "over or under their two-week hours";
    return people ? `${peopleCount(people)} ${what}` : `Nobody is ${what}`;
  };
  const found = counted(now.check);
  const notes = [
    `This counts only ${roster.dates}. ${week ? "Weeks" : "Pay periods"} cut off by its first or last day count only the days inside it.`,
  ];
  if (!now.check.complete)
    notes.push(
      "Some hours could not be checked, so there can be more. Review the schedule to see why.",
    );
  return (
    <EffectPanel when={when} title={headline(found)} notes={notes}>
      {changed && saved && (
        <p>
          {!week && saved.startMissing
            ? "No date is set today, so two-week hours are not checked."
            : `Your rule today is ${savedRule}. ${headline(counted(saved))} with it.`}
        </p>
      )}
      {!week && policy.twoWeekAnchorDate && (
        <TwoWeekBoundaryPreview anchorDate={policy.twoWeekAnchorDate} />
      )}
      {found.length > 0 && (
        <EffectList
          items={found.map(({ id, person, text }) => {
            const name = roster.name(person);
            return {
              id,
              name,
              detail: text,
              to: personHref(roster.schedule.id, name),
            };
          })}
        />
      )}
    </EffectPanel>
  );
}

/** Visual 28-day mini-calendar showing Pay Period 1 vs Pay Period 2 blocks around the anchor date. */
export function TwoWeekBoundaryPreview({ anchorDate }: { anchorDate: string }) {
  const parsed = parseLocalDate(anchorDate);
  if (!parsed.ok) return null;
  const days = Array.from({ length: 28 }, (_, i) => {
    const next = addLocalDays(parsed.value, i);
    if (!next.ok) return null;
    const iso = formatLocalDate(next.value);
    return {
      iso,
      dayNum: Number(iso.slice(8)),
      period: i < 14 ? 1 : 2,
      isStart: i === 0 || i === 14,
    };
  }).filter((d): d is NonNullable<typeof d> => d !== null);
  if (days.length < 28) return null;
  const startDow = localWeekday(parsed.value);
  const headers = [
    ...shortWeekdays.slice(startDow),
    ...shortWeekdays.slice(0, startDow),
  ];
  return (
    <div
      className="rules-period-cal"
      role="region"
      aria-label="Two-week pay period boundary preview"
    >
      <div className="rules-period-cal-head">
        <strong>Pay-period boundary preview</strong>
        <span className="fine-print">
          P1: {dayTitle(days[0]!.iso)}–{dayTitle(days[13]!.iso)} · P2:{" "}
          {dayTitle(days[14]!.iso)}–{dayTitle(days[27]!.iso)}
        </span>
      </div>
      <div className="rules-period-grid" aria-hidden="true">
        {headers.map((h, i) => (
          <span key={`${h}-${i}`} className="rules-period-dow">
            {h}
          </span>
        ))}
        {days.map((d) => (
          <span
            key={d.iso}
            className={`rules-period-day is-p${d.period}${d.isStart ? " is-anchor" : ""}`}
            title={`${dayTitle(d.iso)} (Period ${d.period})`}
          >
            {d.dayNum}
          </span>
        ))}
      </div>
    </div>
  );
}

/** Stands in for an effect while there is no current schedule to count. */
export function NoEffect({
  error,
  loading,
  retry,
}: {
  error: string;
  loading: boolean;
  retry: () => void;
}) {
  if (error)
    return (
      <EffectPanel title="The current schedule could not be loaded">
        <LoadError message={error} onRetry={retry} />
        <p>You can still change and save the rules.</p>
      </EffectPanel>
    );
  if (loading) return <EffectPanel title="Counting the current schedule…" />;
  return (
    <EffectPanel title="Nothing to compare with">
      <p>
        There is no current schedule. Choose one to see here what a rule does to
        it before you save.
      </p>
      <Link className="btn" to="/schedules">
        All schedules
      </Link>
    </EffectPanel>
  );
}
