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
import { Link, Navigate, Route, Routes, useLocation } from "react-router";
import { Sidebar } from "./Sidebar";
import { onAppEvent } from "./lib/appEvents";
import { readPreference, writePreference } from "./lib/preferences";
import { isTypingTarget, trapDialogFocus } from "./lib/dialogFocus";
import { errorText } from "./lib/recordFeedback";
import { useAnnouncement } from "./lib/announce";
import { HelpContent, HelpQuickReference } from "./HelpContent";
import { applyTheme, rememberTheme, rememberedTheme } from "./lib/theme";
import {
  getThemeDefinition,
  isThemePreference,
  type ThemePreference,
} from "./lib/themes";
import { Backup } from "./Backup";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { WelcomeModal } from "./WelcomeModal";
import { CommandPalette } from "./CommandPalette";
import { MorningTriage } from "./MorningTriage";
import { ShortcutHud } from "./components/ShortcutHud";
import {
  EMPTY_ATTENTION,
  loadAttentionSummary,
  type AttentionSummary,
} from "./lib/attentionSignals";
import { useLocalToday } from "./hooks/useLocalToday";
import {
  getSettings,
  readCommandResult,
  updateManagerSetting,
  type SettingValue,
} from "./lib/ipc";
import {
  legacyRoutes,
  managerRoutes,
  type ManagerRoute,
} from "./lib/appManifest";
import type { StartupReport } from "./lib/startup";

const SIDEBAR_KEY = "shifthappens.sidebarCollapsed";
const CIRCADIAN_AUTO_KEY = "shifthappens.circadianAuto";
// The rail folds on narrow windows, and on mid-width windows while the dock is open.
const NARROW_QUERY = "(max-width: 960px)";
const FOLD_WIDTH_QUERY = "(min-width:1080px) and (max-width:1380px)";

function circadianThemeForNow(): ThemePreference {
  const hour = new Date().getHours();
  if (hour >= 7 && hour < 17) return "clinical-calm";
  if (hour >= 17 && hour < 20) return "paper-sepia";
  return "dark";
}

// Keep the schedule and startup recovery path immediately available.
const AllSchedules = lazy(() =>
  import("./AllSchedules").then((module) => ({ default: module.AllSchedules })),
);
const Holidays = lazy(() =>
  import("./holidays/HolidaysPage").then((module) => ({
    default: module.Holidays,
  })),
);
const Settings = lazy(() =>
  import("./Settings").then((module) => ({ default: module.Settings })),
);
const About = lazy(() =>
  import("./About").then((module) => ({ default: module.About })),
);
const AvailabilityPto = lazy(() =>
  import("./availability/AvailabilityPtoPage").then((module) => ({
    default: module.AvailabilityPto,
  })),
);
const Employees = lazy(() =>
  import("./employees/EmployeesPage").then((module) => ({
    default: module.Employees,
  })),
);
const PositionsCoverage = lazy(() =>
  import("./PositionsCoverage").then((module) => ({
    default: module.PositionsCoverage,
  })),
);
const ShiftTemplates = lazy(() =>
  import("./shift-templates/ShiftTemplatesPage").then((module) => ({
    default: module.ShiftTemplates,
  })),
);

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
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [circadianAuto, setCircadianAuto] = useState(
    () => readPreference(CIRCADIAN_AUTO_KEY) === "true",
  );
  // #26: Default Canvas-First Board Layout — when on the Schedule Board ("/")
  // and the user has not explicitly pinned the sidebar open, collapse the rail
  // automatically so >88% of the viewport belongs to the roster grid.
  const [userCollapsed, setUserCollapsed] = useState<boolean | null>(() => {
    const saved = readPreference(SIDEBAR_KEY);
    if (saved === "true") return true;
    if (saved === "false") return false;
    return null;
  });
  const [dockOpen, setDockOpen] = useState(false);
  const [manualDockToggle, setManualDockToggle] = useState(false);
  const [narrow, setNarrow] = useState(
    () => window.matchMedia(NARROW_QUERY).matches,
  );
  const [foldWidth, setFoldWidth] = useState(
    () => window.matchMedia(FOLD_WIDTH_QUERY).matches,
  );
  const boardCanvasDefault = pathname === "/" && userCollapsed === null;
  const autoFolded =
    (((dockOpen && foldWidth) || (narrow && pathname === "/")) &&
      !manualDockToggle) ||
    boardCanvasDefault;
  const sidebarCollapsed = userCollapsed === true || autoFolded;
  useEffect(() => {
    const mq = window.matchMedia(FOLD_WIDTH_QUERY);
    const compact = window.matchMedia(NARROW_QUERY);
    function resizeRail() {
      setNarrow(compact.matches);
      setManualDockToggle(false);
    }
    const resize = () => setFoldWidth(mq.matches);
    const unsubscribe = onAppEvent("dock-state", (open) => {
      setDockOpen(open);
      if (!open && !compact.matches) setManualDockToggle(false);
    });
    mq.addEventListener("change", resize);
    compact.addEventListener("change", resizeRail);

    return () => {
      mq.removeEventListener("change", resize);
      compact.removeEventListener("change", resizeRail);
      unsubscribe();
    };
  }, []);
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [triageOpen, setTriageOpen] = useState(false);
  const [attention, setAttention] = useState<AttentionSummary>(EMPTY_ATTENTION);
  const [attentionLoading, setAttentionLoading] = useState(false);
  const today = useLocalToday();
  const attentionRequest = useRef(0);
  const attentionTimer = useRef(0);
  // Only the newest load may update the summary or end the loading state.
  const loadAttention = useCallback(() => {
    window.clearTimeout(attentionTimer.current);
    const request = ++attentionRequest.current;
    void loadAttentionSummary(today)
      .then((next) => {
        if (request === attentionRequest.current) setAttention(next);
      })
      .catch(() => {})
      .finally(() => {
        if (request === attentionRequest.current) setAttentionLoading(false);
      });
  }, [today]);
  const refreshAttention = useCallback(() => {
    setAttentionLoading(true);
    loadAttention();
  }, [loadAttention]);
  const openTriage = useCallback(() => {
    refreshAttention();
    setTriageOpen(true);
  }, [refreshAttention]);

  useEffect(() => {
    loadAttention();
    // Every data-changed follows a successful operation with changesRecords.
    const unsubscribe = onAppEvent(
      "operation",
      ({ command, changesRecords, status }) => {
        // Backups don't change records, but they change the backup reminder.
        if (
          (changesRecords && status === "success") ||
          command === "create_manual_backup"
        ) {
          window.clearTimeout(attentionTimer.current);
          attentionTimer.current = window.setTimeout(loadAttention, 220);
        }
      },
    );
    return () => {
      window.clearTimeout(attentionTimer.current);
      unsubscribe();
    };
  }, [loadAttention]);
  const toggleSidebar = useCallback(() => {
    const next = !sidebarCollapsed;
    if (dockOpen || narrow) setManualDockToggle(true);
    setUserCollapsed(next);
    writePreference(SIDEBAR_KEY, String(next));
  }, [sidebarCollapsed, dockOpen, narrow]);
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
            // Auto shift lighting owns the shown theme while it is on. Read
            // the stored flag, not state, so a toggle during the load counts.
            if (readPreference(CIRCADIAN_AUTO_KEY) !== "true")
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
            // The first launch already seeds this preference as false.
            // The startup report stays "new" across WebView reloads.
            if (!done) {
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
  }, [themeWriter, welcomeWriter]);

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
      setCircadianAuto(false);
      writePreference(CIRCADIAN_AUTO_KEY, "false");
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

  const toggleCircadianAuto = useCallback(() => {
    const next = !circadianAuto;
    setCircadianAuto(next);
    writePreference(CIRCADIAN_AUTO_KEY, String(next));
    // Turning auto off goes back to the saved theme right away.
    const target = next ? circadianThemeForNow() : rememberedTheme();
    setTheme(target);
    applyTheme(target);
    setThemeToast(
      next
        ? "Auto shift lighting active (07:00 Day · 17:00 Dusk · 20:00 Night)"
        : "",
    );
  }, [circadianAuto]);

  useEffect(() => {
    if (!circadianAuto) return;
    // The theme effect above applies the change.
    const sync = () => setTheme(circadianThemeForNow());
    sync();
    const timer = window.setInterval(sync, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [circadianAuto]);

  useEffect(() => {
    if (!themeToast) return;
    const timer = window.setTimeout(() => setThemeToast(""), 2200);
    return () => window.clearTimeout(timer);
  }, [themeToast]);
  useAnnouncement(themeToast);
  useAnnouncement(themeError, "assertive");
  useAnnouncement(operationNotice);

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
    return onAppEvent("operation", ({ origin, status, message }) => {
      // A change finished after you moved to another screen: say how it went.
      // The part after "?" is a tab or filter of the same screen.
      const screen = (hash: string) => hash.split("?")[0];
      if (screen(origin) === screen(window.location.hash)) return;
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
    });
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
  const openHelp = useCallback(() => {
    if (help.current && !help.current.open) {
      help.current.showModal();
      setHelpOpen(true);
    }
  }, []);
  const closeCommandPalette = useCallback(() => setCmdkOpen(false), []);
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
    if (
      event.key === "?" &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey &&
      !isTypingTarget(event.target)
    ) {
      event.preventDefault();
      setShortcutsOpen((open) => !open);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        setCmdkOpen((open) => !open);
      } else if (key === "i") {
        const dialog =
          event.target instanceof Element
            ? event.target.closest("dialog[open]")
            : null;
        // Inside the triage sheet, Ctrl+I closes it the way Escape does.
        if (dialog?.classList.contains("triage-sheet")) {
          event.preventDefault();
          dialog.dispatchEvent(new Event("cancel", { cancelable: true }));
          return;
        }
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        if (triageOpen) setTriageOpen(false);
        else openTriage();
      } else if (key === "b") {
        if (isTypingTarget(event.target)) return;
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
        <Sidebar
          sidebarCollapsed={sidebarCollapsed}
          toggleSidebar={toggleSidebar}
          openQuickJump={() => setCmdkOpen(true)}
          openTriage={openTriage}
          attention={attention}
          openHelp={openHelp}
          openShortcuts={() => setShortcutsOpen(true)}
          openWelcome={openWelcome}
          theme={theme}
          circadianAuto={circadianAuto}
          onToggleCircadianAuto={toggleCircadianAuto}
          selectTheme={selectTheme}
        />

        <main
          id="main-content"
          ref={main}
          tabIndex={-1}
          className="main-content"
        >
          {(themeError || operationNotice) && (
            <div className="shell-notices">
              {themeError && (
                <p className="notice notice-error">
                  <span>
                    {themeError}{" "}
                    <Link to="/settings?tab=appearance">Review settings</Link>
                  </span>
                </p>
              )}
              {operationNotice && (
                <div className="notice notice-info">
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
                    fallback={
                      <div className="page">
                        <p className="status-line" role="status">
                          Loading {route.label}…
                        </p>
                      </div>
                    }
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
          {themeToast && <div className="shell-toast">{themeToast}</div>}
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
        onClose={closeCommandPalette}
        onOpenTriage={openTriage}
        onOpenWelcome={openWelcome}
        onOpenHelp={openHelp}
        onToggleSidebar={toggleSidebar}
        onSelectTheme={selectTheme}
        currentTheme={theme}
      />

      <MorningTriage
        open={triageOpen}
        summary={attention}
        loading={attentionLoading}
        onRefresh={refreshAttention}
        onClose={() => setTriageOpen(false)}
      />

      {shortcutsOpen && <ShortcutHud onClose={() => setShortcutsOpen(false)} />}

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
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => openWelcome()}
            >
              Welcome guide
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => window.print()}
            >
              Print quick reference
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => help.current?.close()}
            >
              Close
            </button>
          </div>
        </header>
        {helpOpen && <HelpContent onNavigate={() => help.current?.close()} />}
        <HelpQuickReference />
      </dialog>
    </>
  );
}
