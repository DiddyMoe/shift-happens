import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  Navigate,
  NavLink,
  Route,
  Routes,
  useLocation,
} from "react-router";
import { Popover } from "./Popover";
import { trapDialogFocus } from "./lib/dialogFocus";
import { errorText } from "./lib/recordFeedback";
import { HelpContent, HelpQuickReference } from "./HelpContent";
import { applyTheme, rememberTheme, rememberedTheme } from "./lib/theme";
import {
  getThemeDefinition,
  isThemePreference,
  THEMES,
  type ThemePreference,
} from "./lib/themes";
import { Backup } from "./Backup";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { WelcomeModal } from "./WelcomeModal";
import { CommandPalette } from "./CommandPalette";
import {
  getSettings,
  readCommandResult,
  updateManagerSetting,
  type SettingValue,
} from "./lib/ipc";
import {
  legacyRoutes,
  managerRoutes,
  navGroups,
  utilityKeys,
  type ManagerRoute,
  type ManagerRouteKey,
} from "./routes";
import type { StartupReport } from "./lib/startup";

// Keep the schedule and startup recovery path immediately available.
const AllSchedules = lazy(() =>
  import("./AllSchedules").then((module) => ({ default: module.AllSchedules })),
);
const Holidays = lazy(() =>
  import("./Holidays").then((module) => ({ default: module.Holidays })),
);
const Settings = lazy(() =>
  import("./Settings").then((module) => ({ default: module.Settings })),
);
const About = lazy(() =>
  import("./About").then((module) => ({ default: module.About })),
);
const AvailabilityPto = lazy(() =>
  import("./AvailabilityPto").then((module) => ({
    default: module.AvailabilityPto,
  })),
);
const Employees = lazy(() =>
  import("./Employees").then((module) => ({ default: module.Employees })),
);
const PositionsCoverage = lazy(() =>
  import("./PositionsCoverage").then((module) => ({
    default: module.PositionsCoverage,
  })),
);
const ShiftTemplates = lazy(() =>
  import("./ShiftTemplates").then((module) => ({
    default: module.ShiftTemplates,
  })),
);

const SIDEBAR_KEY = "shifthappens.sidebarCollapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_KEY) === "true";
  } catch {
    return false;
  }
}

function saveCollapsed(collapsed: boolean) {
  try {
    window.localStorage.setItem(SIDEBAR_KEY, String(collapsed));
  } catch {
    // Convenience preference only.
  }
}

function NotFoundPage() {
  return (
    <section className="page page-narrow" aria-labelledby="page-title">
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">This screen does not exist</h1>
          <p className="page-lede">
            Choose a screen from the navigation sidebar or return to Schedule.
          </p>
        </div>
      </header>
      <Link className="btn btn-primary" to="/">
        Go to Schedule
      </Link>
    </section>
  );
}

/** Old screen addresses, merged into Schedule, open the matching plan or dialog there. */
function LegacyRedirect({ path }: { path: (typeof legacyRoutes)[number] }) {
  const { search } = useLocation();
  const old = new URLSearchParams(search);
  const next = new URLSearchParams();
  const id = old.get("id");
  if (id) next.set("id", id);
  const assignment = old.get("assignment");
  if (path === "/schedule-editor" && assignment)
    next.set("assignment", assignment);
  if (path === "/validation") next.set("open", "issues");
  if (path === "/generate-schedule") next.set("open", "generate");
  const query = next.toString();
  return <Navigate replace to={query ? `/?${query}` : "/"} />;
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
}: {
  keys: readonly ManagerRouteKey[];
  collapsed: boolean;
  scheduleBadge?: { openShifts: number; errors: number } | undefined;
}) {
  return keys.map((key) => {
    const route = managerRoutes.find((item) => item.key === key);
    const badgeCount =
      route?.key === "schedule" && scheduleBadge
        ? scheduleBadge.errors > 0
          ? scheduleBadge.errors
          : scheduleBadge.openShifts
        : 0;
    const badgeTone =
      route?.key === "schedule" && scheduleBadge && scheduleBadge.errors > 0
        ? "is-error"
        : "is-warn";
    return (
      route && (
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
            {!collapsed && badgeCount > 0 && (
              <span
                className={`nav-badge ${badgeTone}`}
                title={
                  scheduleBadge && scheduleBadge.errors > 0
                    ? `${scheduleBadge.errors} blocking errors`
                    : `${scheduleBadge?.openShifts ?? 0} open shifts`
                }
              >
                {badgeCount}
              </span>
            )}
            {collapsed && badgeCount > 0 && (
              <span
                className={`nav-badge-dot ${badgeTone}`}
                aria-hidden="true"
              />
            )}
          </NavLink>
        </li>
      )
    );
  });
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

// Preferences apply immediately. Serialize writes per setting so a late
// response cannot replace a more recent choice or announce it as saved.
function preferenceWriter(key: "theme_preference" | "welcome_completed") {
  let revision: number | undefined;
  let sequence = 0;
  let pending = Promise.resolve();
  async function refreshRevision() {
    const settings = readCommandResult(await getSettings());
    const current = settings.find((setting) => setting.key === key);
    if (!current) throw new Error("This preference could not be loaded.");
    return current.revision;
  }
  return {
    initialize(initial: number) {
      if (sequence) return false;
      revision = initial;
      return true;
    },
    save(
      value: SettingValue,
      saved: () => void,
      failed: (error: unknown) => void,
    ) {
      const ticket = ++sequence;
      pending = pending
        .then(async () => {
          if (ticket !== sequence) return;
          let result = await updateManagerSetting(
            key,
            value,
            revision ?? (await refreshRevision()),
          );
          if (result.status === "stale_revision" && ticket === sequence) {
            result = await updateManagerSetting(
              key,
              value,
              await refreshRevision(),
            );
          }
          revision = readCommandResult(result).revision;
          if (ticket === sequence) saved();
        })
        .catch((error: unknown) => {
          if (ticket === sequence) failed(error);
        });
    },
  };
}

export function App({ startup }: { startup: StartupReport }) {
  const main = useRef<HTMLElement>(null);
  const help = useRef<HTMLDialogElement>(null);
  const { pathname } = useLocation();

  const [themeError, setThemeError] = useState("");
  const [theme, setTheme] = useState<ThemePreference>(rememberedTheme);
  const [themeWriter] = useState(() => preferenceWriter("theme_preference"));
  const [welcomeCompleted, setWelcomeCompleted] = useState<boolean>(true);
  const [welcomeWriter] = useState(() => preferenceWriter("welcome_completed"));
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const welcomeAutoChecked = useRef(false);

  const [operationNotice, setOperationNotice] = useState("");
  const [themeToast, setThemeToast] = useState("");
  const [userCollapsed, setUserCollapsed] = useState(readCollapsed);
  const [dockOpen, setDockOpen] = useState(false);
  const [manualDockToggle, setManualDockToggle] = useState(false);
  const [foldWidth, setFoldWidth] = useState(
    () =>
      window.matchMedia("(min-width:1080px) and (max-width:1380px)").matches,
  );
  const autoFolded = dockOpen && foldWidth && !manualDockToggle;
  const sidebarCollapsed = userCollapsed || autoFolded;
  useEffect(() => {
    const mq = window.matchMedia("(min-width:1080px) and (max-width:1380px)");
    const resize = () => setFoldWidth(mq.matches);
    function dock(event: Event) {
      const open = (event as CustomEvent<boolean>).detail;
      setDockOpen(open);
      if (!open) setManualDockToggle(false);
    }
    mq.addEventListener("change", resize);
    window.addEventListener("shifthappens:dock-state", dock);
    return () => {
      mq.removeEventListener("change", resize);
      window.removeEventListener("shifthappens:dock-state", dock);
    };
  }, []);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const themeDialog = useRef<HTMLDialogElement>(null);
  const [scheduleBadge, setScheduleBadge] = useState<{
    openShifts: number;
    errors: number;
  }>({ openShifts: 0, errors: 0 });

  useEffect(() => {
    function onBadge(event: Event) {
      const detail = (
        event as CustomEvent<{ openShifts: number; errors: number }>
      ).detail;
      if (detail) setScheduleBadge(detail);
    }
    window.addEventListener("shifthappens:schedule-badge", onBadge);
    return () =>
      window.removeEventListener("shifthappens:schedule-badge", onBadge);
  }, []);

  const toggleSidebar = useCallback(() => {
    const next = !sidebarCollapsed;
    if (dockOpen) setManualDockToggle(true);
    setUserCollapsed(next);
    saveCollapsed(next);
  }, [sidebarCollapsed, dockOpen]);
  useEffect(() => {
    let canceled = false;
    void getSettings()
      .then(readCommandResult)
      .then((settings) => {
        if (canceled) return;
        setThemeError("");
        const themeSetting = settings.find(
          (setting) => setting.key === "theme_preference",
        );
        if (themeSetting && themeWriter.initialize(themeSetting.revision)) {
          if (
            themeSetting.value?.kind === "string" &&
            isThemePreference(themeSetting.value.value)
          ) {
            setTheme(themeSetting.value.value);
            rememberTheme(themeSetting.value.value);
          }
        }
        const welcomeSetting = settings.find(
          (setting) => setting.key === "welcome_completed",
        );
        if (
          welcomeSetting &&
          welcomeWriter.initialize(welcomeSetting.revision)
        ) {
          const done =
            welcomeSetting.value?.kind === "boolean"
              ? welcomeSetting.value.value
              : true;
          setWelcomeCompleted(done);
          if (!welcomeAutoChecked.current) {
            welcomeAutoChecked.current = true;
            if (!done || startup.classification === "new_database") {
              setWelcomeOpen(true);
            }
          }
        }
      })
      .catch((error: unknown) => {
        if (!canceled)
          setThemeError(`Could not load preferences. ${errorText(error)}`);
      });
    return () => {
      canceled = true;
    };
  }, [themeWriter, welcomeWriter, startup.classification]);

  useEffect(() => {
    applyTheme(theme);
    if (theme !== "system") return;
    const query = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => applyTheme("system");
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [theme]);

  const selectTheme = useCallback(
    (next: ThemePreference) => {
      setTheme(next);
      applyTheme(next);
      setThemeToast("");
      themeWriter.save(
        { kind: "string", value: next },
        () => {
          rememberTheme(next);
          setThemeError("");
          setThemeToast(`${getThemeDefinition(next).name} theme saved`);
        },
        (error) =>
          setThemeError(`Could not save this theme. ${errorText(error)}`),
      );
    },
    [themeWriter],
  );

  useEffect(() => {
    if (!themeToast) return;
    const timer = window.setTimeout(() => setThemeToast(""), 2200);
    return () => window.clearTimeout(timer);
  }, [themeToast]);

  const persistWelcomeCompleted = useCallback(
    (completed: boolean) => {
      setWelcomeCompleted(completed);
      welcomeWriter.save(
        { kind: "boolean", value: completed },
        () => {},
        (error) =>
          setOperationNotice(
            `Could not save the welcome preference. ${errorText(error)}`,
          ),
      );
    },
    [welcomeWriter],
  );

  const handleCloseWelcome = useCallback(
    (markCompleted: boolean) => {
      setWelcomeOpen(false);
      if (markCompleted && !welcomeCompleted) {
        void persistWelcomeCompleted(true);
      }
    },
    [persistWelcomeCompleted, welcomeCompleted],
  );

  useEffect(() => {
    function completed(event: Event) {
      const { origin, status, message } = (
        event as CustomEvent<{
          command: string;
          origin: string;
          status: string;
          id: string | null;
          message: string | null;
        }>
      ).detail;
      // A change finished after you moved to another screen: say how it went.
      if (origin === window.location.hash) return;
      if (status === "success")
        setOperationNotice("A change you started on another screen was saved.");
      else if (
        status === "failure" ||
        status === "blocked" ||
        status === "validation_error" ||
        status === "stale_revision"
      )
        setOperationNotice(
          `A change you started on another screen wasn't saved.${message ? ` ${message}` : ""}`,
        );
    }
    window.addEventListener("shifthappens:operation", completed);
    return () =>
      window.removeEventListener("shifthappens:operation", completed);
  }, []);

  useLayoutEffect(() => {
    const route = managerRoutes.find((item) => item.path === pathname);
    // Old addresses redirect to Schedule; titling them so avoids a flash.
    const legacy = legacyRoutes.some((path) => path === pathname);
    document.title = `${route?.label ?? (legacy ? "Schedule" : "Page not found")} · Shift Happens`;
    main.current?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
  }, [pathname]);

  const [helpOpen, setHelpOpen] = useState(false);
  function openHelp() {
    if (help.current && !help.current.open) {
      help.current.showModal();
      setHelpOpen(true);
    }
  }
  const openWelcome = useCallback(() => {
    if (help.current?.open) help.current.close();

    setCmdkOpen(false);
    setWelcomeOpen(true);
  }, []);

  const onGlobalKeydown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (event.key === "F1") {
      event.preventDefault();
      openHelp();
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setCmdkOpen((open) => !open);
      } else if (key === "b") {
        const target = event.target as HTMLElement | null;
        if (
          target?.closest(
            "input, textarea, select, [contenteditable='true'], dialog[open]",
          )
        )
          return;
        event.preventDefault();
        toggleSidebar();
      }
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onGlobalKeydown);
    return () => window.removeEventListener("keydown", onGlobalKeydown);
  }, []);

  const screens: Record<ManagerRoute["key"], ReactNode> = {
    schedule: <ScheduleWorkspace />,
    schedules: <AllSchedules />,
    employees: <Employees />,
    availability_pto: <AvailabilityPto />,
    shift_templates: <ShiftTemplates />,
    positions_coverage: <PositionsCoverage />,
    holidays: <Holidays />,
    backup: <Backup startup={startup} />,
    settings: (
      <Settings
        theme={theme}
        onSelectTheme={selectTheme}
        welcomeCompleted={welcomeCompleted}
        onToggleWelcomeOnStartup={(showOnStartup) =>
          void persistWelcomeCompleted(!showOnStartup)
        }
        onOpenWelcome={openWelcome}
      />
    ),
    about: <About startup={startup} />,
  };

  const activeThemeDef = getThemeDefinition(theme);

  return (
    <>
      <div
        className={`app-shell${sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}
      >
        <button
          type="button"
          className="skip-link"
          onClick={() => main.current?.focus()}
        >
          Skip to main content
        </button>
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
              aria-label={
                sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
              }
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
            onClick={() => setCmdkOpen(true)}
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
                  />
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
                <button
                  type="button"
                  className="menu-item"
                  onClick={openWelcome}
                >
                  <WelcomeIcon />
                  <span style={{ marginLeft: 8 }}>Welcome Guide</span>
                </button>
                <hr className="menu-sep" />
                <NavLink to="/about" className="menu-item">
                  <NavIcon routeKey="about" />
                  <span style={{ marginLeft: 8 }}>
                    About · v{__APP_VERSION__}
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
                <h2 id="theme-title">Choose a theme</h2>
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => themeDialog.current?.close()}
                >
                  Done
                </button>
              </div>
              <div className="theme-modal-grid">
                {THEMES.map((def) => (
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
                    <small>{def.badge ?? def.category}</small>
                  </button>
                ))}
              </div>
            </dialog>
          </div>
        </aside>

        <main
          id="main-content"
          ref={main}
          tabIndex={-1}
          className="main-content"
        >
          {(themeError || operationNotice) && (
            <div className="shell-notices">
              {themeError && (
                <p className="notice notice-error" role="alert">
                  <span>
                    {themeError}{" "}
                    <Link to="/settings?tab=appearance">Review Settings</Link>
                  </span>
                </p>
              )}
              {operationNotice && (
                <div className="notice notice-info" role="status">
                  <p>{operationNotice}</p>
                  <button
                    className="btn btn-sm"
                    type="button"
                    onClick={() => setOperationNotice("")}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </div>
          )}
          <Routes>
            {managerRoutes.map((route) => (
              <Route
                key={route.key}
                path={route.path}
                element={
                  <Suspense
                    key={route.key}
                    fallback={<p role="status">Loading {route.label}…</p>}
                  >
                    {screens[route.key]}
                  </Suspense>
                }
              />
            ))}
            {legacyRoutes.map((path) => (
              <Route
                key={path}
                path={path}
                element={<LegacyRedirect path={path} />}
              />
            ))}
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
          {themeToast && (
            <div className="shell-toast" role="status" aria-live="polite">
              {themeToast}
            </div>
          )}
        </main>
      </div>

      <WelcomeModal
        open={welcomeOpen}
        theme={theme}
        onSelectTheme={selectTheme}
        onClose={handleCloseWelcome}
      />

      <CommandPalette
        open={cmdkOpen}
        onClose={() => setCmdkOpen(false)}
        onOpenWelcome={openWelcome}
        onOpenHelp={openHelp}
        onToggleSidebar={toggleSidebar}
        onSelectTheme={selectTheme}
        currentTheme={theme}
      />

      <dialog
        ref={help}
        closedby="any"
        className="help-dialog"
        aria-labelledby="help-title"
        onKeyDown={trapDialogFocus}
        onClose={() => setHelpOpen(false)}
      >
        <header className="help-header">
          <h2 id="help-title">Help</h2>
          <div className="cluster">
            <button type="button" className="btn" onClick={() => openWelcome()}>
              Open Welcome Guide
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => window.print()}
            >
              Print quick reference
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => help.current?.close()}
            >
              Close
            </button>
          </div>
        </header>
        {helpOpen && (
          <HelpContent
            onNavigate={() => help.current?.close()}
            onOpenWelcome={openWelcome}
          />
        )}
        <HelpQuickReference />
      </dialog>
    </>
  );
}
