import { isOpen } from "../lib/board";
import { readCommandResult } from "../lib/ipc";
import { moveDate } from "../lib/localDate";
import {
  listAssignments,
  listSchedules,
  type Assignment,
  type Schedule,
} from "../lib/schedules";
import { neighboringSchedules } from "./boardWeeks";

/**
 * Who works what in the week before a schedule and the week after it, from the
 * schedules next to it. Rest and nights in a row do not stop at its edges.
 */
export async function shiftsBeside(
  schedule: Schedule,
): Promise<readonly Assignment[]> {
  const from = moveDate(schedule.start_date, -7) || schedule.start_date;
  const to = moveDate(schedule.end_date, 7) || schedule.end_date;
  const { previous, next } = neighboringSchedules(
    readCommandResult(await listSchedules()),
    schedule,
  );
  const lists = await Promise.all(
    [...previous, ...next]
      .filter((s) => s.end_date >= from && s.start_date <= to)
      .map((s) => listAssignments(s.id).then(readCommandResult)),
  );
  return lists
    .flat()
    .filter(
      (row) =>
        !isOpen(row) && row.schedule_date >= from && row.schedule_date <= to,
    );
}
