import type { RefObject } from "react";
import { rememberInspectorWidth } from "../lib/theme";

/** Keeps the docked inspector between 280px and 560px, and under half the window. */
function clampDockWidth(width: number) {
  return Math.max(
    280,
    Math.min(560, Math.round(window.innerWidth * 0.48), Math.round(width)),
  );
}

/** The docked panel's left edge. Drag it or press the arrow keys to resize. */
export function DockSplitter({
  inspector,
  width,
  onWidth,
  onResizing,
}: {
  inspector: RefObject<HTMLElement | null>;
  /** Null while the panel keeps its standard width. */
  width: number | null;
  onWidth: (width: number | null) => void;
  onResizing: (resizing: boolean) => void;
}) {
  const shownWidth = () =>
    inspector.current?.getBoundingClientRect().width ?? width ?? 360;
  return (
    <div
      className="ws-dock-splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize inspector panel"
      aria-valuemin={280}
      aria-valuemax={560}
      aria-valuenow={width ?? 360}
      tabIndex={0}
      title="Drag or press the arrow keys to resize the inspector (double-click to reset)"
      onDoubleClick={() => {
        onWidth(null);
        // A width outside 280 to 560 is read back as none saved.
        rememberInspectorWidth(0);
      }}
      onKeyDown={(event) => {
        // Alt with an arrow goes back or forward.
        if (event.altKey || event.ctrlKey || event.metaKey) return;
        // The handle is the panel's left edge: left widens it.
        const step =
          event.key === "ArrowLeft" ? 24 : event.key === "ArrowRight" ? -24 : 0;
        if (!step) return;
        event.preventDefault();
        event.stopPropagation();
        const next = clampDockWidth(shownWidth() + step);
        onWidth(next);
        rememberInspectorWidth(next);
      }}
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture(event.pointerId);
        const startX = event.clientX;
        const startWidth = shownWidth();
        onResizing(true);
        let latest: number | null = null;
        const onMove = (moveEvent: PointerEvent) => {
          latest = clampDockWidth(startWidth - (moveEvent.clientX - startX));
          onWidth(latest);
        };
        const onUp = () => {
          onResizing(false);
          if (latest !== null) rememberInspectorWidth(latest);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      }}
    />
  );
}
