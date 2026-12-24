import { useFileSave } from "./hooks/useFileSave";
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
import { readCommandResult, type AppError } from "./lib/ipc";
import { displayLocalDate } from "./lib/localDate";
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
  const waiting = busy || loading || !!confirmation;
  async function start() {
    if (!screen) return;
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
            .catch(() => screen);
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
        <header className="page-header">
          <div className="page-heading">
            <h1 id="page-title">Backup</h1>
            <p className="page-lede">
              Save a verified backup copy of your workspace or restore from a
              saved file.
            </p>
          </div>
        </header>
      )}
      {!preservationFilename && startup?.restore && (
        <RestoreOutcomeNotice outcome={startup.restore} />
      )}
      {file && <FileResult file={file} />}
      <section className="fluent-card bk-card">
        {!preservationFilename && (
          <div className="fluent-card-head">
            <h2>Workspace backup</h2>
            {screen && !file && screen.last_manual_backup && (
              <BackupFreshnessTag run={screen.last_manual_backup} />
            )}
          </div>
        )}
        <div className="fluent-card-body bk-action">
          {screen && !file && (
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
          <div className={`bk-action-row${screen && !file ? " rule-top" : ""}`}>
            <p className="muted">
              Writes all staff, rules, and schedules to one verified file on
              this computer or network drive.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!screen}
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
      {failure && (
        <div className="notice notice-error">
          <p>{failure.message}</p>
          {failure.context.destination_path && (
            <p className="literal">{failure.context.destination_path}</p>
          )}
          {failure.context.recovery_path && (
            <p>
              Previous file saved at:{" "}
              <span className="literal">{failure.context.recovery_path}</span>
            </p>
          )}
          <BackupWarnings warnings={failure.context.cleanup_warnings ?? []} />
        </div>
      )}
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

function BackupWarnings({ warnings }: { warnings: readonly AppError[] }) {
  return warnings.map((warning, index) => (
    <p key={index}>
      {warning.message}{" "}
      <span className="literal">{warning.context.destination_path}</span>
    </p>
  ));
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
  onConfirm,
  onCancel,
}: {
  preview: RestorePreview;
  firstLaunch: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [restoreAck, setRestoreAck] = useState(false);
  const summary = contents(preview);
  return (
    <Confirmation
      title={
        firstLaunch
          ? "Restore this backup?"
          : "Replace all current data with this backup?"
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
      {firstLaunch ? (
        <p>Shift Happens will restart and open with this data.</p>
      ) : (
        <>
          <p>
            {preview.safety_backup
              ? "Your current data will be saved to "
              : "Your current database files will be moved to "}
            <span className="literal">{preview.restore_backups_path}</span>{" "}
            before restoring.
          </p>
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
}: {
  restore: ReturnType<typeof useRestore>;
  /** No data exists yet, so nothing is replaced or saved first. */
  firstLaunch?: boolean;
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
      <RestoreSteps restore={restore} />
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
        <p className="muted">
          Replaces all current data with a saved backup file. Shift Happens
          saves a safety copy of your current data first, then restarts.
        </p>
        {body}
      </div>
    </section>
  );
}
