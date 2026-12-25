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
import { onAppEvent } from "./lib/appEvents";
import { readPreference, writePreference } from "./lib/preferences";
import { isTypingTarget } from "./lib/dialogFocus";
import { errorText } from "./lib/recordFeedback";
import { useAnnouncement } from "./lib/announce";
import { focusNearestHeading } from "./lib/focusNearestHeading";
import { HelpContent, HelpQuickReference } from "./HelpContent";
import {
  applyTheme,
  CIRCADIAN_AUTO_KEY,
  circadianThemeForNow,
  followTheme,
  PENDING_FIRST_LAUNCH_THEME_KEY,
  rememberTheme,
  rememberedTheme,
  startingTheme,
  useCircadianSchedule,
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
import { ModalDialog } from "./components/ModalDialog";
import { ShortcutHud } from "./components/ShortcutHud";
import { StatusRail } from "./components/StatusRail";
import { ThemeDialog } from "./components/ThemeDialog";
import { cycleRailMode, useRailMode } from "./lib/layout";
import { setShellToast } from "./lib/shellStatus";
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
  const screenOpened = useRef(0);
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const railMode = useRailMode();
  const circadianSchedule = useCircadianSchedule();

  const [themeError, setThemeError] = useState("");
  const [theme, setTheme] = useState<ThemePreference>(() => startingTheme());
  const [themeWriter] = useState(() => preferenceWriter("theme_preference"));
  const [welcomeCompleted, setWelcomeCompleted] = useState<boolean>(true);
  const [welcomeWriter] = useState(() => preferenceWriter("welcome_completed"));
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [welcomeInitialStep, setWelcomeInitialStep] = useState(1);
  const [helpOpen, setHelpOpen] = useState(false);
  const [helpTopic, setHelpTopic] = useState<string | null>(null);
  const [themeOpen, setThemeOpen] = useState(false);
  const welcomeAutoChecked = useRef(false);

  const [operationNotice, setOperationNotice] = useState(() =>
    restoreNotice(startup.restore),
  );
  const [themeToast, setThemeToast] = useState("");
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [circadianAuto, setCircadianAuto] = useState(
    () => readPreference(CIRCADIAN_AUTO_KEY) === "true",
  );
  const [cmdkOpen, setCmdkOpen] = useState(false);
  const [attention, setAttention] = useState<AttentionSummary>(EMPTY_ATTENTION);
  const [attentionLoading, setAttentionLoading] = useState(false);
  const today = useLocalToday();
  const attentionRequest = useRef(0);
  const latestAttention = useRef(EMPTY_ATTENTION);
  const attentionTimer = useRef(0);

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

  const beforeInbox = useRef<string>(routeByKey.schedule.path);
  useEffect(() => {
    if (pathname !== routeByKey.inbox.path)
      beforeInbox.current = pathname + search;
  }, [pathname, search]);

  useEffect(() => {
    loadAttention();
    const unsubscribe = onAppEvent(
      "operation",
      ({ command, changesRecords, status }) => {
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

  const handleCycleRail = useCallback(() => {
    const next = cycleRailMode();
    const names = {
      icon: "Compact navigation rail",
      expanded: "Wide navigation rail",
      auto: "Auto-hide navigation rail (hover left edge to reveal)",
    };
    setThemeToast(names[next]);
  }, []);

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
          // Persist any theme chosen on FirstLaunch before SQLite existed so
          // the seeded "dark" default does not overwrite the user's pick.
          const pendingFirstLaunch = readPreference(
            PENDING_FIRST_LAUNCH_THEME_KEY,
          );
          if (pendingFirstLaunch && isThemePreference(pendingFirstLaunch)) {
            writePreference(PENDING_FIRST_LAUNCH_THEME_KEY, "");
            if (readPreference(CIRCADIAN_AUTO_KEY) !== "true") {
              setTheme(pendingFirstLaunch);
              applyTheme(pendingFirstLaunch);
            }
            rememberTheme(pendingFirstLaunch);
            themeWriter.save(
              { kind: "string", value: pendingFirstLaunch },
              () => setThemeError(""),
              () => {},
            );
          } else if (
            themeSetting.value?.kind === "string" &&
            isThemePreference(themeSetting.value.value)
          ) {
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
            const fromFirstLaunch =
              readPreference("shifthappens.skipInitialWelcome") === "true";
            if (fromFirstLaunch) {
              writePreference("shifthappens.skipInitialWelcome", "false");
              if (!done) {
                // Theme was already picked on FirstLaunch, so start the tour on Step 2.
                setWelcomeInitialStep(2);
                setWelcomeOpen(true);
              }
            } else if (!done) {
              setWelcomeInitialStep(1);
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

  const setCircadianMode = useCallback(
    (next: boolean) => {
      if (next === circadianAuto) return;
      setCircadianAuto(next);
      writePreference(CIRCADIAN_AUTO_KEY, String(next));
      const target = next
        ? circadianThemeForNow(circadianSchedule)
        : rememberedTheme();
      setTheme(target);
      applyTheme(target);
      const fmt = (h: number) => `${String(h).padStart(2, "0")}:00`;
      setThemeToast(
        next
          ? `Auto shift lighting active (${fmt(circadianSchedule.dayHour)} Day · ${fmt(circadianSchedule.duskHour)} Dusk · ${fmt(circadianSchedule.nightHour)} Night)`
          : "Auto shift lighting off",
      );
    },
    [circadianAuto, circadianSchedule],
  );

  const toggleCircadianAuto = useCallback(() => {
    setCircadianMode(!circadianAuto);
  }, [circadianAuto, setCircadianMode]);

  useEffect(() => {
    if (!circadianAuto) return;
    const sync = () => setTheme(circadianThemeForNow(circadianSchedule));
    sync();
    const timer = window.setInterval(sync, 5 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, [circadianAuto, circadianSchedule]);

  useEffect(() => {
    if (!themeToast) {
      setShellToast(null);
      return;
    }
    setShellToast({ text: themeToast, tone: "ok" });
    const timer = window.setTimeout(() => setThemeToast(""), 3200);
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
        if (
          command === "update_manager_setting" &&
          (id === "theme_preference" || id === "welcome_completed")
        )
          return;
        const screen = (hash: string) => hash.split("?")[0];
        if (
          screen(origin) === screen(window.location.hash) &&
          (started >= screenOpened.current ||
            command === "create_manual_backup")
        )
          return;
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
    const legacy = legacyRoutes.some((path) => path === pathname);
    let label: string =
      route?.label ?? (legacy ? "Schedule" : "Page not found");
    if (pathname === routeByKey.settings.path) {
      const tab = new URLSearchParams(search).get("tab");
      label = tab === "appearance" ? "Appearance" : "Rules";
    }
    document.title = `${label} · Shift Happens`;
    main.current?.focus({ preventScroll: true });
    if (main.current) main.current.scrollTop = 0;
    screenOpened.current = performance.now();
  }, [pathname, search]);

  const openHelp = useCallback((topic?: string) => {
    setHelpTopic(typeof topic === "string" && topic ? topic : null);
    setHelpOpen(true);
  }, []);
  const closeCommandPalette = useCallback(() => setCmdkOpen(false), []);
  const openWelcome = useCallback(() => {
    setHelpOpen(false);
    setCmdkOpen(false);
    setWelcomeInitialStep(1);
    setWelcomeOpen(true);
  }, []);
  const openTheme = useCallback(() => {
    setCmdkOpen(false);
    setThemeOpen(true);
  }, []);
  const openShortcuts = useCallback(() => {
    setCmdkOpen(false);
    setShortcutsOpen(true);
  }, []);

  const focusAfterRender = useFocusAfterRender();
  const closeShellDialogs = useCallback(() => {
    setHelpOpen(false);
    setThemeOpen(false);
    setShortcutsOpen(false);
    setCmdkOpen(false);
    setWelcomeOpen(false);
    focusAfterRender(() => main.current, true);
  }, [focusAfterRender]);

  const commandActions = useMemo<CommandActions>(
    () => ({
      onNavigate: closeShellDialogs,
      onOpenWelcome: openWelcome,
      onOpenHelp: openHelp,
      onOpenTheme: openTheme,
      onOpenShortcuts: openShortcuts,
      onCycleRail: handleCycleRail,
      onToggleCircadianAuto: toggleCircadianAuto,
      circadianAuto,
      onSelectTheme: selectTheme,
      currentTheme: theme,
    }),
    [
      closeShellDialogs,
      openWelcome,
      openHelp,
      openTheme,
      openShortcuts,
      handleCycleRail,
      toggleCircadianAuto,
      circadianAuto,
      selectTheme,
      theme,
    ],
  );

  const openInbox = useCallback(
    () => void navigate(routeByKey.inbox.path),
    [navigate],
  );

  const openQuickJump = useCallback(() => {
    if (!openTypeIt()) setCmdkOpen(true);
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
      !event.altKey
    ) {
      if (shortcutsOpen) {
        const target = event.target;
        const inEmptySearch =
          target instanceof HTMLInputElement && target.value.trim() === "";
        const inInput =
          target instanceof HTMLInputElement ||
          target instanceof HTMLTextAreaElement;
        if (!inInput || inEmptySearch) {
          event.preventDefault();
          setShortcutsOpen(false);
        }
        return;
      }
      if (!isTypingTarget(event.target)) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
      return;
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === "k") {
        event.preventDefault();
        if (!openTypeIt()) setCmdkOpen((open) => !open);
      } else if (key === "i") {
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
        if (isTypingTarget(event.target)) return;
        event.preventDefault();
        handleCycleRail();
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
    positions_coverage: (
      <SetupLayout>
        <PositionsCoverage />
      </SetupLayout>
    ),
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
          circadianAuto={circadianAuto}
          onToggleCircadianAuto={toggleCircadianAuto}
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

  return (
    <>
      <div className={`app-shell is-rail is-rail-${railMode}`}>
        <button
          type="button"
          className="skip-link"
          onClick={() => main.current?.focus()}
        >
          Skip to main content
        </button>

        <div className="app-shell-body">
          <AppRail
            railMode={railMode}
            onCycleRail={handleCycleRail}
            openQuickJump={openQuickJump}
            attention={attention}
            openHelp={openHelp}
            openShortcuts={openShortcuts}
            openWelcome={openWelcome}
            openTheme={openTheme}
            theme={theme}
            circadianAuto={circadianAuto}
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
                  <div className="notice notice-error is-dismissible">
                    <p>
                      {themeError}{" "}
                      <Link to="/settings?tab=appearance">Review settings</Link>
                    </p>
                    <button
                      className="btn btn-sm btn-quiet"
                      type="button"
                      onClick={(event) => {
                        focusNearestHeading(event);
                        setThemeError("");
                      }}
                    >
                      Dismiss
                    </button>
                  </div>
                )}
                {operationNotice && (
                  <div className="notice notice-info is-dismissible">
                    <p>{operationNotice}</p>
                    <button
                      className="btn btn-sm btn-quiet"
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
          </main>
        </div>

        <StatusRail
          attention={attention}
          theme={theme}
          circadianAuto={circadianAuto}
        />
      </div>

      <WelcomeModal
        open={welcomeOpen}
        initialStep={welcomeInitialStep}
        theme={theme}
        circadianAuto={circadianAuto}
        onToggleCircadianAuto={setCircadianMode}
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
        open={themeOpen}
        onClose={() => setThemeOpen(false)}
        theme={theme}
        circadianAuto={circadianAuto}
        onToggleCircadianAuto={toggleCircadianAuto}
        selectTheme={selectTheme}
        onCustomizeHours={() => {
          setThemeOpen(false);
          void navigate("/settings?tab=appearance");
        }}
      />

      {shortcutsOpen && <ShortcutHud onClose={() => setShortcutsOpen(false)} />}

      {helpOpen && (
        <ModalDialog
          busy={false}
          onClose={() => {
            setHelpOpen(false);
            setHelpTopic(null);
          }}
          className="help-dialog"
          aria-labelledby="help-title"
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
                onClick={() => {
                  setHelpOpen(false);
                  setHelpTopic(null);
                }}
              >
                Close
              </button>
            </div>
          </header>
          <HelpContent
            initialTopic={helpTopic}
            onNavigate={closeShellDialogs}
          />
          <HelpQuickReference />
        </ModalDialog>
      )}
    </>
  );
}
