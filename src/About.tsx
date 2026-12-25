import { CopyButton, CopyPath } from "./components/CopyPath";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { useAsyncQuery, useCommandQuery } from "./hooks/useCommandQuery";
import { useAnnouncement } from "./lib/announce";
import { getDatabaseHealth, type DatabaseHealth } from "./lib/ipc";
import { limitations } from "./lib/appManifest";
import { classificationLabels, type StartupReport } from "./lib/startup";
import { textSearchKey } from "./lib/text";
import { LoadError } from "./RecordControls";
import noticesUrl from "./generated/third-party-notices.txt?url";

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
  const checking = !error && health === null;
  useAnnouncement(checking ? "Checking workspace health…" : null);

  if (error) {
    return (
      <>
        <LoadError message={error} onRetry={onRetry} />
        <div className="cluster set-note">{diagnostics}</div>
      </>
    );
  }
  if (health === null)
    return <p className="status-line">Checking workspace health…</p>;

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
        <Link className="btn btn-sm" to="/backup">
          Open Backup →
        </Link>
      </div>
      <details className="set-technical">
        <summary>Technical details</summary>
        <dl className="facts">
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
      <header className="view-head">
        <div>
          <h1 id="page-title">About</h1>
          <p>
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
      <div className="about-cards">
        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Shift Happens</h2>
            <span className="tag">v{__APP_VERSION__}</span>
          </div>
          <div className="fluent-card-body">
            <dl className="facts">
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
                  <dd className="literal">
                    {startup.pre_migration_backup.path}
                  </dd>
                </>
              )}
            </dl>
          </div>
        </section>

        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Workspace health</h2>
          </div>
          <div className="fluent-card-body">
            <HealthPanel
              health={health.data}
              error={health.error}
              startup={startup}
              onRetry={health.reload}
            />
          </div>
        </section>

        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Intended use &amp; limitations</h2>
          </div>
          <div className="fluent-card-body">
            <p className="set-intended-use">
              Shift Happens is an administrative staff-scheduling tool for one
              department manager. Your hospital&rsquo;s official scheduling,
              timekeeping, and payroll systems remain the system of record.
            </p>
            <ul className="bullets set-limitations">
              {limitations.map((limit) => (
                <li key={limit}>{limit}</li>
              ))}
            </ul>
          </div>
        </section>

        <section className="fluent-card">
          <div className="fluent-card-head">
            <h2>Open-source software</h2>
          </div>
          <div className="fluent-card-body">
            <p className="set-intended-use">
              Shift Happens is built with open-source packages, each licensed
              under its own terms.
            </p>
            <ThirdPartyNotices />
          </div>
        </section>
      </div>
    </section>
  );
}

// The notices ship as a separate text file, fetched only when opened, instead
// of a script chunk the size of every license combined. The generator lists
// packages sharing a license between two 78-character rules. Keep the original
// document available even if its layout changes.
async function loadNotices() {
  const response = await fetch(noticesUrl);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const text = await response.text();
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
  const [query, setQuery] = useState("");
  const { currentData, error, reload } = useAsyncQuery(
    requested ? "notices" : null,
    loadNotices,
  );
  useAnnouncement(
    requested && !error && !currentData ? "Loading notices…" : null,
  );
  const needle = textSearchKey(query);
  const matching = useMemo(() => {
    const entries = currentData?.entries ?? [];
    return entries
      .map((entry, idx) => ({ entry, idx }))
      .filter(
        ({ entry }) => !needle || textSearchKey(entry.label).includes(needle),
      );
  }, [currentData, needle]);
  // A package the filter hides is not shown: the list then falls back to the
  // full text, and the text below must match what the list shows.
  const selected = matching.find(({ idx }) => idx === selection)?.entry;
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
          message="The notices could not be loaded."
          onRetry={reload}
        />
      ) : !currentData ? (
        <p className="status-line">Loading notices…</p>
      ) : (
        <>
          {currentData.entries.length > 0 && (
            <div className="fields about-notices-controls">
              <label>
                Filter packages
                <input
                  type="search"
                  placeholder="Search package name…"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    const nextNeedle = textSearchKey(e.target.value);
                    if (nextNeedle) {
                      const firstMatch = currentData.entries.findIndex((ent) =>
                        textSearchKey(ent.label).includes(nextNeedle),
                      );
                      if (firstMatch >= 0) setSelection(firstMatch);
                    }
                  }}
                />
              </label>
              <label>
                Package ({matching.length} of {currentData.entries.length})
                <select
                  disabled={Boolean(needle) && matching.length === 0}
                  value={selected ? selection : -1}
                  onChange={(event) => setSelection(Number(event.target.value))}
                >
                  {needle && matching.length === 0 ? (
                    <option value={-1}>No matching packages</option>
                  ) : (
                    <>
                      {matching.map(({ entry, idx }) => (
                        <option key={idx} value={idx}>
                          {entry.label}
                        </option>
                      ))}
                      <option value={-1}>All packages (full text)</option>
                    </>
                  )}
                </select>
              </label>
            </div>
          )}
          {needle && matching.length === 0 ? (
            <p className="status-line" role="status">
              No packages match “{query.trim()}”.
            </p>
          ) : (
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
          )}
        </>
      )}
    </details>
  );
}
