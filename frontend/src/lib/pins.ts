import { useCallback, useSyncExternalStore } from "react";

/** Pinned things (services today), kept in this browser. Home reads them for its launcher. */
export const PINS_KEY = "octopushy.pins";

const listeners = new Set<() => void>();
let cache: { raw: string | null; ids: readonly string[] } | null = null;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(PINS_KEY);
  } catch {
    return null;
  }
}

/** The stored ids, in the order they were pinned; empty when nothing is stored, the entry is damaged or storage is blocked. */
export function readPins(): readonly string[] {
  const raw = readRaw();
  if (cache && cache.raw === raw) return cache.ids;
  let ids: string[] = [];
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    if (Array.isArray(parsed)) ids = [...new Set(parsed.filter((x): x is string => typeof x === "string"))];
  } catch {
    ids = [];
  }
  cache = { raw, ids };
  return ids;
}

/** Writes the ids; without storage the change lasts until the page is left. */
export function writePins(ids: readonly string[]) {
  const raw = JSON.stringify(ids);
  try {
    window.localStorage.setItem(PINS_KEY, raw);
    cache = null;
  } catch {
    cache = { raw: readRaw(), ids };
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  const other = (event: StorageEvent) => {
    if (event.key === PINS_KEY || event.key === null) {
      cache = null;
      listener();
    }
  };
  window.addEventListener("storage", other);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", other);
  };
}

export interface Pins {
  pinned: readonly string[];
  isPinned: (id: string) => boolean;
  toggle: (id: string) => void;
}

/** The pinned ids, shared by every component that asks and by other tabs. */
export function usePins(): Pins {
  const pinned = useSyncExternalStore(subscribe, readPins, readPins);
  const isPinned = useCallback((id: string) => pinned.includes(id), [pinned]);
  const toggle = useCallback((id: string) => {
    const now = readPins();
    writePins(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
  }, []);
  return { pinned, isPinned, toggle };
}
