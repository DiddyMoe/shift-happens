import { localWeekday, type LocalDate } from "./localDate";
import type { Weekday } from "./ipc";

// Calendar indexes follow localWeekday. Coverage forms start on Monday.
export const sundayFirst = [
  "sunday",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
] as const;
export function weekdayOffset(date: LocalDate, start: Weekday) {
  return (localWeekday(date) - sundayFirst.indexOf(start) + 7) % 7;
}

export const mondayFirst = [...sundayFirst.slice(1), sundayFirst[0]] as const;
export const weekdayLabels: Record<Weekday, string> = {
  sunday: "Sunday",
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
  saturday: "Saturday",
};

export const weekdayNames = sundayFirst.map((day) => weekdayLabels[day]);
export const shortWeekdays = weekdayNames.map((day) => day.slice(0, 3));
export const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

export const shortMonths = MONTH_NAMES.map((month) => month.slice(0, 3));
