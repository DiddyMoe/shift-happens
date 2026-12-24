import { emitAppEvent } from "../lib/appEvents";
import { useEffect, useRef, useState } from "react";
import { useOutsideClick } from "../hooks/useOutsideClick";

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

export function useInspectorLayout({
  shiftOpen,
  issuesOpen,
  benchOpen = false,
  issuesFocus,
  candidateId,
  returnTo,
  canDismiss,
  onDismiss,
}: {
  shiftOpen: boolean;
  issuesOpen: boolean;
  benchOpen?: boolean | undefined;
  issuesFocus: string | null;
  candidateId: string;
  returnTo: string | null;
  canDismiss: boolean;
  onDismiss: () => void;
}) {
  const isDocked = useDockedViewport();
  const dockedOpen = isDocked && (shiftOpen || issuesOpen || benchOpen);
  const sheet = useRef<HTMLDialogElement>(null);
  const inspector = useRef<HTMLElement>(null);
  const issuesDialog = useRef<HTMLDialogElement>(null);
  const benchDialog = useRef<HTMLDialogElement>(null);
  const issuesButton = useRef<HTMLButtonElement>(null);

  useOutsideClick(dockedOpen && canDismiss, inspector, issuesButton, onDismiss);
  // A suggested employee can be well below the fold in a long candidate list.
  useEffect(() => {
    if (!shiftOpen || !candidateId || !returnTo?.startsWith("minimum:")) return;
    const root = isDocked ? inspector.current : sheet.current;
    const toggle = root?.querySelector<HTMLButtonElement>(
      ".as-row.is-on .as-pick",
    );
    toggle?.focus({ preventScroll: true });
    toggle?.scrollIntoView({ block: "start" });
  }, [isDocked, shiftOpen, candidateId, returnTo]);

  // On narrow screens the inspector uses modal drawers. In either layout
  // return focus to the triggering finding, or the title if it was resolved.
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
    // Without a finding to return to, a docked panel takes focus only when
    // nothing else has it, for example after the Generate dialog closed.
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
