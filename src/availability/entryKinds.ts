import type { AvailabilityType, EntryDraft } from "../lib/availabilityPto";
import type { BarKind } from "./timeOffBars";
import { newEntry } from "./useEntryEditor";

export interface EntryKind {
  readonly label: string;
  /** How it will look on the calendar. */
  readonly looks: BarKind;
  readonly kind:
    | { readonly status: "approved" | "requested" }
    | { readonly type: AvailabilityType };
}

/** Everything that can be added on the calendar. */
export const entryKinds: readonly EntryKind[] = [
  {
    label: "Approved time off",
    looks: "off",
    kind: { status: "approved" },
  },
  {
    label: "Time off request",
    looks: "asked",
    kind: { status: "requested" },
  },
  { label: "Unavailable", looks: "away", kind: { type: "unavailable" } },
  { label: "Hard block", looks: "away", kind: { type: "hard_block" } },
  { label: "Available", looks: "can", kind: { type: "available" } },
  { label: "Preferred", looks: "can", kind: { type: "preferred" } },
];

export function draftOf(
  { kind }: EntryKind,
  employeeId: string,
  from: string,
  to: string,
): EntryDraft {
  if ("type" in kind)
    return newEntry("availability", kind.type, employeeId, from, to);
  const base = newEntry("pto", "unavailable", employeeId, from, to);
  return "status" in base ? { ...base, status: kind.status } : base;
}
