import { listPto, type PtoEntry } from "./availabilityPto";
import { BACKUP_STALE_DAYS, backupAgeDays, getBackupScreen } from "./backup";
import { listEmployees } from "./employees";
import { getSettings, readCommandResult } from "./ipc";
import { moveDate } from "./localDate";
import { isActive } from "./records";
import { listSchedules, type Schedule } from "./schedules";

export interface PendingPtoItem {
  readonly entry: PtoEntry;
  readonly employeeName: string;
}

export interface DueDraftItem {
  readonly schedule: Schedule;
  readonly deadline: string;
  readonly overdue: boolean;
}

export interface AttentionSummary {
  readonly pendingPto: readonly PendingPtoItem[];
  readonly dueDrafts: readonly DueDraftItem[];
  readonly awaitingPublication: readonly Schedule[];
  readonly backupAgeDays: number | null;
  /** No successful backup to date the age from. */
  readonly backupNeverSaved: boolean;
  readonly backupLastFailed: boolean;
  readonly backupStale: boolean;
  readonly totalCount: number;
}

export const EMPTY_ATTENTION: AttentionSummary = {
  pendingPto: [],
  dueDrafts: [],
  awaitingPublication: [],
  backupAgeDays: null,
  backupNeverSaved: false,
  backupLastFailed: false,
  backupStale: false,
  totalCount: 0,
};

/**
 * Aggregates cross-app operational signals (pending PTO, due/unpublished
 * schedules, and backup freshness) using existing local IPC reads so managers
 * have peripheral vision without leaving the Schedule board.
 */
export async function loadAttentionSummary(
  today: string,
): Promise<AttentionSummary> {
  const [ptoRes, empRes, schedRes, settingsRes, backupRes] =
    await Promise.allSettled([
      // Keep notes: approve, deny and undo send the whole entry back.
      listPto(
        {
          employee_id: null,
          filter: "active",
          start_date: null,
          end_date: null,
        },
        "requested",
      ).then(readCommandResult),
      listEmployees("active", null, "", { omit_notes: true }).then(
        readCommandResult,
      ),
      listSchedules("non_archived").then(readCommandResult),
      getSettings().then(readCommandResult),
      getBackupScreen().then(readCommandResult),
    ]);

  const activeEmployees = empRes.status === "fulfilled" ? empRes.value : [];
  const empNameById = new Map(
    activeEmployees.filter(isActive).map((e) => [e.id, e.display_name]),
  );

  const pendingPto: PendingPtoItem[] =
    ptoRes.status === "fulfilled"
      ? ptoRes.value
          .filter(
            (entry) =>
              entry.status === "requested" &&
              empNameById.has(entry.employee_id),
          )
          .sort((a, b) => a.start_date.localeCompare(b.start_date))
          .map((entry) => ({
            entry,
            employeeName: empNameById.get(entry.employee_id) ?? "Employee",
          }))
      : [];

  const schedules = schedRes.status === "fulfilled" ? schedRes.value : [];
  const leadSetting =
    settingsRes.status === "fulfilled"
      ? settingsRes.value.find((s) => s.key === "publication_lead_days")?.value
      : null;
  const leadDays = leadSetting?.kind === "integer" ? leadSetting.value : null;
  const through = moveDate(today, 7) || "9999-12-31";

  const dueDrafts: DueDraftItem[] = [];
  const awaitingPublication: Schedule[] = [];

  for (const s of schedules) {
    if (s.archived_at) continue;
    if (s.status === "draft" && leadDays !== null) {
      const deadline = moveDate(s.start_date, -leadDays);
      if (deadline && deadline <= through && s.end_date >= today) {
        dueDrafts.push({
          schedule: s,
          deadline,
          overdue: deadline < today,
        });
      }
    } else if (s.status === "final" && !s.published_on) {
      awaitingPublication.push(s);
    }
  }
  dueDrafts.sort((a, b) => a.deadline.localeCompare(b.deadline));

  let ageDays: number | null = null;
  let backupNeverSaved = false;
  let backupLastFailed = false;
  let backupStale = false;
  if (backupRes.status === "fulfilled") {
    const screen = backupRes.value;
    const saved = screen.last_successful_backup;
    backupLastFailed = screen.last_manual_backup?.status === "failed";
    if (saved) {
      // A failed attempt still needs a retry, even after an earlier save.
      ageDays = backupAgeDays(saved.completed_at);
      backupStale =
        backupLastFailed || (ageDays !== null && ageDays > BACKUP_STALE_DAYS);
    } else if (screen.history_available && schedules.length > 0) {
      backupNeverSaved = true;
      backupStale = true;
    }
  }

  const totalCount =
    pendingPto.length +
    dueDrafts.length +
    awaitingPublication.length +
    (backupStale ? 1 : 0);

  return {
    pendingPto,
    dueDrafts,
    awaitingPublication,
    backupAgeDays: ageDays,
    backupNeverSaved,
    backupLastFailed,
    backupStale,
    totalCount,
  };
}
