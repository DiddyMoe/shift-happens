import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { SearchIcon } from "./components/icons";
import { ModalDialog } from "./components/ModalDialog";
import type { CommandActions } from "./typeIt/commandActions";
import { CommandOptions } from "./typeIt/CommandOptions";
import {
  readRecents,
  recordRecent,
  searchCommands,
  useCommandItems,
  type CommandItem,
} from "./typeIt/commands";

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  actions: CommandActions;
}

/**
 * Spotlight Glass Command Dock (Surface 4 Bold).
 * Migrated to ModalDialog, adds SearchIcon, custom clear button, Home/End/
 * PageUp/PageDown keyboard navigation, and inline Help answer preview.
 */
export function CommandPalette({
  open,
  onClose,
  actions,
}: CommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [recentIds, setRecentIds] = useState<string[]>(() => readRecents());
  const keyboardNavRef = useRef(false);
  const { items, isLoading, hasFailed } = useCommandItems(open, actions);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setActiveIndex(0);
      setRecentIds(readRecents());
    }
  }

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const filtered = useMemo(
    () => searchCommands(items, query, recentIds),
    [items, query, recentIds],
  );
  const safeIndex =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);
  const activeItem = filtered[safeIndex];

  if (!open) return null;

  function choose(item: CommandItem) {
    recordRecent(item.id);
    onClose();
    item.run();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.nativeEvent.isComposing) return;
    const len = filtered.length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      keyboardNavRef.current = true;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((i) => (len === 0 ? 0 : (i + step + len) % len));
      if (event.target !== inputRef.current) inputRef.current?.focus();
      return;
    }
    if (event.target !== inputRef.current) return;
    if (event.key === "PageDown" && len > 0) {
      event.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((i) => Math.min(len - 1, i + 6));
      return;
    }
    if (event.key === "PageUp" && len > 0) {
      event.preventDefault();
      keyboardNavRef.current = true;
      setActiveIndex((i) => Math.max(0, i - 6));
      return;
    }
    if (event.key === "Escape" && query.trim() !== "") {
      event.preventDefault();
      event.stopPropagation();
      setQuery("");
      setActiveIndex(0);
      return;
    }
    if (event.key === "Enter" && activeItem) {
      event.preventDefault();
      choose(activeItem);
    }
  }

  return (
    <ModalDialog
      busy={false}
      className="cmdk-dialog"
      aria-label="Command dock"
      onKeyDown={handleKeyDown}
      onClose={onClose}
    >
      <div className="cmdk-shell">
        <div className="cmdk-input-row">
          <span className="cmdk-search-icon" aria-hidden="true">
            <SearchIcon />
          </span>
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-label="Jump to an employee, schedule, screen, action, theme, or help answer"
            aria-expanded={filtered.length > 0}
            aria-controls="cmdk-listbox"
            aria-activedescendant={
              activeItem ? `cmdk-listbox-${activeItem.id}` : undefined
            }
            className="cmdk-input"
            placeholder="Jump to a person, schedule, screen, theme, or type ? for help…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
          />
          {query && (
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              aria-label="Clear search"
              onClick={() => {
                setQuery("");
                setActiveIndex(0);
                inputRef.current?.focus();
              }}
            >
              Clear
            </button>
          )}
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
            ? "No matches"
            : `${filtered.length} ${filtered.length === 1 ? "match" : "matches"}`}
        </p>
        {filtered.length === 0 && (
          <p className="cmdk-empty">
            No matching staff, schedules, screens, actions, themes, or help
            topics.
          </p>
        )}
        <div className="cmdk-body-split">
          <CommandOptions
            id="cmdk-listbox"
            items={filtered}
            query={query}
            activeIndex={safeIndex}
            onActivate={setActiveIndex}
            onChoose={choose}
            keyboardNavRef={keyboardNavRef}
          />
          {activeItem && (
            <aside className="cmdk-preview-pane" aria-label="Selection preview">
              <span className="cmdk-preview-kicker">{activeItem.group}</span>
              <h3>{activeItem.label}</h3>
              {activeItem.swatches && activeItem.swatches.length > 0 && (
                <div className="cmdk-preview-swatches" aria-hidden="true">
                  {activeItem.swatches.map((color, idx) => (
                    <span
                      key={idx}
                      className="cmdk-preview-swatch"
                      style={{ background: color }}
                    />
                  ))}
                </div>
              )}
              {activeItem.previewParagraphs ? (
                activeItem.previewParagraphs
                  .slice(0, 2)
                  .map((para, idx) => <p key={idx}>{para}</p>)
              ) : (
                <p>{activeItem.detail}</p>
              )}
              <p className="fine-print">
                Press <kbd>Enter</kbd> to{" "}
                {activeItem.group === "Help answers"
                  ? "open this guide in Help"
                  : activeItem.group === "Color themes"
                    ? "apply this theme"
                    : "open"}
                {activeItem.shortcut ? ` (${activeItem.shortcut})` : ""}.
              </p>
            </aside>
          )}
        </div>
        <footer className="cmdk-footer">
          <span>
            {isLoading
              ? "Refreshing staff & schedules…"
              : hasFailed
                ? "Some staff or schedule records couldn’t load."
                : "Type a staff name, schedule, “? overtime”, or theme"}
          </span>
          <span>↑↓ move · Enter select · Esc clear/close</span>
        </footer>
      </div>
    </ModalDialog>
  );
}
