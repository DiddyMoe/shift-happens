import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Link, useLocation } from "react-router";
import { NavIcon, PaletteIcon } from "../components/icons";
import { onAppEvent } from "../lib/appEvents";
import { routeByKey, type ManagerRouteKey } from "../lib/appManifest";
import { readPreference, writePreference } from "../lib/preferences";
import { setShellSetupAlert } from "../lib/shellStatus";
import { useSetupLines, type SetupKey, type SetupLine } from "./setupStates";

const SETUP_SLIM_KEY = "shifthappens.setupNavSlim";

interface SetupEntry {
  readonly to: string;
  readonly label: string;
  readonly icon: ManagerRouteKey | "appearance";
  readonly line: SetupKey;
  readonly group: "scheduling" | "workspace";
}

const entries: readonly SetupEntry[] = [
  {
    to: routeByKey.shift_templates.path,
    label: "Shifts",
    icon: "shift_templates",
    line: "shifts",
    group: "scheduling",
  },
  {
    to: routeByKey.positions_coverage.path,
    label: "Weekly needs",
    icon: "positions_coverage",
    line: "needs",
    group: "scheduling",
  },
  {
    to: `${routeByKey.settings.path}?tab=rules`,
    label: "Rules",
    icon: "settings",
    line: "rules",
    group: "scheduling",
  },
  {
    to: routeByKey.holidays.path,
    label: "Holidays",
    icon: "holidays",
    line: "holidays",
    group: "scheduling",
  },
  {
    to: routeByKey.backup.path,
    label: "Backup",
    icon: "backup",
    line: "backup",
    group: "workspace",
  },
  {
    to: `${routeByKey.settings.path}?tab=appearance`,
    label: "Appearance",
    icon: "appearance",
    line: "appearance",
    group: "workspace",
  },
  {
    to: routeByKey.about.path,
    label: "About",
    icon: "about",
    line: "about",
    group: "workspace",
  },
];

const SCHEDULING_ENTRIES = entries.filter((e) => e.group === "scheduling");
const WORKSPACE_ENTRIES = entries.filter((e) => e.group === "workspace");

/** Its own component, so async status lines never redraw the active Setup page. */
function SetupList({
  here,
  slim,
  dirtyKeys,
}: {
  here: string;
  slim: boolean;
  dirtyKeys: ReadonlySet<string>;
}) {
  const lines = useSetupLines();
  const hasAnyAlert =
    dirtyKeys.size > 0 ||
    Object.values(lines).some((line) => Boolean(line?.alert));

  useEffect(() => {
    setShellSetupAlert(hasAnyAlert);
  }, [hasAnyAlert]);

  function renderGroup(groupLabel: string, list: readonly SetupEntry[]) {
    return (
      <div className="setup-nav-group">
        {!slim && <p className="setup-nav-group-label">{groupLabel}</p>}
        <ul>
          {list.map((entry) => {
            const isDirty = dirtyKeys.has(entry.line);
            const line = lines[entry.line];
            const summary = [line?.text, line?.alert]
              .filter(Boolean)
              .join(", ");
            return (
              <li key={entry.to}>
                {/* A NavLink ignores ?tab=, so it would mark Rules and Appearance together. */}
                <Link
                  to={entry.to}
                  className={`setup-nav-item${entry.to === here ? " is-active" : ""}`}
                  aria-current={entry.to === here ? "page" : undefined}
                  title={
                    slim
                      ? `${entry.label}${summary ? ` — ${summary}` : ""}${isDirty ? " (unsaved changes)" : ""}`
                      : undefined
                  }
                >
                  <span className="setup-nav-icon">
                    {entry.icon === "appearance" ? (
                      <PaletteIcon />
                    ) : (
                      <NavIcon routeKey={entry.icon} />
                    )}
                    {(isDirty || (slim && line?.alert)) && (
                      <span
                        className={`setup-nav-dirty${isDirty ? "" : " is-alert"}`}
                        title={
                          isDirty ? "Unsaved changes" : (line?.alert ?? "")
                        }
                        aria-label={
                          isDirty ? "Unsaved changes" : (line?.alert ?? "")
                        }
                      />
                    )}
                  </span>
                  {!slim && (
                    <span>
                      <span className="setup-nav-label">{entry.label}</span>
                      <StateLine line={line} />
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <>
      {renderGroup("Scheduling", SCHEDULING_ENTRIES)}
      {renderGroup("Workspace", WORKSPACE_ENTRIES)}
    </>
  );
}

function StateLine({ line }: { line: SetupLine | undefined }) {
  // Reserve height while loading so rows never jump.
  return (
    <span className="setup-nav-state">
      {line?.text}
      {line?.text && line.alert && ", "}
      {line?.alert && <b>{line.alert}</b>}
    </span>
  );
}

/** Puts the grouped list of Setup pages beside the active Setup screen. */
export function SetupLayout({ children }: { children: ReactNode }) {
  const { pathname, search } = useLocation();
  const [slim, setSlim] = useState(
    () => readPreference(SETUP_SLIM_KEY) === "true",
  );
  const [narrow, setNarrow] = useState(
    () => window.matchMedia("(max-width: 720px)").matches,
  );
  const [dirtyKeys, setDirtyKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 720px)");
    const update = () => setNarrow(mq.matches);
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    return onAppEvent("setup-dirty", ({ key, dirty }) => {
      setDirtyKeys((prev) => {
        const has = prev.has(key);
        if (has === dirty) return prev;
        const next = new Set(prev);
        if (dirty) next.add(key);
        else next.delete(key);
        return next;
      });
    });
  }, []);

  const tab = new URLSearchParams(search).get("tab");
  const here =
    pathname === routeByKey.settings.path
      ? `${pathname}?tab=${tab === "appearance" ? "appearance" : "rules"}`
      : pathname;
  const shell = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    shell.current?.scrollTo(0, 0);
    pane.current?.scrollTo(0, 0);
  }, [here]);

  function toggleSlim() {
    const next = !slim;
    setSlim(next);
    writePreference(SETUP_SLIM_KEY, String(next));
  }

  // Below 720px the Setup bar stacks horizontally above the page, so keep labels visible.
  const effectiveSlim = slim && !narrow;

  return (
    <div
      ref={shell}
      className={`setup-shell${effectiveSlim ? " is-slim" : ""}`}
    >
      <nav className="setup-nav" aria-label="Setup pages">
        <div className="setup-nav-head">
          {!effectiveSlim && <p className="setup-nav-title">Setup</p>}
          {!narrow && (
            <button
              type="button"
              className="btn btn-sm btn-quiet setup-nav-toggle"
              onClick={toggleSlim}
              aria-expanded={!effectiveSlim}
              aria-label={
                effectiveSlim ? "Expand Setup list" : "Collapse Setup list"
              }
              title={
                effectiveSlim ? "Expand Setup list" : "Collapse Setup list"
              }
            >
              {effectiveSlim ? "›" : "‹"}
            </button>
          )}
        </div>
        <SetupList here={here} slim={effectiveSlim} dirtyKeys={dirtyKeys} />
      </nav>
      <div ref={pane} className="setup-pane">
        {children}
      </div>
    </div>
  );
}
