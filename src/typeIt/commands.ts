import { useMemo } from "react";
import { useLocation, useNavigate } from "react-router";
import { useAsyncQuery } from "../hooks/useCommandQuery";
import {
  managerRoutes,
  routeByKey,
  type ManagerRouteKey,
} from "../lib/appManifest";
import {
  employmentLabels,
  listEmployees,
  type Employee,
} from "../lib/employees";
import { readCommandResult } from "../lib/ipc";
import { displayLocalDate } from "../lib/localDate";
import { readPreference, writePreference } from "../lib/preferences";
import { listSchedules, scheduleHref, type Schedule } from "../lib/schedules";
import { staffLabels } from "../lib/staffLabels";
import { THEMES } from "../lib/themes";
import type { CommandActions } from "./commandActions";

/**
 * The pages, people, schedules, actions and themes that can be jumped to. The
 * quick jump lists them, and so does the field over an open schedule.
 */

/** Earlier screen names and other words people search for. */
const screenKeywords: Partial<Record<ManagerRouteKey, string>> = {
  inbox: "attention triage pto overdue publish morning home",
  employees: "employees people roster",
  availability_pto: "availability pto vacation leave",
  shift_templates: "shift templates setup",
  positions_coverage: "positions coverage staffing setup",
  settings: "rules appearance setup",
  holidays: "setup",
  backup: "setup restore",
  about: "setup version license",
};
/** Screens that the new layout calls or splits differently. */
const railNames: Partial<
  Record<
    ManagerRouteKey,
    Partial<{ label: string; detail: string; path: string }>
  >
> = {
  employees: { label: "People" },
  settings: {
    label: "Rules",
    detail:
      "Rest between shifts, days in a row, work week and pay periods, and publish reminders",
    path: `${routeByKey.settings.path}?tab=rules`,
  },
};

const RECENTS_KEY = "shifthappens.cmdk.recents";

export function readRecents(): string[] {
  try {
    const raw = readPreference(RECENTS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((x): x is string => typeof x === "string").slice(0, 6)
      : [];
  } catch {
    return [];
  }
}

export function recordRecent(id: string) {
  const prev = readRecents().filter((x) => x !== id);
  writePreference(RECENTS_KEY, JSON.stringify([id, ...prev].slice(0, 6)));
}

export interface CommandItem {
  readonly id: string;
  readonly group:
    | "Recent"
    | "Quick actions"
    | "People"
    | "Schedules"
    | "Screens"
    | "Color themes";
  readonly label: string;
  readonly detail: string;
  readonly keywords: string;
  readonly shortcut?: string | undefined;
  readonly run: () => void;
}

const NO_ENTITIES = {
  employees: [] as readonly Employee[],
  schedules: [] as readonly Schedule[],
  failed: false,
};

// Load active staff and schedules each time the list opens. One list
// failing still leaves the other searchable.
async function loadEntities() {
  let failed = false;
  const [employees, schedules] = await Promise.all([
    listEmployees("active", null, "", { omit_notes: true })
      .then(readCommandResult)
      .catch(() => {
        failed = true;
        return [] as Employee[];
      }),
    listSchedules("non_archived")
      .then(readCommandResult)
      .catch(() => {
        failed = true;
        return [] as Schedule[];
      }),
  ]);
  return { employees, schedules, failed };
}

/** Everything there is to jump to, read again each time `active` turns on. */
export function useCommandItems(
  active: boolean,
  {
    onNavigate,
    onOpenWelcome,
    onOpenHelp,
    onToggleSidebar,
    onSelectTheme,
    currentTheme,
  }: CommandActions,
) {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const scheduleId =
    pathname === "/" ? new URLSearchParams(search).get("id") : null;
  // Earlier results stay searchable while they are read again.
  const query = useAsyncQuery(active ? "entities" : null, loadEntities);
  const entities = query.data ?? NO_ENTITIES;

  const items = useMemo<readonly CommandItem[]>(() => {
    const go = (path: string) => () => {
      onNavigate();
      void navigate(path);
    };
    const scheduleAction = (open: string) =>
      go(
        "/?" +
          new URLSearchParams(
            scheduleId ? { id: scheduleId, open } : { open },
          ).toString(),
      );
    const quickActions: CommandItem[] = [
      {
        id: "action-calloff",
        group: "Quick actions",
        label: "Cover a call-off…",
        detail: "Someone cannot come in: find who can take the shift",
        keywords: "sick absent replace coverage emergency callout call off",
        run: scheduleAction("calloff"),
      },
      {
        id: "action-generate",
        group: "Quick actions",
        label: "Build a draft schedule…",
        detail: "Choose the dates, see what goes in, then build it",
        keywords: "new draft schedule create generate",
        run: go("/?open=generate"),
      },
      {
        id: "action-issues",
        group: "Quick actions",
        label: "Open the schedule check",
        detail: "Problems and warnings on the schedule, grouped by cause",
        keywords: "issues validation errors warnings review rules",
        run: scheduleAction("issues"),
      },
      {
        id: "action-welcome",
        group: "Quick actions",
        label: "Open welcome guide",
        detail: "Replay the interactive setup tour and checklist",
        keywords: "onboarding intro walkthrough first time",
        run: onOpenWelcome,
      },
      {
        id: "action-help",
        group: "Quick actions",
        label: "Open help & quick reference",
        detail: "How-to guides, shortcuts, and printable cheat sheet",
        keywords: "docs manual f1 shortcuts",
        shortcut: "F1",
        run: onOpenHelp,
      },
    ];
    if (onToggleSidebar)
      quickActions.push({
        id: "action-sidebar",
        group: "Quick actions",
        label: "Toggle navigation sidebar",
        detail: "Expand or collapse the left navigation",
        keywords: "collapse expand rail menu",
        shortcut: "Ctrl+B",
        run: onToggleSidebar,
      });

    const { label } = staffLabels(entities.employees);
    const peopleItems: CommandItem[] = entities.employees.map((emp) => ({
      id: `emp-${emp.id}`,
      group: "People",
      label: label(emp.id, emp.display_name),
      detail: `${emp.first_name} ${emp.last_name} · ${employmentLabels[emp.employment_type]}`,
      keywords: `staff employee person ${emp.display_name} ${emp.first_name} ${emp.last_name} ${emp.employment_type}`,
      run: go(`/employees?employee=${encodeURIComponent(emp.id)}`),
    }));

    const scheduleItems: CommandItem[] = entities.schedules.map((s) => ({
      id: `plan-${s.id}`,
      group: "Schedules",
      label: s.name,
      detail: `${s.status === "final" ? "Final" : "Draft"} · ${displayLocalDate(s.start_date)} to ${displayLocalDate(s.end_date)}`,
      keywords: `schedule roster plan ${s.name} ${s.status} ${s.start_date}`,
      run: go(scheduleHref(s.id)),
    }));

    // The classic layout has the sidebar's names, the other one the rail's.
    const isClassic = onToggleSidebar !== null;
    const screenItems: CommandItem[] = managerRoutes.map((route) => {
      const { label, detail, path } = {
        ...route,
        ...(isClassic ? null : railNames[route.key]),
      };
      return {
        id: `route-${route.key}`,
        group: "Screens",
        label,
        detail,
        keywords: `open go to show ${route.label} ${route.path} ${screenKeywords[route.key] ?? ""}`,
        shortcut: route.key === "inbox" ? "Ctrl+I" : undefined,
        run: go(path),
      };
    });
    if (!isClassic)
      screenItems.push({
        id: "route-appearance",
        group: "Screens",
        label: "Appearance",
        detail: "Color themes and the layout",
        keywords: "open go to show setup settings theme classic",
        run: go(`${routeByKey.settings.path}?tab=appearance`),
      });

    const themeItems: CommandItem[] = THEMES.map((theme) => ({
      id: `theme-${theme.id}`,
      group: "Color themes",
      label: `Theme: ${theme.name}${theme.id === currentTheme ? " (Active)" : ""}`,
      detail: `${theme.category} — ${theme.description}`,
      keywords: `color appearance palette ${theme.name} ${theme.category} ${theme.badge ?? ""}`,
      run: () => onSelectTheme(theme.id),
    }));

    return [
      ...quickActions,
      ...peopleItems,
      ...scheduleItems,
      ...screenItems,
      ...themeItems,
    ];
  }, [
    currentTheme,
    entities.employees,
    entities.schedules,
    navigate,
    onNavigate,
    onOpenHelp,
    onOpenWelcome,
    onSelectTheme,
    onToggleSidebar,
    scheduleId,
  ]);
  return {
    items,
    isLoading: query.loading,
    hasFailed: query.currentData?.failed ?? false,
  };
}

/** Whether the item goes by this whole word, not only by part of one. */
export const hasWord = (item: CommandItem, word: string) =>
  `${item.label} ${item.keywords}`
    .toLowerCase()
    .split(/[^\p{L}\d]+/u)
    .includes(word.toLowerCase());

/** The items that match, best first. Without a query, the usual ones. */
export function searchCommands(
  items: readonly CommandItem[],
  query: string,
  recentIds: readonly string[],
): readonly CommandItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    const byId = new Map(items.map((item) => [item.id, item]));
    const recents = recentIds
      .flatMap((id) => byId.get(id) ?? [])
      .slice(0, 4)
      .map((item): CommandItem => ({ ...item, group: "Recent" }));
    const recentSet = new Set(recents.map((r) => r.id));
    const firstSchedules = new Set(
      items.filter(({ group }) => group === "Schedules").slice(0, 4),
    );
    // Show recent jumps, quick actions, recent schedules, and screens by default.
    const rest = items.filter(
      (item) =>
        !recentSet.has(item.id) &&
        (item.group === "Quick actions" ||
          item.group === "Screens" ||
          firstSchedules.has(item)),
    );
    return [...recents, ...rest];
  }
  const terms = trimmed.split(/\s+/);
  const scored: { item: CommandItem; score: number }[] = [];
  for (const item of items) {
    const labelLow = item.label.toLowerCase();
    const hay = `${labelLow} ${item.detail} ${item.keywords}`.toLowerCase();
    if (!terms.every((term) => hay.includes(term))) continue;
    let score = recentIds.includes(item.id) ? 15 : 0;
    if (labelLow === trimmed) score += 100;
    else if (labelLow.startsWith(trimmed)) score += 60;
    else if (terms.every((term) => labelLow.includes(term))) score += 30;
    // "staff" is the People page before it is everyone on the staff.
    else if (item.group === "Screens" && hasWord(item, trimmed)) score += 20;
    scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.map((entry) => entry.item);
}
