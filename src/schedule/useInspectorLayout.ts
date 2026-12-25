import { emitAppEvent } from "../lib/appEvents";
import { useEffect, useRef, useState } from "react";

/** Tracks whether viewport is wide enough (>= 1080px) for the Docked Right Inspector. */
function useDockedViewport(): boolean {
  const [docked, setDocked] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(min-width: 1080px)").matches
      : true,
  );
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1080px)");
    const listener = (e: MediaQueryListEvent) => setDocked(e.matches);
    mq.addEventListener("change", listener);
    return () => mq.removeEventListener("change", listener);
  }, []);
  return docked;
}

/**
 * Coordinates the right docked inspector (>= 1080px) vs slide-over modal sheets
 * (< 1080px). Docked panels stay open when browsing WeekStrip or toolbar controls
 * and dismiss cleanly via Escape or the rail's Close button.
 */
export function useInspectorLayout({
  shiftOpen,
  issuesOpen,
  benchOpen = false,
  issuesFocus,
  candidateId,
  returnTo,
}: {
  shiftOpen: boolean;
  issuesOpen: boolean;
  benchOpen?: boolean | undefined;
  issuesFocus: string | null;
  candidateId: string;
  returnTo: string | null;
}) {
  const isDocked = useDockedViewport();
  const dockedOpen = isDocked && (shiftOpen || issuesOpen || benchOpen);
  const sheet = useRef<HTMLDialogElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const issuesDialog = useRef<HTMLDialogElement>(null);
  const benchDialog = useRef<HTMLDialogElement>(null);
  const issuesButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!shiftOpen || !candidateId || !returnTo?.startsWith("minimum:")) return;
    const root = isDocked ? inspector.current : sheet.current;
    const toggle = root?.querySelector<HTMLButtonElement>(
      ".as-row.is-on .as-pick",
    );
    toggle?.focus({ preventScroll: true });
    toggle?.scrollIntoView({ block: "start" });
  }, [isDocked, shiftOpen, candidateId, returnTo]);

  useEffect(() => {
    const sheetModal = sheet.current;
    const issuesModal = issuesDialog.current;
    const benchModal = benchDialog.current;
    if ((isDocked || !shiftOpen) && sheetModal?.open) sheetModal.close();
    if ((isDocked || !issuesOpen) && issuesModal?.open) issuesModal.close();
    if ((isDocked || !benchOpen) && benchModal?.open) benchModal.close();
    if (!isDocked && shiftOpen && sheetModal && !sheetModal.open)
      sheetModal.showModal();
    if (!isDocked && benchOpen && benchModal && !benchModal.open)
      benchModal.showModal();
    const active = document.activeElement;
    const settled = isDocked
      ? active !== null && active !== document.body
      : issuesModal?.open;
    if (!issuesOpen || (!issuesFocus && settled)) return;
    if (!isDocked && issuesModal && !issuesModal.open) issuesModal.showModal();
    const root = isDocked ? inspector.current : issuesModal;
    const target = issuesFocus
      ? root?.querySelector<HTMLElement>(
          `[data-finding-id="${CSS.escape(issuesFocus)}"]`,
        )
      : null;
    (target ?? root?.querySelector<HTMLElement>("#issues-title"))?.focus();
  }, [isDocked, shiftOpen, issuesOpen, benchOpen, issuesFocus]);

  useEffect(() => {
    if (!dockedOpen) return;
    emitAppEvent("dock-state", true);
    return () => emitAppEvent("dock-state", false);
  }, [dockedOpen]);

  return {
    isDocked,
    dockedOpen,
    sheet,
    inspector,
    issuesDialog,
    benchDialog,
    issuesButton,
  };
}
