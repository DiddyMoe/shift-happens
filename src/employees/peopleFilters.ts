/** Which people the list and the role matrix show. */
import type { Employee, EmploymentType, HolidayGroup } from "../lib/employees";
import type { RecordFilter } from "../lib/records";
import { plural } from "../lib/text";

export interface PeopleFilters {
  readonly status: RecordFilter;
  readonly type: EmploymentType | "all";
  readonly holidayGroup: HolidayGroup | "all";
  readonly nights: boolean;
  readonly weekends: boolean;
  /** Only people who are scheduled on days entered as available. */
  readonly entered: boolean;
}

export const everyone: PeopleFilters = {
  status: "current",
  type: "all",
  holidayGroup: "all",
  nights: false,
  weekends: false,
  entered: false,
};

export const isFiltered = (filters: PeopleFilters) =>
  filters.status !== everyone.status ||
  filters.type !== "all" ||
  filters.holidayGroup !== "all" ||
  filters.nights ||
  filters.weekends ||
  filters.entered;

const statusWords: Record<RecordFilter, string> = {
  current: "",
  active: "active ",
  inactive: "inactive ",
  archived: "archived ",
  all: "",
};

/** "14 people: 9 full time, 3 part time, 2 PRN", or "3 of 14 people" */
export function countWords(
  shown: number,
  counts: PeopleCounts,
  status: RecordFilter,
): string {
  const word = statusWords[status];
  const people = plural(counts.total, `${word}person`, `${word}people`);
  if (shown !== counts.total) return `${shown} of ${people}`;
  const types = [
    counts.full_time && `${counts.full_time} full time`,
    counts.part_time && `${counts.part_time} part time`,
    counts.prn && `${counts.prn} PRN`,
  ].filter(Boolean);
  return types.length ? `${people}: ${types.join(", ")}` : people;
}

/** The status filter is left out: the list is read with it. */
export const matchesPeople = (person: Employee, filters: PeopleFilters) =>
  (filters.type === "all" || person.employment_type === filters.type) &&
  (filters.holidayGroup === "all" ||
    person.holiday_group === filters.holidayGroup) &&
  (!filters.nights || person.can_work_night_shift) &&
  (!filters.weekends || person.can_work_weekends) &&
  (!filters.entered || person.requires_explicit_availability);

export function countPeople(people: readonly Employee[]) {
  const counts = {
    total: people.length,
    full_time: 0,
    part_time: 0,
    prn: 0,
    nights: 0,
    weekends: 0,
    entered: 0,
    groupA: 0,
    groupB: 0,
    groupNone: 0,
  };
  for (const person of people) {
    counts[person.employment_type]++;
    if (person.can_work_night_shift) counts.nights++;
    if (person.can_work_weekends) counts.weekends++;
    if (person.requires_explicit_availability) counts.entered++;
    if (person.holiday_group === "a") counts.groupA++;
    else if (person.holiday_group === "b") counts.groupB++;
    else counts.groupNone++;
  }
  return counts;
}

export type PeopleCounts = ReturnType<typeof countPeople>;
