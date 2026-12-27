"use client";

import { useSyncExternalStore } from "react";

type OpenMap = Record<string, boolean>;

const cache = new Map<string, OpenMap>();
const visible = new Map<string, string[]>();
const listeners = new Set<() => void>();

function storageKey(scope: string) {
  return `gl-open-${scope}`;
}

function emit() {
  for (const l of listeners) l();
}

function persist(scope: string) {
  try {
    window.localStorage.setItem(storageKey(scope), JSON.stringify(cache.get(scope) ?? {}));
  } catch {
    // storage unavailable (private mode): in-memory state still works for the session
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Remember which match ids the board is currently showing, so Open all acts on what is visible. */
export function setVisibleIds(scope: string, ids: string[]) {
  const prev = visible.get(scope);
  if (prev && prev.length === ids.length && prev.every((id, i) => id === ids[i])) return;
  visible.set(scope, ids);
  emit();
}

export function setOpen(scope: string, id: string, open: boolean) {
  const cur = cache.get(scope) ?? {};
  if (cur[id] === open) return;
  cache.set(scope, { ...cur, [id]: open });
  persist(scope);
  emit();
}

export function setOpenAll(scope: string, ids: string[], open: boolean) {
  const next: OpenMap = { ...(cache.get(scope) ?? {}) };
  for (const id of ids) next[id] = open;
  cache.set(scope, next);
  persist(scope);
  emit();
}

const EMPTY_OPEN: OpenMap = {};

/** Open state for match dropdowns: starts closed, remembers the user's choices in localStorage. */
export function usePicksOpen(scope: string): OpenMap {
  return useSyncExternalStore(
    subscribe,
    () => {
      if (!cache.has(scope)) {
        try {
          const raw = window.localStorage.getItem(storageKey(scope));
          cache.set(scope, raw ? (JSON.parse(raw) as OpenMap) : {});
        } catch {
          cache.set(scope, {});
        }
      }
      return cache.get(scope)!;
    },
    () => EMPTY_OPEN,
  );
}

const emptyIds: string[] = [];

/** Ids the board last registered as visible (for Open all / Close all). */
export function useVisibleIds(scope: string): string[] {
  return useSyncExternalStore(
    subscribe,
    () => visible.get(scope) ?? emptyIds,
    () => emptyIds,
  );
}
