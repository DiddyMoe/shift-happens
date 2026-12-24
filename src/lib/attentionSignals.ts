import { listPto, type PtoEntry } from "./availabilityPto";
import { BACKUP_STALE_DAYS, backupAgeDays, getBackupScreen } from "./backup";
import { listEmployees } from "./employees";
import {
  getSettings,
  readCommandResult,
  type CommandResult,
  type SettingView,
} from "./ipc";
import { moveDate } from "./localDate";
import { isActive } from "./records";
import { listSchedules, type Schedule } from "./schedules";
import { loadSetupStatus, type SetupItem } from "./setup";
import { shortNames } from "./shortNames";
import { staffLabels } from "./staffLabels";

interface PendingPtoItem {
  readonly entry: PtoEntry;
  readonly employeeName: string;
}

interface DueDraftItem {
  readonly schedule: Schedule;
  readonly deadline: string;
  readonly overdue: boolean;
}

export interface AttentionSummary {
  /** At least one read failed, so items may be missing or out of date. */
  readonly incomplete: boolean;
  /** What to call each active employee in a sentence, by id. */
  readonly staff: ReadonlyMap<string, string>;
  readonly pendingPto: readonly PendingPtoItem[];
  readonly dueDrafts: readonly DueDraftItem[];
  readonly awaitingPublication: readonly Schedule[];
  readonly backupAgeDays: number | null;
  /** No successful backup to date the age from. */
  readonly backupNeverSaved: boolean;
  readonly backupLastFailed: boolean;
  readonly backupStale: boolean;
  /** The setup checklist, while no schedule is planned; null otherwise. */
  readonly setup: readonly SetupItem[] | null;
  readonly totalCount: number;
}

export const EMPTY_ATTENTION: AttentionSummary = {
  incomplete: false,
  staff: new Map(),
  pendingPto: [],
  dueDrafts: [],
  awaitingPublication: [],
  backupAgeDays: null,
  backupNeverSaved: false,
  backupLastFailed: false,
  backupStale: false,
  setup: null,
  totalCount: 0,
};

function findDueDrafts(
  schedules: readonly Schedule[],
  settings: readonly SettingView[],
  today: string,
): readonly DueDraftItem[] {
  const leadSetting = settings.find(
    (s) => s.key === "publication_lead_days",
  )?.value;
  if (leadSetting?.kind !== "integer") return [];
  const through = moveDate(today, 7) || "9999-12-31";

  const dueDrafts: DueDraftItem[] = [];
  for (const s of schedules) {
    if (s.status !== "draft") continue;
    const deadline = moveDate(s.start_date, -leadSetting.value);
    if (deadline && deadline <= through && s.end_date >= today) {
      dueDrafts.push({
        schedule: s,
        deadline,
        overdue: deadline < today,
      });
    }
  }
  return dueDrafts.sort((a, b) => a.deadline.localeCompare(b.deadline));
}

/** Null when the read failed. */
const readOrNull = <T>(request: Promise<CommandResult<T>>) =>
  request.then(readCommandResult).catch(() => null);

/**
 * Everything that waits for the manager, for the Inbox and the count on its
 * link. A section whose reads failed keeps what `previous` had, and the
 * summary is `incomplete`.
 */
export async function loadAttentionSummary(
  today: string,
  previous: AttentionSummary,
): Promise<AttentionSummary> {
  const [requests, employees, schedules, settings, screen] = await Promise.all([
    readOrNull(
      // Keep notes: approve, deny and undo send the whole entry back.
      listPto(
        {
          employee_id: null,
          filter: "active",
          start_date: null,
          end_date: null,
        },
        "requested",
      ),
    ),
    // All of them, so a shared name gets the same label as on Time off.
    readOrNull(listEmployees("all", null, "", { omit_notes: true })),
    readOrNull(listSchedules("non_archived")),
    readOrNull(getSettings()),
    readOrNull(getBackupScreen()),
  ]);

  // The backup screen still loads when its history can't be read.
  const backup = screen?.history_available ? screen : null;

  const active = staffLabels(employees ?? [])
    .employees()
    .filter(isActive);
  const empNameById = new Map(active.map((e) => [e.id, e.display_name]));
  const pendingPto =
    requests && employees
      ? requests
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
      : previous.pendingPto;

  let { dueDrafts, awaitingPublication } = previous;
  if (schedules) {
    const current = schedules.filter((s) => !s.archived_at);
    awaitingPublication = current.filter(
      (s) => s.status === "final" && !s.published_on,
    );
    if (settings) dueDrafts = findDueDrafts(current, settings, today);
  }

  let {
    backupAgeDays: ageDays,
    backupNeverSaved,
    backupLastFailed,
    backupStale,
  } = previous;
  if (backup && schedules) {
    const saved = backup.last_successful_backup;
    ageDays = saved ? backupAgeDays(saved.completed_at) : null;
    backupLastFailed = backup.last_manual_backup?.status === "failed";
    // Without a schedule there is nothing to back up yet.
    backupNeverSaved = !saved && schedules.length > 0;
    // A failed attempt still needs a retry, even after an earlier save.
    backupStale = saved
      ? backupLastFailed || (ageDays !== null && ageDays > BACKUP_STALE_DAYS)
      : backupNeverSaved;
  }

  let setup = schedules?.length ? null : previous.setup;
  let setupFailed = false;
  if (schedules?.length === 0) {
    const status = await loadSetupStatus(today).catch(() => null);
    if (status) setup = status;
    else setupFailed = true;
  }

  const totalCount =
    pendingPto.length +
    dueDrafts.length +
    awaitingPublication.length +
    (backupStale ? 1 : 0) +
    (setup ? 1 : 0);

  return {
    incomplete:
      !requests ||
      !employees ||
      !schedules ||
      !settings ||
      !backup ||
      setupFailed,
    staff: employees ? shortNames(active) : previous.staff,
    pendingPto,
    dueDrafts,
    awaitingPublication,
    backupAgeDays: ageDays,
    backupNeverSaved,
    backupLastFailed,
    backupStale,
    setup,
    totalCount,
  };
}
