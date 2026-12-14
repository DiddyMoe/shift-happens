import { desktopInvoke } from "./ipc";

/** `days[week * 7 + weekday]` holds a shift template id, Sunday first.
 * Revision 0 means the employee has no set schedule yet. */
export interface SetSchedule {
  readonly repeat_weeks: 1 | 2;
  readonly days: readonly (string | null)[];
  readonly revision: number;
}

export const getSetSchedule = (employee_id: string) =>
  desktopInvoke<SetSchedule>("get_set_schedule", {
    request: { employee_id },
  });

/** Saving every day empty removes the set schedule. */
export const updateSetSchedule = (
  employee_id: string,
  expected_revision: number,
  repeat_weeks: 1 | 2,
  days: readonly (string | null)[],
) =>
  desktopInvoke<SetSchedule>("update_set_schedule", {
    request: { employee_id, expected_revision, repeat_weeks, days },
  });
