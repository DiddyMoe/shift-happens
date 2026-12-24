import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigate,
} from "react-router";
import { AppRail } from "./AppRail";
import { Sidebar } from "./Sidebar";
import { onAppEvent } from "./lib/appEvents";
import { readPreference, writePreference } from "./lib/preferences";
import { isTypingTarget, trapDialogFocus } from "./lib/dialogFocus";
import { errorText } from "./lib/recordFeedback";
import { useAnnouncement } from "./lib/announce";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { HelpContent, HelpQuickReference } from "./HelpContent";
import {
  applyTheme,
  CIRCADIAN_AUTO_KEY,
  circadianThemeForNow,
  followTheme,
  rememberTheme,
  rememberedTheme,
  startingTheme,
} from "./lib/theme";
import {
  getThemeDefinition,
  isThemePreference,
  type ThemePreference,
} from "./lib/themes";
import { Backup } from "./Backup";
import { ScheduleWorkspace } from "./schedule/ScheduleWorkspace";
import { WelcomeModal } from "./WelcomeModal";
import { CommandPalette } from "./CommandPalette";
import {
  CommandActionsContext,
  type CommandActions,
} from "./typeIt/commandActions";
import { openTypeIt } from "./typeIt/opener";
import { InboxPage } from "./InboxPage";
import { LoadingLine } from "./components/LoadingLine";
import { ShortcutHud } from "./components/ShortcutHud";
import { ThemeDialog } from "./components/ThemeDialog";
import { useLayoutPreference } from "./lib/layout";
import {
  EMPTY_ATTENTION,
  loadAttentionSummary,
  type AttentionSummary,
} from "./lib/attentionSignals";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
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
  routeByKey,
  type ManagerRoute,
} from "./lib/appManifest";
import { SetupLayout } from "./setup/SetupLayout";
import type { RestoreOutcome, StartupReport } from "./lib/startup";

const SIDEBAR_KEY = "shifthappens.sidebarCollapsed";
// The rail folds on narrow windows, and on mid-width windows while the dock is open.
const NARROW_QUERY = "(max-width: 960px)";
const FOLD_WIDTH_QUERY = "(min-width:1080px) and (max-width:1380px)";

/** How a restore went. It was confirmed on the Backup page, but the restart
 *  that applies it opens another screen. */
function restoreNotice(outcome: RestoreOutcome | null) {
  if (!outcome) return "";
  const file = outcome.source_name ?? "a backup";
  return outcome.status === "abandoned"
    ? `The restore from ${file} could not be applied. Your data was not changed.`
    : `Restored from ${file}. See the Backup page for details.`;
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
            Choose a screen from the navigation or return to Schedule.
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
  /** performance.now() when the current screen opened. */
  const screenOpened = useRef(0);
  const help = useRef<HTMLDialogElement>(null);
  const themeDialog = useRef<HTMLDialogElement>(null);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const layout = useLayoutPreference();

  const [themeError, setThemeError] = useState("");
  const [theme, setTheme] = useState<ThemePreference>(() => startingTheme());
  const [themeWriter] = useState(() => preferenceWriter("theme_preference"));
  const [welcomeCompleted, setWelcomeCompleted] = useState<boolean>(true);
  const [welcomeWriter] = useState(() => preferenceWriter("welcome_completed"));
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const welcomeAutoChecked = useRef(false);

  const [operationNotice, setOperationNotice] = useState(() =>
    restoreNotice(startup.restore),
  );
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
  const [attention, setAttention] = useState<AttentionSummary>(EMPTY_ATTENTION);
  const [attentionLoading, setAttentionLoading] = useState(false);
  const today = useLocalToday();
  const attentionRequest = useRef(0);
  // The last summary shown, for the sections a later load can't read.
  const latestAttention = useRef(EMPTY_ATTENTION);
  const attentionTimer = useRef(0);
  // Only the newest load may update the summary or end the loading state.
  const loadAttention = useCallback(() => {
    window.clearTimeout(attentionTimer.current);
    const request = ++attentionRequest.current;
    void loadAttentionSummary(today, latestAttention.current)
      .then((next) => {
        if (request !== attentionRequest.current) return;
        latestAttention.current = next;
        setAttention(next);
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
  // Where Ctrl+I goes back to from the Inbox.
  const beforeInbox = useRef<string>(routeByKey.schedule.path);
  useEffect(() => {
    if (pathname !== routeByKey.inbox.path)
      beforeInbox.current = pathname + search;
  }, [pathname, search]);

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

  useEffect(() => followTheme(theme), [theme]);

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
    return onAppEvent(
      "operation",
      ({ command, id, origin, started, status, message }) => {
        // Theme and Welcome Guide choices are saved here, not by a screen, and
        // a failure to save one is reported above.
        if (
          command === "update_manager_setting" &&
          (id === "theme_preference" || id === "welcome_completed")
        )
          return;
        // A change finished after you left its screen: say how it went, even if
        // you have come back, because the screen that started it is gone.
        // The part after "?" is a tab or filter of the same screen.
        const screen = (hash: string) => hash.split("?")[0];
        if (
          screen(origin) === screen(window.location.hash) &&
          // Backup reports its own earlier backups.
          (started >= screenOpened.current ||
            command === "create_manual_backup")
        )
          return;
        // Checking a backup saves nothing, and the question it leads to was
        // on the screen that is gone.
        if (command === "stage_database_restore") {
          if (status === "requires_confirmation")
            setOperationNotice(
              "The backup you were checking can be restored. Choose it again on the Backup page.",
            );
          else if (status !== "canceled")
            setOperationNotice(
              `The backup check you started earlier failed.${message ? ` ${message}` : ""}`,
            );
          return;
        }
        const exporting = command.startsWith("export_");
        const subject = exporting
          ? "An export"
          : command === "create_manual_backup"
            ? "A backup"
            : "A change";
        if (status === "success")
          setOperationNotice(`${subject} you started earlier was saved.`);
        // Only a backup or an export writes a file you chose.
        else if (status === "requires_overwrite")
          setOperationNotice(
            `${subject} you started earlier stopped because the file you chose already exists. No file was written. ${exporting ? "Export the schedule" : "Start the backup"} again to replace the file or choose another name.`,
          );
        else if (
          status === "failure" ||
          status === "blocked" ||
          status === "validation_error" ||
          status === "stale_revision"
        )
          setOperationNotice(
            `${subject} you started earlier wasn't saved.${message ? ` ${message}` : ""}`,
          );
      },
    );
  }, []);

  useLayoutEffect(() => {
    const route = managerRoutes.find((item) => item.path === pathname);
    // Old addresses redirect to Schedule; titling them so avoids a flash.
    const legacy = legacyRoutes.some((path) => path === pathname);
    document.title = `${route?.label ?? (legacy ? "Schedule" : "Page not found")} · Shift Happens`;
    main.current?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
    screenOpened.current = performance.now();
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

  const focusAfterRender = useFocusAfterRender();
  // These dialogs stay open when the screen changes, so a jump closes them.
  const closeShellDialogs = useCallback(() => {
    help.current?.close();
    themeDialog.current?.close();
    setShortcutsOpen(false);
    setCmdkOpen(false);
    setWelcomeOpen(false);
    // A dialog opened over another one returns focus into that one, which has
    // closed too. A jump within the same screen would leave focus nowhere.
    focusAfterRender(() => main.current, true);
  }, [focusAfterRender]);
  const commandActions = useMemo<CommandActions>(
    () => ({
      onNavigate: closeShellDialogs,
      onOpenWelcome: openWelcome,
      onOpenHelp: openHelp,
      onToggleSidebar: layout === "classic" ? toggleSidebar : null,
      onSelectTheme: selectTheme,
      currentTheme: theme,
    }),
    [
      closeShellDialogs,
      openWelcome,
      openHelp,
      layout,
      toggleSidebar,
      selectTheme,
      theme,
    ],
  );
  const openInbox = useCallback(
    () => void navigate(routeByKey.inbox.path),
    [navigate],
  );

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
        if (!openTypeIt()) setCmdkOpen((open) => !open);
      } else if (key === "i") {
        // A dialog keeps its own keys, and leaving would drop what it holds.
        if (
          isTypingTarget(event.target) ||
          (event.target instanceof Element &&
            event.target.closest("dialog[open]"))
        )
          return;
        event.preventDefault();
        if (pathname === routeByKey.inbox.path)
          void navigate(beforeInbox.current);
        else openInbox();
      } else if (key === "b") {
        if (layout !== "classic" || isTypingTarget(event.target)) return;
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
    schedule: (
      <CommandActionsContext value={commandActions}>
        <ScheduleWorkspace />
      </CommandActionsContext>
    ),
    inbox: (
      <InboxPage
        summary={attention}
        loading={attentionLoading}
        onRefresh={refreshAttention}
      />
    ),
    schedules: <AllSchedules />,
    employees: <Employees />,
    availability_pto: <AvailabilityPto />,
    shift_templates: (
      <SetupLayout>
        <ShiftTemplates />
      </SetupLayout>
    ),
    positions_coverage: <PositionsCoverage />,
    holidays: (
      <SetupLayout>
        <Holidays />
      </SetupLayout>
    ),
    backup: (
      <SetupLayout>
        <Backup startup={startup} />
      </SetupLayout>
    ),
    settings: (
      <SetupLayout>
        <Settings
          theme={theme}
          onSelectTheme={selectTheme}
          welcomeCompleted={welcomeCompleted}
          onToggleWelcomeOnStartup={(showOnStartup) =>
            void persistWelcomeCompleted(!showOnStartup)
          }
          onOpenWelcome={openWelcome}
        />
      </SetupLayout>
    ),
    about: (
      <SetupLayout>
        <About startup={startup} />
      </SetupLayout>
    ),
  };
  const shellActions = {
    openQuickJump: () => {
      if (!openTypeIt()) setCmdkOpen(true);
    },
    attention,
    openHelp,
    openShortcuts: () => setShortcutsOpen(true),
    openWelcome,
    openTheme: () => themeDialog.current?.showModal(),
    theme,
    circadianAuto,
  };

  return (
    <>
      <div
        className={`app-shell${layout === "new" ? " is-rail" : sidebarCollapsed ? " is-sidebar-collapsed" : ""}`}
      >
        <button
          type="button"
          className="skip-link"
          onClick={() => main.current?.focus()}
        >
          Skip to main content
        </button>
        {layout === "new" ? (
          <AppRail {...shellActions} />
        ) : (
          <Sidebar
            {...shellActions}
            sidebarCollapsed={sidebarCollapsed}
            toggleSidebar={toggleSidebar}
            openInbox={openInbox}
          />
        )}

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
                    onClick={(event) => {
                      focusNearestHeading(event);
                      setOperationNotice("");
                    }}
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
                        <LoadingLine text={`Loading ${route.label}…`} />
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
        onNavigate={closeShellDialogs}
        onClose={handleCloseWelcome}
      />

      <CommandPalette
        open={cmdkOpen}
        onClose={closeCommandPalette}
        actions={commandActions}
      />

      <ThemeDialog
        dialogRef={themeDialog}
        theme={theme}
        circadianAuto={circadianAuto}
        onToggleCircadianAuto={toggleCircadianAuto}
        selectTheme={selectTheme}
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
        {helpOpen && <HelpContent onNavigate={closeShellDialogs} />}
        <HelpQuickReference />
      </dialog>
    </>
  );
}
