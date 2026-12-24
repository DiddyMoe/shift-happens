import { useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import {
  howTo,
  monthlySteps,
  privacy,
  scheduleLabels,
  setupSteps,
  shortcuts,
} from "./lib/appManifest";
import { plural } from "./lib/text";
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
  const { pathname, search } = useLocation();
  const scheduleId =
    pathname === "/" ? new URLSearchParams(search).get("id") : null;
  // Without its ID, a step on Schedule would switch to the default schedule.
  function keepSchedule(path: string) {
    const [route, query] = path.split("?");
    if (route !== "/" || !scheduleId) return path;
    const params = new URLSearchParams(query);
    params.set("id", scheduleId);
    return `/?${params.toString()}`;
  }
  return (
    <ol className="help-workflow">
      {steps.map((step) => (
        <li key={step.title}>
          {onNavigate ? (
            <Link to={keepSchedule(step.path)} onClick={onNavigate}>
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

function ShortcutTable({
  items = shortcuts,
}: {
  items?: readonly (typeof shortcuts)[number][];
}) {
  return (
    <table className="help-keys">
      <tbody>
        {items.map((shortcut) => (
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

/** The tag each label wears on the schedule screens (PlanTags, PlanHeader). */
const labelTagClass: Record<(typeof scheduleLabels)[number]["term"], string> = {
  Draft: "tag tag-draft",
  Final: "tag tag-final",
  Archived: "tag tag-archived",
  Current: "tag tag-current",
  "Most recent": "tag",
};

function ScheduleLabels({
  items,
}: {
  items: readonly (typeof scheduleLabels)[number][];
}) {
  return (
    <div className="help-legend-grid">
      {items.map((item) => (
        <article key={item.term} className="help-legend-card">
          <div className="help-legend-top">
            {/* A visual sample; the term is read once, from the strong. */}
            <span className={labelTagClass[item.term]} aria-hidden="true">
              {item.term}
            </span>
            <strong>{item.term}</strong>
          </div>
          <p>{item.meaning}</p>
        </article>
      ))}
    </div>
  );
}

function Topics({
  items,
  nested = false,
  collapsible = false,
}: {
  items: readonly { title: string; text: string | readonly string[] }[];
  nested?: boolean;
  collapsible?: boolean;
}) {
  if (collapsible) {
    return (
      <div className="help-accordions">
        {items.map(({ title, text }, idx) => (
          <details key={title} className="help-accordion" open={idx === 0}>
            <summary>{title}</summary>
            <div className="help-accordion-body">
              {(typeof text === "string" ? [text] : text).map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </details>
        ))}
      </div>
    );
  }
  return items.map(({ title, text }) => (
    <section key={title} className="help-topic">
      {nested ? <h5>{title}</h5> : <h4>{title}</h4>}
      {(typeof text === "string" ? [text] : text).map((paragraph) => (
        <p key={paragraph}>{paragraph}</p>
      ))}
    </section>
  ));
}

/** Searchable Help modal content synced via appManifest.ts. */
export function HelpContent({ onNavigate }: { onNavigate: () => void }) {
  const [section, setSection] = useState<Section>("start");
  const [search, setSearch] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();
  // Results replace the section in the same pane, which keeps its scroll.
  useLayoutEffect(() => {
    if (sectionRef.current) sectionRef.current.scrollTop = 0;
  }, [query]);

  const matching = <T,>(items: readonly T[], text: (item: T) => string) =>
    query
      ? items.filter((item) => text(item).toLowerCase().includes(query))
      : items;
  const matchingSetup = matching(setupSteps, (s) => `${s.title} ${s.detail}`);
  const matchingMonthly = matching(
    monthlySteps,
    (s) => `${s.title} ${s.detail}`,
  );
  const matchingHowTo = matching(
    howTo,
    (t) => `${t.title} ${t.text.join(" ")}`,
  );
  const matchingLabels = matching(
    scheduleLabels,
    (l) => `${l.term} ${l.meaning}`,
  );
  const matchingShortcuts = matching(shortcuts, (s) => `${s.keys} ${s.action}`);
  const matchingPrivacy = matching(privacy, (p) => `${p.title} ${p.text}`);

  const label = sections.find((s) => s.key === section)?.label;

  return (
    <div className="help-body">
      <nav className="help-nav" aria-label="Help sections">
        <div className="help-search-wrap">
          <input
            ref={searchBox}
            type="search"
            aria-label="Search help"
            placeholder="Search help…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="help-search-clear"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setSearch("");
                // This button goes away with the text.
                searchBox.current?.focus();
              }}
            >
              ×
            </button>
          )}
        </div>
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
                  if (sectionRef.current) sectionRef.current.scrollTop = 0;
                }}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>

      <section
        ref={sectionRef}
        className="help-section"
        aria-labelledby="help-section-title"
      >
        {query ? (
          <>
            <div
              className="cluster"
              style={{ justifyContent: "space-between", marginBottom: 10 }}
            >
              <h3 id="help-section-title" style={{ margin: 0 }}>
                Search results for &ldquo;{search}&rdquo;
              </h3>
              <span className="tag">
                {plural(
                  matchingSetup.length +
                    matchingMonthly.length +
                    matchingHowTo.length +
                    matchingLabels.length +
                    matchingShortcuts.length +
                    matchingPrivacy.length,
                  "match",
                  "matches",
                )}
              </span>
            </div>
            {[
              matchingSetup,
              matchingMonthly,
              matchingHowTo,
              matchingLabels,
              matchingShortcuts,
              matchingPrivacy,
            ].every((list) => list.length === 0) && (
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
            {matchingHowTo.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>How-to guides</h4>
                <Topics items={matchingHowTo} nested />
              </section>
            )}
            {matchingLabels.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Schedule labels</h4>
                <ScheduleLabels items={matchingLabels} />
              </section>
            )}
            {matchingShortcuts.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Keyboard shortcuts</h4>
                <ShortcutTable items={matchingShortcuts} />
              </section>
            )}
            {matchingPrivacy.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Data &amp; privacy</h4>
                <Topics items={matchingPrivacy} nested />
              </section>
            )}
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
            {section === "how" && <Topics items={howTo} collapsible />}
            {section === "labels" && (
              <>
                <ScheduleLabels items={scheduleLabels} />
                <p className="fine-print help-footnote">
                  Hours shown on the board and in exports reflect planned
                  scheduled hours, not payroll clock-ins.
                </p>
              </>
            )}
            {section === "keys" && <ShortcutTable />}
            {section === "privacy" && <Topics items={privacy} />}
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
        Data stays on this computer with no cloud sync. Store backups and
        printouts in hospital-approved locations.
      </p>
    </div>
  );
}
