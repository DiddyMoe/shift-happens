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
import { THEMES, type ThemePreference } from "./lib/themes";

interface CommandItem {
  readonly id: string;
  readonly group: "Quick actions" | "Screens" | "Color themes";
  readonly label: string;
  readonly detail: string;
  readonly keywords: string;
  readonly run: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  onOpenWelcome: () => void;
  onOpenHelp: () => void;
  onToggleSidebar: () => void;
  onSelectTheme: (theme: ThemePreference) => void;
  currentTheme: ThemePreference;
}

export function CommandPalette({
  open,
  onClose,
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
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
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

  const items = useMemo<readonly CommandItem[]>(() => {
    const go = (path: string) => () => {
      onClose();
      void navigate(path);
    };
    const scheduleAction = (open: string) =>
      go(
        "/?" +
          new URLSearchParams(scheduleId ? { id: scheduleId, open } : { open }),
      );
    const quickActions: CommandItem[] = [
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
        label: "Open Help & Quick Reference (F1)",
        detail: "How-to guides, shortcuts, and printable cheat sheet",
        keywords: "docs manual f1 shortcuts",
        run: () => {
          onClose();
          onOpenHelp();
        },
      },
      {
        id: "action-sidebar",
        group: "Quick actions",
        label: "Toggle navigation sidebar (Ctrl+B)",
        detail: "Expand or collapse the left navigation rail",
        keywords: "collapse expand rail menu",
        run: () => {
          onClose();
          onToggleSidebar();
        },
      },
    ];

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

    return [...quickActions, ...screenItems, ...themeItems];
  }, [
    currentTheme,
    navigate,
    onClose,
    onOpenHelp,
    onOpenWelcome,
    onSelectTheme,
    onToggleSidebar,
    scheduleId,
  ]);

  const filtered = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!trimmed) {
      // Show quick actions + all screens by default; themes surface on search or scroll.
      return items.filter((item) => item.group !== "Color themes");
    }
    const terms = trimmed.split(/\s+/);
    return items.filter((item) => {
      const hay = `${item.label} ${item.detail} ${item.keywords}`.toLowerCase();
      return terms.every((term) => hay.includes(term));
    });
  }, [items, query]);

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
      setActiveIndex((i) =>
        filtered.length === 0 ? 0 : (i + 1) % filtered.length,
      );
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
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
              aria-label="Jump to a screen, action, or color theme"
              aria-expanded="true"
              aria-controls="cmdk-listbox"
              aria-activedescendant={
                filtered[safeIndex]
                  ? `cmdk-opt-${filtered[safeIndex].id}`
                  : undefined
              }
              className="cmdk-input"
              placeholder="Jump to a screen, action, or color theme…"
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveIndex(0);
              }}
            />
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={onClose}
            >
              Esc
            </button>
          </div>
          <div
            ref={listRef}
            id="cmdk-listbox"
            className="cmdk-list"
            role="listbox"
            aria-label="Matching commands"
          >
            {filtered.length === 0 ? (
              <p className="cmdk-empty">
                No matching screens, actions, or themes.
              </p>
            ) : (
              filtered.map((item, index) => {
                const showGroup =
                  index === 0 || filtered[index - 1]?.group !== item.group;
                return (
                  <div key={item.id}>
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
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={item.run}
                    >
                      <div className="cmdk-item-main">
                        <strong>{item.label}</strong>
                        <span className="cmdk-item-detail">{item.detail}</span>
                      </div>
                      <span className="tag">{item.group}</span>
                    </button>
                  </div>
                );
              })
            )}
          </div>
          <footer className="cmdk-footer">
            <span>
              Type a theme name (like Nord, Paper, or Clinical) to switch
              instantly
            </span>
            <span>↑↓ Navigate · Enter Select</span>
          </footer>
        </div>
      )}
    </dialog>
  );
}
