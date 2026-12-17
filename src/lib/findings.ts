import { capitalize } from "./text";
// Rule context attached to findings, as people read it: record identifiers
// and the setting revisions a rule read are left out, and durations, stored
// as whole minutes, read in hours.
import { formatHours } from "./duration";
import { displayLocalDate } from "./localDate";
import { displayLocalDateTime } from "./localDateTime";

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

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/;

const isHidden = (key: string) =>
  key.endsWith("_id") || key.endsWith("_ids") || key === "policy_revisions";
const isMinutes = (key: string, siblings: Context) =>
  key.endsWith("_minutes") ||
  (METRIC_AMOUNTS.has(key) && siblings.metric === "paid_minutes");

/** "required_rest_minutes" → "Required rest", "metric" → "Metric". */
function factLabel(key: string): string {
  const words = key.replace(/_minutes$/, "").replaceAll("_", " ");
  return capitalize(words);
}

/** One context value as text, with minute amounts shown in hours and ISO dates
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
  if (typeof value === "string") {
    if (ISO_DATE_RE.test(value)) return displayLocalDate(value);
    if (ISO_DATETIME_RE.test(value)) return displayLocalDateTime(value);
    return value;
  }
  if (Array.isArray(value))
    return value.map((item) => factValue(key, item, siblings)).join("; ");
  if (typeof value === "object") {
    const nested = value as Context;
    return factEntries(nested)
      .map(([label, text]) => `${label}: ${text}`)
      .join(", ");
  }
  if (typeof value === "number") return String(value);
  return "";
}

export function hasFacts(context: Context): boolean {
  return Object.keys(context).some((key) => !isHidden(key));
}

/** Label/text pairs for a finding's context, without bookkeeping keys. */
export function factEntries(context: Context): [string, string][] {
  return Object.entries(context)
    .filter(([key]) => !isHidden(key))
    .map(([key, value]) => [factLabel(key), factValue(key, value, context)]);
}
