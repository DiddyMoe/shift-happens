import { LoadError } from "./RecordControls";
import { ThemeCard } from "./components/ThemeCard";
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { routeByKey, shortcuts, welcomeTourAreas } from "./lib/appManifest";
import { useAnnouncement } from "./lib/announce";
import { trapDialogFocus } from "./lib/dialogFocus";
import { useAsyncQuery } from "./hooks/useCommandQuery";
import { loadSetupStatus } from "./lib/setup";
import {
  getThemeDefinition,
  THEMES,
  WELCOME_CURATED_THEME_IDS,
  type ThemePreference,
} from "./lib/themes";

interface WelcomeModalProps {
  open: boolean;
  theme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
  onNavigate: () => void;
  onClose: (markCompleted: boolean) => void;
}

const STEPS = [
  { id: 1, label: "Welcome & theme" },
  { id: 2, label: "Workspace tour" },
  { id: 3, label: "Setup checklist" },
  { id: 4, label: "Shortcuts & start" },
] as const;

export function WelcomeModal({
  open,
  theme,
  onSelectTheme,
  onNavigate,
  onClose,
}: WelcomeModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [step, setStep] = useState<number>(1);

  const {
    currentData: setupItems,
    error: setupError,
    reload,
  } = useAsyncQuery(open ? "setup" : null, loadSetupStatus);
  useAnnouncement(
    open && step === 3 && !setupError && setupItems === null
      ? "Checking setup progress…"
      : null,
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    const titleEl =
      dialogRef.current?.querySelector<HTMLElement>("#welcome-title");
    titleEl?.focus();
  }, [step, open]);

  function jumpTo(path: string) {
    onClose(true);
    onNavigate();
    void navigate(path);
  }

  const readyCount = setupItems
    ? setupItems.filter((item) => item.state === "ok").length
    : 0;
  const totalCount = setupItems?.length ?? 0;
  const progressPct = totalCount
    ? Math.round((readyCount / totalCount) * 100)
    : 0;

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="welcome-dialog"
      aria-labelledby="welcome-title"
      onKeyDown={trapDialogFocus}
      onCancel={(event) => {
        event.preventDefault();
        onClose(false);
      }}
      // However the guide was closed, it opens on the first step next time.
      onClose={() => setStep(1)}
    >
      {open && (
        <div className="welcome-shell">
          <header className="welcome-top">
            <nav className="welcome-stepper" aria-label="Welcome guide steps">
              {STEPS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="welcome-step-btn"
                  aria-current={step === item.id ? "step" : undefined}
                  onClick={() => setStep(item.id)}
                >
                  <span className="welcome-step-num">{item.id}</span>
                  <span>{item.label}</span>
                </button>
              ))}
            </nav>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => onClose(true)}
            >
              Skip intro
            </button>
          </header>

          <div ref={bodyRef} className="welcome-body">
            {step === 1 && (
              <div className="welcome-pane">
                <div className="welcome-hero">
                  <img
                    src="./icon.svg"
                    alt=""
                    width="36"
                    height="36"
                    className="welcome-icon"
                  />
                  <div>
                    <h2 id="welcome-title" tabIndex={-1}>
                      Welcome to Shift Happens
                    </h2>
                    <p className="welcome-lede">
                      Build clear, fair hospital staff schedules right on this
                      computer. Everything stays private and offline, with no
                      cloud accounts. Ready-to-use shifts, positions, and
                      holidays are already loaded for you.
                    </p>
                  </div>
                </div>

                <section
                  className="panel-quiet welcome-theme-box"
                  aria-labelledby="welcome-theme-heading"
                >
                  <div className="welcome-theme-head">
                    <h3 id="welcome-theme-heading">
                      Choose a comfortable color theme
                    </h3>
                    <p className="field-help">
                      Click any theme below to preview and save it immediately.
                      All {THEMES.length} themes—including high-contrast and
                      additional dark and light palettes—are available anytime
                      from the theme button at the bottom of the menu on the
                      left.
                    </p>
                  </div>
                  <div className="welcome-theme-grid">
                    {WELCOME_CURATED_THEME_IDS.map((id) => (
                      <ThemeCard
                        key={id}
                        theme={getThemeDefinition(id)}
                        selected={theme === id}
                        onSelect={onSelectTheme}
                      />
                    ))}
                  </div>
                </section>
              </div>
            )}

            {step === 2 && (
              <div className="welcome-pane">
                <div>
                  <h2 id="welcome-title" tabIndex={-1}>
                    How Shift Happens is organized
                  </h2>
                  <p className="welcome-lede">
                    Four areas, in the order they appear in the menu on the
                    left. Choose a page to open it.
                  </p>
                </div>
                <div className="welcome-tour-grid">
                  {welcomeTourAreas.map((area) => (
                    <article key={area.id} className="welcome-tour-card">
                      <h3>{area.title}</h3>
                      <p>{area.summary}</p>
                      <div className="welcome-tour-routes">
                        {area.routeKeys.map((key) => (
                          <button
                            key={key}
                            type="button"
                            className="tag welcome-route-chip"
                            onClick={() => jumpTo(routeByKey[key].path)}
                          >
                            {routeByKey[key].label} →
                          </button>
                        ))}
                      </div>
                    </article>
                  ))}
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="welcome-pane">
                <div>
                  <h2 id="welcome-title" tabIndex={-1}>
                    Your live setup checklist
                  </h2>
                  <p className="welcome-lede">
                    Common shifts, positions, weekly needs, and holidays are
                    already filled in. Finish what is left below before you
                    build your first draft.
                  </p>
                </div>

                {setupError ? (
                  <LoadError message={setupError} onRetry={reload} />
                ) : setupItems === null ? (
                  <p className="status-line">Checking setup progress…</p>
                ) : (
                  <>
                    <div className="welcome-progress">
                      <div className="welcome-progress-bar" aria-hidden="true">
                        <div
                          className="welcome-progress-fill"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <span className="welcome-progress-label">
                        {readyCount} of {totalCount} ready
                      </span>
                    </div>
                    <ul className="welcome-checklist">
                      {setupItems.map((item) => (
                        <li key={item.key} className="welcome-check-row">
                          <div className="welcome-check-copy">
                            <div className="cluster">
                              <span
                                className={
                                  item.state === "ok"
                                    ? "tag tag-ok"
                                    : item.state === "blocking"
                                      ? "tag tag-danger"
                                      : "tag tag-warn"
                                }
                              >
                                {item.tag}
                              </span>
                              <strong>{item.title}</strong>
                            </div>
                            <p className="field-help">{item.detail}</p>
                          </div>
                          <button
                            type="button"
                            className={
                              item.state === "ok"
                                ? "btn btn-sm"
                                : "btn btn-primary btn-sm"
                            }
                            onClick={() => jumpTo(item.path)}
                          >
                            {item.state === "ok" ? "Review" : "Set up"}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}

            {step === 4 && (
              <div className="welcome-pane">
                <div>
                  <h2 id="welcome-title" tabIndex={-1}>
                    You&rsquo;re ready to schedule
                  </h2>
                  <p className="welcome-lede">
                    Keep these keyboard shortcuts nearby to move quickly. You
                    can open this welcome guide again anytime from{" "}
                    <strong>Help</strong>.
                  </p>
                </div>

                <div className="welcome-shortcuts">
                  {shortcuts.slice(0, 6).map((item) => (
                    <div key={item.keys} className="welcome-shortcut-row">
                      <span>{item.action}</span>
                      <kbd>{item.keys}</kbd>
                    </div>
                  ))}
                </div>

                <div className="welcome-start-actions">
                  {setupItems?.some(
                    (i) => i.key === "employees" && i.state !== "ok",
                  ) ? (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => jumpTo(routeByKey.employees.path)}
                      >
                        Add your staff
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => jumpTo(routeByKey.schedule.path)}
                      >
                        Go to Schedule
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => jumpTo(routeByKey.schedule.path)}
                      >
                        Go to Schedule
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => jumpTo(routeByKey.employees.path)}
                      >
                        Review staff
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>

          <footer className="welcome-footer">
            <span className="fine-print">
              Step {step} of {STEPS.length} · Open again anytime from Help
            </span>
            <div className="cluster">
              {step > 1 && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => setStep((s) => Math.max(1, s - 1))}
                >
                  Back
                </button>
              )}
              {step < STEPS.length ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStep((s) => Math.min(STEPS.length, s + 1))}
                >
                  Continue
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => onClose(true)}
                >
                  Finish
                </button>
              )}
            </div>
          </footer>
        </div>
      )}
    </dialog>
  );
}
