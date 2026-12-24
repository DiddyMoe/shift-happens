import { capitalize } from "./text";
// Rule context attached to findings, as people read it: record identifiers
// and the setting revisions a rule read are left out, and durations, stored
// as whole minutes, read in hours.
import { formatHours } from "./duration";
import { displayLocalDate, inclusiveEnd } from "./localDate";
import { displayLocalDateTime, displayShiftInterval } from "./localDateTime";

type Context = Readonly<Record<string, unknown>>;

/** Keys that hold paid minutes only when their finding measures paid time. */
const METRIC_AMOUNTS = new Set([
  "total",
  "threshold",
  "excess",
  "shortfall",
  "shortfall_before",
  "shortfall_after",
  "required",
  "after",
  "before",
]);

/** Rule contexts arrive in alphabetical order. Lists that show only the first
 * facts need the amounts first, starts before ends, and bookkeeping last. */
const AMOUNTS_FIRST = [
  "distinct_operational_days",
  "shift_count",
  "total",
  "before",
  "after",
  "threshold",
  "required",
  "shortfall",
  "shortfall_before",
  "shortfall_after",
  "excess",
  "gap_minutes",
  "required_rest_minutes",
  "deficit_minutes",
  "period",
  "period_start",
  "period_end_exclusive",
];
const SPANS_AND_BOOKKEEPING_LAST = [
  "start_date",
  "end_date",
  "run_start",
  "run_end",
  "available_coverage",
  "assignment_start",
  "assignment_end",
  "source_intervals",
  "start",
  "end",
  "actual_start",
  "actual_end",
  "snapped_start",
  "snapped_end",
  "intersection_start",
  "intersection_end",
  "metric",
  "complete",
  "complete_period",
];
const FACT_RANK = new Map([
  ...AMOUNTS_FIRST.map(
    (key, index) => [key, index - AMOUNTS_FIRST.length] as const,
  ),
  ...SPANS_AND_BOOKKEEPING_LAST.map((key, index) => [key, index + 1] as const),
]);
const factRank = (key: string) => FACT_RANK.get(key) ?? 0;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;
const isLocalDateTime = (value: unknown): value is string =>
  typeof value === "string" && ISO_DATETIME_RE.test(value);

/** Objects whose own entries read better beside the finding's other facts. */
const UNWRAPPED = new Set(["coverage", "intervals"]);

/** Rules name a missing fact by a code. A manager can set these. */
const PAY_PERIOD_START = "the two-week pay period start in Rules";
const MISSING_FACTS = new Map([
  ["two_week_anchor", PAY_PERIOD_START],
  ["two_week_maximum_anchor", PAY_PERIOD_START],
]);

/** How many entries a rule left out of a long list. */
const isOmittedCount = (key: string) =>
  key.startsWith("omitted_") && key.endsWith("_count");
const isHidden = (key: string, value: unknown) =>
  key.endsWith("_id") ||
  key.endsWith("_ids") ||
  key === "policy_revisions" ||
  key === "omitted_source_id_count" ||
  // Always true, beside the fact that is missing.
  key === "hard_safety_unevaluable" ||
  // The amounts say hours themselves, and a whole period is the usual case.
  (key === "metric" && value === "paid_minutes") ||
  ((key === "complete" || key === "complete_period") && value === true) ||
  (isOmittedCount(key) && value === 0);
const isMinutes = (key: string, siblings: Context) =>
  key.endsWith("_minutes") ||
  (METRIC_AMOUNTS.has(key) && siblings.metric === "paid_minutes");

/** "required_rest_minutes" → "Required rest", "metric" → "Metric". */
function factLabel(key: string): string {
  if (key === "omitted_coverage_interval_count") return "More available times";
  if (isOmittedCount(key)) return "More not listed";
  if (key === "period_end_exclusive") return "Period end";
  if (key === "missing_fact") return "Missing";
  if (key === "complete" || key === "complete_period") return "Whole period";
  const words = key.replace(/_minutes$/, "").replaceAll("_", " ");
  return capitalize(words);
}

/** One context value as text, with minute amounts shown in hours and dates
 * formatted for managers. */
function factValue(
  key: string,
  value: unknown,
  siblings: Context = {},
): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number" && isMinutes(key, siblings))
    return formatHours(value);
  if (value === "paid_minutes") return "paid hours";
  if (value === "assignment_count") return "shifts";
  if (value === "every_other_weekend") return "every other weekend";
  if (typeof value === "string") {
    if (key === "period_end_exclusive")
      return displayLocalDate(inclusiveEnd(value) ?? value);
    if (ISO_DATE_RE.test(value)) return displayLocalDate(value);
    if (ISO_DATETIME_RE.test(value)) return displayLocalDateTime(value);
    if (key.startsWith("missing_"))
      return MISSING_FACTS.get(value) ?? value.replaceAll("_", " ");
    // "Holiday set: A", as the Holidays page writes it.
    if (/^(holiday_set|(required|employee)_group)$/.test(key))
      return capitalize(value);
    return value;
  }
  if (Array.isArray(value))
    return value.length === 0
      ? "None"
      : value.map((item) => factValue(key, item, siblings)).join("; ");
  if (typeof value === "object") {
    const { start, end, items, ...rest } = value as Context;
    if (Array.isArray(items)) {
      const omitted = rest.omitted_source_id_count;
      const listed = factValue(key, items, siblings);
      return typeof omitted === "number" && omitted > 0
        ? `${listed}; ${omitted} more`
        : listed;
    }
    // A start and an end read as one span: "Dec 29, 2026 1500–2330".
    const isSpan = isLocalDateTime(start) && isLocalDateTime(end);
    const facts = factEntries(isSpan ? rest : (value as Context)).map(
      ([label, text]) => `${label}: ${text}`,
    );
    if (isSpan)
      facts.unshift(
        displayShiftInterval({
          actual_start_datetime: start,
          actual_end_datetime: end,
        }),
      );
    return facts.join(", ");
  }
  if (typeof value === "number") return String(value);
  return "";
}

export function hasFacts(context: Context): boolean {
  return Object.entries(context).some(([key, value]) => !isHidden(key, value));
}

/** Label/text pairs for a finding's context, most telling first, without
 * record identifiers. */
export function factEntries(context: Context): [string, string][] {
  const facts: Context = Object.fromEntries(
    Object.entries(context).flatMap(([key, value]) =>
      UNWRAPPED.has(key) &&
      value !== null &&
      typeof value === "object" &&
      !Array.isArray(value)
        ? Object.entries(value as Context)
        : [[key, value] as [string, unknown]],
    ),
  );
  return Object.entries(facts)
    .filter(([key, value]) => !isHidden(key, value))
    .sort(([a], [b]) => factRank(a) - factRank(b))
    .map(([key, value]) => [factLabel(key), factValue(key, value, facts)]);
}
