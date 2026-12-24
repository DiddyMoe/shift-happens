import { NavLink, useLocation } from "react-router";
import { Popover } from "./Popover";
import {
  HelpIcon,
  InboxIcon,
  KeyboardIcon,
  NavIcon,
  PaletteIcon,
  RailToggleIcon,
  SearchIcon,
  WelcomeIcon,
} from "./components/icons";
import { EMPTY_ATTENTION, type AttentionSummary } from "./lib/attentionSignals";
import {
  navGroups,
  routeByKey,
  utilityKeys,
  type ManagerRouteKey,
} from "./lib/appManifest";
import { getThemeDefinition, type ThemePreference } from "./lib/themes";

export function Sidebar({
  sidebarCollapsed,
  toggleSidebar,
  openQuickJump,
  openInbox,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
  openTheme,
  theme,
  circadianAuto,
}: {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  openQuickJump: () => void;
  openInbox: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  openTheme: () => void;
  theme: ThemePreference;
  circadianAuto: boolean;
}) {
  const onInbox = useLocation().pathname === routeByKey.inbox.path;
  const activeThemeDef = getThemeDefinition(theme);
  // Says nothing about an empty Inbox until the first load ends.
  const inboxState =
    attention === EMPTY_ATTENTION
      ? null
      : attention.incomplete
        ? "some items couldn't load"
        : "all caught up";
  return (
    <aside className="sidebar">
      <div className="sidebar-top">
        <div className="brand">
          <img src="./icon.svg" alt="" width="30" height="30" />
          {!sidebarCollapsed && <p className="brand-name">Shift Happens</p>}
        </div>
        <button
          type="button"
          className="sidebar-collapse-btn"
          onClick={toggleSidebar}
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={
            sidebarCollapsed
              ? "Expand sidebar (Ctrl+B)"
              : "Collapse sidebar (Ctrl+B)"
          }
        >
          <RailToggleIcon collapsed={sidebarCollapsed} />
        </button>
      </div>

      <button
        type="button"
        className="sidebar-quick-jump"
        onClick={openQuickJump}
        title="Find (Ctrl+K)"
        aria-label="Find"
      >
        <SearchIcon />
        {!sidebarCollapsed && (
          <>
            <span className="sidebar-quick-jump-label">Find…</span>
            <kbd>Ctrl+K</kbd>
          </>
        )}
      </button>

      <button
        type="button"
        className={`sidebar-attention-pill${attention.totalCount > 0 ? " has-items" : ""}`}
        onClick={openInbox}
        aria-current={onInbox ? "page" : undefined}
        title={
          attention.totalCount > 0
            ? `Inbox — ${attention.totalCount} workspace ${attention.totalCount === 1 ? "item" : "items"} waiting (Ctrl+I)`
            : inboxState
              ? `Inbox — ${inboxState} (Ctrl+I)`
              : "Inbox (Ctrl+I)"
        }
        aria-label={
          attention.totalCount > 0
            ? `Inbox, ${attention.totalCount} waiting`
            : inboxState
              ? `Inbox, ${inboxState}`
              : "Inbox"
        }
      >
        <InboxIcon />
        {!sidebarCollapsed && (
          <>
            <span className="sidebar-attention-label">Inbox</span>
            {attention.totalCount > 0 ? (
              <span className="nav-badge is-warn">{attention.totalCount}</span>
            ) : (
              <kbd>Ctrl+I</kbd>
            )}
          </>
        )}
        {sidebarCollapsed && attention.totalCount > 0 && (
          <span className="nav-badge-dot is-warn" aria-hidden="true" />
        )}
      </button>

      <nav aria-label="Main navigation">
        {navGroups.map((group) => (
          <div className="nav-group" key={group.keys[0]}>
            {group.label && !sidebarCollapsed && (
              <p className="nav-group-label" id={`nav-${group.keys[0]}`}>
                {group.label}
              </p>
            )}
            <ul
              className="nav-list"
              aria-labelledby={
                group.label && !sidebarCollapsed
                  ? `nav-${group.keys[0]}`
                  : undefined
              }
            >
              <NavItems keys={group.keys} collapsed={sidebarCollapsed} />
            </ul>
          </div>
        ))}
        <ul className="nav-list nav-utility">
          <NavItems keys={utilityKeys} collapsed={sidebarCollapsed} />
        </ul>
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-utility-dock">
          <button
            type="button"
            className="nav-link sidebar-dock-btn"
            onClick={openTheme}
            aria-haspopup="dialog"
            aria-label={`Choose lighting and theme, currently ${circadianAuto ? "Auto shift lighting" : activeThemeDef.name}`}
            title={`Lighting & theme: ${circadianAuto ? `Auto (${activeThemeDef.name})` : activeThemeDef.name}`}
          >
            <PaletteIcon />
            {!sidebarCollapsed && (
              <span className="nav-label">
                {circadianAuto ? "Auto lighting" : activeThemeDef.name}
              </span>
            )}
            {circadianAuto && (
              <span
                className="sidebar-lighting-dot"
                title="Auto shift lighting active"
                aria-hidden="true"
              />
            )}
          </button>
          <Popover
            label={<HelpIcon />}
            className="nav-link sidebar-dock-icon"
            ariaLabel="Help, welcome guide, and about"
            title="Help, welcome guide & about (F1)"
            panelLabel="Help and app info"
            panelClassName="menu sidebar-help-popover"
          >
            <button type="button" className="menu-item" onClick={openHelp}>
              <HelpIcon />
              <span className="menu-item-label">
                Help &amp; quick reference
              </span>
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
            <NavLink to="/about" className="menu-item">
              <NavIcon routeKey="about" />
              <span className="menu-item-label">
                {sidebarCollapsed ? `About · v${__APP_VERSION__}` : "About"}
              </span>
            </NavLink>
          </Popover>
        </div>
        {!sidebarCollapsed && (
          <p className="sidebar-version">v{__APP_VERSION__}</p>
        )}
      </div>
    </aside>
  );
}
function NavItems({
  keys,
  collapsed,
}: {
  keys: readonly ManagerRouteKey[];
  collapsed: boolean;
}) {
  return keys.map((key) => {
    const route = routeByKey[key];
    return (
      <li key={route.key}>
        <NavLink
          to={route.path}
          end
          title={collapsed ? route.label : undefined}
          aria-label={collapsed ? route.label : undefined}
          className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
        >
          <NavIcon routeKey={route.key} />
          {!collapsed && <span className="nav-label">{route.label}</span>}
        </NavLink>
      </li>
    );
  });
}
