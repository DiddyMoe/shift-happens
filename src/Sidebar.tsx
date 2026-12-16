import { useEffect, useRef, useState } from "react";
import { NavLink } from "react-router";
import { Popover } from "./Popover";
import { onAppEvent, type ScheduleBadge } from "./lib/appEvents";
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
  openWelcome,
  theme,
  selectTheme,
}: {
  sidebarCollapsed: boolean;
  toggleSidebar: () => void;
  openQuickJump: () => void;
  openTriage: () => void;
  attention: AttentionSummary;
  openHelp: () => void;
  openWelcome: () => void;
  theme: ThemePreference;
  selectTheme: (theme: ThemePreference) => void;
}) {
  const themeDialog = useRef<HTMLDialogElement>(null);
  const activeThemeDef = getThemeDefinition(theme);
  const [scheduleBadge, setScheduleBadge] = useState<ScheduleBadge>({
    openShifts: 0,
    errors: 0,
  });
  useEffect(
    () =>
      onAppEvent("schedule-badge", (next) =>
        setScheduleBadge((badge) =>
          badge.openShifts === next.openShifts && badge.errors === next.errors
            ? badge
            : next,
        ),
      ),
    [],
  );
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
        title="Quick Jump (Ctrl+K)"
        aria-label="Quick Jump"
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
            ? `${attention.totalCount} operational items need attention (Ctrl+I)`
            : "Morning Triage — All caught up (Ctrl+I)"
        }
        aria-label={
          attention.totalCount > 0
            ? `${attention.totalCount} need attention, open triage`
            : "All caught up, open triage"
        }
      >
        <AttentionIcon hasItems={attention.totalCount > 0} />
        {!sidebarCollapsed && (
          <>
            <span className="sidebar-attention-label">
              {attention.totalCount > 0
                ? `${attention.totalCount} need attention`
                : "All caught up"}
            </span>
            <kbd>Ctrl+I</kbd>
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
              <NavItems
                keys={group.keys}
                collapsed={sidebarCollapsed}
                scheduleBadge={scheduleBadge}
                attention={attention}
              />
            </ul>
          </div>
        ))}
        <ul className="nav-list nav-utility">
          <NavItems
            keys={utilityKeys}
            collapsed={sidebarCollapsed}
            attention={attention}
          />
        </ul>
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-utility-dock">
          <button
            type="button"
            className="nav-link sidebar-dock-btn"
            onClick={() => themeDialog.current?.showModal()}
            aria-haspopup="dialog"
            aria-label={`Choose theme, currently ${activeThemeDef.name}`}
            title={`Theme: ${activeThemeDef.name}`}
          >
            <PaletteIcon />
            {!sidebarCollapsed && (
              <span className="nav-label">{activeThemeDef.name}</span>
            )}
          </button>
          <Popover
            label={<HelpIcon />}
            className="nav-link sidebar-dock-icon"
            ariaLabel="Help, Welcome Guide, and About"
            title="Help, Welcome Guide & About (F1)"
            panelLabel="Help and app info"
            panelClassName="menu sidebar-help-popover"
          >
            <button type="button" className="menu-item" onClick={openHelp}>
              <HelpIcon />
              <span style={{ marginLeft: 8, flex: 1 }}>
                Help &amp; Quick Reference
              </span>
              <kbd>F1</kbd>
            </button>
            <button type="button" className="menu-item" onClick={openWelcome}>
              <WelcomeIcon />
              <span style={{ marginLeft: 8 }}>Welcome Guide</span>
            </button>
            <hr className="menu-sep" />
            <NavLink to="/about" className="menu-item">
              <NavIcon routeKey="about" />
              <span style={{ marginLeft: 8 }}>About · v{__APP_VERSION__}</span>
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
            <h2 id="theme-title">Choose a theme</h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => themeDialog.current?.close()}
            >
              Done
            </button>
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
                      <button
                        key={def.id}
                        type="button"
                        className="theme-pop-item"
                        aria-pressed={theme === def.id}
                        onClick={() => selectTheme(def.id)}
                        title={def.description}
                      >
                        <span className="theme-bars" aria-hidden="true">
                          {def.swatches.map((color, i) => (
                            <span key={i} style={{ background: color }} />
                          ))}
                        </span>
                        <strong>
                          {def.name} {theme === def.id && "✓"}
                        </strong>
                        <small>{def.badge ?? def.description}</small>
                      </button>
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
  scheduleBadge,
  attention,
}: {
  keys: readonly ManagerRouteKey[];
  collapsed: boolean;
  scheduleBadge?: ScheduleBadge;
  attention?: AttentionSummary;
}) {
  return keys.map((key) => {
    const route = routeByKey[key];
    let badgeCount = 0;
    let badgeTone: "is-error" | "is-warn" | "is-info" = "is-warn";
    let badgeTitle = "";
    let showDotOnly = false;

    if (route.key === "schedule" && scheduleBadge) {
      badgeCount =
        scheduleBadge.errors > 0
          ? scheduleBadge.errors
          : scheduleBadge.openShifts;
      badgeTone = scheduleBadge.errors > 0 ? "is-error" : "is-warn";
      badgeTitle =
        scheduleBadge.errors > 0
          ? `${scheduleBadge.errors} blocking ${scheduleBadge.errors === 1 ? "error" : "errors"}`
          : scheduleBadge.openShifts > 0
            ? `${scheduleBadge.openShifts} open ${scheduleBadge.openShifts === 1 ? "shift" : "shifts"}`
            : "";
    } else if (route.key === "availability_pto" && attention) {
      badgeCount = attention.pendingPto.length;
      badgeTone = "is-warn";
      badgeTitle =
        badgeCount > 0
          ? `${badgeCount} pending PTO ${badgeCount === 1 ? "request" : "requests"}`
          : "";
    } else if (route.key === "schedules" && attention) {
      const dueCount = attention.dueDrafts.length;
      const pubCount = attention.awaitingPublication.length;
      badgeCount = dueCount + pubCount;
      badgeTone = dueCount > 0 ? "is-warn" : "is-info";
      badgeTitle = [
        dueCount > 0 ? `${dueCount} due soon` : "",
        pubCount > 0 ? `${pubCount} awaiting publication` : "",
      ]
        .filter(Boolean)
        .join(" · ");
    } else if (route.key === "backup" && attention?.backupStale) {
      showDotOnly = true;
      badgeTone = "is-warn";
      badgeTitle = attention.backupLastFailed
        ? "Last backup failed"
        : attention.backupNeverSaved
          ? "No backup saved yet"
          : `Last backup ${attention.backupAgeDays} days ago`;
    }

    return (
      <li key={route.key}>
        <NavLink
          to={route.path}
          end
          title={collapsed ? route.label : undefined}
          aria-label={
            collapsed
              ? badgeTitle
                ? `${route.label}, ${badgeTitle}`
                : route.label
              : undefined
          }
          className={({ isActive }) => `nav-link${isActive ? " active" : ""}`}
        >
          <NavIcon routeKey={route.key} />
          {!collapsed && <span className="nav-label">{route.label}</span>}
          {!collapsed && badgeCount > 0 && (
            <span className={`nav-badge ${badgeTone}`} title={badgeTitle}>
              {badgeCount}
            </span>
          )}
          {!collapsed && showDotOnly && (
            <span
              className={`nav-inline-dot ${badgeTone}`}
              role="img"
              title={badgeTitle}
              aria-label={badgeTitle}
            />
          )}
          {collapsed && (badgeCount > 0 || showDotOnly) && (
            <span className={`nav-badge-dot ${badgeTone}`} aria-hidden="true" />
          )}
        </NavLink>
      </li>
    );
  });
}

function AttentionIcon({ hasItems }: { hasItems: boolean }) {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      {hasItems ? (
        <>
          <circle
            cx="8"
            cy="8"
            r="3"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.35"
          />
          <path
            d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.7 3.7l1.1 1.1M11.2 11.2l1.1 1.1M12.3 3.7l-1.1 1.1M4.8 11.2l-1.1 1.1"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <circle
            cx="8"
            cy="8"
            r="6"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
          />
          <path
            d="M5.4 8.2 7.2 10l3.5-3.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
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
