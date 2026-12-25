import { useEffect, useRef } from "react";
import { Link } from "react-router";
import { BackupFailure, BackupWarnings } from "../components/BackupNotices";
import { useFileSave } from "../hooks/useFileSave";
import { useAnnouncement } from "../lib/announce";
import type { AttentionSummary } from "../lib/attentionSignals";
import {
  chooseBackupDestination,
  createManualBackup,
  getBackupScreen,
  type BackupFile,
} from "../lib/backup";
import { readCommandResult } from "../lib/ipc";
import { plural } from "../lib/text";
import { Confirmation } from "../RecordControls";

function reason({
  backupLastFailed,
  backupNeverSaved,
  backupAgeDays: age,
}: AttentionSummary) {
  const saved =
    age === null
      ? null
      : age === 0
        ? "The last good copy is from today."
        : `The last good copy is ${plural(age, "day")} old.`;
  if (backupLastFailed)
    return {
      title: "The last backup failed",
      text: saved ?? "Your schedules exist only on this computer.",
    };
  if (backupNeverSaved || age === null)
    return {
      title: "No backup yet",
      text: "Your schedules exist only on this computer.",
    };
  return {
    title: `Last backup was ${plural(age, "day")} ago`,
    text: "Changes since then exist only on this computer.",
  };
}

/** Stays mounted when nothing is due, so the result of a backup made here
 * is still shown after the summary loads again. */
export function BackupCard({
  summary,
  selectedKey,
}: {
  summary: AttentionSummary;
  selectedKey?: string | null | undefined;
}) {
  const save = useFileSave<BackupFile>("Backup");
  const { busy, file, notice, failure, confirmation, warnings } = save;
  const title = useRef<HTMLHeadingElement>(null);
  // The button goes away once the copy is saved.
  useEffect(() => {
    const active = document.activeElement;
    if (file && (!active || active === document.body)) title.current?.focus();
  }, [file]);
  useAnnouncement(file ? "Backup saved and verified." : null, "polite", file);
  useAnnouncement(notice);
  useAnnouncement(failure?.message, "assertive", failure);
  useAnnouncement(warnings.map((warning) => warning.message).join(" "));
  if (!summary.backupStale && !file && !busy && !notice && !failure)
    return null;

  const start = () =>
    save.start(
      async () =>
        chooseBackupDestination(
          readCommandResult(await getBackupScreen()).default_filename,
        ),
      createManualBackup,
    );

  const { title: heading, text } = file
    ? { title: "Backup saved", text: "Today" }
    : reason(summary);
  const broken = (file?.foreign_keys.violation_count ?? 0) > 0;
  const tierClass = file
    ? "is-tier-ok"
    : summary.backupLastFailed || summary.backupNeverSaved
      ? "is-tier-danger"
      : "is-tier-warn";
  return (
    <section
      className={`inbox-card ${tierClass}`}
      aria-labelledby="inbox-backup"
    >
      <h3 id="inbox-backup" ref={title} tabIndex={-1}>
        Backup
      </h3>
      <div
        className={`inbox-row${file ? " is-decided" : ""}${selectedKey === "backup" ? " is-selected" : ""}`}
        data-inbox-row="backup"
        role="group"
        aria-labelledby="inbox-backup"
        tabIndex={-1}
      >
        <div className="inbox-row-text">
          <div className="inbox-row-titleline">
            <p>
              <b>{heading}</b>
            </p>
            {!file && summary.backupLastFailed && (
              <span className="tag tag-danger">Failed</span>
            )}
          </div>
          <small>
            {busy && !confirmation
              ? "Choose a place for the copy, then keep Shift Happens open until it is saved."
              : (notice ?? text)}
          </small>
        </div>
        <div className="inbox-row-actions">
          {file ? (
            <span className="tag tag-ok">Done</span>
          ) : (
            <button
              type="button"
              className={`btn${summary.backupLastFailed || summary.backupNeverSaved ? " btn-primary" : ""}`}
              // Stays focusable while it works, so focus is not lost.
              aria-disabled={busy || confirmation !== null}
              data-inbox-open
              onClick={() => {
                if (!busy && !confirmation) void start();
              }}
            >
              {busy ? "Backing up…" : "Back up now"}
            </button>
          )}
        </div>
      </div>
      {failure && (
        <BackupFailure failure={failure}>
          <Link to="/backup">Open the Backup page</Link>
        </BackupFailure>
      )}
      {broken && (
        <div className="notice notice-error">
          <p>
            This copy was saved, but the database has broken links between some
            records. Keep this file for recovery.
          </p>
          <Link to="/backup">Open the Backup page</Link>
        </div>
      )}
      {warnings.length > 0 && (
        <div className="notice notice-warn">
          <BackupWarnings warnings={warnings} />
        </div>
      )}
      {confirmation && (
        <Confirmation
          title="Replace this existing backup file?"
          confirmLabel="Replace backup file"
          danger
          busy={busy}
          onConfirm={() => void save.confirm()}
          onCancel={save.cancel}
        >
          <p>
            This replaces the selected file once the new backup is verified.
          </p>
          <p className="literal">{confirmation.destination_path}</p>
        </Confirmation>
      )}
    </section>
  );
}
