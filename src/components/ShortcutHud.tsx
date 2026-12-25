import { useEffect, useId, useMemo, useRef, useState } from "react";
import { shortcutCategories, shortcuts } from "../lib/appManifest";
import { SearchIcon } from "./icons";
import { ModalDialog } from "./ModalDialog";

export function ShortcutHud({ onClose }: { onClose: () => void }) {
  const titleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return shortcuts;
    return shortcuts.filter(
      (item) =>
        item.action.toLowerCase().includes(q) ||
        item.keys.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q),
    );
  }, [query]);

  return (
    <ModalDialog
      className="dialog shortcut-hud-dialog"
      aria-labelledby={titleId}
      busy={false}
      onClose={onClose}
      onKeyDown={(event) => {
        if (event.key === "Escape" && query.trim() !== "") {
          event.preventDefault();
          event.stopPropagation();
          setQuery("");
          inputRef.current?.focus();
        }
      }}
    >
      <div className="shortcut-hud-head">
        <div>
          <h2 id={titleId}>Keyboard shortcuts</h2>
          <p className="fine-print">Press ? anytime outside text fields</p>
        </div>
        <div className="cluster" style={{ gap: 8 }}>
          <span className="tag">
            {filtered.length} of {shortcuts.length}
          </span>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            onClick={onClose}
          >
            Close (Esc)
          </button>
        </div>
      </div>
      <div className="shortcut-hud-search">
        <label className="shortcut-hud-field">
          <SearchIcon />
          <input
            ref={inputRef}
            type="search"
            aria-label="Filter keyboard shortcuts"
            placeholder="Filter shortcuts (e.g. swap, undo, free staff, stamp)…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              aria-label="Clear filter"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
            >
              Clear
            </button>
          )}
        </label>
      </div>
      <div className="shortcut-hud-grid">
        {shortcutCategories.map((category) => {
          const items = filtered.filter((s) => s.category === category);
          if (!items.length) return null;
          return (
            <section key={category} className="shortcut-hud-group">
              <h3>{category}</h3>
              <ul>
                {items.map((item) => (
                  <li key={`${item.category}:${item.keys}`}>
                    <span>{item.action}</span>
                    <kbd>{item.keys}</kbd>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {filtered.length === 0 && (
          <p className="muted">No shortcuts match &ldquo;{query}&rdquo;.</p>
        )}
      </div>
    </ModalDialog>
  );
}
