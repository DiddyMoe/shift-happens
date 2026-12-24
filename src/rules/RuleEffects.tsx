import { Link } from "react-router";
import { LoadError } from "../RecordControls";
import { formatHours } from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { Schedule } from "../lib/schedules";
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

const restItem = (rest: Rest): EffectItem => ({
  id: `${rest.person.id}:${rest.next.actual_start_datetime}`,
  name: rest.person.name,
  detail: restText(rest),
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
        <EffectList items={short.map(restItem)} />
      ) : (
        rests.length > 0 && (
          <>
            <h3>The shortest now</h3>
            <EffectList items={rests.slice(0, NEAREST).map(restItem)} />
          </>
        )
      )}
    </EffectPanel>
  );
}

const runItem = (run: Run): EffectItem => ({
  id: `${run.person.id}:${run.start}`,
  name: run.person.name,
  detail: runText(run),
});

export function RunsEffect({
  roster,
  runs,
  limit,
  savedLimit,
}: {
  roster: Roster;
  runs: readonly Run[];
  limit: number;
  savedLimit: number;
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
      {long.length > 0 ? (
        <EffectList items={long.map(runItem)} />
      ) : (
        runs.length > 0 && (
          <>
            <h3>The longest now</h3>
            <EffectList items={runs.slice(0, NEAREST).map(runItem)} />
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
      {found.length > 0 && (
        <EffectList
          items={found.map(({ id, person, text }) => ({
            id,
            name: roster.name(person),
            detail: text,
          }))}
        />
      )}
    </EffectPanel>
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
