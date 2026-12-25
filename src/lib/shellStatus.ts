import { useSyncExternalStore } from "react";

export interface ShellContextInfo {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly badge?: string | undefined;
  readonly tone?: "neutral" | "ok" | "warn" | "danger" | undefined;
}

export interface ShellToastInfo {
  readonly text: string;
  readonly tone?: "ok" | "info" | "warn" | "error" | undefined;
}

interface ShellStatusState {
  readonly context: ShellContextInfo | null;
  readonly toast: ShellToastInfo | null;
  readonly setupAlert: boolean;
}

let state: ShellStatusState = {
  context: null,
  toast: null,
  setupAlert: false,
};

const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function setShellContext(context: ShellContextInfo | null) {
  const prev = state.context;
  if (
    prev?.label === context?.label &&
    prev?.detail === context?.detail &&
    prev?.badge === context?.badge &&
    prev?.tone === context?.tone
  ) {
    return;
  }
  state = { ...state, context };
  emit();
}

export function setShellToast(toast: ShellToastInfo | null) {
  if (state.toast?.text === toast?.text && state.toast?.tone === toast?.tone) {
    return;
  }
  state = { ...state, toast };
  emit();
}

export function setShellSetupAlert(setupAlert: boolean) {
  if (state.setupAlert === setupAlert) return;
  state = { ...state, setupAlert };
  emit();
}

export function useShellStatus(): ShellStatusState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
  );
}
