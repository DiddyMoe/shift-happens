import { useEffect, useRef, type RefObject } from "react";
import type { CommandItem } from "./commands";

function highlightMatch(text: string, query: string) {
  const cleaned = query.trim().replace(/^\?+/, "").trim();
  if (!cleaned) return text;
  const terms = Array.from(
    new Set(
      cleaned
        .split(/\s+/)
        .map((t) => t.trim())
        .filter((t) => t.length > 0),
    ),
  ).sort((a, b) => b.length - a.length);
  if (terms.length === 0) return text;
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(re);
  if (parts.length <= 1) return text;
  return (
    <>
      {parts.map((part, idx) =>
        idx % 2 === 1 ? (
          <mark className="cmdk-hl" key={idx}>
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

interface CommandOptionsProps {
  /** The list's id. An option's id is this and its item's id. */
  id: string;
  items: readonly CommandItem[];
  query: string;
  /** The highlighted option. -1 for none. */
  activeIndex: number;
  onActivate: (index: number) => void;
  onChoose: (item: CommandItem) => void;
  /** True after an arrow key moved the highlight. The list scrolls then, and
   * the mouse has not moved even though another option is under it. */
  keyboardNavRef: RefObject<boolean>;
}

/** The listbox under a search field. The field keeps the focus. */
export function CommandOptions({
  id,
  items,
  query,
  activeIndex,
  onActivate,
  onChoose,
  keyboardNavRef,
}: CommandOptionsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-cmdk-index="${activeIndex}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, query]);
  return (
    <div
      ref={listRef}
      id={id}
      className="cmdk-list"
      role="listbox"
      aria-label="Matching commands"
      hidden={items.length === 0}
    >
      {items.map((item, index) => (
        <div key={item.id} role="presentation">
          {items[index - 1]?.group !== item.group && (
            <div className="cmdk-group-label" aria-hidden="true">
              {item.group}
            </div>
          )}
          <button
            id={`${id}-${item.id}`}
            data-cmdk-index={index}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={index === activeIndex}
            className={`cmdk-item${index === activeIndex ? " is-active" : ""}`}
            onMouseMove={() => {
              if (keyboardNavRef.current) {
                keyboardNavRef.current = false;
                return;
              }
              if (activeIndex !== index) onActivate(index);
            }}
            onClick={() => onChoose(item)}
          >
            <div className="cmdk-item-main">
              <strong>{highlightMatch(item.label, query)}</strong>
              <span className="cmdk-item-detail">
                {highlightMatch(item.detail, query)}
              </span>
            </div>
            {item.shortcut && <kbd>{item.shortcut}</kbd>}
          </button>
        </div>
      ))}
    </div>
  );
}
