import { useFileSave } from "./hooks/useFileSave";
import { BackupFailure, BackupWarnings } from "./components/BackupNotices";
import { CopyPath } from "./components/CopyPath";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { openModal, useModalDialog } from "./hooks/useModalDialog";
import { useRestore } from "./hooks/useRestore";
import { formatFileSize, formatLocalTimestamp } from "./lib/fileDetails";
import { Confirmation, LoadError } from "./RecordControls";
import { useEffect, useState } from "react";
import {
  BACKUP_STALE_DAYS,
  backupAgeDays,
  chooseBackupDestination,
  createManualBackup,
  getBackupScreen,
  type BackupFile,
  type BackupRun,
  type RestorePreview,
} from "./lib/backup";
import { onAppEvent } from "./lib/appEvents";
import { listEmployees } from "./lib/employees";
import { readCommandResult, type AppError } from "./lib/ipc";
import { displayLocalDate } from "./lib/localDate";
import { listSchedules } from "./lib/schedules";
import { useAnnouncement } from "./lib/announce";
import {
  savePreservationBackup,
  type RestoreOutcome,
  type StartupReport,
} from "./lib/startup";

function FileResult({ file }: { file: BackupFile }) {
  return (
    <div className="panel bk-result" aria-label="Completed backup">
      <div className="cluster">
        <h2>Backup saved and verified</h2>
        <CopyPath path={file.destination_path} />
      </div>
      <dl className="facts">
        <dt>File</dt>
        <dd className="literal">{file.destination_path}</dd>
        <dt>Size</dt>
        <dd className="display">{formatFileSize(file.file_size_bytes)}</dd>
        <dt>Completed</dt>
        <dd className="display">{formatLocalTimestamp(file.completed_at)}</dd>
        <dt>Verification</dt>
        <dd>
          <span className="tag tag-ok">Passed</span> The backup was read back
          and confirmed intact.
        </dd>
      </dl>
      {file.foreign_keys.violation_count > 0 && (
        <p className="notice notice-error">
          This copy was saved, but the database has broken links between some
          records. Keep this file for recovery.
        </p>
      )}
    </div>
  );
}
function BackupFreshnessTag({ run }: { run: BackupRun }) {
  if (run.status !== "success")
    return <span className="tag tag-danger">Last backup failed</span>;
  // The backend only returns runs whose completion time parses.
  const ageDays = backupAgeDays(run.completed_at);
  if (ageDays === null) return null;
  if (ageDays > BACKUP_STALE_DAYS) {
    return (
      <span className="tag tag-warn">
        {ageDays} days ago · Backup recommended
      </span>
    );
  }
  if (ageDays > 7) {
    return <span className="tag">{ageDays} days ago</span>;
  }
  return (
    <span className="tag tag-ok">
      {ageDays === 0
        ? "Backed up today"
        : `Fresh · ${ageDays === 1 ? "1 day" : `${ageDays} days`} ago`}
    </span>
  );
}

function BackupFreshnessGauge({ saved }: { saved: BackupRun | null }) {
  const ageDays = saved ? backupAgeDays(saved.completed_at) : null;
  // Intuitive protection meter: 100% full green when backed up today, draining
  // toward 0% amber/danger as the 14-day backup window elapses.
  const remainingPct =
    ageDays === null
      ? 0
      : Math.max(
          0,
          Math.min(
            100,
            Math.round(
              ((BACKUP_STALE_DAYS - ageDays) / BACKUP_STALE_DAYS) * 100,
            ),
          ),
        );
  const tone =
    ageDays === null || ageDays > BACKUP_STALE_DAYS
      ? "is-warn"
      : ageDays > 7
        ? "is-mid"
        : "is-fresh";
  const summary =
    ageDays === null
      ? "0% protected · No verified backup on record yet"
      : ageDays === 0
        ? "100% protected · Backed up today"
        : ageDays > BACKUP_STALE_DAYS
          ? `0% remaining · ${ageDays} days since last verified backup`
          : `${remainingPct}% remaining · ${ageDays} of ${BACKUP_STALE_DAYS} days elapsed`;
  return (
    <div className="bk-freshness-gauge" aria-label="Backup protection meter">
      <div className="bk-freshness-head">
        <strong>Workspace protection</strong>
        <span className="fine-print">{summary}</span>
      </div>
      <div className="bk-freshness-track" aria-hidden="true">
        <span
          className={`bk-freshness-fill ${tone}`}
          style={{
            width: `${Math.max(remainingPct, ageDays === null ? 0 : 4)}%`,
          }}
        />
        <span className="bk-freshness-mid-tick" style={{ left: "50%" }} />
      </div>
      <div className="bk-freshness-ticks" aria-hidden="true">
        <span>{BACKUP_STALE_DAYS}d overdue (0%)</span>
        <span>7d · ideal</span>
        <span>Backed up today (100%)</span>
      </div>
    </div>
  );
}

function History({ run, saved }: { run: BackupRun; saved: BackupRun | null }) {
  return (
    <>
      {run.destination_path && (
        <div className="cluster bk-history-bar">
          <CopyPath path={run.destination_path} />
        </div>
      )}
      <dl className="facts">
        <dt>Result</dt>
        <dd>
          <span
            className={`tag ${run.status === "success" ? "tag-ok" : "tag-danger"}`}
          >
            {run.status === "success" ? "Saved" : "Failed"}
          </span>
        </dd>
        <dt>Completed</dt>
        <dd className="display">{formatLocalTimestamp(run.completed_at)}</dd>
        {run.status !== "success" && (
          <>
            <dt>Last saved</dt>
            <dd className="display">
              {saved ? formatLocalTimestamp(saved.completed_at) : "Never"}
            </dd>
          </>
        )}
        <dt>File</dt>
        <dd className="literal">{run.destination_path}</dd>
        {run.file_size_bytes !== null && (
          <>
            <dt>Size</dt>
            <dd className="display">{formatFileSize(run.file_size_bytes)}</dd>
          </>
        )}
      </dl>
      {run.error_message && (
        <p className="notice notice-error">
          {/* Stored as "error_code: message"; only the message is for people. */}
          {run.error_message.replace(/^[a-z_]+: /, "")}
        </p>
      )}
    </>
  );
}
export function Backup({
  preservationFilename,
  startup,
}: {
  preservationFilename?: string;
  startup?: StartupReport;
}) {
  const createBackup = preservationFilename
    ? savePreservationBackup
    : createManualBackup;
  const history = useAsyncQuery("backup", async () => {
    const result = await getBackupScreen();
    return {
      screen: readCommandResult(result),
      warnings: result.status === "success" ? (result.warnings ?? []) : [],
    };
  });
  const { loading, reload } = history;
  // A backup still running from an earlier visit reports to a screen that is
  // gone, so its outcome shows here. The history leaves out a backup that
  // stopped before it began writing, so a problem also gets its own notice.
  const [earlierProblem, setEarlierProblem] = useState("");
  useEffect(() => {
    const opened = performance.now();
    return onAppEvent("operation", ({ command, started, status, message }) => {
      if (command !== "create_manual_backup" || started >= opened) return;
      if (status === "requires_overwrite")
        setEarlierProblem(
          "The backup you started earlier stopped because the file you chose already exists. No file was written. Start the backup again to replace the file or choose another name.",
        );
      else if (status !== "success" && message)
        setEarlierProblem(`The backup you started earlier failed. ${message}`);
      reload();
    });
  }, [reload]);
  const screen = history.data?.screen;
  const save = useFileSave<BackupFile>("Backup");
  const {
    busy,
    notice,
    failure,
    file,
    confirmation,
    warnings: operationWarnings,
  } = save;
  // A history read and a save can both report unavailable backup metadata.
  const warnings = [
    ...(history.data?.warnings ?? []).filter(
      (warning) =>
        !operationWarnings.some((item) => item.code === warning.code),
    ),
    ...operationWarnings,
  ];
  // Busy starts while the native file dialog has focus, so only the outcome
  // is read aloud.
  useAnnouncement(file ? "Backup saved and verified." : "", "polite", file);
  useAnnouncement(notice);
  useAnnouncement(loading ? "Loading backup details…" : null);
  useAnnouncement(failure?.message, "assertive", failure);
  useAnnouncement(earlierProblem, "assertive");
  useAnnouncement(warnings.map((warning) => warning.message).join(" "));
  const waiting = busy || (!preservationFilename && loading) || !!confirmation;
  async function start() {
    if (!preservationFilename && !screen) return;
    setEarlierProblem("");
    const status = confirmation
      ? await save.confirm()
      : await save.start(async () => {
          if (preservationFilename)
            return chooseBackupDestination(preservationFilename);
          // The suggested name holds the time, and this page may have been
          // open for hours.
          const { default_filename } = await getBackupScreen()
            .then(readCommandResult)
            .catch(() => screen!);
          return chooseBackupDestination(default_filename);
        }, createBackup);
    if (status && status !== "requires_overwrite" && status !== "canceled")
      reload();
  }
  return (
    <section
      className={preservationFilename ? "startup-card" : "page page-narrow"}
      aria-labelledby={
        preservationFilename ? "preservation-title" : "page-title"
      }
    >
      {preservationFilename ? (
        <div className="bk-intro">
          <h2 id="preservation-title">Save a safety copy</h2>
          <p className="muted">
            Save a full copy of your database file before trying anything else.
            Shift Happens will stay paused afterward and won&rsquo;t modify or
            repair your data.
          </p>
        </div>
      ) : (
        <header className="view-head">
          <div>
            <h1 id="page-title">Backup</h1>
            <p>
              Save a verified copy of your workspace or inspect and restore a
              saved file.
            </p>
          </div>
        </header>
      )}
      {!preservationFilename && startup?.restore && (
        <RestoreOutcomeNotice outcome={startup.restore} />
      )}
      <section className="fluent-card bk-card">
        {!preservationFilename && (
          <div className="fluent-card-head">
            <h2>Workspace backup</h2>
            {file ? (
              <span className="tag tag-ok">Backed up just now</span>
            ) : (
              screen?.last_manual_backup && (
                <BackupFreshnessTag run={screen.last_manual_backup} />
              )
            )}
          </div>
        )}
        <div className="fluent-card-body bk-action">
          {file && <FileResult file={file} />}
          {!preservationFilename && screen && (
            <BackupFreshnessGauge saved={screen.last_successful_backup} />
          )}
          {screen &&
            !(
              file &&
              screen.last_manual_backup?.destination_path ===
                file.destination_path
            ) && (
              <div className="bk-last-run">
                {screen.last_manual_backup ? (
                  <History
                    run={screen.last_manual_backup}
                    saved={screen.last_successful_backup}
                  />
                ) : (
                  <p className="muted">
                    {screen.history_available
                      ? "No backup has been saved yet."
                      : "Backup history isn't available right now, but you can still save a safety copy."}
                  </p>
                )}
              </div>
            )}
          <div className={`bk-action-row${screen ? " rule-top" : ""}`}>
            <p className="muted">
              Writes all staff, rules, and schedules to one verified file on
              this computer or network drive.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!preservationFilename && !screen}
              // Stays focusable while it works, so focus is not lost.
              aria-disabled={waiting}
              onClick={() => {
                // While a confirmation is open, start() would replace the file.
                if (!waiting) void start();
              }}
            >
              {busy
                ? "Backing up…"
                : preservationFilename
                  ? "Save a safety copy…"
                  : "Back up now…"}
            </button>
          </div>
          {loading && <p className="status-line">Loading backup details…</p>}
          {busy && (
            <p className="status-line">
              Backing up and checking the copy… Keep Shift Happens open.
            </p>
          )}
          <p className="fine-print">
            Backup files are not encrypted—store them in a hospital-approved
            location such as an access-controlled department drive or encrypted
            storage.
          </p>
          {history.error && (
            <LoadError
              message={
                screen
                  ? "Couldn’t refresh backup history. The backup result is unchanged."
                  : history.error
              }
              onRetry={history.reload}
            />
          )}
        </div>
      </section>
      {confirmation && (
        <Confirmation
          title="Replace this existing backup file?"
          confirmLabel="Replace backup file"
          danger
          busy={busy}
          onConfirm={() => void start()}
          onCancel={save.cancel}
        >
          <p>
            This replaces the selected file once the new backup is verified.
          </p>
          <p className="literal">{confirmation.destination_path}</p>
        </Confirmation>
      )}
      {notice && <p className="notice notice-info">{notice}</p>}
      {failure && <BackupFailure failure={failure} />}
      {earlierProblem && (
        <p className="notice notice-error">{earlierProblem}</p>
      )}
      {warnings.length > 0 && (
        <div className="notice notice-warn">
          <BackupWarnings warnings={warnings} />
        </div>
      )}
      {!preservationFilename && <RestoreSection />}
    </section>
  );
}

function counted(count: number, noun: string) {
  return `${count.toLocaleString()} ${noun}${count === 1 ? "" : "s"}`;
}
function contents(preview: RestorePreview) {
  const counts = [
    preview.employee_count === null
      ? null
      : counted(preview.employee_count, "employee"),
    preview.schedule_count === null
      ? null
      : counted(preview.schedule_count, "schedule"),
  ]
    .filter(Boolean)
    .join(", ");
  const latest = preview.latest_schedule_end_date
    ? `latest schedule ends ${displayLocalDate(preview.latest_schedule_end_date)}`
    : null;
  return [counts, latest].filter(Boolean).join("; ");
}

/** Shown after a confirmed restore until the window closes for the restart. A
 * failure after the data was closed also ends in a restart. */
function RestoringDialog({ failure }: { failure: AppError | null }) {
  const dialog = useModalDialog();
  return (
    <dialog
      closedby="none"
      ref={dialog}
      tabIndex={-1}
      className="dialog"
      aria-labelledby="restoring-title"
      aria-describedby="restoring-detail"
      onCancel={(event) => event.preventDefault()}
      onClose={(event) => {
        // A repeated Escape can close it even though cancel was prevented.
        const modal = event.currentTarget;
        if (!modal.open) openModal(modal);
      }}
    >
      <h2 id="restoring-title">{failure ? "Restore failed" : "Restoring…"}</h2>
      <p id="restoring-detail">
        {failure?.message ?? "Shift Happens will restart."}
      </p>
    </dialog>
  );
}

export function RestoreOutcomeNotice({ outcome }: { outcome: RestoreOutcome }) {
  const file = outcome.source_name ?? "a backup";
  const abandoned = outcome.status === "abandoned";
  const restored = `Restored from ${file}${
    outcome.completed_at
      ? ` on ${formatLocalTimestamp(outcome.completed_at)}`
      : ""
  }.${outcome.migrated ? " It was upgraded for this version." : ""}`;
  useAnnouncement(
    abandoned
      ? `The restore from ${file} could not be applied. Your data was not changed.`
      : restored,
    "polite",
    outcome,
  );
  if (abandoned)
    return (
      <p className="notice notice-warn">
        The restore from {file} could not be applied. Your data was not changed.
      </p>
    );
  const saved = outcome.safety_backup ?? outcome.replaced_dir;
  return (
    <div className="notice notice-success">
      <p>{restored}</p>
      {saved && (
        <p>
          Your previous data was saved to{" "}
          <span className="literal">{saved}</span>.
        </p>
      )}
    </div>
  );
}

function RestoreConfirmation({
  preview,
  firstLaunch,
  blocked = false,
  onConfirm,
  onCancel,
}: {
  preview: RestorePreview;
  firstLaunch: boolean;
  blocked?: boolean | undefined;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [restoreAck, setRestoreAck] = useState(false);
  const liveSnapshot = useAsyncQuery(
    firstLaunch || blocked ? null : `live-compare:${preview.staged_id}`,
    async () => {
      const [schedules, employees] = await Promise.all([
        listSchedules("non_archived")
          .then(readCommandResult)
          .catch(() => null),
        listEmployees("active", null, "", { omit_notes: true })
          .then(readCommandResult)
          .catch(() => null),
      ]);
      return {
        scheduleCount: schedules?.length ?? null,
        employeeCount: employees?.length ?? null,
        latestEnd: schedules?.length
          ? schedules.reduce(
              (latest, s) => (s.end_date > latest ? s.end_date : latest),
              schedules[0]!.end_date,
            )
          : null,
      };
    },
  );
  const summary = contents(preview);
  const live = liveSnapshot.data;
  return (
    <Confirmation
      title={
        firstLaunch ? "Restore this backup?" : "Inspect backup before restoring"
      }
      confirmLabel="Restore and restart"
      danger={!firstLaunch}
      busy={false}
      confirmDisabled={!firstLaunch && !restoreAck}
      onConfirm={onConfirm}
      onCancel={onCancel}
    >
      <dl className="facts bk-restore-facts">
        <dt>File</dt>
        <dd className="literal">{preview.file_name}</dd>
        <dt>Size</dt>
        <dd className="display">{formatFileSize(preview.file_size_bytes)}</dd>
        {summary && (
          <>
            <dt>Contains</dt>
            <dd>{summary}</dd>
          </>
        )}
        {preview.will_migrate && (
          <>
            <dt>Version</dt>
            <dd>
              Made with an earlier version. It will be upgraded when Shift
              Happens restarts.
            </dd>
          </>
        )}
      </dl>
      {!firstLaunch && (
        <div className="bk-tm-compare" aria-label="Backup comparison">
          <div className="bk-tm-col">
            <span className="bk-tm-head">This backup</span>
            <strong>
              {preview.schedule_count ?? "—"} schedules ·{" "}
              {preview.employee_count ?? "—"} staff
            </strong>
            <span className="fine-print">
              {preview.latest_schedule_end_date
                ? `Latest ends ${displayLocalDate(preview.latest_schedule_end_date)}`
                : "No schedules inside"}
            </span>
          </div>
          <div className="bk-tm-col">
            <span className="bk-tm-head">Current workspace</span>
            {blocked ? (
              <>
                <strong>Unreadable (startup paused)</strong>
                <span className="fine-print">
                  Existing files will be moved aside safely before restoring.
                </span>
              </>
            ) : (
              <>
                <strong>
                  {live
                    ? `${live.scheduleCount ?? "—"} schedules · ${live.employeeCount ?? "—"} active staff`
                    : "Comparing current workspace…"}
                </strong>
                <span className="fine-print">
                  {live
                    ? live.latestEnd
                      ? `Latest ends ${displayLocalDate(live.latestEnd)}`
                      : "No schedules currently"
                    : "\u00a0"}
                </span>
              </>
            )}
          </div>
        </div>
      )}
      {preview.schedules.length > 0 && (
        <div className="bk-tm-box">
          <p className="bk-tm-title">
            Schedules inside this backup ({preview.schedules.length} shown)
          </p>
          <ul className="bk-tm-list">
            {preview.schedules.map((sched, idx) => (
              <li key={`${sched.name}-${sched.start_date}-${idx}`}>
                <span className="bk-tm-sched-name">
                  <strong>{sched.name}</strong>
                  <span
                    className={`tag ${sched.status === "final" ? "tag-ok" : "tag-warn"}`}
                  >
                    {sched.status === "final" ? "Final" : "Draft"}
                  </span>
                </span>
                <span className="bk-tm-sched-meta">
                  {displayLocalDate(sched.start_date)} to{" "}
                  {displayLocalDate(sched.end_date)} ·{" "}
                  {sched.total_shifts - sched.open_shifts}/{sched.total_shifts}{" "}
                  filled
                  {sched.open_shifts > 0 ? ` (${sched.open_shifts} open)` : ""}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {preview.employee_names.length > 0 && (
        <details className="bk-tm-staff">
          <summary>
            Active staff in backup ({preview.employee_names.length} shown)
          </summary>
          <div className="bk-tm-chips">
            {preview.employee_names.map((name) => (
              <span key={name} className="tag">
                {name}
              </span>
            ))}
          </div>
        </details>
      )}
      {firstLaunch ? (
        <p>Shift Happens will restart and open with this data.</p>
      ) : (
        <>
          <div className="bk-safety-path-row">
            <p style={{ margin: 0 }}>
              {preview.safety_backup
                ? "Your current data will be saved to "
                : "Your current database files will be moved to "}
              <span className="literal">{preview.restore_backups_path}</span>{" "}
              before restoring.
            </p>
            <CopyPath
              path={preview.restore_backups_path}
              label="Copy folder path"
            />
          </div>
          <label className="choice-line bk-restore-ack">
            <input
              type="checkbox"
              checked={restoreAck}
              onChange={(e) => setRestoreAck(e.target.checked)}
            />
            <span>
              I understand this will replace my current workspace with{" "}
              <strong>{preview.file_name}</strong> and restart Shift Happens.
            </span>
          </label>
        </>
      )}
    </Confirmation>
  );
}

/** What a restore shows after its button: a problem, the confirmation, then
 * the restart. */
export function RestoreSteps({
  restore,
  firstLaunch = false,
  blocked = false,
}: {
  restore: ReturnType<typeof useRestore>;
  /** No data exists yet, so nothing is replaced or saved first. */
  firstLaunch?: boolean;
  blocked?: boolean;
}) {
  const { phase, preview, failure, notice } = restore;
  return (
    <>
      {failure && phase !== "restarting" && (
        <div className="notice notice-error">
          <p>{failure.message}</p>
          {failure.context.recovery_path && (
            <p className="literal">{failure.context.recovery_path}</p>
          )}
        </div>
      )}
      {notice && <p className="notice notice-info">{notice}</p>}
      {phase === "confirm" && preview && (
        <RestoreConfirmation
          preview={preview}
          firstLaunch={firstLaunch}
          blocked={blocked}
          onConfirm={() => void restore.confirm()}
          onCancel={restore.cancel}
        />
      )}
      {(phase === "restoring" || phase === "restarting") && (
        <RestoringDialog failure={failure} />
      )}
    </>
  );
}

/** Replace all data with a backup file. The backend checks a copy first, saves
 * the current data on confirmation, and the next startup installs the copy. */
export function RestoreSection({
  blocked = false,
  preservationFirst = false,
  outcome,
}: {
  /** Startup is blocked: the current files are moved aside, not copied. */
  blocked?: boolean;
  /** Suggest saving a preservation backup before restoring. */
  preservationFirst?: boolean;
  /** On blocked startup the restore notice belongs beside the recovery actions. */
  outcome?: RestoreOutcome | null;
}) {
  const restore = useRestore();
  const body = (
    <>
      {outcome && <RestoreOutcomeNotice outcome={outcome} />}
      <button
        type="button"
        className="btn"
        // Stays focusable while it works, so focus returns here afterward.
        aria-disabled={restore.phase !== "idle"}
        onClick={() => {
          if (restore.phase === "idle") void restore.choose();
        }}
      >
        {restore.phase === "checking"
          ? "Checking the backup…"
          : "Restore from backup…"}
      </button>
      <RestoreSteps restore={restore} blocked={blocked} />
    </>
  );
  return blocked ? (
    <section className="startup-card" aria-labelledby="restore-title">
      <div className="bk-intro">
        <h2 id="restore-title">Restore from a backup</h2>
        <p className="muted">
          Replaces the current database with a backup file. Your existing files
          are kept in a separate folder, and Shift Happens restarts.
          {preservationFirst
            ? " Save a safety copy first if you may need them."
            : ""}
        </p>
      </div>
      <div className="bk-block bk-action">{body}</div>
    </section>
  ) : (
    <section className="fluent-card bk-card bk-restore">
      <div className="fluent-card-head">
        <h2>Restore from a backup</h2>
        <span className="tag tag-warn">Restarts app</span>
      </div>
      <div className="fluent-card-body bk-action">
        <div className="bk-restore-card">
          <div>
            <strong>Inspect a saved backup file before restoring</strong>
            <p className="muted">
              Read-only preview first: compare schedules and staff inside before
              making any change. Shift Happens saves an automatic safety copy of
              your current workspace before restarting.
            </p>
          </div>
          <button
            type="button"
            className="btn"
            aria-disabled={restore.phase !== "idle"}
            onClick={() => {
              if (restore.phase === "idle") void restore.choose();
            }}
          >
            {restore.phase === "checking"
              ? "Inspecting backup…"
              : "Choose .sqlite file…"}
          </button>
        </div>
        <RestoreSteps restore={restore} />
      </div>
    </section>
  );
}
