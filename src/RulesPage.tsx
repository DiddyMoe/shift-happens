import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { Link } from "react-router";
import { DirtyBar } from "./components/DirtyBar";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useLocalToday } from "./hooks/useLocalToday";
import { useAnnouncement } from "./lib/announce";
import { emitAppEvent } from "./lib/appEvents";
import { sundayFirst, weekdayLabels, weekdayOffset } from "./lib/calendar";
import { describeWarnings } from "./lib/errors";
import {
  updateManagerSetting,
  type SettingValue,
  type SettingView,
} from "./lib/ipc";
import { localWeekday, parseLocalDate } from "./lib/localDate";
import {
  errorText,
  mutationFeedback,
  type Feedback,
} from "./lib/recordFeedback";
import { policyFromSettings } from "./lib/schedulingPolicy";
import { plural } from "./lib/text";
import { Confirmation } from "./RecordControls";
import {
  allRests,
  allRuns,
  nextToPublish,
  payPeriodLine,
  restLine,
  runLine,
  tooLong,
  tooShort,
  weekLine,
  type PeriodCheck,
} from "./rules/effects";
import {
  hoursWords,
  limits,
  openRules,
  parseRule,
  PARTIAL_DATE,
  REMINDERS_OFF,
  ruleNames,
  ruleText,
  ruleWords,
  sameValue,
  withDrafts,
  type RuleDrafts,
  type RuleKey,
  type RuleRows,
} from "./rules/ruleDrafts";
import {
  HoursEffect,
  NoEffect,
  PublishEffect,
  RestEffect,
  RunsEffect,
  TwoWeekBoundaryPreview,
} from "./rules/RuleEffects";
import { EffectPanel } from "./rules/EffectPanel";
import { Stepper } from "./rules/Stepper";
import { useCurrentRoster, type Roster } from "./rules/useCurrentRoster";
import { usePeriodCheck } from "./rules/usePeriodCheck";
import { publishWords, type Reminder } from "./year/yearPlan";

const REST = "minimum_rest_minutes_between_shifts";
const REST_AFTER = "quick_turnaround_rule_enabled";
const DAYS = "max_consecutive_workdays";
const PUBLISH = "publication_lead_days";
const WEEK = "workweek_start_weekday";
const PERIOD = "two_week_period_anchor_date";
type NumberRule = keyof typeof limits;

/** Rules that share one panel. */
type Group = "rest" | "days" | "publish" | "week" | "period";

const controlId = (key: RuleKey) => `rule-${key}`;
const noteId = (key: RuleKey) => `rule-${key}-note`;

const EMPTY: RuleDrafts = new Map();

/** The next whole hour or day, from a value that may lie between two. */
function stepped(key: NumberRule, from: number, direction: 1 | -1) {
  const size = key === REST ? 60 : 1;
  const next =
    direction > 0
      ? (Math.floor(from / size) + 1) * size
      : (Math.ceil(from / size) - 1) * size;
  const [min, max] = limits[key];
  return Math.min(max, Math.max(min, next));
}

async function saveRule(
  key: RuleKey,
  value: SettingValue | null,
  revision: number,
) {
  const outcome: { row?: SettingView; failure?: Feedback; notes: string } = {
    notes: "",
  };
  try {
    const result = await updateManagerSetting(key, value, revision);
    mutationFeedback(
      result,
      (row) => (outcome.row = row),
      (failure) => (outcome.failure = failure),
      null,
    );
    if (result.status === "success")
      outcome.notes = describeWarnings(result.warnings);
  } catch (error) {
    outcome.failure = { message: errorText(error), stale: false, failed: true };
  }
  return outcome;
}

function RuleRow({
  selected,
  onSelect,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <div
      className="rules-row"
      data-selected={selected || undefined}
      onFocus={onSelect}
      onPointerDown={onSelect}
    >
      {children}
    </div>
  );
}

/** Every scheduling rule as a sentence, with what a change does to the
 * current schedule before it is saved. */
export function RulesPage({
  loaded,
  rows,
  drafts,
  onDrafts,
  onSaved,
  onReload,
  heading: Heading,
  headingId,
}: {
  loaded: readonly SettingView[];
  rows: RuleRows;
  drafts: RuleDrafts;
  onDrafts: Dispatch<SetStateAction<RuleDrafts>>;
  onSaved: (key: RuleKey, row: SettingView) => void;
  onReload: () => void;
  heading: "h1" | "h2";
  headingId: string | undefined;
}) {
  const today = useLocalToday();
  const current = useCurrentRoster();
  const [group, setGroup] = useState<Group>("rest");
  /** Rules whose mistake is shown: after leaving the field, or on Save. */
  const [shown, setShown] = useState<ReadonlySet<RuleKey>>(new Set());
  const [failures, setFailures] = useState<ReadonlyMap<RuleKey, string>>(
    new Map(),
  );
  const [outcome, setOutcome] = useState<{
    text: string;
    failed: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [lastEdit, setLastEdit] = useState<RuleKey | null>(null);
  /** The days to go back to when reminders are turned on again. */
  const [lastLead, setLastLead] = useState("14");
  /** Changes to give the date field a fresh start. Its value does not show a
   * part that is still in it, so setting the value cannot clear that part. */
  const [dateField, setDateField] = useState(0);
  const inFlight = useRef(false);
  const focusAfterRender = useFocusAfterRender();

  // ---------- The rules, saved and as they now stand ----------

  const savedValue = (key: RuleKey) => rows.get(key)?.value ?? null;
  const text = (key: RuleKey) =>
    drafts.get(key)?.text ?? ruleText(key, savedValue(key));
  const parse = (key: RuleKey) => parseRule(key, text(key));
  const open = openRules(rows, drafts);
  const hasUnsaved = open.length > 0;
  useEffect(() => {
    emitAppEvent("setup-dirty", { key: "rules", dirty: hasUnsaved });
    return () => emitAppEvent("setup-dirty", { key: "rules", dirty: false });
  }, [hasUnsaved]);
  const invalid = open.filter((key) => !parse(key).ok);
  const conflicts = open.filter(
    (key) => drafts.get(key)!.revision !== rows.get(key)!.revision,
  );
  const changed = (key: RuleKey) =>
    open.includes(key) && !invalid.includes(key);
  const { saved: savedSettings, drafted } = withDrafts(loaded, rows, drafts);
  const savedPolicy = policyFromSettings(savedSettings);
  const policy = policyFromSettings(drafted);

  // ---------- What they do to the current schedule ----------

  const roster = current.error ? null : (current.data?.roster ?? null);
  const everyShift = policy.quickTurnaroundRuleEnabled;
  const counted = useMemo(
    () =>
      roster && {
        rests: {
          every: allRests(roster.people, true),
          marked: allRests(roster.people, false),
        },
        runs: allRuns(roster.people, roster.schedule),
      },
    [roster],
  );
  const restsAfter = (every: boolean) =>
    counted?.rests[every ? "every" : "marked"] ?? [];
  const rests = restsAfter(everyShift);

  const hours = usePeriodCheck(
    roster?.schedule ?? null,
    `${rows.get(WEEK)?.revision}:${rows.get(PERIOD)?.revision}`,
    ([WEEK, PERIOD] as const).filter(changed).map((key) => {
      const parsed = parse(key);
      return { key, value: parsed.ok ? parsed.value : null };
    }),
  );
  const hoursLine = (line: (check: PeriodCheck, roster: Roster) => string) =>
    !roster
      ? ""
      : hours.changed.currentData
        ? line(hours.changed.currentData, roster)
        : hours.changed.error
          ? "Hours in the current schedule could not be checked."
          : "Checking hours…";

  const leadValue = drafted.find(({ key }) => key === PUBLISH)?.value;
  const lead = leadValue?.kind === "integer" ? leadValue.value : null;
  const reminder: Reminder =
    lead === null ? { kind: "off" } : { kind: "on", lead };
  const schedules = current.data?.schedules;
  const next = schedules && nextToPublish(schedules, today);
  const nextWords = next && publishWords(next.start, reminder, today);

  function effectLine(key: RuleKey): string {
    if (key === PUBLISH)
      return lead === null
        ? "No reminders."
        : next && nextWords
          ? `${next.name.charAt(0).toUpperCase()}${next.name.slice(1)}: ${nextWords.head.charAt(0).toLowerCase()}${nextWords.head.slice(1)}.`
          : "";
    if (!roster || !counted)
      return current.loading ? "Counting the current schedule…" : "";
    switch (key) {
      case REST:
        return restLine(rests, policy.minimumRestMinutes, roster);
      case REST_AFTER: {
        const total = counted.rests.every.length;
        if (total === 0)
          return `There are no rests to check in ${roster.dates}.`;
        if (!everyShift)
          return `${rests.length} of ${plural(total, "rest")} in ${roster.dates} ${total === 1 ? "is" : "are"} checked: those after a shift with “Always rest after this shift” on in Shifts.`;
        return total === 1
          ? `The only rest in ${roster.dates} is checked.`
          : `All ${total} rests in ${roster.dates} are checked.`;
      }
      case DAYS:
        return runLine(counted.runs, policy.maxConsecutiveWorkdays, roster);
      case WEEK:
        return hoursLine((check, by) => weekLine(check, policy, by));
      case PERIOD:
        return hoursLine((check, by) => payPeriodLine(check, policy, by));
    }
  }

  // ---------- Changing a rule ----------

  const focusRule = (key: RuleKey) =>
    focusAfterRender(() => document.getElementById(controlId(key)));

  function without<T>(entries: ReadonlyMap<RuleKey, T>, key: RuleKey) {
    const rest = new Map(entries);
    rest.delete(key);
    return rest;
  }

  /** `final` is false while someone is still typing, so "10." stays as it is
   * though it already means the saved 10. */
  function edit(key: RuleKey, typed: string, final: boolean) {
    if (inFlight.current) return;
    const row = rows.get(key)!;
    const parsed = parseRule(key, typed);
    onDrafts((previous) =>
      final && parsed.ok && sameValue(parsed.value, row.value)
        ? without(previous, key)
        : new Map(previous).set(key, {
            text: typed,
            revision: previous.get(key)?.revision ?? row.revision,
          }),
    );
    setShown((previous) => new Set([...previous].filter((k) => k !== key)));
    setFailures((previous) => without(previous, key));
    setOutcome(null);
    setLastEdit(key);
  }

  /** On leaving a field: tidy what was typed, or say what is wrong with it. */
  function finish(key: RuleKey, typed = drafts.get(key)?.text) {
    if (typed === undefined || inFlight.current) return;
    const parsed = parseRule(key, typed);
    if (!parsed.ok) return setShown((previous) => new Set(previous).add(key));
    const tidy = ruleText(key, parsed.value);
    onDrafts((previous) => {
      const draft = previous.get(key);
      if (!draft) return previous;
      return sameValue(parsed.value, savedValue(key))
        ? without(previous, key)
        : new Map(previous).set(key, { ...draft, text: tidy });
    });
  }

  /** Reads the date field into its draft, and returns what it holds. Filling or
   * erasing a part can leave the value empty, which is no change event, so
   * this runs after each key and on leaving the field too. */
  function readDate(input: HTMLInputElement) {
    const typed = input.validity.badInput ? PARTIAL_DATE : input.value;
    if (typed !== text(PERIOD)) edit(PERIOD, typed, false);
    return typed;
  }

  const numberOf = (key: NumberRule) => {
    const parsed = parse(key);
    return parsed.ok && parsed.value?.kind === "integer"
      ? parsed.value.value
      : null;
  };
  const numberSaved = (key: NumberRule) => {
    const saved = savedValue(key);
    return saved?.kind === "integer" ? saved.value : null;
  };
  function step(key: NumberRule, direction: 1 | -1) {
    const from = numberOf(key) ?? numberSaved(key) ?? limits[key][0];
    const value = stepped(key, from, direction);
    edit(key, ruleText(key, { kind: "integer", value }), true);
  }

  function remind(on: boolean) {
    if (on) return edit(PUBLISH, lastLead, true);
    const days = numberOf(PUBLISH);
    if (days !== null) setLastLead(String(days));
    edit(PUBLISH, REMINDERS_OFF, true);
  }

  function putBack() {
    if (!open.length || inFlight.current) return;
    onDrafts(EMPTY);
    setShown(new Set());
    setFailures(new Map());
    setLastEdit(null);
    setDateField((count) => count + 1);
    setOutcome({
      text: "Every rule is back to what was saved.",
      failed: false,
    });
  }

  function answerConflict(key: RuleKey, keep: boolean) {
    const row = rows.get(key)!;
    const draft = drafts.get(key)!;
    onDrafts((previous) =>
      keep
        ? new Map(previous).set(key, { ...draft, revision: row.revision })
        : without(previous, key),
    );
    if (key === PERIOD && !keep) setDateField((count) => count + 1);
    setFailures((previous) => without(previous, key));
    setShown((previous) => new Set([...previous].filter((k) => k !== key)));
    setOutcome(null);
    focusRule(key);
  }

  // ---------- Saving ----------

  async function save(confirmed = false) {
    if (inFlight.current || !open.length) return;
    setFailures(new Map());
    const [wrong] = invalid;
    if (wrong) {
      setShown(new Set(invalid));
      setOutcome({
        text: "Nothing saved. Correct the marked rule first.",
        failed: true,
      });
      return focusRule(wrong);
    }
    const [conflict] = conflicts;
    if (conflict) {
      setOutcome({
        text: "Nothing saved. Choose which value to keep first.",
        failed: true,
      });
      return focusAfterRender(() =>
        document.getElementById(`${controlId(conflict)}-keep`),
      );
    }
    if (!confirmed && open.includes(PERIOD) && savedValue(PERIOD) !== null)
      return setConfirming(true);

    inFlight.current = true;
    setSaving(true);
    setOutcome(null);
    const failed = new Map<RuleKey, string>();
    const notes: string[] = [];
    let outdated = false;
    for (const key of open) {
      const parsed = parse(key);
      if (!parsed.ok) continue;
      const result = await saveRule(key, parsed.value, rows.get(key)!.revision);
      if (result.row) {
        onSaved(key, result.row);
        onDrafts((previous) => without(previous, key));
        if (result.notes) notes.push(result.notes);
      } else {
        const stale = result.failure?.stale === true;
        outdated ||= stale;
        // The choice between both values follows once the rules are reloaded.
        failed.set(
          key,
          stale
            ? "This rule was changed in another place."
            : (result.failure?.message ?? "This rule was not saved."),
        );
      }
    }
    inFlight.current = false;
    setSaving(false);
    setConfirming(false);
    setFailures(failed);
    setLastEdit(null);
    const saved = open.length - failed.size;
    const [firstFailed] = failed.keys();
    if (!firstFailed)
      return setOutcome({
        text: [saved === 1 ? "Saved." : `Saved ${saved} rules.`, ...notes].join(
          " ",
        ),
        failed: false,
      });
    setOutcome({
      text: [
        saved
          ? `${plural(saved, "rule")} saved, ${failed.size} not saved.`
          : "Not saved.",
        ...notes,
      ].join(" "),
      failed: true,
    });
    if (outdated) onReload();
    focusRule(firstFailed);
  }

  // ---------- What a screen reader hears ----------

  const line = lastEdit && !invalid.includes(lastEdit) && effectLine(lastEdit);
  useAnnouncement(line && !line.endsWith("…") ? line : null);
  useAnnouncement(
    outcome && [outcome.text, ...failures.values()].join(" "),
    outcome?.failed ? "assertive" : "polite",
    outcome,
  );
  const wrongNow = invalid.filter((key) => shown.has(key));
  useAnnouncement(
    wrongNow
      .map((key) => {
        const parsed = parse(key);
        return parsed.ok ? "" : `${ruleNames[key]}: ${parsed.message}`;
      })
      .join(" "),
    "assertive",
  );
  useAnnouncement(
    conflicts.map((key) => `${ruleNames[key]}: ${conflictText(key)}`).join(" "),
    "assertive",
  );

  function conflictText(key: RuleKey) {
    return `Changed in another place while you edited. It is now ${ruleWords(key, savedValue(key))}.`;
  }

  // A pay period is two whole work weeks, so it starts with one.
  const periodStart =
    policy.twoWeekAnchorDate === null
      ? null
      : parseLocalDate(policy.twoWeekAnchorDate);
  const mismatch =
    periodStart?.ok &&
    weekdayOffset(periodStart.value, policy.workweekStart) !== 0
      ? `The pay period starts on a ${weekdayLabels[sundayFirst[localWeekday(periodStart.value)]]}, but work weeks start on ${weekdayLabels[policy.workweekStart]}. A pay period is normally two whole work weeks, so two-week limits and weekly overtime will not line up. Your payroll office can confirm both.`
      : "";
  // Said when an edit brings it up, not on every visit.
  useAnnouncement(open.includes(PERIOD) || open.includes(WEEK) ? mismatch : "");

  // ---------- The page ----------

  const note = (key: RuleKey) => {
    const parsed = parse(key);
    const wrong = !parsed.ok && shown.has(key);
    const words = parsed.ok ? effectLine(key) : parsed.message;
    return (
      <>
        <p id={noteId(key)} className={wrong ? "field-error" : "rules-effect"}>
          {words}
        </p>
        {conflicts.includes(key) ? (
          <div className="notice notice-warn rules-conflict">
            <p>{conflictText(key)}</p>
            <div className="cluster">
              <button
                id={`${controlId(key)}-keep`}
                type="button"
                className="btn btn-sm"
                onClick={() => answerConflict(key, true)}
              >
                Keep mine
              </button>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => answerConflict(key, false)}
              >
                Use {ruleWords(key, savedValue(key))}
              </button>
            </div>
          </div>
        ) : (
          failures.has(key) &&
          open.includes(key) && (
            <p className="notice notice-error">{failures.get(key)}</p>
          )
        )}
      </>
    );
  };
  const control = (key: RuleKey) => ({
    id: controlId(key),
    "aria-describedby": noteId(key),
    "aria-label": ruleNames[key],
  });
  const stepper = (
    key: NumberRule,
    label: string,
    less: string,
    more: string,
    disabled = false,
  ) => {
    const value = disabled ? Number(lastLead) : numberOf(key);
    const one = value === (key === REST ? 60 : 1);
    return (
      <Stepper
        id={controlId(key)}
        label={label}
        text={disabled ? lastLead : text(key)}
        unit={key === REST ? (one ? "hour" : "hours") : one ? "day" : "days"}
        value={value}
        range={limits[key]}
        spoken={
          value === null
            ? ""
            : key === REST
              ? hoursWords(value)
              : plural(value, "day")
        }
        less={less}
        more={more}
        invalid={!parse(key).ok && shown.has(key)}
        disabled={disabled}
        describedBy={noteId(key)}
        onText={(typed) => edit(key, typed, false)}
        onStep={(direction) => step(key, direction)}
        onDone={() => finish(key)}
      />
    );
  };

  const groups: readonly (readonly [Group, ReactNode])[] = [
    [
      "rest",
      <>
        <p className="rules-sentence">
          Everyone gets at least{" "}
          {stepper(
            REST,
            "Hours of rest between two shifts",
            "One hour less rest",
            "One hour more rest",
          )}{" "}
          between two shifts.
        </p>
        {note(REST)}
        <p className="rules-sentence">
          That rest applies after{" "}
          <select
            {...control(REST_AFTER)}
            value={text(REST_AFTER)}
            onChange={(event) => edit(REST_AFTER, event.target.value, true)}
          >
            <option value="true">every shift</option>
            <option value="false">marked shifts only</option>
          </select>
          .
        </p>
        {note(REST_AFTER)}
      </>,
    ],
    [
      "days",
      <>
        <p className="rules-sentence">
          Nobody works more than{" "}
          {stepper(
            DAYS,
            "Most days in a row",
            "One day fewer in a row",
            "One day more in a row",
          )}{" "}
          in a row.
        </p>
        {note(DAYS)}
      </>,
    ],
    [
      "publish",
      <>
        <p className="rules-sentence">
          Publish each schedule{" "}
          {stepper(
            PUBLISH,
            "Days before the start to publish",
            "Publish one day later",
            "Publish one day earlier",
            lead === null && text(PUBLISH) === REMINDERS_OFF,
          )}{" "}
          before it starts.
        </p>
        <label className="rules-check">
          <input
            type="checkbox"
            checked={text(PUBLISH) !== REMINDERS_OFF}
            onChange={(event) => remind(event.target.checked)}
          />
          Remind me
        </label>
        {note(PUBLISH)}
      </>,
    ],
    [
      "week",
      <>
        <p className="rules-sentence">
          The work week starts on{" "}
          <select
            {...control(WEEK)}
            value={text(WEEK)}
            onChange={(event) => edit(WEEK, event.target.value, true)}
          >
            {sundayFirst.map((day) => (
              <option key={day} value={day}>
                {weekdayLabels[day]}
              </option>
            ))}
          </select>
          .
        </p>
        {note(WEEK)}
      </>,
    ],
    [
      "period",
      <>
        <p className="rules-sentence">
          Pay periods are two weeks, counted from{" "}
          <input
            key={dateField}
            {...control(PERIOD)}
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            aria-invalid={(!parse(PERIOD).ok && shown.has(PERIOD)) || undefined}
            value={text(PERIOD) === PARTIAL_DATE ? "" : text(PERIOD)}
            onChange={(event) => readDate(event.currentTarget)}
            onKeyUp={(event) => readDate(event.currentTarget)}
            onBlur={(event) => finish(PERIOD, readDate(event.currentTarget))}
          />
          .
        </p>
        {note(PERIOD)}
        {policy.twoWeekAnchorDate === null && (
          <p className="notice notice-warn">
            Enter the first day of any two-week pay period. Your payroll office
            can confirm the date. Schedules for staff with two-week minimums,
            maximums or set schedules need it before you generate.
          </p>
        )}
        {mismatch && <p className="notice notice-warn">{mismatch}</p>}
      </>,
    ],
  ];

  function effect() {
    if (group === "publish" && schedules)
      return (
        <PublishEffect
          schedules={schedules}
          reminder={reminder}
          savedLead={numberSaved(PUBLISH)}
          changed={changed(PUBLISH)}
          today={today}
        />
      );
    if (!roster || !counted) {
      if (group === "period" && policy.twoWeekAnchorDate) {
        return (
          <EffectPanel title="Two-week pay period calendar">
            <TwoWeekBoundaryPreview anchorDate={policy.twoWeekAnchorDate} />
            <p className="fine-print">
              No current schedule yet. Once you create one, two-week hour checks
              will appear here.
            </p>
          </EffectPanel>
        );
      }
      return (
        <NoEffect
          error={current.error}
          loading={current.loading}
          retry={current.reload}
        />
      );
    }
    switch (group) {
      case "publish":
        return null;
      case "rest":
        return (
          <RestEffect
            roster={roster}
            rests={rests}
            savedRests={restsAfter(savedPolicy.quickTurnaroundRuleEnabled)}
            limit={policy.minimumRestMinutes}
            savedLimit={savedPolicy.minimumRestMinutes}
            savedRule={`${hoursWords(savedPolicy.minimumRestMinutes)} after ${ruleWords(REST_AFTER, savedValue(REST_AFTER))}`}
            changed={changed(REST) || changed(REST_AFTER)}
            onPick={(minutes) =>
              edit(
                REST,
                ruleText(REST, { kind: "integer", value: minutes }),
                true,
              )
            }
          />
        );
      case "days":
        return (
          <RunsEffect
            roster={roster}
            runs={counted.runs}
            limit={policy.maxConsecutiveWorkdays}
            savedLimit={savedPolicy.maxConsecutiveWorkdays}
            onPick={(days) =>
              edit(DAYS, ruleText(DAYS, { kind: "integer", value: days }), true)
            }
          />
        );
      case "week":
      case "period": {
        const key = group === "week" ? WEEK : PERIOD;
        return (
          <HoursEffect
            roster={roster}
            period={group === "week" ? "week" : "two_week"}
            now={{
              check: hours.changed.currentData,
              error: hours.changed.error,
              retry: hours.changed.reload,
            }}
            saved={hours.saved.currentData}
            policy={policy}
            savedRule={ruleWords(key, savedValue(key))}
            changed={changed(key)}
          />
        );
      }
    }
  }

  const bundleDiffs: {
    key: RuleKey;
    label: string;
    before: string;
    after: string;
    impact?: string | undefined;
  }[] = [];
  for (const key of open) {
    const parsed = parse(key);
    if (!parsed.ok) continue;
    const before = ruleWords(key, savedValue(key));
    const after = ruleWords(key, parsed.value);
    let impact: string | undefined;
    if ((key === REST || key === REST_AFTER) && counted) {
      const beforeShort = tooShort(
        counted.rests[
          savedPolicy.quickTurnaroundRuleEnabled ? "every" : "marked"
        ],
        savedPolicy.minimumRestMinutes,
      ).length;
      const afterShort = tooShort(rests, policy.minimumRestMinutes).length;
      impact =
        beforeShort === afterShort
          ? `${afterShort} short rests (no change)`
          : `Short rests: ${beforeShort} → ${afterShort}`;
    } else if (key === DAYS && counted) {
      const beforeLong = tooLong(
        counted.runs,
        savedPolicy.maxConsecutiveWorkdays,
      ).length;
      const afterLong = tooLong(
        counted.runs,
        policy.maxConsecutiveWorkdays,
      ).length;
      impact =
        beforeLong === afterLong
          ? `${afterLong} long stretches (no change)`
          : `Long stretches: ${beforeLong} → ${afterLong}`;
    }
    bundleDiffs.push({ key, label: ruleNames[key], before, after, impact });
  }

  return (
    <form
      className="rules"
      noValidate
      aria-busy={saving}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <header className="view-head rules-head">
        <Heading id={headingId}>Rules</Heading>
        <div className="push cluster">
          <p className="rules-state" data-failed={outcome?.failed || undefined}>
            {outcome?.text ??
              (open.length ? `${plural(open.length, "change")} not saved` : "")}
          </p>
        </div>
      </header>
      <DirtyBar
        dirty={open.length > 0}
        busy={saving}
        saveLabel={
          open.length === 1 ? "Save rule" : `Save ${open.length} rules`
        }
        onDiscard={putBack}
      />
      <p className="rules-intro">
        Change a rule to see what it does to the current schedule. Nothing is
        saved until you press Save.
      </p>
      {policy.twoWeekAnchorDate === null && (
        <div className="notice notice-warn rules-top-anchor-warn">
          <p style={{ margin: 0 }}>
            <strong>Two-week pay-period anchor date is not set.</strong> Staff
            with two-week minimums, maximums, or 2-week set schedules require it
            before generating a schedule.
          </p>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => {
              setGroup("period");
              focusRule(PERIOD);
            }}
          >
            Set anchor date →
          </button>
        </div>
      )}
      {bundleDiffs.length > 0 && (
        <section
          className="rules-bundle-diff"
          aria-label="Combined unsaved rule changes"
        >
          <div className="rules-bundle-head">
            <strong>
              Combined impact ({plural(bundleDiffs.length, "rule")} pending)
            </strong>
            <span className="fine-print">
              Previewed against current schedule
            </span>
          </div>
          <ul className="rules-bundle-list">
            {bundleDiffs.map((item) => (
              <li key={item.key}>
                <span className="rules-bundle-name">{item.label}</span>
                <span className="rules-bundle-change">
                  {item.before} → <strong>{item.after}</strong>
                </span>
                {item.impact && (
                  <span className="tag tag-warn">{item.impact}</span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="rules-body">
        {groups.flatMap(([key, content]) => {
          const row = (
            <RuleRow
              key={key}
              selected={key === group}
              onSelect={() => setGroup(key)}
            >
              {content}
            </RuleRow>
          );
          return key === group
            ? [row, <Fragment key={`${key}-effect`}>{effect()}</Fragment>]
            : [row];
        })}
        <div className="rules-fixed">
          <h2>Set by the app</h2>
          <p>
            Overtime starts after{" "}
            {hoursWords(policy.weeklyOvertimeThresholdMinutes)} in a work week.
          </p>
          <p>
            Holiday turns are counted from {policy.holidayRotationStartYear}.{" "}
            <Link to="/holidays">Open Holidays</Link>
          </p>
        </div>
      </div>
      {confirming && (
        <Confirmation
          title={
            policy.twoWeekAnchorDate === null
              ? "Remove the pay-period start?"
              : "Change the pay-period start?"
          }
          confirmLabel="Save changes"
          busyLabel="Saving…"
          busy={saving}
          onConfirm={() => void save(true)}
          onCancel={() => setConfirming(false)}
        >
          {policy.twoWeekAnchorDate === null ? (
            <p>
              Without this date, two-week limits and minimums are not checked,
              and you can&rsquo;t generate or import a schedule while any active
              employee has a two-week rule or set schedule. Weekly overtime
              still follows the start of the work week.
            </p>
          ) : (
            <p>
              Changing this date moves the boundaries for two-week limits and
              minimums. Weekly overtime still follows the start of the work
              week. Update it only to match a permanent change in your
              hospital&rsquo;s pay calendar.
            </p>
          )}
        </Confirmation>
      )}
    </form>
  );
}
