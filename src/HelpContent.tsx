import { useState } from "react";
import { Link } from "react-router";
import {
  howTo,
  monthlySteps,
  privacy,
  scheduleLabels,
  setupSteps,
  shortcuts,
} from "./lib/help";
import { SetupChecklist } from "./schedule/SetupChecklist";

const sections = [
  { key: "start", label: "Getting started" },
  { key: "how", label: "How-to guides" },
  { key: "labels", label: "Schedule labels" },
  { key: "keys", label: "Keyboard shortcuts" },
  { key: "privacy", label: "Data & privacy" },
] as const;
type Section = (typeof sections)[number]["key"];

function Steps({
  steps,
  onNavigate,
}: {
  steps: readonly { path: string; title: string; detail: string }[];
  onNavigate?: () => void;
}) {
  return (
    <ol className="help-workflow">
      {steps.map((step) => (
        <li key={step.title}>
          {onNavigate ? (
            <Link to={step.path} onClick={onNavigate}>
              {step.title}
            </Link>
          ) : (
            <strong>{step.title}</strong>
          )}
          <p>{step.detail}</p>
        </li>
      ))}
    </ol>
  );
}

function ShortcutTable() {
  return (
    <table className="help-keys">
      <tbody>
        {shortcuts.map((shortcut) => (
          <tr key={shortcut.keys}>
            <th scope="row">
              <kbd>{shortcut.keys}</kbd>
            </th>
            <td>{shortcut.action}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Searchable Help modal content synced via appManifest.ts. */
export function HelpContent({
  onNavigate,
}: {
  onNavigate: () => void;
  onOpenWelcome?: () => void;
}) {
  const [section, setSection] = useState<Section>("start");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();

  const matchingSetup = query
    ? setupSteps.filter((s) =>
        `${s.title} ${s.detail}`.toLowerCase().includes(query),
      )
    : setupSteps;
  const matchingMonthly = query
    ? monthlySteps.filter((s) =>
        `${s.title} ${s.detail}`.toLowerCase().includes(query),
      )
    : monthlySteps;
  const matchingHowTo = query
    ? howTo.filter((t) =>
        `${t.title} ${t.text.join(" ")}`.toLowerCase().includes(query),
      )
    : howTo;
  const matchingLabels = query
    ? scheduleLabels.filter((l) =>
        `${l.term} ${l.meaning}`.toLowerCase().includes(query),
      )
    : scheduleLabels;
  const matchingShortcuts = query
    ? shortcuts.filter((s) =>
        `${s.keys} ${s.action}`.toLowerCase().includes(query),
      )
    : shortcuts;
  const matchingPrivacy = query
    ? privacy.filter((p) =>
        `${p.title} ${p.text}`.toLowerCase().includes(query),
      )
    : privacy;

  const label = sections.find((s) => s.key === section)?.label;

  return (
    <div className="help-body">
      <nav className="help-nav" aria-label="Help sections">
        <input
          type="search"
          aria-label="Search help"
          placeholder="Search help…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {query && (
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={() => setSearch("")}
          >
            Clear search
          </button>
        )}
        <ul>
          {sections.map((s) => (
            <li key={s.key}>
              <button
                type="button"
                className="help-nav-item"
                aria-current={!query && section === s.key ? "true" : undefined}
                onClick={() => {
                  setSearch("");
                  setSection(s.key);
                }}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <section className="help-section" aria-labelledby="help-section-title">
        {query ? (
          <>
            <h3 id="help-section-title">
              Search results for &ldquo;{search}&rdquo;
            </h3>
            {matchingSetup.length === 0 &&
              matchingMonthly.length === 0 &&
              matchingHowTo.length === 0 &&
              matchingLabels.length === 0 &&
              matchingShortcuts.length === 0 &&
              matchingPrivacy.length === 0 && (
                <p className="muted">No help topics matched that search.</p>
              )}
            {matchingSetup.length > 0 && (
              <section className="help-topic">
                <h4>Initial setup steps</h4>
                <Steps steps={matchingSetup} onNavigate={onNavigate} />
              </section>
            )}
            {matchingMonthly.length > 0 && (
              <section className="help-topic">
                <h4>Each schedule period</h4>
                <Steps steps={matchingMonthly} onNavigate={onNavigate} />
              </section>
            )}
            {matchingHowTo.map((topic) => (
              <section key={topic.title} className="help-topic">
                <h4>{topic.title}</h4>
                {topic.text.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </section>
            ))}
            {matchingLabels.length > 0 && (
              <section className="help-topic">
                <h4>Schedule labels</h4>
                <dl className="facts">
                  {matchingLabels.map((item) => (
                    <div key={item.term}>
                      <dt>{item.term}</dt>
                      <dd>{item.meaning}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
            {matchingShortcuts.length > 0 && (
              <section className="help-topic">
                <h4>Keyboard shortcuts</h4>
                <table className="help-keys">
                  <tbody>
                    {matchingShortcuts.map((shortcut) => (
                      <tr key={shortcut.keys}>
                        <th scope="row">
                          <kbd>{shortcut.keys}</kbd>
                        </th>
                        <td>{shortcut.action}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            {matchingPrivacy.map((topic) => (
              <section key={topic.title} className="help-topic">
                <h4>{topic.title}</h4>
                <p>{topic.text}</p>
              </section>
            ))}
          </>
        ) : (
          <>
            <h3 id="help-section-title">{label}</h3>
            {section === "start" && (
              <>
                <p>
                  Configure your department once, then build, review, and
                  finalize each schedule period. Select any step below to jump
                  directly to its screen.
                </p>
                <SetupChecklist
                  variant="full"
                  refresh={0}
                  heading="Live setup status"
                  level={4}
                  onNavigate={onNavigate}
                />
                <h4>Each schedule period</h4>
                <Steps steps={monthlySteps} onNavigate={onNavigate} />
              </>
            )}
            {section === "how" &&
              howTo.map((topic) => (
                <section key={topic.title} className="help-topic">
                  <h4>{topic.title}</h4>
                  {topic.text.map((paragraph) => (
                    <p key={paragraph}>{paragraph}</p>
                  ))}
                </section>
              ))}
            {section === "labels" && (
              <>
                <dl className="facts">
                  {scheduleLabels.map((item) => (
                    <div key={item.term}>
                      <dt>{item.term}</dt>
                      <dd>{item.meaning}</dd>
                    </div>
                  ))}
                </dl>
                <p className="fine-print help-footnote">
                  Hours shown on the board and in exports reflect planned
                  scheduled hours, not payroll clock-ins.
                </p>
              </>
            )}
            {section === "keys" && <ShortcutTable />}
            {section === "privacy" &&
              privacy.map((topic) => (
                <section key={topic.title} className="help-topic">
                  <h4>{topic.title}</h4>
                  <p>{topic.text}</p>
                </section>
              ))}
          </>
        )}
      </section>
    </div>
  );
}

/** The one-page printed summary; shown only when printing from Help. */
export function HelpQuickReference() {
  return (
    <div className="help-quick-reference">
      <h2>Shift Happens quick reference</h2>
      <h3>Set up once</h3>
      <Steps steps={setupSteps} />
      <h3>Each schedule period</h3>
      <Steps steps={monthlySteps} />
      <h3>Keyboard shortcuts</h3>
      <ShortcutTable />
      <h3>Schedule labels</h3>
      {scheduleLabels.map((item) => (
        <p key={item.term}>
          <strong>{item.term}:</strong> {item.meaning}
        </p>
      ))}
      <h3>Data and privacy</h3>
      <p>
        Data stays on this computer with no cloud sync. Keep notes free of
        patient and medical details, and store backups and printouts in
        hospital-approved locations.
      </p>
    </div>
  );
}
