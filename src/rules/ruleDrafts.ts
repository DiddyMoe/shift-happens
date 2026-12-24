import { sundayFirst, weekdayLabels } from "../lib/calendar";
import {
  hoursText,
  minutesToHoursInput,
  parseHoursInput,
} from "../lib/duration";
import { dayTitle } from "../lib/handoffWeeks";
import type { SettingValue, SettingView } from "../lib/ipc";
import { parseLocalDate } from "../lib/localDate";
import { plural } from "../lib/text";

/** The rules a manager can change, in the order the page shows and saves them. */
const ruleKeys = [
  "minimum_rest_minutes_between_shifts",
  "quick_turnaround_rule_enabled",
  "max_consecutive_workdays",
  "publication_lead_days",
  "workweek_start_weekday",
  "two_week_period_anchor_date",
] as const;
export type RuleKey = (typeof ruleKeys)[number];

/** What each rule is called where its sentence is not in view. */
export const ruleNames: Record<RuleKey, string> = {
  minimum_rest_minutes_between_shifts: "Rest between two shifts",
  quick_turnaround_rule_enabled: "Which shifts the rest applies after",
  max_consecutive_workdays: "Days in a row",
  publication_lead_days: "When to publish",
  workweek_start_weekday: "Start of the work week",
  two_week_period_anchor_date: "Start of the pay periods",
};

/** What a manager has typed or chosen but not saved, and the revision of the
 * saved rule it was meant to replace. */
export interface RuleDraft {
  readonly text: string;
  readonly revision: number;
}
export type RuleDrafts = ReadonlyMap<RuleKey, RuleDraft>;
export type RuleRows = ReadonlyMap<RuleKey, SettingView>;

/** The least and most a number may be: minutes of rest, or days. */
export const limits = {
  minimum_rest_minutes_between_shifts: [0, 2880],
  max_consecutive_workdays: [1, 31],
  publication_lead_days: [0, 365],
} as const satisfies Partial<Record<RuleKey, readonly [number, number]>>;

/** Text for "no reminders", so an emptied field stays a field to fill in. */
export const REMINDERS_OFF = "off";

/** Text for a date with a part missing or a day that does not exist, so it is
 * never taken for "no date". The browser gives both the same empty value. */
export const PARTIAL_DATE = "partial";

export function ruleText(key: RuleKey, value: SettingValue | null): string {
  if (value === null)
    return key === "publication_lead_days" ? REMINDERS_OFF : "";
  return key === "minimum_rest_minutes_between_shifts" &&
    value.kind === "integer"
    ? minutesToHoursInput(value.value)
    : String(value.value);
}

/** "10.5 hours" */
export const hoursWords = (minutes: number) =>
  `${hoursText(minutes)} ${minutes === 60 ? "hour" : "hours"}`;

/** A rule's value as a sentence says it: "10 hours", "Sunday", "every shift". */
export function ruleWords(key: RuleKey, value: SettingValue | null): string {
  if (value === null)
    return key === "publication_lead_days" ? "no reminder" : "not set";
  switch (value.kind) {
    case "integer":
      return key === "minimum_rest_minutes_between_shifts"
        ? hoursWords(value.value)
        : plural(value.value, "day");
    case "boolean":
      return value.value ? "every shift" : "marked shifts only";
    case "weekday":
      return weekdayLabels[value.value];
    case "date":
      return dayTitle(value.value);
    default:
      return String(value.value);
  }
}

type Parsed =
  | { readonly ok: true; readonly value: SettingValue | null }
  | { readonly ok: false; readonly message: string };

function parseDays(
  text: string,
  [min, max]: readonly [number, number],
): Parsed {
  const value = Number(text);
  return /^\d{1,4}$/.test(text) && value >= min && value <= max
    ? { ok: true, value: { kind: "integer", value } }
    : { ok: false, message: `Enter a whole number from ${min} to ${max}.` };
}

export function parseRule(key: RuleKey, typed: string): Parsed {
  const text = typed.trim();
  switch (key) {
    case "minimum_rest_minutes_between_shifts": {
      const value = parseHoursInput(text);
      if (value === null)
        return { ok: false, message: "Enter hours like 10, 10.5 or 10:30." };
      if (value > limits[key][1])
        return { ok: false, message: "Enter 48 hours or less." };
      return { ok: true, value: { kind: "integer", value } };
    }
    case "max_consecutive_workdays":
      return parseDays(text, limits[key]);
    case "publication_lead_days":
      return text === REMINDERS_OFF
        ? { ok: true, value: null }
        : parseDays(text, limits[key]);
    case "quick_turnaround_rule_enabled":
      return { ok: true, value: { kind: "boolean", value: text === "true" } };
    case "workweek_start_weekday": {
      const value = sundayFirst.find((day) => day === text);
      return value
        ? { ok: true, value: { kind: "weekday", value } }
        : { ok: false, message: "Choose a weekday." };
    }
    case "two_week_period_anchor_date":
      if (text === "") return { ok: true, value: null };
      return parseLocalDate(text).ok
        ? { ok: true, value: { kind: "date", value: text } }
        : {
            ok: false,
            message: "Enter a complete date or clear all the date fields.",
          };
  }
}

export const sameValue = (a: SettingValue | null, b: SettingValue | null) =>
  a === null || b === null ? a === b : a.value === b.value;

/** The rules whose draft would change something, or cannot be read. */
export function openRules(rows: RuleRows, drafts: RuleDrafts): RuleKey[] {
  return ruleKeys.filter((key) => {
    const row = rows.get(key);
    const draft = drafts.get(key);
    if (!row || !draft) return false;
    const parsed = parseRule(key, draft.text);
    return !parsed.ok || !sameValue(parsed.value, row.value);
  });
}

/** Each editable rule as last saved. A save made here is newer than the list
 * loaded before it. */
export function ruleRows(
  loaded: readonly SettingView[],
  saved: RuleRows,
): RuleRows {
  const rows = new Map<RuleKey, SettingView>();
  for (const key of ruleKeys) {
    const row = loaded.find((setting) => setting.key === key);
    const own = saved.get(key);
    if (row) rows.set(key, own && own.revision > row.revision ? own : row);
  }
  return rows;
}

/** The settings as saved, and as they would be with every readable draft. */
export function withDrafts(
  loaded: readonly SettingView[],
  rows: RuleRows,
  drafts: RuleDrafts,
) {
  const ruleOf = (setting: SettingView) =>
    ruleKeys.find((key) => key === setting.key);
  const saved = loaded.map((setting) => {
    const key = ruleOf(setting);
    return (key && rows.get(key)) ?? setting;
  });
  const drafted = saved.map((setting) => {
    const key = ruleOf(setting);
    const draft = key && drafts.get(key);
    const parsed = draft && parseRule(key, draft.text);
    return parsed?.ok ? { ...setting, value: parsed.value } : setting;
  });
  return { saved, drafted };
}
