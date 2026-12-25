import { useSyncExternalStore } from "react";
import { readPreference, writePreference } from "./preferences";

const LIGHTER_LOAD_KEY = "shifthappens.lighterLoadIds";

const listeners = new Set<() => void>();

function parseStored(): readonly string[] {
  try {
    const parsed: unknown = JSON.parse(
      readPreference(LIGHTER_LOAD_KEY) || "[]",
    );
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

let cachedIds: readonly string[] = parseStored();
let cachedSet: ReadonlySet<string> = new Set(cachedIds);

function emit() {
  for (const listener of listeners) listener();
}

export function getLighterLoadIds(): ReadonlySet<string> {
  return cachedSet;
}

export function toggleLighterLoad(employeeId: string): boolean {
  const next = new Set(cachedSet);
  const added = !next.has(employeeId);
  if (added) next.add(employeeId);
  else next.delete(employeeId);
  cachedIds = [...next];
  cachedSet = next;
  writePreference(LIGHTER_LOAD_KEY, JSON.stringify(cachedIds));
  emit();
  return added;
}

export function clearLighterLoad(employeeId: string) {
  if (!cachedSet.has(employeeId)) return;
  toggleLighterLoad(employeeId);
}

export function useLighterLoadIds(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => cachedSet,
  );
}
