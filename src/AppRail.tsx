import { useEffect, type ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { Popover } from "./Popover";
import {
  HelpIcon,
  InboxIcon,
  KeyboardIcon,
  NavIcon,
  PaletteIcon,
  RailToggleIcon,
  SearchIcon,
  SetupIcon,
  WelcomeIcon,
} from "./components/icons";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { routeByKey } from "./lib/appManifest";
import {
  lastSetupPath,
  rememberLastSetupPath,
  type RailMode,
} from "./lib/layout";
import { useShellStatus } from "./lib/shellStatus";
import { getThemeDefinition, type ThemePreference } from "./lib/themes";

const SETUP_PATHS: readonly string[] = [
  routeByKey.shift_templates.path,
  routeByKey.positions_coverage.path,
  routeByKey.holidays.path,
  routeByKey.settings.path,
  routeByKey.backup.path,
  routeByKey.about.path,
];

interface RailPlace {
  readonly key: string;
  readonly to: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly paths: readonly string[];
  readonly shortcut?: string;
}

/**
 * Adaptive Canvas Rail (Surface 1 Bold Proposal).
 * Supports 3 densities: "icon" (76px), "expanded" (212px), and "auto" (edge reveal).
 */
export function AppRail({
  railMode,
  onCycleRail,
  openQuickJump,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
  openTheme,
  theme,
  circadianAuto,
}: {
  railMode: RailMode;
  onCycleRail: () => void;
  openQuickJump: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  openTheme: () => void;
  theme: ThemePreference;
  circadianAuto: boolean;
}) {
  const { pathname, search } = useLocation();
  const { setupAlert } = useShellStatus();

  useEffect(() => {
    if (SETUP_PATHS.includes(pathname)) {
      rememberLastSetupPath(pathname + search);
    }
  }, [pathname, search]);

  const activeTheme = getThemeDefinition(theme);
  const waiting = attention.totalCount;
  const expanded = railMode === "expanded";
  const hasSetupWarning =
    setupAlert ||
    attention.backupStale ||
    attention.backupNeverSaved ||
    attention.backupLastFailed ||
    (attention.setup !== null &&
      attention.setup.some((item) => item.state !== "ok"));

  const inboxState =
    waiting > 0
      ? `${waiting} waiting`
      : attention === EMPTY_ATTENTION
        ? null
        : attention.incomplete
          ? "some items couldn't load"
          : "all caught up";

  const places: readonly RailPlace[] = [
    {
      key: "inbox",
      to: routeByKey.inbox.path,
      label: "Inbox",
      icon: <InboxIcon />,
      paths: [routeByKey.inbox.path],
      shortcut: "Ctrl+I",
    },
    {
      key: "schedule",
      to: routeByKey.schedule.path,
      label: "Schedule",
      icon: <NavIcon routeKey="schedule" />,
      paths: [routeByKey.schedule.path, routeByKey.schedules.path],
    },
    {
      key: "people",
      to: routeByKey.employees.path,
      label: "People",
      icon: <NavIcon routeKey="employees" />,
      paths: [routeByKey.employees.path, routeByKey.availability_pto.path],
    },
    {
      key: "setup",
      to: SETUP_PATHS.includes(pathname) ? pathname + search : lastSetupPath(),
      label: "Setup",
      icon: <SetupIcon />,
      paths: SETUP_PATHS,
    },
  ];

  return (
    <aside
      className={`app-rail is-${railMode}`}
      aria-label="Workspace navigation"
    >
      <div className="app-rail-head">
        <div className="app-rail-brand">
          <img
            className="app-rail-logo"
            src="./icon.svg"
            alt=""
            width="32"
            height="32"
          />
          {expanded && (
            <span className="app-rail-brand-name">Shift Happens</span>
          )}
        </div>
        {expanded && (
          <button
            type="button"
            className="btn btn-sm btn-quiet app-rail-cycle"
            onClick={onCycleRail}
            title="Cycle rail density: Wide → Auto-hide → Compact (Ctrl+B)"
            aria-label="Switch to auto-hide rail"
          >
            <RailToggleIcon collapsed={false} />
          </button>
        )}
      </div>

      <button
        type="button"
        className="rail-item rail-find"
        onClick={openQuickJump}
        title="Command bar: type a change or find anything (Ctrl+K)"
      >
        <SearchIcon />
        <span className="rail-label">{expanded ? "Command…" : "Find"}</span>
        {expanded && <kbd>Ctrl+K</kbd>}
      </button>

      <nav aria-label="Main navigation">
        <ul className="rail-list">
          {places.map((place) => {
            const inbox = place.key === "inbox";
            const setup = place.key === "setup";
            const active = place.paths.includes(pathname);
            return (
              <li key={place.key}>
                <Link
                  to={place.to}
                  className={`rail-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  aria-label={
                    inbox && inboxState
                      ? `Inbox, ${inboxState}`
                      : setup && hasSetupWarning
                        ? "Setup, items need attention"
                        : undefined
                  }
                  title={
                    inbox
                      ? `Inbox${inboxState ? `: ${inboxState}` : ""} (Ctrl+I)`
                      : setup && hasSetupWarning
                        ? "Setup — items need attention"
                        : place.label
                  }
                >
                  {place.icon}
                  <span className="rail-label">{place.label}</span>
                  {inbox && waiting > 0 && (
                    <span className="rail-count" aria-hidden="true">
                      {waiting > 99 ? "99+" : waiting}
                    </span>
                  )}
                  {inbox && waiting === 0 && expanded && place.shortcut && (
                    <kbd>{place.shortcut}</kbd>
                  )}
                  {setup && hasSetupWarning && (
                    <span
                      className="rail-alert-dot"
                      aria-hidden="true"
                      title="Setup or backup needs attention"
                    />
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="rail-foot">
        {!expanded && (
          <button
            type="button"
            className="rail-item rail-small"
            onClick={onCycleRail}
            title={`Rail mode: ${railMode}. Press Ctrl+B to switch (Compact / Wide / Auto-hide).`}
            aria-label="Cycle navigation rail width"
          >
            <RailToggleIcon collapsed />
            <span className="rail-label">Rail</span>
          </button>
        )}
        <button
          type="button"
          className="rail-item rail-small"
          onClick={openTheme}
          aria-haspopup="dialog"
          aria-label={`Theme, currently ${circadianAuto ? `Auto shift lighting (${activeTheme.name})` : activeTheme.name}`}
          title={`Lighting and theme: ${circadianAuto ? `Auto (${activeTheme.name})` : activeTheme.name}`}
        >
          <PaletteIcon />
          <span className="rail-label">
            {expanded
              ? circadianAuto
                ? `Auto · ${activeTheme.name}`
                : activeTheme.name
              : "Theme"}
          </span>
          {circadianAuto && (
            <span
              className="rail-lighting-dot"
              title="Auto shift lighting active"
              aria-hidden="true"
            />
          )}
        </button>
        <Popover
          label={
            <>
              <HelpIcon />
              <span className="rail-label">Help</span>
            </>
          }
          className="rail-item rail-small"
          side="right"
          title="Help, shortcuts and welcome guide (F1)"
          panelLabel="Help and app info"
          panelClassName="menu rail-help"
        >
          <button type="button" className="menu-item" onClick={openHelp}>
            <HelpIcon />
            <span className="menu-item-label">Help &amp; quick reference</span>
            <kbd>F1</kbd>
          </button>
          <button type="button" className="menu-item" onClick={openShortcuts}>
            <KeyboardIcon />
            <span className="menu-item-label">Keyboard shortcuts</span>
            <kbd>?</kbd>
          </button>
          <button type="button" className="menu-item" onClick={openWelcome}>
            <WelcomeIcon />
            <span className="menu-item-label">Welcome guide</span>
          </button>
          <hr className="menu-sep" />
          <NavLink to={routeByKey.about.path} className="menu-item">
            <NavIcon routeKey="about" />
            <span className="menu-item-label">About · v{__APP_VERSION__}</span>
          </NavLink>
        </Popover>
      </div>
    </aside>
  );
}
