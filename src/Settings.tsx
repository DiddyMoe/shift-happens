import { Activity, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { ThemeCard } from "./components/ThemeCard";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useAnnouncement } from "./lib/announce";
import { getSettings, type SettingView, type ThemePreference } from "./lib/ipc";
import { applyRailMode, useRailMode, type RailMode } from "./lib/layout";
import {
  DEFAULT_CIRCADIAN_SCHEDULE,
  setCircadianSchedule,
  useCircadianSchedule,
} from "./lib/theme";
import {
  getThemeDefinition,
  THEME_CATEGORIES,
  THEMES,
  type ThemeDefinition,
} from "./lib/themes";
import { DirtyPageGuard, HowItWorks, LoadError } from "./RecordControls";
import {
  openRules,
  ruleRows,
  type RuleDrafts,
  type RuleRows,
} from "./rules/ruleDrafts";
import { RulesPage } from "./RulesPage";

const systemFacts: Partial<Record<SettingView["key"], string>> = {
  local_workplace_time_policy: "Clock times",
  local_date_format: "Date format",
  local_time_format: "Time format",
  local_datetime_format: "Date and time format",
};

function factValue({ key, value }: SettingView): string {
  if (value === null) return "Not set";
  if (key === "local_workplace_time_policy" && value.value === "wall_clock")
    return "As scheduled, with no daylight-saving shift";
  return String(value.value);
}

type SettingsTab = "rules" | "appearance" | "welcome";
type AppearanceSection = "themes" | "workspace" | "welcome";
type ThemeFilter = "all" | "light" | "dark" | "accessibility";
type CvdSimMode = "none" | "deuteranopia" | "protanopia" | "grayscale";

const SETTINGS_TABS: readonly SettingsTab[] = [
  "rules",
  "appearance",
  "welcome",
];

const RAIL_CHOICES: readonly {
  value: RailMode;
  name: string;
  detail: string;
}[] = [
  {
    value: "icon",
    name: "Compact rail",
    detail:
      "76px icon-and-label rail on the left. Best balance of space and clarity.",
  },
  {
    value: "expanded",
    name: "Wide rail",
    detail:
      "212px navigation bar with full labels, active theme name, and keyboard hints.",
  },
  {
    value: "auto",
    name: "Auto-hide canvas",
    detail:
      "Tucks the rail into the left edge until you hover or focus it, giving 99% width to 6-week schedules.",
  },
];

const themeFilters: readonly (readonly [ThemeFilter, string])[] = [
  ["all", `All (${THEMES.length})`],
  ["light", "Light"],
  ["dark", "Dark"],
  ["accessibility", "Accessibility"],
];

function passesFilter(theme: ThemeDefinition, filter: ThemeFilter): boolean {
  switch (filter) {
    case "all":
      return true;
    case "accessibility":
      return theme.category === "Accessibility";
    default:
      return theme.colorScheme === filter || theme.colorScheme === "system";
  }
}

function fmtHour(h: number) {
  return `${String(h).padStart(2, "0")}:00`;
}

/** Polar arc path on a 24-hour circadian dial (00:00 at top, clockwise). */
function ringArc(
  cx: number,
  cy: number,
  r: number,
  startHour: number,
  endHour: number,
) {
  const span = (((endHour - startHour) % 24) + 24) % 24 || 24;
  const a0 = (startHour / 24) * Math.PI * 2 - Math.PI / 2;
  const a1 = ((startHour + span) / 24) * Math.PI * 2 - Math.PI / 2;
  const x0 = cx + r * Math.cos(a0);
  const y0 = cy + r * Math.sin(a0);
  const x1 = cx + r * Math.cos(a1);
  const y1 = cy + r * Math.sin(a1);
  const large = span > 12 ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

const FIXED_THEMES = THEMES.filter((t) => t.id !== "system");

/** Surface 18 Bold Proposal: Live Theme Playground + Custom Circadian Ring & Theme Pickers. */
function ThemePlayground({
  theme,
  circadianAuto,
  onToggleCircadianAuto,
}: {
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
}) {
  const schedule = useCircadianSchedule();
  const [cvdSim, setCvdSim] = useState<CvdSimMode>("none");
  const activeDef = getThemeDefinition(theme);
  const dayDef = getThemeDefinition(schedule.dayTheme);
  const duskDef = getThemeDefinition(schedule.duskTheme);
  const nightDef = getThemeDefinition(schedule.nightTheme);

  const now = new Date();
  const nowHour = now.getHours() + now.getMinutes() / 60;
  const nowAngle = (nowHour / 24) * Math.PI * 2 - Math.PI / 2;
  const handX = 48 + 31 * Math.cos(nowAngle);
  const handY = 48 + 31 * Math.sin(nowAngle);

  const isCustomSchedule =
    schedule.dayHour !== DEFAULT_CIRCADIAN_SCHEDULE.dayHour ||
    schedule.duskHour !== DEFAULT_CIRCADIAN_SCHEDULE.duskHour ||
    schedule.nightHour !== DEFAULT_CIRCADIAN_SCHEDULE.nightHour ||
    schedule.dayTheme !== DEFAULT_CIRCADIAN_SCHEDULE.dayTheme ||
    schedule.duskTheme !== DEFAULT_CIRCADIAN_SCHEDULE.duskTheme ||
    schedule.nightTheme !== DEFAULT_CIRCADIAN_SCHEDULE.nightTheme;

  const previewFilter =
    cvdSim === "grayscale"
      ? "grayscale(100%)"
      : cvdSim === "deuteranopia"
        ? "url(#sh-cvd-deuteranopia)"
        : cvdSim === "protanopia"
          ? "url(#sh-cvd-protanopia)"
          : undefined;

  return (
    <div className="set-playground">
      {/* Machado (2009) severity-1.0 color-vision-deficiency SVG matrices */}
      <svg
        width="0"
        height="0"
        aria-hidden="true"
        style={{ position: "absolute", pointerEvents: "none" }}
      >
        <defs>
          <filter id="sh-cvd-deuteranopia">
            <feColorMatrix
              type="matrix"
              values="0.367322 0.860646 -0.227968 0 0  0.280085 0.672501 0.047413 0 0  -0.011820 0.042940 0.968881 0 0  0 0 0 1 0"
            />
          </filter>
          <filter id="sh-cvd-protanopia">
            <feColorMatrix
              type="matrix"
              values="0.152286 1.052583 -0.204868 0 0  0.114503 0.786281 0.099216 0 0  -0.003882 -0.048116 1.051998 0 0  0 0 0 1 0"
            />
          </filter>
        </defs>
      </svg>

      <div className="set-circadian-box">
        <div className="set-circadian-top">
          <div>
            <h3>Auto shift lighting</h3>
            <p className="field-help">
              {circadianAuto ? (
                <>
                  Active now, showing <strong>{activeDef.name}</strong>. Pick
                  your shift transition hours and preferred theme for each band.
                </>
              ) : (
                "Switch themes automatically across day, dusk, and night shifts. Picking a fixed theme below turns this off."
              )}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            className="fluent-switch"
            aria-checked={circadianAuto}
            aria-label="Auto shift lighting"
            onClick={onToggleCircadianAuto}
          />
        </div>

        <div className="set-circadian-layout">
          <svg
            className="set-circadian-ring"
            viewBox="0 0 96 96"
            role="img"
            aria-label={`24-hour shift lighting ring: ${dayDef.name} ${fmtHour(schedule.dayHour)} to ${fmtHour(schedule.duskHour)}, ${duskDef.name} ${fmtHour(schedule.duskHour)} to ${fmtHour(schedule.nightHour)}, ${nightDef.name} ${fmtHour(schedule.nightHour)} to ${fmtHour(schedule.dayHour)}`}
          >
            <circle
              cx="48"
              cy="48"
              r="34"
              fill="none"
              stroke="var(--rule)"
              strokeWidth="12"
            />
            <path
              d={ringArc(48, 48, 34, schedule.dayHour, schedule.duskHour)}
              fill="none"
              stroke={dayDef.swatches[1]}
              strokeWidth="11"
            />
            <path
              d={ringArc(48, 48, 34, schedule.duskHour, schedule.nightHour)}
              fill="none"
              stroke={duskDef.swatches[1]}
              strokeWidth="11"
            />
            <path
              d={ringArc(48, 48, 34, schedule.nightHour, schedule.dayHour)}
              fill="none"
              stroke={nightDef.swatches[1]}
              strokeWidth="11"
            />
            <circle
              cx="48"
              cy="48"
              r="39.5"
              fill="none"
              stroke="var(--rule-strong)"
              strokeWidth="0.8"
            />
            <circle
              cx="48"
              cy="48"
              r="28.5"
              fill="none"
              stroke="var(--rule-strong)"
              strokeWidth="0.8"
            />
            <line
              x1="48"
              y1="48"
              x2={handX.toFixed(1)}
              y2={handY.toFixed(1)}
              stroke="var(--highlight)"
              strokeWidth="2.2"
              strokeLinecap="round"
            />
            <circle cx="48" cy="48" r="3" fill="var(--highlight)" />
            <text x="48" y="9" textAnchor="middle" className="set-ring-tick">
              00
            </text>
            <text x="90" y="51" textAnchor="middle" className="set-ring-tick">
              06
            </text>
            <text x="48" y="93" textAnchor="middle" className="set-ring-tick">
              12
            </text>
            <text x="6" y="51" textAnchor="middle" className="set-ring-tick">
              18
            </text>
          </svg>

          <div className="set-circadian-controls">
            <div className="set-circadian-phase">
              <label>
                Day starts: <strong>{fmtHour(schedule.dayHour)}</strong>
                <input
                  type="range"
                  min={4}
                  max={11}
                  step={1}
                  value={schedule.dayHour}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      dayHour: Number(e.target.value),
                    })
                  }
                />
              </label>
              <label>
                Day theme
                <select
                  value={schedule.dayTheme}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      dayTheme: e.target.value as ThemePreference,
                    })
                  }
                >
                  {FIXED_THEMES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="set-circadian-phase">
              <label>
                Dusk starts: <strong>{fmtHour(schedule.duskHour)}</strong>
                <input
                  type="range"
                  min={Math.max(12, schedule.dayHour + 4)}
                  max={20}
                  step={1}
                  value={schedule.duskHour}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      duskHour: Number(e.target.value),
                    })
                  }
                />
              </label>
              <label>
                Dusk theme
                <select
                  value={schedule.duskTheme}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      duskTheme: e.target.value as ThemePreference,
                    })
                  }
                >
                  {FIXED_THEMES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="set-circadian-phase">
              <label>
                Night starts: <strong>{fmtHour(schedule.nightHour)}</strong>
                <input
                  type="range"
                  min={Math.max(15, schedule.duskHour + 1)}
                  max={23}
                  step={1}
                  value={schedule.nightHour}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      nightHour: Number(e.target.value),
                    })
                  }
                />
              </label>
              <label>
                Night theme
                <select
                  value={schedule.nightTheme}
                  onChange={(e) =>
                    setCircadianSchedule({
                      ...schedule,
                      nightTheme: e.target.value as ThemePreference,
                    })
                  }
                >
                  {FIXED_THEMES.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {isCustomSchedule && (
              <button
                type="button"
                className="btn btn-sm btn-quiet"
                onClick={() => setCircadianSchedule(DEFAULT_CIRCADIAN_SCHEDULE)}
              >
                Reset schedule
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Live shift-card preview with Machado CVD & grayscale contrast simulator */}
      <div className="set-live-preview">
        <div className="set-live-preview-head">
          <div>
            <strong>Live board preview · {activeDef.name}</strong>
            <span className="fine-print">
              Check shift-card separation under color-vision deficiency and
              B&amp;W printing.
            </span>
          </div>
          <div className="segmented" role="group" aria-label="Vision simulator">
            {(
              [
                ["none", "Normal"],
                ["deuteranopia", "Deuteranopia"],
                ["protanopia", "Protanopia"],
                ["grayscale", "B&W print"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={cvdSim === id}
                onClick={() => setCvdSim(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div
          className="set-live-cards"
          style={previewFilter ? { filter: previewFilter } : undefined}
        >
          <div className="tod-card tod-day">
            <b>T1 · Day</b>
            <small>0700–1530</small>
          </div>
          <div className="tod-card tod-evening">
            <b>T3 · Evening</b>
            <small>1500–2330</small>
          </div>
          <div className="tod-card tod-night">
            <b>N1 · Night</b>
            <small>2300–0730</small>
          </div>
          <div className="tod-card is-open">
            <b>Open shift</b>
            <small>Needs cover</small>
          </div>
          <div className="set-live-pto hatch-off">
            <span>Approved PTO</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function RailChoice() {
  const railMode = useRailMode();
  return (
    <section className="set-section" aria-labelledby="rail-title">
      <div>
        <h2 id="rail-title">Navigation rail</h2>
        <p className="field-help">
          Cycle anytime with <kbd>Ctrl+B</kbd> or from the bottom status rail.
        </p>
      </div>
      <div className="set-layouts" role="group" aria-labelledby="rail-title">
        {RAIL_CHOICES.map(({ value, name, detail }) => (
          <button
            key={value}
            type="button"
            className="set-layout"
            aria-pressed={railMode === value}
            onClick={() => applyRailMode(value)}
          >
            <strong>{name}</strong>
            <span>{detail}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function ThemeChoice({
  theme,
  circadianAuto,
  onToggleCircadianAuto,
  onSelectTheme,
}: {
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
  onSelectTheme: (theme: ThemePreference) => void;
}) {
  const [filter, setFilter] = useState<ThemeFilter>("all");
  return (
    <section className="set-section" aria-labelledby="themes-title">
      <ThemePlayground
        theme={theme}
        circadianAuto={circadianAuto}
        onToggleCircadianAuto={onToggleCircadianAuto}
      />
      <div className="set-themes-head">
        <h2 id="themes-title">Color theme</h2>
        <div className="pill-row" role="group" aria-label="Filter themes">
          {themeFilters.map(([value, label]) => (
            <button
              key={value}
              type="button"
              className="pill"
              aria-pressed={filter === value}
              onClick={() => setFilter(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      {THEME_CATEGORIES.map((category) => {
        const group = THEMES.filter(
          (item) => item.category === category && passesFilter(item, filter),
        );
        return (
          group.length > 0 && (
            <section key={category} className="set-theme-group">
              <h3>{category}</h3>
              <div className="theme-gallery">
                {group.map((item) => (
                  <ThemeCard
                    key={item.id}
                    theme={item}
                    selected={!circadianAuto && theme === item.id}
                    onSelect={onSelectTheme}
                    showActive
                  />
                ))}
              </div>
            </section>
          )
        );
      })}
    </section>
  );
}

function WelcomeAndSystem({
  settings,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  settings: readonly SettingView[];
  welcomeCompleted: boolean;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const facts = settings.filter(({ key }) => key in systemFacts);
  return (
    <>
      <section className="set-section" aria-labelledby="welcome-title">
        <h2 id="welcome-title">Welcome guide</h2>
        <div className="set-choice">
          <label className="set-check">
            <input
              type="checkbox"
              checked={!welcomeCompleted}
              onChange={(event) =>
                onToggleWelcomeOnStartup(event.target.checked)
              }
            />
            Show it the next time Shift Happens opens
          </label>
          <button type="button" className="btn" onClick={onOpenWelcome}>
            Open welcome guide
          </button>
        </div>
      </section>
      {facts.length > 0 && (
        <section className="set-section" aria-labelledby="system-title">
          <h2 id="system-title">Dates and times</h2>
          <HowItWorks label="Formats set by the app">
            <dl className="facts set-readonly">
              {facts.map((setting) => (
                <div key={setting.key}>
                  <dt>{systemFacts[setting.key]}</dt>
                  <dd>
                    {factValue(setting)}
                    <span className="field-help">{setting.description}</span>
                  </dd>
                </div>
              ))}
            </dl>
          </HowItWorks>
        </section>
      )}
    </>
  );
}

export function Settings({
  theme,
  circadianAuto,
  onToggleCircadianAuto,
  onSelectTheme,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  theme: ThemePreference;
  circadianAuto: boolean;
  onToggleCircadianAuto: () => void;
  onSelectTheme: (theme: ThemePreference) => void;
  welcomeCompleted: boolean;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const [params, setParams] = useSearchParams();
  // Kept here so visiting Appearance preserves unsaved rule edits.
  const [drafts, setDrafts] = useState<RuleDrafts>(new Map());
  const [savedRows, setSavedRows] = useState<RuleRows>(new Map());

  const tabParam = params.get("tab");
  const activeTab = SETTINGS_TABS.find((tab) => tab === tabParam) ?? "rules";
  const rawSection = params.get("section");
  const appearanceSection: AppearanceSection =
    rawSection === "workspace" || rawSection === "welcome"
      ? rawSection
      : "themes";

  function setAppearanceSection(next: AppearanceSection) {
    const updated = new URLSearchParams(params);
    updated.set("tab", "appearance");
    if (next === "themes") updated.delete("section");
    else updated.set("section", next);
    setParams(updated, { replace: true });
  }

  const settings = useCommandQuery("settings", getSettings);
  useOtherScreenChanges(settings.reload);
  const data = settings.data;
  const rows = ruleRows(data ?? [], savedRows);
  useAnnouncement(
    data === null && !settings.error && activeTab === "rules"
      ? "Loading the rules…"
      : null,
  );

  const rulesTitleId = activeTab === "rules" ? "page-title" : undefined;

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={openRules(rows, drafts).length > 0}
        subject="scheduling rules"
      />
      {activeTab === "welcome" && (
        <Navigate to="/settings?tab=appearance&section=welcome" replace />
      )}

      <Activity mode={activeTab === "rules" ? "visible" : "hidden"}>
        {settings.error && (
          <LoadError message={settings.error} onRetry={settings.reload} />
        )}
        {data ? (
          <RulesPage
            loaded={data}
            rows={rows}
            drafts={drafts}
            onDrafts={setDrafts}
            onSaved={(key, row) =>
              setSavedRows((previous) => new Map(previous).set(key, row))
            }
            onReload={settings.reload}
            heading="h1"
            headingId={rulesTitleId}
          />
        ) : (
          <>
            <header className="view-head">
              <h1 id={rulesTitleId}>Rules</h1>
            </header>
            {!settings.error && (
              <p className="status-line">Loading the rules…</p>
            )}
          </>
        )}
      </Activity>

      {activeTab === "appearance" && (
        <div className="set-page">
          <header className="view-head">
            <div>
              <h1 id="page-title">Appearance</h1>
              <p>Each choice here applies and is saved at once.</p>
            </div>
            <div
              className="segmented push"
              role="group"
              aria-label="Appearance sections"
            >
              {(
                [
                  ["themes", "Themes & lighting"],
                  ["workspace", "Navigation rail"],
                  ["welcome", "Welcome & formats"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={appearanceSection === id}
                  onClick={() => setAppearanceSection(id)}
                >
                  {label}
                </button>
              ))}
            </div>
          </header>

          {appearanceSection === "themes" ? (
            <ThemeChoice
              theme={theme}
              circadianAuto={circadianAuto}
              onToggleCircadianAuto={onToggleCircadianAuto}
              onSelectTheme={onSelectTheme}
            />
          ) : appearanceSection === "workspace" ? (
            <RailChoice />
          ) : (
            <WelcomeAndSystem
              settings={data ?? []}
              welcomeCompleted={welcomeCompleted}
              onToggleWelcomeOnStartup={onToggleWelcomeOnStartup}
              onOpenWelcome={onOpenWelcome}
            />
          )}
        </div>
      )}
    </section>
  );
}
