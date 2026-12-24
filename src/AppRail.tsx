import type { ReactNode } from "react";
import { Link, NavLink, useLocation } from "react-router";
import { Popover } from "./Popover";
import {
  HelpIcon,
  InboxIcon,
  KeyboardIcon,
  NavIcon,
  PaletteIcon,
  SearchIcon,
  SetupIcon,
  WelcomeIcon,
} from "./components/icons";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import { routeByKey } from "./lib/appManifest";
import { getThemeDefinition, type ThemePreference } from "./lib/themes";

/** The four places. Every other screen opens from one of them or from Find. */
const places: readonly {
  to: string;
  label: string;
  icon: ReactNode;
  paths: readonly string[];
}[] = [
  {
    to: routeByKey.inbox.path,
    label: "Inbox",
    icon: <InboxIcon />,
    paths: [routeByKey.inbox.path],
  },
  {
    to: routeByKey.schedule.path,
    label: "Schedule",
    icon: <NavIcon routeKey="schedule" />,
    paths: [routeByKey.schedule.path, routeByKey.schedules.path],
  },
  {
    to: routeByKey.employees.path,
    label: "People",
    icon: <NavIcon routeKey="employees" />,
    paths: [routeByKey.employees.path, routeByKey.availability_pto.path],
  },
  {
    to: routeByKey.shift_templates.path,
    label: "Setup",
    icon: <SetupIcon />,
    paths: [
      routeByKey.shift_templates.path,
      routeByKey.positions_coverage.path,
      routeByKey.holidays.path,
      routeByKey.settings.path,
      routeByKey.backup.path,
      routeByKey.about.path,
    ],
  },
];

export function AppRail({
  openQuickJump,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
  openTheme,
  theme,
  circadianAuto,
}: {
  openQuickJump: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  openTheme: () => void;
  theme: ThemePreference;
  circadianAuto: boolean;
}) {
  const { pathname } = useLocation();
  const activeTheme = getThemeDefinition(theme);
  const waiting = attention.totalCount;
  // Says nothing about an empty Inbox until the first load ends.
  const inboxState =
    waiting > 0
      ? `${waiting} waiting`
      : attention === EMPTY_ATTENTION
        ? null
        : attention.incomplete
          ? "some items couldn't load"
          : "all caught up";
  return (
    <aside className="app-rail">
      <img
        className="app-rail-logo"
        src="./icon.svg"
        alt=""
        width="34"
        height="34"
      />
      <button
        type="button"
        className="rail-item rail-find"
        onClick={openQuickJump}
        title="Find a person, schedule, screen or action (Ctrl+K)"
      >
        <SearchIcon />
        Find
      </button>
      <nav aria-label="Main navigation">
        <ul className="rail-list">
          {places.map((place) => {
            const inbox = place.label === "Inbox";
            const active = place.paths.includes(pathname);
            return (
              <li key={place.to}>
                {/* A NavLink would drop aria-current on the other screens of
                    a place, such as Holidays under Setup. */}
                <Link
                  to={place.to}
                  className={`rail-item${active ? " is-active" : ""}`}
                  aria-current={active ? "page" : undefined}
                  aria-label={
                    inbox && inboxState ? `Inbox, ${inboxState}` : undefined
                  }
                  title={
                    inbox
                      ? `Inbox${inboxState ? `: ${inboxState}` : ""} (Ctrl+I)`
                      : undefined
                  }
                >
                  {place.icon}
                  {place.label}
                  {inbox && waiting > 0 && (
                    <span className="rail-count" aria-hidden="true">
                      {waiting > 99 ? "99+" : waiting}
                    </span>
                  )}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="rail-foot">
        <button
          type="button"
          className="rail-item rail-small"
          onClick={openTheme}
          aria-haspopup="dialog"
          aria-label={`Theme, currently ${circadianAuto ? "Auto shift lighting" : activeTheme.name}`}
          title={`Lighting and theme: ${circadianAuto ? `Auto (${activeTheme.name})` : activeTheme.name}`}
        >
          <PaletteIcon />
          Theme
        </button>
        <Popover
          label={
            <>
              <HelpIcon />
              Help
            </>
          }
          className="rail-item rail-small"
          align="left"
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
