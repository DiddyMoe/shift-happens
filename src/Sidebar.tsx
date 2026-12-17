import { useRef } from "react";
import { NavLink } from "react-router";
import { Popover } from "./Popover";
import { ThemeCard } from "./components/ThemeCard";
import type { AttentionSummary } from "./lib/attentionSignals";
import { trapDialogFocus } from "./lib/dialogFocus";
import {
  navGroups,
  routeByKey,
  utilityKeys,
  type ManagerRouteKey,
} from "./lib/appManifest";
import {
  getThemeDefinition,
  THEME_CATEGORIES,
  THEMES,
  type ThemePreference,
} from "./lib/themes";

export function Sidebar({
  sidebarCollapsed,
  toggleSidebar,
  openQuickJump,
  openTriage,
  attention,
  openHelp,
  openShortcuts,
  openWelcome,
  theme,
  circadianAuto,
  onToggleCircadianAuto,
  selectTheme,
}: {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  openQuickJump: () => void;
  openTriage: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openShortcuts: () => void;
  openWelcome: () => void;
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
  selectTheme: (theme: ThemePreference) => void;
}) {
  const themeDialog = useRef<HTMLDialogElement>(null);
  const activeThemeDef = getThemeDefinition(theme);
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
        title="Quick jump (Ctrl+K)"
        aria-label="Quick jump"
      >
        <SearchIcon />
        {!sidebarCollapsed && (
          <>
            <span className="sidebar-quick-jump-label">Quick jump…</span>
            <kbd>Ctrl+K</kbd>
          </>
        )}
      </button>

      <button
        type="button"
        className={`sidebar-attention-pill${attention.totalCount > 0 ? " has-items" : ""}`}
        onClick={openTriage}
        title={
          attention.totalCount > 0
            ? `Inbox — ${attention.totalCount} workspace ${attention.totalCount === 1 ? "item" : "items"} waiting (Ctrl+I)`
            : "Inbox — all caught up (Ctrl+I)"
        }
        aria-label={
          attention.totalCount > 0
            ? `Inbox, ${attention.totalCount} waiting`
            : "Inbox, all caught up"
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
            onClick={() => themeDialog.current?.showModal()}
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

        <dialog
          ref={themeDialog}
          closedby="any"
          className="dialog theme-modal"
          aria-labelledby="theme-title"
          onKeyDown={trapDialogFocus}
        >
          <div className="theme-modal-head">
            <h2 id="theme-title">Lighting &amp; theme</h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => themeDialog.current?.close()}
            >
              Done
            </button>
          </div>
          <div className="theme-modal-lighting">
            <div className="theme-modal-lighting-copy">
              <strong>Shift lighting preset</strong>
              <span className="fine-print">
                Auto switches by time of day (07:00 Day · 17:00 Dusk · 20:00
                Night).
              </span>
            </div>
            <div
              className="segmented"
              role="group"
              aria-label="Shift lighting quick switch"
            >
              <button
                type="button"
                aria-pressed={circadianAuto}
                onClick={onToggleCircadianAuto}
              >
                Auto
              </button>
              <button
                type="button"
                aria-pressed={!circadianAuto && theme === "clinical-calm"}
                onClick={() => selectTheme("clinical-calm")}
              >
                Day
              </button>
              <button
                type="button"
                aria-pressed={!circadianAuto && theme === "paper-sepia"}
                onClick={() => selectTheme("paper-sepia")}
              >
                Dusk
              </button>
              <button
                type="button"
                aria-pressed={!circadianAuto && theme === "dark"}
                onClick={() => selectTheme("dark")}
              >
                Night
              </button>
            </div>
          </div>
          <div className="theme-modal-sections">
            {THEME_CATEGORIES.map((category) => {
              const group = THEMES.filter((def) => def.category === category);
              if (!group.length) return null;
              return (
                <section key={category} className="theme-modal-section">
                  <h3 className="theme-modal-cat">{category}</h3>
                  <div className="theme-modal-grid">
                    {group.map((def) => (
                      <ThemeCard
                        key={def.id}
                        theme={def}
                        selected={theme === def.id}
                        onSelect={selectTheme}
                        showActive
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </dialog>
      </div>
    </aside>
  );
}
function NavIcon({ routeKey }: { routeKey: ManagerRouteKey }) {
  switch (routeKey) {
    case "schedule":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            x="2"
            y="3"
            width="12"
            height="11"
            rx="1.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M5 1.8v2.4M11 1.8v2.4M2 6.5h12"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "schedules":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M2.5 4.2h11M2.5 8h11M2.5 11.8h7.5"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      );
    case "employees":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="6"
            cy="5.4"
            r="2.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M2.2 13.2c.4-2.1 1.9-3.4 3.8-3.4s3.4 1.3 3.8 3.4M10.8 4.4a2 2 0 0 1 0 3.7M11.6 10c1.3.3 2.2 1.3 2.5 3.1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "availability_pto":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 4.6V8l2.5 1.6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "shift_templates":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <rect
            x="2"
            y="2.5"
            width="5.2"
            height="4.8"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <rect
            x="8.8"
            y="2.5"
            width="5.2"
            height="4.8"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <rect
            x="2"
            y="9"
            width="12"
            height="4.5"
            rx="1"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
        </svg>
      );
    case "positions_coverage":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 3h10v10H3zM3 7h10M7.5 7v6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "holidays":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M8 1.8l1.7 3.7 4 .5-3 2.8.8 4L8 10.9 4.5 12.8l.8-4-3-2.8 4-.5z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.25"
            strokeLinejoin="round"
          />
        </svg>
      );
    case "backup":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <path
            d="M3 3h8l2 2v8H3z"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinejoin="round"
          />
          <path
            d="M5.5 3v3.5h5V3M5.5 13V9.5h5V13"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
          />
        </svg>
      );
    case "settings":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="2.3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M12.4 3.6l-1.2 1.2M4.8 11.2l-1.2 1.2"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </svg>
      );
    case "about":
      return (
        <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
          <circle
            cx="8"
            cy="8"
            r="6.2"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M8 7.2v3.6"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
          <circle cx="8" cy="5.1" r="0.8" fill="currentColor" />
        </svg>
      );
  }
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

function InboxIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M2.2 9.2 3.8 3.2h8.4l1.6 6v3.6a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V9.2Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path
        d="M2.2 9.2h3.4l1 1.8h2.8l1-1.8h3.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function KeyboardIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="1.6"
        y="3.6"
        width="12.8"
        height="8.8"
        rx="1.6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M4.2 6.5h1M7.5 6.5h1M10.8 6.5h1M5.2 9.6h5.6"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  );
}

function HelpIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="8"
        cy="8"
        r="6.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path
        d="M6.2 6.3a1.9 1.9 0 0 1 3.7.4c0 1.3-1.9 1.6-1.9 2.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
      <circle cx="8" cy="11.7" r="0.8" fill="currentColor" />
    </svg>
  );
}

function WelcomeIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2l1.3 3.2L12.5 6.5l-3.2 1.3L8 11l-1.3-3.2L3.5 6.5l3.2-1.3zM12.5 10.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PaletteIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path
        d="M8 2a6 6 0 1 0 0 12h1.2a1.4 1.4 0 0 0 1-2.4 1.3 1.3 0 0 1 1-2.2h1.3A2.5 2.5 0 0 0 14 7.1 6 6 0 0 0 8 2z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <circle cx="5.5" cy="6.5" r="0.8" fill="currentColor" />
      <circle cx="8" cy="4.8" r="0.8" fill="currentColor" />
      <circle cx="10.7" cy="6.4" r="0.8" fill="currentColor" />
      <circle cx="5.6" cy="9.7" r="0.8" fill="currentColor" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle
        cx="7"
        cy="7"
        r="4.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M10.4 10.4L13.8 13.8"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

function RailToggleIcon({ collapsed }: { collapsed: boolean }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect
        x="2"
        y="2.5"
        width="12"
        height="11"
        rx="1.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.3" />
      <path
        d={collapsed ? "M8.8 6l2 2-2 2" : "M10.8 6l-2 2 2 2"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
