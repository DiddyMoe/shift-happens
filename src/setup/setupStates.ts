import { useSyncExternalStore } from "react";
import { onAppEvent } from "../lib/appEvents";
import {
  BACKUP_STALE_DAYS,
  backupAgeDays,
  getBackupScreen,
} from "../lib/backup";
import { shortMonths } from "../lib/calendar";
import { formatHours } from "../lib/duration";
import { listHolidays } from "../lib/holidays";
import { getSettings, readCommandResult } from "../lib/ipc";
import { localToday } from "../lib/localDate";
import { readPreference } from "../lib/preferences";
import { isActive } from "../lib/records";
import { policyFromSettings } from "../lib/schedulingPolicy";
import { listShiftTemplates } from "../lib/shiftTemplates";
import { plural } from "../lib/text";
import { CIRCADIAN_AUTO_KEY } from "../lib/theme";
import { getThemeDefinition, isThemePreference } from "../lib/themes";
import { loadWeeklyUsage } from "../shift-templates/shiftUsage";

/** The line under one entry of the Setup list. */
export interface SetupLine {
  readonly text?: string;
  /** What needs a look, in words. */
  readonly alert?: string;
}

const loaders = {
  shifts: async (): Promise<SetupLine> => {
    const [shifts, usage] = await Promise.all([
      listShiftTemplates("active").then(readCommandResult),
      loadWeeklyUsage().catch(() => null),
    ]);
    if (shifts.length === 0) return { alert: "No active shifts" };
    const unused = usage
      ? shifts.filter((row) => !usage.shifts.has(row.id)).length
      : 0;
    return {
      text: plural(shifts.length, "shift time"),
      ...(unused > 0 && { alert: `${unused} not used` }),
    };
  },
  needs: async (): Promise<SetupLine> => {
    const usage = await loadWeeklyUsage();
    return usage.total === 0
      ? { alert: "No shifts set" }
      : { text: `${plural(usage.total, "shift")} a week` };
  },
  rules: async (): Promise<SetupLine> => {
    const policy = policyFromSettings(readCommandResult(await getSettings()));
    const rest = policy.quickTurnaroundRuleEnabled
      ? `${formatHours(policy.minimumRestMinutes)} rest`
      : "No rest rule";
    return {
      text: `${rest}, ${plural(policy.maxConsecutiveWorkdays, "day")} in a row`,
      ...(policy.twoWeekAnchorDate === null && {
        alert: "Pay-period start not set",
      }),
    };
  },
  holidays: async (): Promise<SetupLine> => {
    const year = Number(localToday().slice(0, 4));
    const rows = readCommandResult(await listHolidays(year)).filter(
      (row) => isActive(row) && row.resolved_date !== null,
    );
    const groups = new Set(
      rows.map((row) => row.holiday_set).filter((set) => set !== "none"),
    ).size;
    const byDate = new Map<string, number>();
    for (const row of rows) {
      if (!row.resolved_date) continue;
      byDate.set(row.resolved_date, (byDate.get(row.resolved_date) ?? 0) + 1);
    }
    const collisions = [...byDate.values()].filter((n) => n > 1).length;
    return {
      text: `${rows.length} in ${year}${groups === 2 ? ", two groups" : ""}`,
      ...(collisions > 0 && {
        alert: plural(collisions, "date collision"),
      }),
    };
  },
  backup: async (): Promise<SetupLine> => {
    const backups = readCommandResult(await getBackupScreen());
    if (!backups.history_available) return {};
    const saved = backups.last_successful_backup;
    if (backups.last_manual_backup?.status === "failed")
      return { alert: "Last backup failed" };
    if (!saved) return { alert: "Never saved" };
    const at = new Date(saved.completed_at);
    const age = backupAgeDays(saved.completed_at);
    if (age === null) return {};
    const year =
      at.getFullYear() === new Date().getFullYear()
        ? ""
        : `, ${at.getFullYear()}`;
    const text = `Saved ${shortMonths[at.getMonth()]} ${at.getDate()}${year}`;
    return age > BACKUP_STALE_DAYS
      ? { alert: `${text}, ${age} days ago` }
      : { text };
  },
  appearance: async (): Promise<SetupLine> => {
    const auto = readPreference(CIRCADIAN_AUTO_KEY) === "true";
    const saved = readCommandResult(await getSettings()).find(
      ({ key }) => key === "theme_preference",
    )?.value?.value;
    const shown = document.documentElement.dataset.theme;
    const theme =
      saved === "system" && (shown === "light" || shown === "dark")
        ? saved
        : shown;
    if (!isThemePreference(theme)) return {};
    const name = getThemeDefinition(theme).name;
    return { text: auto ? `Auto · ${name}` : name };
  },
};
type LoadedKey = keyof typeof loaders;
export type SetupKey = LoadedKey | "about";
type SetupLines = Readonly<Partial<Record<SetupKey, SetupLine>>>;

const about: SetupLines = { about: { text: `Version ${__APP_VERSION__}` } };
let lines = about;
const listeners = new Set<() => void>();
const newest = new Map<LoadedKey, symbol>();

function show(next: SetupLines) {
  lines = next;
  for (const listener of listeners) listener();
}

function load(key: LoadedKey) {
  const request = Symbol();
  newest.set(key, request);
  const write = (line: SetupLine) => {
    if (newest.get(key) === request) show({ ...lines, [key]: line });
  };
  loaders[key]().then(write, () => write({}));
}
function loadAll() {
  for (const key of Object.keys(loaders) as LoadedKey[]) load(key);
}

let watching = false;

function watch() {
  if (watching) return;
  watching = true;
  const changed = () => {
    if (listeners.size) return loadAll();
    lines = about;
    newest.clear();
  };
  onAppEvent("operation", changed);
  new MutationObserver(() => {
    if (listeners.size) load("appearance");
  }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
}

function subscribe(listener: () => void) {
  watch();
  listeners.add(listener);
  loadAll();
  return () => {
    listeners.delete(listener);
  };
}

export const useSetupLines = () => useSyncExternalStore(subscribe, () => lines);
