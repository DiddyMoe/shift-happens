import { emitAppEvent } from "./appEvents";
import { describeError, describeWarnings } from "./errors";
import type { CommandResult } from "./ipc";

function objectFields(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object"
    ? (value as Record<string, unknown>)
    : {};
}

export function reportOperation<T>(
  command: string,
  args: Record<string, unknown> | undefined,
  result: CommandResult<T>,
  origin: string,
  started: number,
  keepsFindings?: (outcome: T) => boolean,
) {
  const record = objectFields(args?.request);
  const outcome = objectFields("data" in result ? result.data : null);
  const schedule = objectFields(outcome.schedule);
  // Still report these operations to the app shell, but leave active
  // editors and their validation results alone. A restore only schedules
  // the swap for the restart it triggers, so nothing here needs reloading.
  const changesRecords =
    !command.startsWith("export_") &&
    command !== "create_manual_backup" &&
    command !== "apply_database_restore" &&
    !(
      command === "update_manager_setting" &&
      (record.key === "theme_preference" || record.key === "welcome_completed")
    );
  emitAppEvent("operation", {
    command,
    changesRecords,
    origin,
    started,
    status: result.status,
    id:
      [
        record.schedule_id,
        record.id,
        record.employee_id,
        record.key,
        outcome.schedule_id,
        schedule.id,
        outcome.id,
        record.destination_path,
      ].find((id): id is string => typeof id === "string") ?? null,
    message:
      "error" in result
        ? describeError(result.error)
        : result.status === "success"
          ? describeWarnings(result.warnings) || null
          : null,
  });
  // Switching the current schedule only updates a pointer. Keep the
  // displayed schedule's findings, especially on manually checked schedules.
  const preference =
    command === "set_current_schedule" ||
    command === "clear_current_schedule" ||
    command === "update_roster_publication" ||
    command === "save_accepted_findings" ||
    command === "remove_accepted_findings" ||
    (command === "update_manager_setting" &&
      record.key === "publication_lead_days");
  if (result.status === "success" && changesRecords && !preference)
    emitAppEvent("data-changed", {
      keepFindings: keepsFindings?.(result.data) ?? false,
    });
}
