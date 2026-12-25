import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router";
import { SearchIcon } from "./components/icons";
import {
  howTo,
  limitations,
  monthlySteps,
  privacy,
  scheduleLabels,
  setupSteps,
  shortcutCategories,
  shortcuts,
} from "./lib/appManifest";
import { plural } from "./lib/text";
import { SetupChecklist } from "./schedule/SetupChecklist";

function highlightText(text: string, query: string): ReactNode {
  if (!query) return text;
  const lower = text.toLowerCase();
  const parts: ReactNode[] = [];
  let cursor = 0;
  let matchAt = lower.indexOf(query, cursor);
  while (matchAt >= 0) {
    if (matchAt > cursor) parts.push(text.slice(cursor, matchAt));
    parts.push(
      <mark className="help-hl" key={matchAt}>
        {text.slice(matchAt, matchAt + query.length)}
      </mark>,
    );
    cursor = matchAt + query.length;
    matchAt = lower.indexOf(query, cursor);
  }
  if (parts.length === 0) return text;
  if (cursor < text.length) parts.push(text.slice(cursor));
  return <>{parts}</>;
}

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
  query = "",
  onNavigate,
}: {
  steps: readonly { path: string; title: string; detail: string }[];
  query?: string;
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
              {highlightText(step.title, query)}
            </Link>
          ) : (
            <strong>{highlightText(step.title, query)}</strong>
          )}
          <p>{highlightText(step.detail, query)}</p>
        </li>
      ))}
    </ol>
  );
}

function ShortcutTable({
  items = shortcuts,
  query = "",
  grouped = false,
}: {
  items?: readonly (typeof shortcuts)[number][];
  query?: string;
  grouped?: boolean;
}) {
  if (grouped) {
    return (
      <div className="help-keys-groups">
        {shortcutCategories.map((cat) => {
          const group = items.filter((s) => s.category === cat);
          if (!group.length) return null;
          return (
            <section key={cat} className="help-keys-group">
              <h4>{cat}</h4>
              <ShortcutTable items={group} query={query} />
            </section>
          );
        })}
      </div>
    );
  }
  return (
    <table className="help-keys">
      <tbody>
        {items.map((shortcut) => (
          <tr key={`${shortcut.category}:${shortcut.keys}`}>
            <th scope="row">
              <kbd>{highlightText(shortcut.keys, query)}</kbd>
            </th>
            <td>{highlightText(shortcut.action, query)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** The tag each label wears on the schedule screens (PlanTags, BoardTopBar). */
const labelTagClass: Record<(typeof scheduleLabels)[number]["term"], string> = {
  Draft: "tag tag-draft",
  Final: "tag tag-final",
  Archived: "tag tag-archived",
  Current: "tag tag-current",
  "Most recent": "tag",
};

function ScheduleLabels({
  items,
  query = "",
}: {
  items: readonly (typeof scheduleLabels)[number][];
  query?: string;
}) {
  return (
    <div className="help-legend-grid">
      {items.map((item) => (
        <article key={item.term} className="help-legend-card">
          <div className="help-legend-top">
            <span className={labelTagClass[item.term]} aria-hidden="true">
              {item.term}
            </span>
            <strong>{highlightText(item.term, query)}</strong>
          </div>
          <p>{highlightText(item.meaning, query)}</p>
        </article>
      ))}
    </div>
  );
}

function CollapsibleTopics({
  items,
  query = "",
  initialTopic = null,
}: {
  items: readonly { title: string; text: string | readonly string[] }[];
  query?: string;
  initialTopic?: string | null | undefined;
}) {
  const [expandAll, setExpandAll] = useState(false);
  const [toggleKey, setToggleKey] = useState(0);
  const topicRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (initialTopic) {
      topicRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
    }
  }, [initialTopic]);

  return (
    <div className="help-accordions">
      <div className="cluster" style={{ justifyContent: "flex-end" }}>
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          onClick={() => {
            setExpandAll((v) => !v);
            setToggleKey((k) => k + 1);
          }}
        >
          {expandAll ? "Collapse all" : "Expand all"}
        </button>
      </div>
      {items.map(({ title, text }, idx) => {
        const isTarget = initialTopic !== null && title === initialTopic;
        return (
          <details
            key={`${title}:${toggleKey}`}
            ref={isTarget ? topicRef : undefined}
            className={`help-accordion${isTarget ? " is-target" : ""}`}
            open={expandAll || (initialTopic ? isTarget : idx === 0)}
          >
            <summary>{highlightText(title, query)}</summary>
            <div className="help-accordion-body">
              {(typeof text === "string" ? [text] : text).map((paragraph) => (
                <p key={paragraph}>{highlightText(paragraph, query)}</p>
              ))}
            </div>
          </details>
        );
      })}
    </div>
  );
}

function Topics({
  items,
  nested = false,
  collapsible = false,
  query = "",
  initialTopic = null,
}: {
  items: readonly { title: string; text: string | readonly string[] }[];
  nested?: boolean;
  collapsible?: boolean;
  query?: string;
  initialTopic?: string | null | undefined;
}) {
  if (collapsible)
    return (
      <CollapsibleTopics
        items={items}
        query={query}
        initialTopic={initialTopic}
      />
    );
  return items.map(({ title, text }) => (
    <section key={title} className="help-topic">
      {nested ? (
        <h5>{highlightText(title, query)}</h5>
      ) : (
        <h4>{highlightText(title, query)}</h4>
      )}
      {(typeof text === "string" ? [text] : text).map((paragraph) => (
        <p key={paragraph}>{highlightText(paragraph, query)}</p>
      ))}
    </section>
  ));
}

/** Searchable Help modal content synced via appManifest.ts. */
export function HelpContent({
  initialTopic = null,
  onNavigate,
}: {
  initialTopic?: string | null | undefined;
  onNavigate: () => void;
}) {
  const [section, setSection] = useState<Section>(() =>
    initialTopic ? "how" : "start",
  );
  const [search, setSearch] = useState("");
  const sectionRef = useRef<HTMLElement>(null);
  const searchBox = useRef<HTMLInputElement>(null);
  const query = search.trim().toLowerCase();

  useEffect(() => {
    if (!initialTopic) {
      const frame = requestAnimationFrame(() => searchBox.current?.focus());
      return () => cancelAnimationFrame(frame);
    }
    return undefined;
  }, [initialTopic]);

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
  const matchingLimitations = matching(limitations, (item) => item);

  const label = sections.find((s) => s.key === section)?.label;

  return (
    <div className="help-body">
      <nav className="help-nav" aria-label="Help sections">
        <div className="help-search-wrap">
          <span className="help-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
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
                    matchingPrivacy.length +
                    matchingLimitations.length,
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
              matchingLimitations,
            ].every((list) => list.length === 0) && (
              <p className="muted">No help topics matched that search.</p>
            )}
            {matchingSetup.length > 0 && (
              <section className="help-topic">
                <h4>Initial setup steps</h4>
                <Steps
                  steps={matchingSetup}
                  query={query}
                  onNavigate={onNavigate}
                />
              </section>
            )}
            {matchingMonthly.length > 0 && (
              <section className="help-topic">
                <h4>Each schedule period</h4>
                <Steps
                  steps={matchingMonthly}
                  query={query}
                  onNavigate={onNavigate}
                />
              </section>
            )}
            {matchingHowTo.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>How-to guides</h4>
                <Topics items={matchingHowTo} nested query={query} />
              </section>
            )}
            {matchingLabels.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Schedule labels</h4>
                <ScheduleLabels items={matchingLabels} query={query} />
              </section>
            )}
            {matchingShortcuts.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Keyboard shortcuts</h4>
                <ShortcutTable items={matchingShortcuts} query={query} />
              </section>
            )}
            {matchingPrivacy.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Data &amp; privacy</h4>
                <Topics items={matchingPrivacy} nested query={query} />
              </section>
            )}
            {matchingLimitations.length > 0 && (
              <section className="help-topic help-search-group">
                <h4>Scope &amp; limitations</h4>
                <ul className="bullets">
                  {matchingLimitations.map((item) => (
                    <li key={item}>{highlightText(item, query)}</li>
                  ))}
                </ul>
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
            {section === "how" && (
              <Topics items={howTo} collapsible initialTopic={initialTopic} />
            )}
            {section === "labels" && (
              <>
                <ScheduleLabels items={scheduleLabels} />
                <p className="fine-print help-footnote">
                  Hours shown on the board and in exports reflect planned
                  scheduled hours, not payroll clock-ins.
                </p>
              </>
            )}
            {section === "keys" && <ShortcutTable grouped />}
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
