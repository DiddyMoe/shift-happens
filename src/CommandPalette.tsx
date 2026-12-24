import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { trapDialogFocus } from "./lib/dialogFocus";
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

export function CommandPalette({
  open,
  onClose,
  actions,
}: CommandPaletteProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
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
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => inputRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const filtered = useMemo(
    () => searchCommands(items, query, recentIds),
    [items, query, recentIds],
  );
  const safeIndex =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  function choose(item: CommandItem) {
    recordRecent(item.id);
    // Closing now, not on the next render, first returns focus to where it was.
    // A dialog that the command opens can then restore it there.
    dialogRef.current?.close();
    onClose();
    item.run();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDialogElement>) {
    if (event.target !== inputRef.current || event.nativeEvent.isComposing) {
      trapDialogFocus(event);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      keyboardNavRef.current = true;
      const step = event.key === "ArrowDown" ? 1 : -1;
      setActiveIndex((i) =>
        filtered.length === 0
          ? 0
          : (i + step + filtered.length) % filtered.length,
      );
      return;
    }
    if (event.key === "Enter" && filtered[safeIndex]) {
      event.preventDefault();
      choose(filtered[safeIndex]);
      return;
    }
    trapDialogFocus(event);
  }

  return (
    <dialog
      closedby="any"
      ref={dialogRef}
      className="cmdk-dialog"
      aria-label="Find"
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
              aria-expanded={filtered.length > 0}
              aria-controls="cmdk-listbox"
              aria-activedescendant={
                filtered[safeIndex]
                  ? `cmdk-listbox-${filtered[safeIndex].id}`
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
              ? "No matches"
              : `${filtered.length} ${filtered.length === 1 ? "match" : "matches"}`}
          </p>
          {filtered.length === 0 && (
            <p className="cmdk-empty">
              No matching staff, schedules, screens, actions, or themes.
            </p>
          )}
          <CommandOptions
            id="cmdk-listbox"
            items={filtered}
            query={query}
            activeIndex={safeIndex}
            onActivate={setActiveIndex}
            onChoose={choose}
            keyboardNavRef={keyboardNavRef}
          />
          <footer className="cmdk-footer">
            <span>
              {isLoading
                ? "Refreshing staff & schedules…"
                : hasFailed
                  ? "Some staff or schedule records couldn’t load."
                  : "Type a staff name, schedule, “call off”, or theme (Nord, Clinical, Paper)"}
            </span>
            <span>↑↓ to move · Enter to select</span>
          </footer>
        </div>
      )}
    </dialog>
  );
}
