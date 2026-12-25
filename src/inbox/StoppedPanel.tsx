import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { LoadingLine } from "../components/LoadingLine";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import { useFocusAfterRender } from "../hooks/useFocusAfterRender";
import { onAppEvent } from "../lib/appEvents";
import {
  assignmentsInRange,
  employeeLabel,
  isOpen,
  shiftsByPerson,
} from "../lib/board";
import { rankCandidates, type RankedCandidate } from "../lib/candidateRanking";
import { listEmployees, type Employee } from "../lib/employees";
import { getSettings, readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import { readRecentChanges, type RecentChange } from "../lib/recentChanges";
import { getCandidates } from "../lib/scheduleEditor";
import {
  getSchedule,
  listAssignments,
  scheduleHref,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import {
  policyFromSettings,
  type SchedulingPolicy,
} from "../lib/schedulingPolicy";
import { shortNames } from "../lib/shortNames";
import { staffLabels } from "../lib/staffLabels";
import { timeOfDayClass } from "../lib/timeOfDay";
import { LoadError } from "../RecordControls";
import { shiftsBeside } from "../schedule/besideShifts";
import { changeLine, changeSentence } from "./changeText";
import { MiniBoard, type MiniBoardPerson } from "./MiniBoard";
import { countWord, daysBetween, orList } from "./words";

const EARLIER_SHOWN = 4;

interface Plan {
  readonly schedule: Schedule;
  /** In the schedule's own order. */
  readonly rows: readonly Assignment[];
  readonly byId: ReadonlyMap<string, Assignment>;
}
interface Loaded {
  /** Schedules that still exist, by id. */
  readonly plans: ReadonlyMap<string, Plan>;
  /** Everyone's name as the schedule shows it, by id. */
  readonly names: ReadonlyMap<string, string>;
  /** The same people, as a sentence calls them. */
  readonly short: ReadonlyMap<string, string>;
  readonly staff: ReadonlyMap<string, Employee>;
  readonly policy: SchedulingPolicy;
}

/** Null when the schedule was deleted. */
async function loadPlan(id: string) {
  const found = await getSchedule(id);
  if ("error" in found && found.error.code === "not_found") return null;
  const schedule = readCommandResult(found);
  return { schedule, rows: readCommandResult(await listAssignments(id)) };
}

async function load(ids: readonly string[]): Promise<Loaded> {
  const [staff, settings, loaded] = await Promise.all([
    listEmployees("all", null, "", { omit_notes: true }).then(
      readCommandResult,
    ),
    getSettings().then(readCommandResult),
    Promise.all(ids.map(loadPlan)),
  ]);
  const found = loaded.filter((plan) => plan !== null);
  const labels = staffLabels(staff, ...found.map((plan) => plan.rows));
  const names = new Map(
    labels.employees().map((person) => [person.id, person.display_name]),
  );
  const plans = new Map<string, Plan>();
  for (const { schedule, rows } of found) {
    const labelled = labels.assignments(rows);
    for (const row of labelled)
      if (row.assigned_employee_id && !names.has(row.assigned_employee_id))
        names.set(row.assigned_employee_id, employeeLabel(row));
    plans.set(schedule.id, {
      schedule,
      rows: labelled,
      byId: new Map(labelled.map((row) => [row.id, row])),
    });
  }
  return {
    plans,
    names,
    short: shortNames(
      [...names].map(([id, display_name]) => ({ id, display_name })),
    ),
    staff: new Map(labels.employees().map((person) => [person.id, person])),
    policy: policyFromSettings(settings),
  };
}

/** The seven days of the schedule week that holds `date`. */
function weekAround({ start_date, end_date }: Schedule, date: string) {
  const week = Math.floor(daysBetween(start_date, date) / 7);
  const first = moveDate(start_date, week * 7);
  return Array.from({ length: 7 }, (_, i) => moveDate(first, i)).filter(
    (day) => day >= start_date && day <= end_date,
  );
}

const holder = (row: Assignment | undefined) =>
  row && !isOpen(row) ? row.assigned_employee_id : null;

/** The people this change is about, then whoever works most like it that
 * week. */
function peopleAround(
  first: readonly (string | null)[],
  size: number,
  positionId: string | undefined,
  week: readonly Assignment[],
  names: Loaded["names"],
): readonly MiniBoardPerson[] {
  const wanted = new Set(first.filter((id) => id !== null));
  const work = new Map<string, number>();
  for (const row of week) {
    const id = holder(row);
    // Any count of the same position outweighs the rest of the week.
    if (id)
      work.set(
        id,
        (work.get(id) ?? 0) + (row.shift_position_id === positionId ? 100 : 1),
      );
  }
  for (const [id] of [...work].sort(
    ([a, x], [b, y]) =>
      y - x || (names.get(a) ?? "").localeCompare(names.get(b) ?? ""),
  ))
    wanted.add(id);
  return [...wanted]
    .slice(0, size)
    .map((id) => ({ id, name: names.get(id) ?? "Former employee" }));
}

/** Who could take an open shift, best first. The person it was just taken from
 * is no suggestion. */
function openHint(
  others: readonly RankedCandidate[],
  ready: readonly RankedCandidate[],
  takenFrom: string | null,
  short: Loaded["short"],
) {
  if (ready.length > 3)
    return `${countWord(ready.length)} people could take it.`;
  if (ready.length > 0) {
    const names = ready.map((one) => short.get(one.employeeId) ?? one.name);
    return `${orList(names)} could take it.`;
  }
  const nobody = takenFrom ? "Nobody else" : "Nobody";
  return others.some((one) => one.tone === "caution")
    ? `${nobody} can take it without a warning.`
    : `${nobody} can take it under the current rules.`;
}

function ChangePanel({
  change,
  plan,
  loaded,
  today,
}: {
  change: RecentChange;
  plan: Plan;
  loaded: Loaded;
  today: string;
}) {
  const { schedule, rows, byId } = plan;
  const { names, short, staff, policy } = loaded;
  const { shift, other, kind, takenFrom } = change;
  const row = byId.get(shift.id);
  const current = holder(row);
  const editable = schedule.status === "draft" && !schedule.archived_at;
  const askable =
    row !== undefined &&
    current === null &&
    editable &&
    row.schedule_date >= today;
  const query = useAsyncQuery(
    askable
      ? [schedule.id, schedule.revision, row.id, row.revision].join(":")
      : null,
    async () => {
      const [read, beside] = await Promise.all([
        getCandidates(schedule.id, shift.id).then(readCommandResult),
        shiftsBeside(schedule),
      ]);
      return { ...read, beside: shiftsByPerson(beside) };
    },
  );
  // Time off changes who could take the shift but not the schedule's revision,
  // so a refreshed panel asks again. The board stays on screen meanwhile.
  const { reload } = query;
  const asked = useRef(loaded);
  useEffect(() => {
    if (asked.current === loaded) return;
    asked.current = loaded;
    reload();
  }, [loaded, reload]);
  // Rows depend on the candidates, so the board waits for them once.
  const ready = !askable || !query.loading || (query.data && !query.stale);
  const read = askable && !query.error && !query.stale ? query.data : null;
  const others =
    read && row
      ? rankCandidates(
          read.candidates.filter((one) => one.employee_id !== takenFrom),
          row,
          {
            byPerson: shiftsByPerson(rows),
            beside: read.beside,
            employeesById: staff,
            label: (id, display) => names.get(id) ?? display,
          },
          policy,
        )
      : [];
  const free = others.filter((one) => one.tone === "ready");

  const date = row?.schedule_date ?? shift.date;
  const days = weekAround(schedule, date);
  const week = assignmentsInRange(rows, days[0], days.at(-1));
  const otherRow = other ? byId.get(other.id) : undefined;
  const people = peopleAround(
    [
      row ? current : shift.personId,
      holder(otherRow),
      ...free.slice(0, 3).map((one) => one.employeeId),
    ],
    other ? 4 : 3,
    row?.shift_position_id,
    week,
    names,
  );

  let hint: string | null = null;
  if (!row) {
    if (kind !== "removed") hint = "That shift is no longer in the schedule.";
  } else if (current) {
    if (current !== shift.personId || kind === "undone" || kind === "redone")
      hint = `${short.get(current) ?? "Someone"} has it now.`;
  } else if (read) hint = openHint(others, free, takenFrom, short);
  else if (shift.personId) hint = "It is open now.";

  return (
    <>
      <div className="stopped-schedule-bar">
        <span className="stopped-schedule-name">{schedule.name}</span>
        <span
          className={`tag ${schedule.status === "final" ? "tag-final" : "tag-draft"}`}
        >
          {schedule.status === "final" ? "Final" : "Draft"}
        </span>
      </div>
      <p className="stopped-text">
        <b id="stopped-text" tabIndex={-1}>
          {changeSentence(change, (id) =>
            id ? (names.get(id) ?? "someone") : "nobody",
          )}
        </b>{" "}
        {hint}
      </p>
      <div className="mini-wrap" aria-busy={!ready}>
        {!ready ? (
          <div className="mini-loading">
            <LoadingLine text="Checking who can cover this week…" />
          </div>
        ) : (
          days.length > 0 && (
            <MiniBoard
              scheduleId={schedule.id}
              days={days}
              shifts={week}
              people={people}
              marked={
                new Set([shift.id, other?.id].filter((id) => id !== undefined))
              }
              gap={row ? null : { personId: shift.personId, date: shift.date }}
            />
          )
        )}
      </div>
      <div className="stopped-actions">
        <Link
          className="btn"
          to={
            scheduleHref(schedule.id) +
            (row ? `&assignment=${encodeURIComponent(row.id)}` : "")
          }
        >
          {row && editable ? "Carry on from here →" : "Open the schedule →"}
        </Link>
        <span className="fine-print">
          Click any shift above to jump directly
        </span>
      </div>
    </>
  );
}

export function StoppedPanel({ today }: { today: string }) {
  const [changes, setChanges] = useState(readRecentChanges);
  const [shownId, setShownId] = useState<string | null>(null);
  const focusAfter = useFocusAfterRender();
  const ids = [...new Set(changes.map((change) => change.scheduleId))];
  const { data, error, loading, stale, reload } = useAsyncQuery(
    ids.length ? ids.join("|") : null,
    () => load(ids),
  );

  // An edit sent just before this page opened is remembered after its answer
  // arrives, and approved time off changes who could take a shift.
  useEffect(() => {
    let timer = 0;
    const stop = onAppEvent("operation", ({ changesRecords, status }) => {
      if (!changesRecords || status !== "success") return;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        setChanges(readRecentChanges());
        reload();
      }, 50);
    });
    return () => {
      stop();
      window.clearTimeout(timer);
    };
  }, [reload]);

  const heading = (
    <h2 id="stopped-title" tabIndex={-1}>
      Where you stopped
    </h2>
  );
  if (!changes.length)
    return (
      <section aria-labelledby="stopped-title">
        {heading}
        <div className="stopped-panel">
          <p className="stopped-text">
            <b>Department pulse</b>
          </p>
          <p className="inbox-line">
            Your last shift edit will appear here as a clickable 7-day mini
            board so you can pick up right where you left off.
          </p>
          <div className="stopped-actions">
            <Link className="btn btn-primary" to="/?open=generate">
              Build a draft schedule →
            </Link>
            <Link className="btn" to="/schedules">
              All schedules
            </Link>
          </div>
        </div>
      </section>
    );

  const usable = data
    ? changes.filter((change) => data.plans.has(change.scheduleId))
    : [];
  const shown =
    usable.find((change) => change.shift.id === shownId) ?? usable[0];
  const earlier = usable
    .filter((change) => change !== shown)
    .slice(0, EARLIER_SHOWN);
  const nameOf = (id: string | null) =>
    id ? (data?.names.get(id) ?? "someone") : "nobody";
  return (
    <section aria-labelledby="stopped-title">
      {heading}
      {error && (
        <LoadError message="Your last change couldn't load." onRetry={reload} />
      )}
      {!data && loading && <LoadingLine text="Loading your last change…" />}
      {data && !shown && !stale && (
        <p className="inbox-line">
          The schedule you last changed is no longer here.
        </p>
      )}
      {data && shown && (
        <div className="stopped-panel">
          <ChangePanel
            key={shown.shift.id}
            change={shown}
            plan={data.plans.get(shown.scheduleId)!}
            loaded={data}
            today={today}
          />
        </div>
      )}
      {earlier.length > 0 && (
        <>
          <h3 className="stopped-more">
            {shown === usable[0]
              ? "Changes before that"
              : "Other recent changes"}
          </h3>
          <ul className="stopped-list">
            {earlier.map((change) => (
              <li key={change.shift.id}>
                <button
                  type="button"
                  onClick={() => {
                    setShownId(change.shift.id);
                    focusAfter(() => document.getElementById("stopped-text"));
                  }}
                >
                  <span
                    className={`tod-card ${change.shift.personId ? timeOfDayClass[change.shift.time] : "is-open"}`}
                  >
                    <b>{change.shift.code}</b>
                  </span>{" "}
                  <span>{changeLine(change, nameOf)}</span> <em>Show</em>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
