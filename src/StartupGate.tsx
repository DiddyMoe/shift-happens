import { useCommandQuery } from "./hooks/useCommandQuery";
import { useEffect, useRef, useState } from "react";
import { App } from "./App";
import { Backup, RestoreSection } from "./Backup";
import { CopyButton } from "./components/CopyPath";
import { FirstLaunch } from "./FirstLaunch";
import { useNavigate } from "react-router";
import { useAnnouncement } from "./lib/announce";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { forgetLostChanges } from "./lib/recentChanges";
import {
  classificationLabels,
  getStartupStatus,
  type StartupReport,
} from "./lib/startup";

/** The last edits are kept outside the database, so a restore leaves them. Any
 * it took away are forgotten before a screen can show them. */
async function openWorkspace() {
  const result = await getStartupStatus();
  if (
    result.status === "success" &&
    result.data.ready &&
    result.data.restore?.status === "applied"
  )
    // The list only helps to carry on, so a failure must not stop the app.
    await forgetLostChanges().catch(() => undefined);
  return result;
}

export function StartupGate() {
  const navigate = useNavigate();
  const [created, setCreated] = useState<StartupReport | null>(null);
  const { currentData, error, reload } = useCommandQuery(
    created ? null : "startup",
    openWorkspace,
  );
  const report = created ?? currentData;
  const [showLoading, setShowLoading] = useState(false);
  const titleRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (report || error) return;
    const timer = window.setTimeout(() => setShowLoading(true), 120);
    return () => window.clearTimeout(timer);
  }, [report, error]);

  useEffect(() => {
    if ((report && !report.ready && !report.needs_creation) || error) {
      titleRef.current?.focus();
    }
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
  useAnnouncement(
    !report && !error && showLoading
      ? "Checking your local workspace before opening."
      : null,
  );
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
    return (
      <FirstLaunch
        report={report}
        onCreated={(next) => {
          // Open on Inbox so SetupCard and the guided checklist lead next steps cleanly.
          if (next.ready) void navigate("/inbox", { replace: true });
          setCreated(next);
        }}
      />
    );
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
            {report && <span className="tag tag-danger">Paused</span>}
            {!report && error && <span className="tag tag-danger">Error</span>}
          </div>
          <h1 id="startup-title" ref={titleRef} tabIndex={-1}>
            {report || error
              ? "Shift Happens couldn't open your workspace"
              : "Opening Shift Happens…"}
          </h1>
          {!report && !error && (
            <p className="status-line">
              Checking your local workspace before opening.
            </p>
          )}
          {error && (
            <div className="notice notice-error">
              <p>{error}</p>
              <button
                type="button"
                className="btn btn-sm"
                onClick={(event) => {
                  focusNearestHeading(event);
                  // Keeps this page and its focus while the check runs again.
                  setShowLoading(true);
                  reload();
                }}
              >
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
                modified. Follow the recovery steps below: save a safety copy
                first, restore from a verified backup, or copy support details
                for IT.
              </p>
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
              <div className="startup-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={(event) => {
                    focusNearestHeading(event);
                    setShowLoading(true);
                    reload();
                  }}
                >
                  Retry opening workspace
                </button>
                <CopyButton
                  label="Step 3 · Copy IT support bundle"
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
            </>
          )}
        </section>
        {report?.preservation_available && (
          <div className="startup-step-wrap">
            <span className="startup-step-badge">
              Step 1 · Save a safety copy
            </span>
            <Backup
              preservationFilename={
                report.preservation_filename ??
                "shift-happens-preservation.sqlite"
              }
            />
          </div>
        )}
        {report && report.database_path !== null && (
          <div className="startup-step-wrap">
            <span className="startup-step-badge">
              {report.preservation_available
                ? "Step 2 · Restore a verified backup"
                : "Step 1 · Restore a verified backup"}
            </span>
            <RestoreSection
              blocked
              outcome={report.restore}
              preservationFirst={report.preservation_available}
            />
          </div>
        )}
      </div>
    </main>
  );
}
