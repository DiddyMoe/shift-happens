import { CopyButton, CopyPath } from "./components/CopyPath";
import { useState } from "react";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { getDatabaseHealth, type DatabaseHealth } from "./lib/ipc";
import { limitations } from "./lib/appManifest";
import { classificationLabels, type StartupReport } from "./lib/startup";
import { LoadError } from "./RecordControls";

function HealthPanel({
  health,
  error,
  startup,
  onRetry,
}: {
  health: DatabaseHealth | null;
  error: string;
  startup: StartupReport;
  onRetry: () => void;
}) {
  const summary = health
    ? [
        `Shift Happens v${__APP_VERSION__}`,
        `Health: ${health.health}`,
        `Schema current: ${health.migrations.current ? "yes" : "no"}`,
        `Database path: ${health.path}`,
        `SQLite: ${health.engine.version} (${health.journal_mode}, ${health.synchronous})`,
      ].join("\n")
    : [
        `Shift Happens v${__APP_VERSION__}`,
        `Startup classification: ${startup.classification}`,
        `Database path: ${startup.database_path ?? "unavailable"}`,
        `Health check error: ${error || "not loaded"}`,
      ].join("\n");
  const diagnostics = (
    <CopyButton
      key={summary}
      text={summary}
      label="Copy support info"
      copied="Support info copied"
    />
  );

  if (error) {
    return (
      <>
        <LoadError message={error} onRetry={onRetry} />
        <div className="cluster set-note">{diagnostics}</div>
      </>
    );
  }
  if (health === null)
    return (
      <p className="status-line" role="status">
        Checking workspace health…
      </p>
    );

  return (
    <>
      <dl className="facts">
        <dt>Health</dt>
        <dd>
          <span
            className={`tag ${health.health === "ok" ? "tag-ok" : "tag-danger"}`}
          >
            {health.health === "ok" ? "Healthy" : "Needs attention"}
          </span>
        </dd>
        <dt>Schema</dt>
        <dd>
          <span
            className={`tag ${health.migrations.current ? "tag-ok" : "tag-warn"}`}
          >
            {health.migrations.current ? "Up to date" : "Needs attention"}
          </span>
        </dd>
        <dt>Workspace file</dt>
        <dd className="literal">{health.path}</dd>
      </dl>
      <div className="cluster set-note">
        <CopyPath path={health.path} label="Copy file path" />
        {diagnostics}
      </div>
      <details className="set-technical">
        <summary>Technical details</summary>
        <dl className="facts">
          <dt>File exists</dt>
          <dd>{health.exists ? "Yes" : "No"}</dd>
          <dt>Foreign keys</dt>
          <dd>{health.foreign_keys ? "Enabled" : "Disabled"}</dd>
          <dt>Journal mode</dt>
          <dd>{health.journal_mode}</dd>
          <dt>Synchronous mode</dt>
          <dd>{health.synchronous}</dd>
          <dt>Busy timeout / pool limit</dt>
          <dd>
            <span className="display">{health.busy_timeout_ms}</span> ms /{" "}
            <span className="display">{health.max_pool_connections}</span>{" "}
            connections
          </dd>
          <dt>SQLite engine</dt>
          <dd className="display">{health.engine.version}</dd>
          <dt>SQLite source ID</dt>
          <dd className="literal">{health.engine.source_id}</dd>
        </dl>
        <p className="fine-print set-note">
          Read-only health check of the active local SQLite workspace.
        </p>
      </details>
    </>
  );
}

export function About({ startup }: { startup: StartupReport }) {
  const health = useCommandQuery("database-health", getDatabaseHealth);
  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">About</h1>
          <p className="page-lede">
            App version, local workspace health, intended use, and open-source
            licenses.
          </p>
        </div>
      </header>
      {startup.warnings.map((warning, index) => (
        <p className="notice notice-warn" key={index}>
          {warning.message}
        </p>
      ))}
      <section className="set-group">
        <h2>Shift Happens</h2>
        <dl className="facts">
          <dt>Version</dt>
          <dd className="display">{__APP_VERSION__}</dd>
          {startup.version !== __APP_VERSION__ && (
            <>
              <dt>Installed version</dt>
              <dd className="display">{startup.version}</dd>
            </>
          )}
          <dt>Startup status</dt>
          <dd>
            {startup.classification === "pending"
              ? "Upgraded to this version"
              : classificationLabels[startup.classification]}
          </dd>
          {startup.pre_migration_backup.status === "success" && (
            <>
              <dt>Pre-upgrade backup</dt>
              <dd className="literal">{startup.pre_migration_backup.path}</dd>
            </>
          )}
        </dl>
      </section>
      <section className="set-group">
        <h2>Intended use</h2>
        <p className="set-intended-use">
          Shift Happens is an administrative staff-scheduling tool for one
          department manager. It holds no patient data, offers no clinical
          advice, and is not a medical device. Your hospital&rsquo;s official
          scheduling, timekeeping, and payroll systems remain the system of
          record.
        </p>
      </section>
      <section className="set-group">
        <h2>Workspace health</h2>
        <HealthPanel
          health={health.data}
          error={health.error}
          startup={startup}
          onRetry={health.reload}
        />
      </section>
      <section className="set-group">
        <h2>Limitations</h2>
        <ul className="bullets set-limitations">
          {limitations.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
      </section>
      <section className="set-group">
        <h2>Open-source software</h2>
        <p className="set-intended-use">
          Shift Happens is built with open-source packages, each licensed under
          its own terms.
        </p>
        <ThirdPartyNotices />
      </section>
    </section>
  );
}

// The generator lists packages sharing a license between two 78-character
// rules. Keep the original document available even if its layout changes.
async function loadNotices() {
  const { default: text } =
    await import("./generated/third-party-notices.txt?raw");
  const parts = text.split(/^={78}\r?\n/m);
  const entries: { label: string; license: string }[] = [];
  if (parts.length % 2 === 1) {
    for (let i = 1; i < parts.length; i += 2) {
      const license = parts[i + 1]?.trim();
      const members = parts[i]?.trim();
      if (!license || !members) continue;
      for (const label of members.split(/\r?\n/)) {
        entries.push({ label, license });
      }
    }
  }
  return {
    text,
    entries: entries.sort((a, b) => a.label.localeCompare(b.label)),
  };
}

function ThirdPartyNotices() {
  const [requested, setRequested] = useState(false);
  const [selection, setSelection] = useState(0);
  const { currentData, error, reload } = useAsyncQuery(
    requested ? "notices" : null,
    loadNotices,
  );
  const selected = currentData?.entries[selection];
  return (
    <details
      className="about-notices"
      onToggle={(event) => {
        if (event.currentTarget.open) setRequested(true);
      }}
    >
      <summary>Third-party notices</summary>
      {error ? (
        <LoadError
          message="The notices could not be loaded. Try again."
          onRetry={reload}
        />
      ) : !currentData ? (
        <p className="status-line" role="status">
          Loading notices…
        </p>
      ) : (
        <>
          {currentData.entries.length > 0 && (
            <label>
              Package ({currentData.entries.length})
              <select
                value={selection}
                onChange={(event) => setSelection(Number(event.target.value))}
              >
                {currentData.entries.map(({ label }, i) => (
                  <option key={i} value={i}>
                    {label}
                  </option>
                ))}
                <option value={-1}>All packages (full text)</option>
              </select>
            </label>
          )}
          <pre
            key={selection}
            className="about-notices-text"
            tabIndex={0}
            role="region"
            aria-label={selected?.label ?? "Third-party notices"}
          >
            {selected
              ? selected.label + "\n\n" + selected.license
              : currentData.text}
          </pre>
        </>
      )}
    </details>
  );
}
