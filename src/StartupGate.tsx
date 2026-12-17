import { useCommandQuery } from "./hooks/useCommandQuery";
import { useEffect, useState } from "react";
import { App } from "./App";
import { Backup, RestoreSection } from "./Backup";
import { CopyButton } from "./components/CopyPath";
import { readCommandResult } from "./lib/ipc";
import { errorText } from "./lib/recordFeedback";
import { useAnnouncement } from "./lib/announce";
import {
  classificationLabels,
  createDatabase,
  getStartupStatus,
  type StartupReport,
} from "./lib/startup";

/** First launch: nothing is saved until the manager creates their local workspace. */
function CreateDatabase({
  report,
  onCreated,
}: {
  report: StartupReport;
  onCreated: (report: StartupReport) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  useAnnouncement(error, "assertive");
  async function create() {
    setCreating(true);
    setError("");
    try {
      onCreated(readCommandResult(await createDatabase()));
    } catch (error) {
      setError(errorText(error));
      setCreating(false);
    }
  }
  return (
    <main className="startup-screen" tabIndex={-1}>
      <section
        className="startup-card startup-first-launch"
        aria-labelledby="startup-title"
      >
        <div className="startup-brand-row">
          <div className="brand">
            <img src="./icon.svg" alt="" width="34" height="34" />
            <div>
              <p className="brand-name">Shift Happens</p>
              <p className="startup-tagline">
                Private, local-first hospital staff scheduling
              </p>
            </div>
          </div>
          <span className="tag tag-ok">Offline only</span>
        </div>

        <h1 id="startup-title">Set up your scheduling workspace</h1>
        <p className="startup-copy">
          Everything you enter stays safely on this computer—with no cloud
          accounts, no internet connection, and no patient information. Creating
          your workspace sets up local storage with ready-to-use shift
          templates, positions, and holidays, then opens a quick welcome guide.
        </p>

        {error && <p className="notice notice-error">{error}</p>}

        <div className="startup-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={creating}
            onClick={() => void create()}
          >
            {creating ? "Creating your workspace…" : "Create workspace"}
          </button>
        </div>

        <p className="fine-print rule-top">
          <strong>Moving from another computer?</strong> Select{" "}
          <strong>Create workspace</strong> first, then open{" "}
          <strong>Backup</strong> in the sidebar to restore your saved backup
          file.
        </p>

        {report.database_path && (
          <details className="startup-path-details">
            <summary>Storage location details</summary>
            <p className="fine-print">
              Local workspace file:{" "}
              <span className="literal">{report.database_path}</span>
            </p>
          </details>
        )}
      </section>
    </main>
  );
}

export function StartupGate() {
  const [created, setCreated] = useState<StartupReport | null>(null);
  const { currentData, error, reload } = useCommandQuery(
    created ? null : "startup",
    getStartupStatus,
  );
  const report = created ?? currentData;
  const [showLoading, setShowLoading] = useState(false);

  useEffect(() => {
    if (report || error) return;
    const timer = window.setTimeout(() => setShowLoading(true), 120);
    return () => window.clearTimeout(timer);
  }, [report, error]);

  // Deduplicate reasons that repeat the top-level classification label.
  const distinctReasons = report
    ? Array.from(
        new Set(
          report.reasons
            .map((reason) => classificationLabels[reason])
            .filter(
              (label) => label !== classificationLabels[report.classification],
            ),
        ),
      )
    : [];
  const paused = report && !report.ready && !report.needs_creation;
  useAnnouncement(error, "assertive");
  useAnnouncement(
    paused
      ? [
          report.error?.message,
          ...distinctReasons,
          report.pre_migration_backup.error?.message,
        ]
          .filter(Boolean)
          .join(" ")
      : "",
    "assertive",
    report,
  );

  if (report?.ready) return <App startup={report} />;
  if (report?.needs_creation)
    return <CreateDatabase report={report} onCreated={setCreated} />;
  if (!report && !error && !showLoading) return null;

  return (
    <main className="startup-screen" tabIndex={-1}>
      <div className="startup-recovery-stack">
        <section className="startup-card" aria-labelledby="startup-title">
          <div className="startup-brand-row">
            <div className="brand">
              <img src="./icon.svg" alt="" width="30" height="30" />
              <p className="brand-name">Shift Happens</p>
            </div>
            {(report || error) && (
              <span className="tag tag-danger">Paused</span>
            )}
          </div>
          <h1 id="startup-title">
            {report || error
              ? "Shift Happens couldn't open your workspace"
              : "Opening Shift Happens…"}
          </h1>
          {!report && !error && (
            <p className="status-line" role="status">
              Checking your local workspace before opening.
            </p>
          )}
          {error && (
            <div className="notice notice-error">
              <p>{error}</p>
              <button type="button" className="btn btn-sm" onClick={reload}>
                Try again
              </button>
            </div>
          )}
          {report && (
            <>
              {(report.error ||
                distinctReasons.length > 0 ||
                report.pre_migration_backup.error) && (
                <div className="notice notice-error">
                  {report.error && <p>{report.error.message}</p>}
                  {report.error?.context.recovery_path && (
                    <p className="literal">
                      {report.error.context.recovery_path}
                    </p>
                  )}
                  {distinctReasons.map((label) => (
                    <p key={label}>{label}</p>
                  ))}
                  {report.pre_migration_backup.error && (
                    <p>{report.pre_migration_backup.error.message}</p>
                  )}
                </div>
              )}
              <dl className="facts rule-top">
                <dt>Version</dt>
                <dd>{report.version}</dd>
                <dt>Workspace file</dt>
                <dd className="literal">
                  {report.database_path ?? "The data folder couldn't be found."}
                </dd>
                <dt>Status</dt>
                <dd>{classificationLabels[report.classification]}</dd>
                {report.pre_migration_backup.status !== "not_attempted" && (
                  <>
                    <dt>Pre-upgrade backup</dt>
                    <dd>
                      {report.pre_migration_backup.status === "success"
                        ? "Saved and verified"
                        : "Failed — upgrade did not run"}
                    </dd>
                  </>
                )}
                {report.pre_migration_backup.path && (
                  <>
                    <dt>Backup file</dt>
                    <dd className="literal">
                      {report.pre_migration_backup.path}
                    </dd>
                  </>
                )}
              </dl>
              <p className="fine-print rule-top">
                Shift Happens paused so your existing data would not be
                modified. You can save a safety copy or restore from a previous
                backup below, or close the app and share these details with IT
                support.
              </p>
              <div className="startup-actions">
                <CopyButton
                  label="Copy support info"
                  copied="Support info copied"
                  text={[
                    `Shift Happens ${report.version}`,
                    `Status: ${classificationLabels[report.classification]}`,
                    `Workspace file: ${report.database_path ?? "Unknown"}`,
                    report.error ? `Error: ${report.error.message}` : "",
                    report.error?.context.recovery_path
                      ? `Recovery path: ${report.error.context.recovery_path}`
                      : "",
                    report.pre_migration_backup.path
                      ? `Backup file: ${report.pre_migration_backup.path}`
                      : "",
                    ...distinctReasons.map((r) => `Detail: ${r}`),
                  ]
                    .filter(Boolean)
                    .join("\n")}
                />
              </div>
              {report.warnings.map((warning, index) => (
                <p className="notice notice-warn" key={index}>
                  {warning.message}
                </p>
              ))}
              {!report.preservation_available && (
                <p className="fine-print">
                  Safety copy unavailable:{" "}
                  {report.preservation_unavailable_reason}
                </p>
              )}
            </>
          )}
        </section>
        {report?.preservation_available && (
          <Backup
            preservationFilename={
              report.preservation_filename ??
              "shift-happens-preservation.sqlite"
            }
          />
        )}
        {report && report.database_path !== null && (
          <RestoreSection
            blocked
            outcome={report.restore}
            preservationFirst={report.preservation_available}
          />
        )}
      </div>
    </main>
  );
}
