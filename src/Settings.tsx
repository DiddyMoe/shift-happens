import { ThemeCard } from "./components/ThemeCard";
import { capitalize } from "./lib/text";
import {
  sundayFirst as weekdays,
  weekdayLabels,
  weekdayOffset,
} from "./lib/calendar";
import { localWeekday, parseLocalDate } from "./lib/localDate";
import { minutesClock } from "./lib/localTime";
import { Activity, useId, useRef, useState, type SubmitEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { useFocusAfterRender } from "./hooks/useFocusAfterRender";
import { useCommandQuery } from "./hooks/useCommandQuery";
import { useOtherScreenChanges } from "./hooks/useOtherScreenChanges";
import { useRecordMutation } from "./hooks/useRecordMutation";
import {
  formatHours,
  minutesToHoursInput,
  parseHoursInput,
} from "./lib/duration";
import {
  getSettings,
  isManagerSettingKey,
  updateManagerSetting,
  type SettingValue,
  type SettingView,
  type ThemePreference,
} from "./lib/ipc";
import {
  applyMultiWeekLayout,
  applyShiftCardStyle,
  rememberedMultiWeekLayout,
  rememberedShiftCardStyle,
  type MultiWeekLayout,
  type ShiftCardStyle,
} from "./lib/theme";
import { THEME_CATEGORIES, THEMES } from "./lib/themes";
import { useAnnouncement } from "./lib/announce";
import { panelProps, tabProps, useTablistKeys } from "./hooks/useTablistKeys";
import {
  Confirmation,
  DirtyPageGuard,
  HowItWorks,
  LoadError,
  RecordFeedback,
} from "./RecordControls";

const labels: Record<SettingView["key"], string> = {
  workweek_start_weekday: "Workweek starts on",
  two_week_period_anchor_date: "Two-week pay period start",
  publication_lead_days: "Publication goal (days before schedule start)",
  max_consecutive_workdays: "Consecutive workday limit",
  quick_turnaround_rule_enabled: "Minimum rest rule",
  minimum_rest_minutes_between_shifts: "Minimum rest between shifts (hours)",
  theme_preference: "Color theme",
  welcome_completed: "Welcome guide completed",
  holiday_rotation_start_year: "Holiday rotation start year",
  weekly_overtime_threshold_minutes: "Weekly overtime threshold",
  local_workplace_time_policy: "Clock time policy",
  local_date_format: "Date format",
  local_time_format: "Time format",
  local_datetime_format: "Date and time format",
  current_schedule_id: "Current schedule",
};

/** The longest rest the backend accepts: 48 h. */
const maxRestMinutes = 2880;

const ruleGroups: readonly {
  title: string;
  keys: readonly SettingView["key"][];
}[] = [
  {
    title: "Workweek and payroll",
    keys: ["workweek_start_weekday", "two_week_period_anchor_date"],
  },
  { title: "Publication reminders", keys: ["publication_lead_days"] },
  {
    title: "Rest and consecutive-day rules",
    keys: [
      "max_consecutive_workdays",
      "quick_turnaround_rule_enabled",
      "minimum_rest_minutes_between_shifts",
    ],
  },
];

const managedSeparately = new Set<SettingView["key"]>([
  "current_schedule_id",
  "theme_preference",
  "welcome_completed",
  "holiday_rotation_start_year",
  ...ruleGroups.flatMap((group) => group.keys),
]);

function isSystemDefaultFact(setting: SettingView): boolean {
  return !managedSeparately.has(setting.key);
}

function displayValue(setting: SettingView): string {
  const value = setting.value;
  if (value === null) return "Not set";
  if (
    value.kind === "integer" &&
    setting.key === "weekly_overtime_threshold_minutes"
  )
    return formatHours(value.value);
  if (
    setting.key === "local_workplace_time_policy" &&
    value.value === "wall_clock"
  )
    return "Scheduled wall-clock time (no daylight-saving shift)";
  return String(value.value);
}

const inHours = (setting: SettingView) =>
  setting.key === "minimum_rest_minutes_between_shifts";

function draftText(setting: SettingView): string {
  const value = setting.value;
  if (value === null) return "";
  if (inHours(setting) && value.kind === "integer")
    return minutesToHoursInput(value.value);
  return String(value.value);
}

type Parsed =
  { ok: true; value: SettingValue | null } | { ok: false; message: string };

function parseDraft(setting: SettingView, draft: string): Parsed {
  switch (setting.value_type) {
    case "integer": {
      if (setting.nullable && draft === "") return { ok: true, value: null };
      if (inHours(setting)) {
        const minutes = parseHoursInput(draft);
        if (minutes === null)
          return { ok: false, message: "Enter hours like 10, 10.5 or 10:30." };
        if (minutes > maxRestMinutes)
          return { ok: false, message: "Enter 48 hours or less." };
        return { ok: true, value: { kind: "integer", value: minutes } };
      }
      const integer = Number(draft);
      if (!/^-?[0-9]+$/.test(draft) || !Number.isSafeInteger(integer))
        return { ok: false, message: "Enter a whole number." };
      return { ok: true, value: { kind: "integer", value: integer } };
    }
    case "boolean":
      return { ok: true, value: { kind: "boolean", value: draft === "true" } };
    case "date":
      return {
        ok: true,
        value: draft === "" ? null : { kind: "date", value: draft },
      };
    case "weekday": {
      const weekday = weekdays.find((v) => v === draft);
      return weekday
        ? { ok: true, value: { kind: "weekday", value: weekday } }
        : { ok: false, message: "Select a weekday." };
    }
    case "string":
      return { ok: true, value: { kind: "string", value: draft } };
    case "schedule_id":
      return { ok: false, message: "This setting is chosen on All schedules." };
  }
}

const sameValue = (a: SettingValue | null, b: SettingValue | null) =>
  a === null || b === null ? a === b : a.value === b.value;

type RuleDraft = { text: string; revision: number };

function SettingForm({
  setting,
  reload,
  pending,
  onDraft,
  onSaved,
}: {
  setting: SettingView;
  reload: () => void;
  pending: RuleDraft | undefined;
  onDraft: (value: RuleDraft | null) => void;
  onSaved: (saved: SettingView) => void;
}) {
  const [current, setCurrent] = useState(setting);
  const [input, setDraft] = useState(() => draftText(setting));
  const draft = pending?.text ?? input;
  const stale = pending && pending.revision !== current.revision;
  useAnnouncement(
    stale
      ? "This rule changed while you were editing. Copy your value, then cancel to see the saved rule."
      : "",
    "assertive",
  );
  const [anchorChange, setAnchorChange] = useState<{
    value: SettingValue | null;
  } | null>(null);
  const { busy, feedback, setFeedback, run } = useRecordMutation();
  const form = useRef<HTMLFormElement>(null);
  const focusAfterRender = useFocusAfterRender();
  const editable = current.editable && isManagerSettingKey(current.key);
  const id = `setting-${current.key}`;
  const parsed = parseDraft(current, draft);
  const changed =
    !!pending || !parsed.ok || !sameValue(parsed.value, current.value);

  const focusControl = () =>
    focusAfterRender(() =>
      form.current?.querySelector<HTMLElement>(
        ".set-item-control input, .set-item-control select",
      ),
    );

  function edit(text: string) {
    const next = parseDraft(current, text);
    onDraft(
      !next.ok || !sameValue(next.value, current.value)
        ? { text, revision: pending?.revision ?? current.revision }
        : null,
    );
    setDraft(text);
    setFeedback(null);
  }

  function save(value: SettingValue | null) {
    const key = current.key;
    if (!isManagerSettingKey(key)) return;
    void run(() => updateManagerSetting(key, value, current.revision), {
      success: "Saved.",
      onSuccess: (saved) => {
        if (pending) onDraft(null);
        onSaved(saved);
        setCurrent(saved);
        setDraft(draftText(saved));
        setAnchorChange(null);
        focusControl();
      },
      onFailure: () => {
        if (current.value_type === "boolean") setDraft(draftText(current));
        setAnchorChange(null);
      },
    });
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editable || busy || stale) return;
    if (!parsed.ok) {
      setFeedback({ message: parsed.message, stale: false, failed: true });
      return;
    }
    if (
      current.key === "two_week_period_anchor_date" &&
      current.value !== null &&
      !sameValue(parsed.value, current.value)
    ) {
      setAnchorChange({ value: parsed.value });
      return;
    }
    save(parsed.value);
  }

  // Shared by every typed control; the boolean switch saves on change instead.
  const textControl = {
    id,
    value: draft,
    disabled: busy,
    "aria-describedby": `${id}-description`,
    onChange: (event: { target: { value: string } }) =>
      edit(event.target.value),
  };

  return (
    <form ref={form} className="set-row" onSubmit={submit} aria-busy={busy}>
      <div className="set-row-main">
        <div className="set-row-copy">
          <div className="set-item-head">
            <label htmlFor={editable ? id : undefined}>
              {labels[current.key]}
            </label>
            {!editable && <span className="tag tag-muted">Read-only</span>}
          </div>
          <p id={`${id}-description`} className="field-help">
            {current.key === "quick_turnaround_rule_enabled"
              ? "Check minimum rest between shifts during automatic draft generation. Recovery shifts still require rest when this is off."
              : current.description}
            {inHours(current) &&
              ". Enter 10.5 or 10:30 for ten and a half hours."}
          </p>
        </div>
        {!editable ? (
          <p className="set-value">{displayValue(current)}</p>
        ) : (
          <div className="set-row-control">
            <div className="set-item-control">
              {current.value_type === "boolean" ? (
                <div className="cluster" style={{ gap: 10 }}>
                  <label className="set-switch">
                    <input
                      id={id}
                      type="checkbox"
                      role="switch"
                      checked={draft === "true"}
                      disabled={busy}
                      aria-describedby={`${id}-description`}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setDraft(String(next));
                        save({ kind: "boolean", value: next });
                      }}
                    />
                    <span className="set-switch-track" aria-hidden="true">
                      <span className="set-switch-thumb" />
                    </span>
                    <span className="set-switch-text">
                      {draft === "true" ? "On" : "Off"}
                    </span>
                  </label>
                  <span className="tag tag-muted">
                    {busy
                      ? "Saving…"
                      : feedback && !feedback.failed
                        ? "✓ Saved"
                        : "Auto-saves"}
                  </span>
                </div>
              ) : current.value_type === "weekday" ? (
                <select {...textControl}>
                  {weekdays.map((v) => (
                    <option key={v} value={v}>
                      {capitalize(v)}
                    </option>
                  ))}
                </select>
              ) : current.value_type === "date" ? (
                <input
                  {...textControl}
                  type="date"
                  min="0001-01-01"
                  max="9999-12-31"
                />
              ) : inHours(current) ? (
                <input {...textControl} type="text" inputMode="decimal" />
              ) : (
                <input
                  {...textControl}
                  type="number"
                  placeholder={current.nullable ? "Off" : undefined}
                  min={current.nullable ? 0 : 1}
                  max={current.nullable ? 365 : 31}
                  step={1}
                />
              )}
              {current.key === "publication_lead_days" && (
                <div
                  className="pill-row"
                  role="group"
                  aria-label="Quick publication goal presets"
                  style={{ marginTop: 6 }}
                >
                  {[7, 14, 21, 28].map((days) => (
                    <button
                      key={days}
                      type="button"
                      className="pill"
                      disabled={busy}
                      aria-pressed={draft === String(days)}
                      onClick={() => edit(String(days))}
                    >
                      {days} days
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pill"
                    disabled={busy}
                    aria-pressed={draft === ""}
                    onClick={() => edit("")}
                  >
                    Off
                  </button>
                </div>
              )}
              {current.value_type !== "boolean" && (
                <div className="cluster" hidden={!changed && !busy}>
                  <button
                    type="submit"
                    className="btn btn-primary btn-sm"
                    disabled={
                      busy || !changed || stale || feedback?.stale === true
                    }
                  >
                    {busy ? "Saving…" : "Save"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-sm"
                    disabled={busy || !changed}
                    onClick={() => {
                      onDraft(null);
                      setDraft(draftText(current));
                      if (!feedback?.stale) setFeedback(null);
                      focusControl();
                    }}
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      {current.key === "two_week_period_anchor_date" &&
        current.value === null && (
          <p className="notice notice-warn">
            Enter the first day of any two-week pay period (your payroll office
            can confirm the date). Schedules for staff with two-week minimums,
            maximums or set schedules require this before generating.
          </p>
        )}
      {stale && (
        <p className="notice notice-warn">
          This rule changed while you were editing. Copy your value, then cancel
          to see the saved rule.
        </p>
      )}
      <RecordFeedback
        feedback={feedback}
        busy={busy}
        onReload={() => {
          onDraft(null);
          setDraft(draftText(current));
          reload();
        }}
        reloadLabel="Reload saved settings and discard this edit"
        errorsOnly={current.value_type === "boolean"}
      />
      {anchorChange && (
        <Confirmation
          title="Change the pay-period start?"
          confirmLabel="Change pay-period start"
          busyLabel="Saving…"
          busy={busy}
          onConfirm={() => save(anchorChange.value)}
          onCancel={() => setAnchorChange(null)}
        >
          <p>
            Changing this date moves the boundaries for two-week limits and
            minimums. Weekly overtime still follows the workweek start. Update
            it only to match a permanent change in your hospital&rsquo;s pay
            calendar.
          </p>
        </Confirmation>
      )}
    </form>
  );
}

type SettingsTab = "rules" | "appearance" | "welcome";
const SETTINGS_TABS: readonly SettingsTab[] = [
  "rules",
  "appearance",
  "welcome",
];
const cardStyles: readonly (readonly [ShiftCardStyle, string])[] = [
  ["tinted", "Tinted cards (Recommended)"],
  ["solid", "Classic solid magnets"],
];
const multiWeekLayouts: readonly (readonly [MultiWeekLayout, string])[] = [
  ["grid", "Compact code grid"],
  ["overview", "Pattern overview"],
  ["focus", "Focus+Context"],
];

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
  const [params, setParams] = useSearchParams();
  // Keep manual edits across tab switches and rule refreshes. Boolean
  // switches save immediately and never enter this map.
  const [drafts, setDrafts] = useState(
    new Map<SettingView["key"], RuleDraft>(),
  );
  // Saves made here don't reload `data`, so the preview reads them from here.
  const [savedRows, setSavedRows] = useState(
    new Map<SettingView["key"], SettingView>(),
  );
  const [cardStyle, setCardStyle] = useState<ShiftCardStyle>(
    rememberedShiftCardStyle,
  );
  const [multiWeekLayout, setMultiWeekLayout] = useState<MultiWeekLayout>(
    rememberedMultiWeekLayout,
  );
  const [themeFilter, setThemeFilter] = useState<
    "all" | "light" | "dark" | "accessibility"
  >("all");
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

  const holidayYearSetting = data?.find(
    (s) => s.key === "holiday_rotation_start_year",
  );

  // Live plain-English rule preview combining saved settings with any typed drafts.
  const rulePreview = (() => {
    if (!data) return null;
    const readLive = (key: SettingView["key"]): SettingValue | null => {
      const loaded = data.find((s) => s.key === key);
      if (!loaded) return null;
      const own = savedRows.get(key);
      const setting = own && own.revision > loaded.revision ? own : loaded;
      const pending = drafts.get(key);
      if (pending) {
        const parsed = parseDraft(setting, pending.text);
        if (parsed.ok) return parsed.value;
      }
      return setting.value;
    };
    const wk = readLive("workweek_start_weekday");
    const maxDays = readLive("max_consecutive_workdays");
    const restOn = readLive("quick_turnaround_rule_enabled");
    const restMins = readLive("minimum_rest_minutes_between_shifts");
    const restMinutesNum = restMins?.kind === "integer" ? restMins.value : null;
    const maxDaysNum = maxDays?.kind === "integer" ? maxDays.value : null;
    const wkName = wk?.kind === "weekday" ? capitalize(wk.value) : null;
    const restEnabled = restOn?.kind === "boolean" ? restOn.value : true;

    let turnaroundExample = "";
    if (restMinutesNum !== null && restMinutesNum >= 0) {
      const nextStart = minutesClock(19 * 60 + restMinutesNum);
      const nextDays = Math.floor((19 * 60 + restMinutesNum) / 1440);
      const daySuffix = nextDays > 0 ? ` (+${nextDays}d)` : "";
      turnaroundExample = restEnabled
        ? `A shift ending at 19:00 allows next start at ${nextStart}${daySuffix} (${formatHours(restMinutesNum)} rest)`
        : `Minimum rest check is off for auto-drafting (recovery shifts still require ${formatHours(restMinutesNum)})`;
    }
    // A two-week pay period is two whole workweeks, so it starts with one.
    const anchor = readLive("two_week_period_anchor_date");
    const periodStart =
      anchor?.kind === "date" ? parseLocalDate(anchor.value) : null;
    const periodDay =
      periodStart?.ok &&
      wk?.kind === "weekday" &&
      weekdayOffset(periodStart.value, wk.value) !== 0
        ? weekdayLabels[weekdays[localWeekday(periodStart.value)]]
        : null;
    return { turnaroundExample, maxDaysNum, wkName, periodDay };
  })();
  const periodWarning = rulePreview?.periodDay
    ? `The two-week pay period starts on a ${rulePreview.periodDay}, but workweeks start on ${rulePreview.wkName}. A pay period is normally two whole workweeks, so two-week limits and weekly overtime will not line up. Your payroll office can confirm both.`
    : "";
  // Read aloud when an edit brings the warning up, not on every visit.
  const periodEdited =
    drafts.has("two_week_period_anchor_date") ||
    drafts.has("workweek_start_weekday");
  useAnnouncement(periodEdited ? periodWarning : "");

  return (
    <section className="page" aria-labelledby="page-title">
      <DirtyPageGuard dirty={drafts.size > 0} subject="scheduling rules" />
      <header className="page-header">
        <div className="page-heading">
          <h1 id="page-title">Settings</h1>
          <p className="page-lede">
            Configure scheduling rules, appearance, shift card style, and
            onboarding so Shift Happens fits your department.
          </p>
        </div>
      </header>

      <div
        className="tabs"
        role="tablist"
        aria-label="Settings sections"
        onKeyDown={onTabKeyDown}
      >
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "rules", `${tabsId}-rules`)}
          onClick={() => setTab("rules")}
        >
          Scheduling rules
        </button>
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "appearance", `${tabsId}-appearance`)}
          onClick={() => setTab("appearance")}
        >
          Appearance &amp; themes ({THEMES.length})
        </button>
        <button
          type="button"
          className="tab"
          {...tabProps(activeTab === "welcome", `${tabsId}-welcome`)}
          onClick={() => setTab("welcome")}
        >
          Welcome &amp; system
        </button>
      </div>

      <div className="tab-panel" {...panelProps(`${tabsId}-${activeTab}`)}>
        {activeTab === "appearance" && (
          <div className="set-themes">
            <section className="fluent-card set-board-display-card">
              <div className="fluent-card-head">
                <h2>Board display</h2>
                <span className="tag tag-ok">Saves automatically</span>
              </div>
              <div className="fluent-card-body set-board-rows">
                <div className="set-themes-intro">
                  <div className="set-board-copy">
                    <h3>Shift card style</h3>
                    <p className="field-help">
                      Choose calm tinted cards with a crisp color accent bar
                      (recommended for low eye strain in dark &amp; clinical
                      themes) or classic solid-fill magnets.
                    </p>
                  </div>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Board shift card style"
                  >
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
                <div className="set-themes-intro rule-top set-board-row-sep">
                  <div className="set-board-copy">
                    <h3>Multi-week board layout (4W &amp; 6W)</h3>
                    <p className="field-help">
                      Keep the compact spreadsheet-style code grid (all 28 or 42
                      days side by side), or switch to Pattern overview or
                      Focus+Context (4W/6W heatmap strip above a full-detail
                      week lens). Also available under View on the Schedule
                      board.
                    </p>
                  </div>
                  <div
                    className="segmented"
                    role="group"
                    aria-label="Multi-week board layout"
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
              </div>
            </section>

            <div className="set-themes-intro">
              <p className="muted">
                Select any palette below to apply and save it immediately across
                every screen. Shift cards automatically keep WCAG AA text
                contrast on every theme.
              </p>
              <div
                className="pill-row"
                role="group"
                aria-label="Filter themes by tone"
              >
                {(
                  [
                    ["all", `All (${THEMES.length})`],
                    ["light", "Light"],
                    ["dark", "Dark"],
                    ["accessibility", "Accessibility"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className="pill"
                    aria-pressed={themeFilter === value}
                    onClick={() => setThemeFilter(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {THEME_CATEGORIES.map((category) => {
              const group = THEMES.filter((item) => {
                if (item.category !== category) return false;
                if (themeFilter === "light") {
                  return (
                    item.colorScheme === "light" ||
                    item.colorScheme === "system"
                  );
                }
                if (themeFilter === "dark") {
                  return (
                    item.colorScheme === "dark" || item.colorScheme === "system"
                  );
                }
                if (themeFilter === "accessibility") {
                  return item.category === "Accessibility";
                }
                return true;
              });
              if (group.length === 0) return null;
              return (
                <section key={category} className="set-theme-group">
                  <h2>{category}</h2>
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
              );
            })}
          </div>
        )}

        <Activity mode={activeTab === "rules" ? "visible" : "hidden"}>
          <div className="set-narrow">
            {settings.error && (
              <LoadError message={settings.error} onRetry={settings.reload} />
            )}
            {data === null
              ? !settings.error && (
                  <p className="status-line" role="status">
                    Loading saved settings…
                  </p>
                )
              : ruleGroups.map((group) => {
                  const rows = group.keys.flatMap((key) =>
                    data.filter((setting) => setting.key === key),
                  );
                  return (
                    rows.length > 0 && (
                      <section key={group.title} className="set-card">
                        <header className="set-card-head">
                          <h2>{group.title}</h2>
                        </header>
                        <div className="set-card-rows">
                          {rows.map((setting) => (
                            <SettingForm
                              key={`${setting.key}:${setting.revision}`}
                              setting={setting}
                              reload={settings.reload}
                              pending={drafts.get(setting.key)}
                              onDraft={(value) =>
                                setDrafts((previous) => {
                                  const next = new Map(previous);
                                  if (value) next.set(setting.key, value);
                                  else next.delete(setting.key);
                                  return next;
                                })
                              }
                              onSaved={(saved) =>
                                setSavedRows((previous) =>
                                  new Map(previous).set(saved.key, saved),
                                )
                              }
                            />
                          ))}
                        </div>
                        {group.title === "Workweek and payroll" &&
                          periodWarning && (
                            <p className="notice notice-warn">
                              {periodWarning}
                            </p>
                          )}
                        {group.title === "Rest and consecutive-day rules" &&
                          rulePreview && (
                            <div className="set-live-preview" role="status">
                              <strong>Live rule preview:</strong>{" "}
                              {[
                                rulePreview.turnaroundExample,
                                rulePreview.maxDaysNum !== null
                                  ? `Max ${rulePreview.maxDaysNum} consecutive working ${rulePreview.maxDaysNum === 1 ? "day" : "days"}`
                                  : "",
                                rulePreview.wkName
                                  ? `Workweek starts ${rulePreview.wkName}`
                                  : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </div>
                          )}
                      </section>
                    )
                  );
                })}
          </div>
        </Activity>

        {activeTab === "welcome" && (
          <div className="set-narrow">
            <section className="panel set-welcome-card">
              <div className="set-welcome-head">
                <div>
                  <h2>Welcome guide</h2>
                  <p className="field-help">
                    Replay the interactive tour, review your live setup
                    checklist, or pick a starter theme anytime. The guide
                    automatically stays in sync with your app layout.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={onOpenWelcome}
                >
                  Open welcome guide
                </button>
              </div>
              <label className="set-welcome-toggle">
                <input
                  type="checkbox"
                  checked={!welcomeCompleted}
                  onChange={(e) => onToggleWelcomeOnStartup(e.target.checked)}
                />
                <span>
                  Show the welcome guide automatically next time Shift Happens
                  opens
                </span>
              </label>
            </section>

            {holidayYearSetting && (
              <section className="set-group">
                <div className="set-link-row">
                  <div>
                    <h2>Holiday rotation start year</h2>
                    <p className="field-help">
                      Currently set to{" "}
                      <strong className="display">
                        {displayValue(holidayYearSetting)}
                      </strong>
                      . Manage holiday dates and alternating sets on the
                      Holidays screen.
                    </p>
                  </div>
                  <Link className="btn" to="/holidays">
                    Open Holidays
                  </Link>
                </div>
              </section>
            )}

            {data && data.some(isSystemDefaultFact) && (
              <section className="set-group">
                <HowItWorks label="System defaults (read-only)">
                  <dl className="facts set-readonly">
                    {data.filter(isSystemDefaultFact).map((setting) => (
                      <div key={setting.key}>
                        <dt>{labels[setting.key]}</dt>
                        <dd>
                          {displayValue(setting)}
                          <span className="field-help">
                            {setting.description}
                          </span>
                        </dd>
                      </div>
                    ))}
                  </dl>
                </HowItWorks>
              </section>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
