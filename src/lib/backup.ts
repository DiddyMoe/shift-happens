import { open, save } from "@tauri-apps/plugin-dialog";
import { desktopInvoke } from "./ipc";

interface ForeignKeyResult {
  readonly violation_count: number;
  readonly details: readonly {
    readonly table: string;
    readonly parent: string;
    readonly foreign_key_index: number;
    readonly violation_count: number;
  }[];
  readonly omitted_violation_count: number;
}
export interface BackupFile {
  readonly destination_path: string;
  readonly file_size_bytes: number;
  readonly started_at: string;
  readonly completed_at: string;
  readonly integrity: "ok";
  readonly foreign_keys: ForeignKeyResult;
  readonly validation_policy: "manual_preserve" | "pre_migration_strict";
  readonly destination_policy: "manual" | "app_owned_no_overwrite";
  readonly engine: { readonly version: string; readonly source_id: string };
}
export interface BackupRun {
  readonly id: string;
  readonly backup_type: "manual" | "pre_migration";
  readonly destination_path: string;
  readonly status: "success" | "failed";
  readonly started_at: string;
  readonly completed_at: string;
  readonly file_size_bytes: number | null;
  readonly error_message: string | null;
  readonly created_at: string;
}
export interface BackupScreen {
  readonly default_filename: string;
  /** The latest manual attempt, which may have failed. */
  readonly last_manual_backup: BackupRun | null;
  /** The latest manual backup that saved a file; backup age counts from it. */
  readonly last_successful_backup: BackupRun | null;
  readonly history_available: boolean;
}
/** A successful backup older than this many days is due for a fresh one. */
export const BACKUP_STALE_DAYS = 14;
/** Local calendar days since a backup, so one from last evening is a day old. */
export function backupAgeDays(completedAt: string): number | null {
  const day = new Date(completedAt);
  if (Number.isNaN(day.getTime())) return null;
  const today = new Date();
  day.setHours(0, 0, 0, 0);
  today.setHours(0, 0, 0, 0);
  // Rounding absorbs the 23 and 25 hour days when the clocks change.
  return Math.max(
    0,
    Math.round((today.getTime() - day.getTime()) / 86_400_000),
  );
}
export const getBackupScreen = () =>
  desktopInvoke<BackupScreen>("get_backup_screen");
export const createManualBackup = (
  destinationPath: string | null,
  overwriteToken: string | null = null,
) =>
  desktopInvoke<BackupFile>("create_manual_backup", {
    request: {
      destination_path: destinationPath,
      overwrite_token: overwriteToken,
    },
  });
export const chooseBackupDestination = (defaultFilename: string) =>
  save({
    title: "Save backup",
    defaultPath: defaultFilename,
    filters: [{ name: "Shift Happens backup", extensions: ["sqlite"] }],
  });

export interface BackupScheduleSummary {
  readonly name: string;
  readonly status: string;
  readonly start_date: string;
  readonly end_date: string;
  readonly total_shifts: number;
  readonly open_shifts: number;
}
export interface RestorePreview {
  readonly staged_id: string;
  readonly file_name: string;
  readonly source_path: string;
  readonly file_size_bytes: number;
  /** Highest database migration applied in the backup. */
  readonly schema_version: number;
  readonly current_schema_version: number;
  readonly will_migrate: boolean;
  readonly employee_count: number | null;
  readonly schedule_count: number | null;
  readonly latest_schedule_end_date: string | null;
  readonly schedules: readonly BackupScheduleSummary[];
  readonly employee_names: readonly string[];
  /** True when the current data is copied first; false during blocked startup,
   * when the current files are moved aside instead. */
  readonly safety_backup: boolean;
  readonly restore_backups_path: string;
}
export interface RestoreScheduled {
  readonly safety_backup: string | null;
  readonly replaced_files_folder: string;
}
export const chooseRestoreSource = () =>
  open({
    title: "Choose a Shift Happens backup",
    multiple: false,
    directory: false,
    filters: [{ name: "SQLite database", extensions: ["sqlite", "db"] }],
  });
/** Copies and checks the backup; success is `requires_confirmation`. */
export const stageDatabaseRestore = (sourcePath: string | null) =>
  desktopInvoke<RestorePreview>("stage_database_restore", {
    request: { source_path: sourcePath },
  });
/** The app restarts on success, and on a failure after the data was closed,
 * whose error has the `restarting` stage. */
export const applyDatabaseRestore = (stagedId: string) =>
  desktopInvoke<RestoreScheduled>("apply_database_restore", {
    request: { staged_id: stagedId },
  });
