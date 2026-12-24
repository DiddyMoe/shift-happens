import { useLayoutEffect, useRef, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { NavIcon, PaletteIcon } from "../components/icons";
import { routeByKey, type ManagerRouteKey } from "../lib/appManifest";
import { useLayoutPreference } from "../lib/layout";
import { useSetupLines, type SetupKey, type SetupLine } from "./setupStates";

const entries: readonly {
  to: string;
  label: string;
  icon: ManagerRouteKey | "appearance";
  line: SetupKey;
}[] = [
  {
    to: routeByKey.shift_templates.path,
    label: "Shifts",
    icon: "shift_templates",
    line: "shifts",
  },
  {
    to: routeByKey.positions_coverage.path,
    label: "Weekly needs",
    icon: "positions_coverage",
    line: "needs",
  },
  {
    to: `${routeByKey.settings.path}?tab=rules`,
    label: "Rules",
    icon: "settings",
    line: "rules",
  },
  {
    to: routeByKey.holidays.path,
    label: "Holidays",
    icon: "holidays",
    line: "holidays",
  },
  {
    to: routeByKey.backup.path,
    label: "Backup",
    icon: "backup",
    line: "backup",
  },
  {
    to: `${routeByKey.settings.path}?tab=appearance`,
    label: "Appearance",
    icon: "appearance",
    line: "appearance",
  },
  { to: routeByKey.about.path, label: "About", icon: "about", line: "about" },
];

/** Its own component, so new lines never redraw the page beside the list. */
function SetupList({ here }: { here: string }) {
  const lines = useSetupLines();
  return (
    <ul>
      {entries.map((entry) => (
        <li key={entry.to}>
          {/* A NavLink ignores ?tab=, so it would mark Rules and Appearance. */}
          <Link
            to={entry.to}
            className={`setup-nav-item${entry.to === here ? " is-active" : ""}`}
            aria-current={entry.to === here ? "page" : undefined}
          >
            {entry.icon === "appearance" ? (
              <PaletteIcon />
            ) : (
              <NavIcon routeKey={entry.icon} />
            )}
            <span>
              <span className="setup-nav-label">{entry.label}</span>
              <StateLine line={lines[entry.line]} />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function StateLine({ line }: { line: SetupLine | undefined }) {
  // The line keeps its height while it loads, so the entries never move.
  return (
    <span className="setup-nav-state">
      {line?.text}
      {line?.text && line.alert && ", "}
      {line?.alert && <b>{line.alert}</b>}
    </span>
  );
}

/**
 * Puts the list of setup pages beside a setup page. The classic layout lists
 * those pages in its sidebar, so there the page stands alone.
 */
export function SetupLayout({ children }: { children: ReactNode }) {
  const layout = useLayoutPreference();
  const { pathname, search } = useLocation();
  const classic = layout === "classic";
  const tab = new URLSearchParams(search).get("tab");
  const here =
    pathname === routeByKey.settings.path
      ? `${pathname}?tab=${tab === "appearance" ? "appearance" : "rules"}`
      : pathname;
  const shell = useRef<HTMLDivElement>(null);
  const pane = useRef<HTMLDivElement>(null);
  // Rules and Appearance are one screen, which would keep its place in the
  // other. The pane scrolls, or on a narrow window the shell.
  useLayoutEffect(() => {
    shell.current?.scrollTo(0, 0);
    pane.current?.scrollTo(0, 0);
  }, [here]);
  // Both layouts keep the page in the same place in the tree, so switching the
  // layout keeps unsaved edits and focus.
  return (
    <div ref={shell} className={classic ? "contents" : "setup-shell"}>
      {!classic && (
        <nav className="setup-nav" aria-label="Setup pages">
          <p className="setup-nav-title">Setup</p>
          <SetupList here={here} />
        </nav>
      )}
      <div ref={pane} className={classic ? "contents" : "setup-pane"}>
        {children}
      </div>
    </div>
  );
}
