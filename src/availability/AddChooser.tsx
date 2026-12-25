import { useEffect, useEffectEvent, useRef } from "react";
import { rangeText } from "../inbox/words";
import { entryKinds, type EntryKind } from "./entryKinds";

/** 1-click quick-save popover for chosen days, with an option to open the full
 * drawer when partial hours, notes, or repeating patterns are needed. */
export function AddChooser({
  name,
  from,
  to,
  at,
  busy = false,
  onQuickSave,
  onChooseDetails,
  onClose,
}: {
  name: string;
  from: string;
  to: string;
  at: { readonly x: number; readonly y: number };
  busy?: boolean;
  onQuickSave: (kind: EntryKind) => void;
  onChooseDetails: (kind: EntryKind) => void;
  onClose: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    // A shortcut can open a dialog over this. The keys are then the dialog's,
    // and closing it returns focus here.
    if (document.querySelector("dialog[open]")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    // The backdrop blocks the page, so Tab stays inside until Escape.
    if (event.key !== "Tab") return;
    const buttons = [...(panel.current?.querySelectorAll("button") ?? [])];
    const index = buttons.findIndex((b) => b === document.activeElement);
    if (index < 0 || index === (event.shiftKey ? 0 : buttons.length - 1)) {
      event.preventDefault();
      buttons.at(event.shiftKey ? -1 : 0)?.focus();
    }
  });
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>(".off-chooser-kind")?.focus();
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);
  return (
    <>
      <div className="board-ctx-backdrop" onClick={onClose} />
      <div
        ref={panel}
        className="off-chooser"
        role="dialog"
        aria-modal="true"
        aria-labelledby="off-chooser-title"
        style={{
          left: Math.max(12, Math.min(at.x, window.innerWidth - 332)),
          top: Math.max(12, Math.min(at.y, window.innerHeight - 310)),
        }}
      >
        <header>
          <p id="off-chooser-title">
            <b>{name}</b>
            <span>{rangeText(from, to)} · 1 click saves all-day</span>
          </p>
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            aria-label="Cancel"
            onClick={onClose}
          >
            ✕
          </button>
        </header>
        <div className="off-chooser-kinds">
          {entryKinds.map((kind) => (
            <button
              key={kind.label}
              type="button"
              className="off-chooser-kind"
              disabled={busy}
              onClick={() => onQuickSave(kind)}
            >
              <span
                className={`off-swatch is-${kind.looks}`}
                aria-hidden="true"
              />
              {kind.label}
            </button>
          ))}
        </div>
        <div className="off-chooser-foot">
          <button
            type="button"
            className="btn btn-sm btn-quiet"
            disabled={busy}
            onClick={() => onChooseDetails(entryKinds[0]!)}
          >
            Hours, notes or repeat…
          </button>
        </div>
      </div>
    </>
  );
}
