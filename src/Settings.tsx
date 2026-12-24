import { Activity, useId, useState } from "react";
import { Navigate, useSearchParams } from "react-router";
import { ThemeCard } from "./components/ThemeCard";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { panelProps, tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import { useAnnouncement } from "./lib/announce";
import { getSettings, type SettingView, type ThemePreference } from "./lib/ipc";
import {
  applyLayout,
  useLayoutPreference,
  type LayoutPreference,
} from "./lib/layout";
import {
  applyMultiWeekLayout,
  applyShiftCardStyle,
  rememberedMultiWeekLayout,
  rememberedShiftCardStyle,
  type MultiWeekLayout,
  type ShiftCardStyle,
} from "./lib/theme";
import { THEME_CATEGORIES, THEMES, type ThemeDefinition } from "./lib/themes";
import { DirtyPageGuard, HowItWorks, LoadError } from "./RecordControls";
import {
  openRules,
  ruleRows,
  type RuleDrafts,
  type RuleRows,
} from "./rules/ruleDrafts";
import { RulesPage } from "./RulesPage";

/** Settings the app decides that no other page shows. */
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
const SETTINGS_TABS: readonly SettingsTab[] = [
  "rules",
  "appearance",
  "welcome",
];
const tabLabels: Record<SettingsTab, string> = {
  rules: "Rules",
  appearance: "Appearance",
  welcome: "Welcome & system",
};

const layouts: readonly {
  value: LayoutPreference;
  name: string;
  change: string;
}[] = [
  {
    value: "new",
    name: "New layout",
    change:
      "Icons at the left, one toolbar above the schedule, and shifts colored by time of day.",
  },
  {
    value: "classic",
    name: "Classic layout",
    change:
      "Page names at the left, the earlier schedule toolbar, and each shift in the color you gave it.",
  },
];
const cardStyles: readonly (readonly [ShiftCardStyle, string])[] = [
  ["tinted", "Light tint"],
  ["solid", "Solid color"],
];
const multiWeekLayouts: readonly (readonly [MultiWeekLayout, string])[] = [
  ["grid", "Compact code grid"],
  ["overview", "Pattern overview"],
  ["focus", "Focus+Context"],
];

type ThemeFilter = "all" | "light" | "dark" | "accessibility";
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
      // The Windows theme can be either.
      return theme.colorScheme === filter || theme.colorScheme === "system";
  }
}

function LayoutChoice({ layout }: { layout: LayoutPreference }) {
  return (
    <section className="set-section" aria-labelledby="layout-title">
      <h2 id="layout-title">Layout</h2>
      <div className="set-layouts" role="group" aria-labelledby="layout-title">
        {layouts.map(({ value, name, change }) => (
          <button
            key={value}
            type="button"
            className="set-layout"
            aria-pressed={layout === value}
            onClick={() => applyLayout(value)}
          >
            <strong>{name}</strong>
            <span>{change}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

/** Choices only the classic layout's schedule board reads. */
function ClassicBoardChoices() {
  const [cardStyle, setCardStyle] = useState(rememberedShiftCardStyle);
  const [multiWeekLayout, setMultiWeekLayout] = useState(
    rememberedMultiWeekLayout,
  );
  return (
    <section className="set-section" aria-labelledby="classic-title">
      <h2 id="classic-title">Schedule board in the classic layout</h2>
      <div className="set-choice">
        <div>
          <h3>Shift cards</h3>
          <p className="field-help">
            Light tint is easier on the eyes for long sessions and in dark
            themes.
          </p>
        </div>
        <div className="segmented" role="group" aria-label="Shift cards">
          {cardStyles.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={cardStyle === value}
              onClick={() => {
                setCardStyle(value);
                applyShiftCardStyle(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="set-choice">
        <div>
          <h3>Four and six weeks at once</h3>
          <p className="field-help">
            The grid shows every day side by side. Pattern overview shows only
            when people work. Focus+Context shows one week in full under a strip
            of all weeks. This is also under View on the schedule.
          </p>
        </div>
        <div
          className="segmented"
          role="group"
          aria-label="Four and six weeks at once"
        >
          {multiWeekLayouts.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={multiWeekLayout === value}
              onClick={() => {
                setMultiWeekLayout(value);
                applyMultiWeekLayout(value);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function ThemeChoice({
  theme,
  onSelectTheme,
}: {
  theme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
}) {
  const [filter, setFilter] = useState<ThemeFilter>("all");
  return (
    <section className="set-section" aria-labelledby="themes-title">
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
                    selected={theme === item.id}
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
  onSelectTheme,
  welcomeCompleted,
  onToggleWelcomeOnStartup,
  onOpenWelcome,
}: {
  theme: ThemePreference;
  onSelectTheme: (theme: ThemePreference) => void;
  welcomeCompleted: boolean;
  onToggleWelcomeOnStartup: (showOnStartup: boolean) => void;
  onOpenWelcome: () => void;
}) {
  const layout = useLayoutPreference();
  const classic = layout === "classic";
  const [params, setParams] = useSearchParams();
  // Kept here, so a look at Appearance does not lose them.
  const [drafts, setDrafts] = useState<RuleDrafts>(new Map());
  // Saves made here don't reload `data`.
  const [savedRows, setSavedRows] = useState<RuleRows>(new Map());

  const tabParam = params.get("tab");
  const activeTab = SETTINGS_TABS.find((tab) => tab === tabParam) ?? "rules";
  function setTab(next: SettingsTab) {
    const updated = new URLSearchParams(params);
    if (next === "rules") updated.delete("tab");
    else updated.set("tab", next);
    setParams(updated, { replace: true });
  }
  const onTabKeyDown = useTablistKeys(SETTINGS_TABS, activeTab, setTab);
  const tabsId = useId();

  const settings = useCommandQuery("settings", getSettings);
  useOtherScreenChanges(settings.reload);
  const data = settings.data;
  const rows = ruleRows(data ?? [], savedRows);
  useAnnouncement(
    data === null && !settings.error && activeTab === "rules"
      ? "Loading the rules…"
      : null,
  );

  // The classic layout names the page once, above its tabs.
  const Heading = classic ? "h2" : "h1";
  // Only while shown: the hidden rules would name Appearance too.
  const rulesTitleId =
    !classic && activeTab === "rules" ? "page-title" : undefined;
  const welcomeAndSystem = (
    <WelcomeAndSystem
      settings={data ?? []}
      welcomeCompleted={welcomeCompleted}
      onToggleWelcomeOnStartup={onToggleWelcomeOnStartup}
      onOpenWelcome={onOpenWelcome}
    />
  );

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard
        dirty={openRules(rows, drafts).length > 0}
        subject="scheduling rules"
      />
      {/* The new layout lists these pages at the left, and keeps the welcome
          choice at the end of Appearance. */}
      {!classic && activeTab === "welcome" && (
        <Navigate to="/settings?tab=appearance" replace />
      )}
      {classic && (
        <header className="page-header">
          <div className="page-heading">
            <h1 id="page-title">Rules &amp; appearance</h1>
          </div>
        </header>
      )}
      {classic && (
        <div
          className="tabs"
          role="tablist"
          aria-label="Rules and appearance sections"
          onKeyDown={onTabKeyDown}
        >
          {SETTINGS_TABS.map((tab) => (
            <button
              key={tab}
              type="button"
              className="tab"
              {...tabProps(activeTab === tab, `${tabsId}-${tab}`)}
              onClick={() => setTab(tab)}
            >
              {tabLabels[tab]}
            </button>
          ))}
        </div>
      )}

      <div {...(classic && panelProps(`${tabsId}-${activeTab}`))}>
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
              heading={Heading}
              headingId={rulesTitleId}
            />
          ) : (
            <>
              <header className="view-head">
                <Heading id={rulesTitleId}>Rules</Heading>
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
                {!classic && <h1 id="page-title">Appearance</h1>}
                <p>Each choice here applies and is saved at once.</p>
              </div>
            </header>
            <LayoutChoice layout={layout} />
            {classic && <ClassicBoardChoices />}
            <ThemeChoice theme={theme} onSelectTheme={onSelectTheme} />
            {!classic && welcomeAndSystem}
          </div>
        )}

        {classic && activeTab === "welcome" && (
          <div className="set-page">{welcomeAndSystem}</div>
        )}
      </div>
    </section>
  );
}
