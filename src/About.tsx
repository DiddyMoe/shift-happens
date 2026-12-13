import { useEffect, useState } from "react";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { getDatabaseHealth, type DatabaseHealth } from "./lib/ipc";
import { limitations } from "./lib/help";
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
  const [copiedPath, setCopiedPath] = useState(false);
  const [copiedInfo, setCopiedInfo] = useState(false);

  useEffect(() => {
    if (!copiedPath) return;
    const timer = window.setTimeout(() => setCopiedPath(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedPath]);

  useEffect(() => {
    if (!copiedInfo) return;
    const timer = window.setTimeout(() => setCopiedInfo(false), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedInfo]);

  function copyPath() {
    if (!health) return;
    void navigator.clipboard
      ?.writeText(health.path)
      .then(() => setCopiedPath(true))
      .catch(() => setCopiedPath(false));
  }

  function copyDiagnostics() {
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
    void navigator.clipboard
      ?.writeText(summary)
      .then(() => setCopiedInfo(true))
      .catch(() => setCopiedInfo(false));
  }

  if (error) {
    return (
      <>
        <LoadError message={error} onRetry={onRetry} />
        <div className="cluster set-note">
          <button
            type="button"
            className="btn btn-sm"
            onClick={copyDiagnostics}
          >
            {copiedInfo ? "Support info copied" : "Copy support info"}
          </button>
        </div>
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
        <button type="button" className="btn btn-sm" onClick={copyPath}>
          {copiedPath ? "Path copied" : "Copy file path"}
        </button>
        <button type="button" className="btn btn-sm" onClick={copyDiagnostics}>
          {copiedInfo ? "Support info copied" : "Copy support info"}
        </button>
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

/** The bundled license notices, loaded only when someone opens them. */
function ThirdPartyNotices() {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");
  function load() {
    if (text !== null) return;
    setError("");
    import("./generated/third-party-notices.txt?raw").then(
      (notices: { default: string }) => setText(notices.default),
      () => setError("The notices could not be loaded. Try again."),
    );
  }
  return (
    <details
      className="about-notices"
      onToggle={(event) => {
        if (event.currentTarget.open) load();
      }}
    >
      <summary>Third-party notices</summary>
      {error ? (
        <div className="notice notice-error" role="alert">
          <p>{error}</p>
          <button type="button" className="btn btn-sm" onClick={load}>
            Try again
          </button>
        </div>
      ) : text === null ? (
        <p className="status-line" role="status">
          Loading notices…
        </p>
      ) : (
        <pre
          className="about-notices-text"
          tabIndex={0}
          role="region"
          aria-label="Third-party notices"
        >
          {text}
        </pre>
      )}
    </details>
  );
}
