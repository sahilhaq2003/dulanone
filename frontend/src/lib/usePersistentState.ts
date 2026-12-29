import { useCallback, useRef, useState } from 'react';
import { useAuth } from './auth';

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
function read<T>(key: string | null, initial: T): T {
  if (!key) return initial;
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return initial;
    const v = JSON.parse(raw) as unknown;
    // New filters added later keep their default.
    if (isObject(initial)) return isObject(v) ? { ...initial, ...v } as T : initial;
    return typeof v === typeof initial ? v as T : initial;
  } catch { return initial; }
}

/**
 * Filters that stay as the user left them (refresh, saving, navigating away and
 * back) until they change or reset them. Stored per signed-in user on this
 * device. Pass `null` as key for a normal, unsaved state.
 */
export function usePersistentState<T>(name: string | null, initial: T): [T, (next: T | ((prev: T) => T)) => void] {
  const { me } = useAuth();
  const key = name ? `dp-filters:${me?.id ?? 0}:${name}` : null;
  const start = useRef(initial).current;
  const [state, setState] = useState(() => ({ key, value: read(key, start) }));
  // The same page component can show another list (or user) without remounting.
  const current = state.key === key ? state : { key, value: read(key, start) };
  if (current !== state) setState(current);
  const set = useCallback((next: T | ((prev: T) => T)) => setState((prev) => {
    const base = prev.key === key ? prev.value : read(key, start);
    const value = typeof next === 'function' ? (next as (p: T) => T)(base) : next;
    if (key) try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable: filters last for this visit */ }
    return { key, value };
  }), [key, start]);
  return [current.value, set];
}
