/** The facts on a person's sheet that open for editing. */
import type { ComponentType } from "react";
import {
  AvailabilityFields,
  HolidayFields,
  HoursFields,
  NameFields,
  NotesFields,
  PrefersFields,
  StatusFields,
  WeekendFields,
  WorksFields,
  type FactEditorProps,
} from "./FactEditors";

export const factTitles = {
  hours: "Hours",
  works: "Works",
  prefers: "Prefers",
  weekends: "Weekends",
  holidays: "Holidays",
  never: "Never works",
  set: "Set schedule",
  availability: "Availability",
  notes: "Notes",
  name: "Name",
  status: "Status",
} as const;

export type Fact = keyof typeof factTitles;
/** Saved with their own records, in editors of their own. */
export type PanelFact = "never" | "set";
export type RecordFact = Exclude<Fact, PanelFact>;

export const isPanelFact = (fact: Fact): fact is PanelFact =>
  fact === "never" || fact === "set";

export const factEditors: Record<RecordFact, ComponentType<FactEditorProps>> = {
  hours: HoursFields,
  works: WorksFields,
  prefers: PrefersFields,
  weekends: WeekendFields,
  holidays: HolidayFields,
  availability: AvailabilityFields,
  notes: NotesFields,
  name: NameFields,
  status: StatusFields,
};

/** The Change button of one fact, so focus can go back to it. */
export const changeButtonId = (sheetId: string, fact: string) =>
  `${sheetId}-change-${fact}`;
