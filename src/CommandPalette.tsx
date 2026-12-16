import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useLocation, useNavigate } from "react-router";
import { managerRoutes } from "./lib/appManifest";
import { trapDialogFocus } from "./lib/dialogFocus";
import {
  employmentLabels,
  listEmployees,
  type Employee,
} from "./lib/employees";
import { readCommandResult } from "./lib/ipc";
import { displayLocalDate } from "./lib/localDate";
import { listSchedules, type Schedule } from "./lib/schedules";
import { THEMES, type ThemePreference } from "./lib/themes";

interface CommandItem {
  readonly id: string;
  readonly group:
    "Quick actions" | "People" | "Schedules" | "Screens" | "Color themes";
  readonly label: string;
  readonly detail: string;
  readonly keywords: string;
  readonly shortcut?: string | undefined;
  readonly run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onOpenTriage: () => void;
  onOpenWelcome: () => void;
  onOpenHelp: () => void;
  onToggleSidebar: () => void;
  onSelectTheme: (theme: ThemePreference) => void;
  currentTheme: ThemePreference;
}

export function CommandPalette({
  open,
  onClose,
  onOpenTriage,
  onOpenWelcome,
  onOpenHelp,
  onToggleSidebar,
  onSelectTheme,
  currentTheme,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const scheduleId =
    pathname === "/" ? new URLSearchParams(search).get("id") : null;
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [loadingEntities, setLoadingEntities] = useState(false);
  const [entitiesError, setEntitiesError] = useState(false);
  const keyboardNavRef = useRef(false);
  const [entities, setEntities] = useState<{
    employees: readonly Employee[];
    schedules: readonly Schedule[];
  }>({ employees: [], schedules: [] });
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setEntitiesError(false);
      setLoadingEntities(true);
    }
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  // Load active staff and schedules lazily when the palette opens for instant entity search.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let failed = false;
    void Promise.all([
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
    ]).then(([employees, schedules]) => {
      if (!cancelled) {
        setEntities({ employees, schedules });
        setEntitiesError(failed);
        setLoadingEntities(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const items = useMemo<readonly CommandItem[]>(() => {
    const go = (path: string) => () => {
      onClose();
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
        id: "action-triage",
        group: "Quick actions",
        label: "Open Morning Triage",
        detail:
          "Review pending PTO, due drafts, unpublished finals, and backup health",
        keywords: "attention inbox triage pto overdue publish backup morning",
        shortcut: "Ctrl+I",
        run: () => {
          onClose();
          onOpenTriage();
        },
      },
      {
        id: "action-calloff",
        group: "Quick actions",
        label: "Cover a call-off…",
        detail: "Find compliant replacements for an unplanned absence",
        keywords: "sick absent replace coverage emergency callout call off",
        run: scheduleAction("calloff"),
      },
      {
        id: "action-generate",
        group: "Quick actions",
        label: "Generate a draft schedule…",
        detail: "Open Generate on Schedule",
        keywords: "new draft schedule create build",
        run: scheduleAction("generate"),
      },
      {
        id: "action-issues",
        group: "Quick actions",
        label: "Review schedule issues",
        detail: "Open rule checks on the active schedule",
        keywords: "validation errors warnings check",
        run: scheduleAction("issues"),
      },
      {
        id: "action-welcome",
        group: "Quick actions",
        label: "Open Welcome Guide",
        detail: "Replay the interactive setup tour and checklist",
        keywords: "onboarding intro walkthrough first time",
        run: () => {
          onClose();
          onOpenWelcome();
        },
      },
      {
        id: "action-help",
        group: "Quick actions",
        label: "Open Help & Quick Reference",
        detail: "How-to guides, shortcuts, and printable cheat sheet",
        keywords: "docs manual f1 shortcuts",
        shortcut: "F1",
        run: () => {
          onClose();
          onOpenHelp();
        },
      },
      {
        id: "action-sidebar",
        group: "Quick actions",
        label: "Toggle navigation sidebar",
        detail: "Expand or collapse the left navigation rail",
        keywords: "collapse expand rail menu",
        shortcut: "Ctrl+B",
        run: () => {
          onClose();
          onToggleSidebar();
        },
      },
    ];

    const peopleItems: CommandItem[] = entities.employees.map((emp) => ({
      id: `emp-${emp.id}`,
      group: "People",
      label: emp.display_name,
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
      run: go(`/?id=${encodeURIComponent(s.id)}`),
    }));

    const screenItems: CommandItem[] = managerRoutes.map((route) => ({
      id: `route-${route.key}`,
      group: "Screens",
      label: route.label,
      detail: route.detail,
      keywords: `${route.label} ${route.detail} ${route.path}`,
      run: go(route.path),
    }));

    const themeItems: CommandItem[] = THEMES.map((theme) => ({
      id: `theme-${theme.id}`,
      group: "Color themes",
      label: `Theme: ${theme.name}${theme.id === currentTheme ? " (Active)" : ""}`,
      detail: `${theme.category} — ${theme.description}`,
      keywords: `color appearance palette ${theme.name} ${theme.category} ${theme.badge ?? ""}`,
      run: () => {
        onSelectTheme(theme.id);
        onClose();
      },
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
    onClose,
    onOpenHelp,
    onOpenTriage,
    onOpenWelcome,
    onSelectTheme,
    onToggleSidebar,
    scheduleId,
  ]);

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      // Show quick actions, recent schedules, and screens by default; people & themes appear on search.
      return items.filter(
        (item) =>
          item.group === "Quick actions" ||
          item.group === "Screens" ||
          (item.group === "Schedules" &&
            entities.schedules
              .slice(0, 4)
              .some((s) => `plan-${s.id}` === item.id)),
      );
    }
    const terms = trimmed.split(/\s+/);
    const scored: { item: CommandItem; score: number }[] = [];
    for (const item of items) {
      const labelLow = item.label.toLowerCase();
      const hay = `${labelLow} ${item.detail} ${item.keywords}`.toLowerCase();
      if (!terms.every((term) => hay.includes(term))) continue;
      let score = 0;
      if (labelLow === trimmed) score += 100;
      else if (labelLow.startsWith(trimmed)) score += 60;
      else if (terms.every((term) => labelLow.includes(term))) score += 30;
      scored.push({ item, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((entry) => entry.item);
  }, [items, query, entities.schedules]);

  const safeIndex =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    if (!open) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cmdk-index="${safeIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [open, safeIndex, query]);

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.target !== inputRef.current || event.nativeEvent.isComposing) {
      trapDialogFocus(event);
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((i) =>
        filtered.length === 0 ? 0 : (i + 1) % filtered.length,
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((i) =>
        filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length,
      );
      return;
    }
    if (event.key === "Enter" && filtered[safeIndex]) {
      event.preventDefault();
      filtered[safeIndex].run();
      return;
    }
    trapDialogFocus(event);
  }

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="cmdk-dialog"
      aria-label="Quick Jump"
      onKeyDown={handleKeyDown}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      {open && (
        <div className="cmdk-shell">
          <div className="cmdk-input-row">
            <input
              ref={inputRef}
              type="search"
              role="combobox"
              aria-label="Jump to an employee, schedule, screen, action, or theme"
              aria-expanded="true"
              aria-controls="cmdk-listbox"
              aria-activedescendant={
                filtered[safeIndex]
                  ? `cmdk-opt-${filtered[safeIndex].id}`
                  : undefined
              }
              className="cmdk-input"
              placeholder="Jump to a person, schedule, screen, action, or theme…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              aria-label="Close (Esc)"
              onClick={onClose}
            >
              Esc
            </button>
          </div>
          <p className="visually-hidden" role="status">
            {filtered.length === 0
              ? ""
              : `${filtered.length} ${filtered.length === 1 ? "match" : "matches"}`}
          </p>
          {filtered.length === 0 && (
            <p className="cmdk-empty" role="status">
              No matching staff, schedules, screens, actions, or themes.
            </p>
          )}
          <div
            ref={listRef}
            id="cmdk-listbox"
            className="cmdk-list"
            role="listbox"
            aria-label="Matching commands"
            hidden={filtered.length === 0}
          >
            {filtered.map((item, index) => {
              const showGroup =
                index === 0 || filtered[index - 1]?.group !== item.group;
              return (
                <div key={item.id} role="presentation">
                  {showGroup && (
                    <div className="cmdk-group-label" aria-hidden="true">
                      {item.group}
                    </div>
                  )}
                  <button
                    id={`cmdk-opt-${item.id}`}
                    data-cmdk-index={index}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={index === safeIndex}
                    className={`cmdk-item${index === safeIndex ? " is-active" : ""}`}
                    onMouseMove={() => {
                      if (keyboardNavRef.current) {
                        keyboardNavRef.current = false;
                        return;
                      }
                      if (activeIndex !== index) setActiveIndex(index);
                    }}
                    onClick={item.run}
                  >
                    <div className="cmdk-item-main">
                      <strong>{item.label}</strong>
                      <span className="cmdk-item-detail">{item.detail}</span>
                    </div>
                    {item.shortcut && <kbd>{item.shortcut}</kbd>}
                  </button>
                </div>
              );
            })}
          </div>
          <footer className="cmdk-footer">
            <span>
              {loadingEntities
                ? "Refreshing staff & schedules…"
                : entitiesError
                  ? "Some staff or schedule records couldn’t load."
                  : "Type a staff name, schedule, “call off”, or theme (Nord, Clinical, Paper)"}
            </span>
            <span>↑↓ Navigate · Enter Select</span>
          </footer>
        </div>
      )}
    </dialog>
  );
}
