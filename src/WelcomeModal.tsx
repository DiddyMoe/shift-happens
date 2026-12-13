import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { routeByKey, shortcuts, welcomeTourAreas } from "./lib/appManifest";
import { trapDialogFocus } from "./lib/dialogFocus";
import { loadSetupStatus, type SetupItem } from "./lib/setup";
import {
  getThemeDefinition,
  WELCOME_CURATED_THEME_IDS,
  type ThemePreference,
} from "./lib/themes";

interface WelcomeModalProps {
  open: boolean;
  theme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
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
  onClose,
}: WelcomeModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const [step, setStep] = useState<number>(1);

  useEffect(() => {
    if (!open) return;
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
    const titleEl =
      dialogRef.current?.querySelector<HTMLElement>("#welcome-title");
    titleEl?.focus();
  }, [step, open]);
  const [setupItems, setSetupItems] = useState<readonly SetupItem[] | null>(
    null,
  );
  const [setupError, setSetupError] = useState("");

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
    let active = true;
    void loadSetupStatus()
      .then((items) => {
        if (active) {
          setSetupItems(items);
          setSetupError("");
        }
      })
      .catch(() => {
        if (active) {
          setSetupError(
            "Setup status will appear once your data finishes loading.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [open]);

  function finishAndClose() {
    setStep(1);
    onClose(true);
  }

  function jumpTo(path: string) {
    setStep(1);
    onClose(true);
    void navigate(path);
  }

  const readyCount = setupItems
    ? setupItems.filter((item) => item.state === "ok").length
    : 0;
  const totalCount = setupItems ? setupItems.length : 5;
  const progressPct = Math.round((readyCount / totalCount) * 100);

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="welcome-dialog"
      aria-labelledby="welcome-title"
      onKeyDown={trapDialogFocus}
      onCancel={(event) => {
        event.preventDefault();
        finishAndClose();
      }}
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
              onClick={finishAndClose}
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
                      computer. Everything stays private and offline—no cloud
                      accounts, no patient information, and ready-to-use shift
                      templates, positions, and holidays are already loaded for
                      you.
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
                      All 19 themes—including high-contrast and additional dark
                      and light palettes—are available anytime in{" "}
                      <strong>Settings</strong>.
                    </p>
                  </div>
                  <div className="welcome-theme-grid">
                    {WELCOME_CURATED_THEME_IDS.map((id) => {
                      const def = getThemeDefinition(id);
                      const selected = theme === id;
                      return (
                        <button
                          key={id}
                          type="button"
                          className={`theme-card${selected ? " is-active" : ""}`}
                          aria-pressed={selected}
                          onClick={() => onSelectTheme(id)}
                        >
                          <div
                            className="theme-card-mini-ui"
                            style={{ background: def.swatches[0] }}
                            aria-hidden="true"
                          >
                            <div
                              className="theme-mini-rail"
                              style={{ background: def.swatches[0] }}
                            >
                              <span
                                className="theme-mini-bar"
                                style={{ background: def.swatches[3] }}
                              />
                              <span
                                className="theme-mini-bar is-dim"
                                style={{ background: def.swatches[2] }}
                              />
                              <span
                                className="theme-mini-bar is-dim"
                                style={{ background: def.swatches[2] }}
                              />
                            </div>
                            <div
                              className="theme-mini-board"
                              style={{ background: def.swatches[1] }}
                            >
                              <div className="theme-mini-head">
                                <span
                                  className="theme-mini-title"
                                  style={{ background: def.swatches[2] }}
                                />
                                <span
                                  className="theme-mini-cta"
                                  style={{ background: def.swatches[3] }}
                                />
                              </div>
                              <div className="theme-mini-magnets">
                                <span style={{ background: "#dbeafe" }} />
                                <span style={{ background: "#ccfbf1" }} />
                                <span style={{ background: "#fde68a" }} />
                              </div>
                            </div>
                          </div>
                          <div className="theme-card-meta">
                            <strong>{def.name}</strong>
                            {def.badge && (
                              <span className="tag">{def.badge}</span>
                            )}
                          </div>
                          <span className="theme-card-desc">
                            {def.description}
                          </span>
                        </button>
                      );
                    })}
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
                    Every area below matches your current navigation sidebar so
                    you always know where to manage staff, rules, and schedules.
                  </p>
                </div>
                <div className="welcome-tour-grid">
                  {welcomeTourAreas.map((area) => (
                    <article key={area.id} className="welcome-tour-card">
                      <h3>{area.title}</h3>
                      <p>{area.summary}</p>
                      <div className="welcome-tour-routes">
                        {area.routeKeys.map((key) => (
                          <span key={key} className="tag">
                            {routeByKey[key].label}
                          </span>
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
                    Shift Happens pre-loads common shift templates, positions,
                    daily coverage, and holidays. Finish any remaining items
                    below before generating your first draft.
                  </p>
                </div>

                {setupError ? (
                  <p className="notice notice-info">{setupError}</p>
                ) : setupItems === null ? (
                  <p className="status-line" role="status">
                    Checking setup progress…
                  </p>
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
                    can reopen this Welcome Guide anytime from{" "}
                    <strong>Settings → Welcome &amp; System</strong> or the
                    sidebar footer.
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
                </div>
              </div>
            )}
          </div>

          <footer className="welcome-footer">
            <span className="fine-print">
              Step {step} of {STEPS.length} · Reopen anytime in Settings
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
                  onClick={finishAndClose}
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
