import { useEffect, useState } from 'react';
import { safeGetStorage, safeSetStorage } from './storage';

const SYNC_EVENT_NAME = 'trader-persisted-state-sync';

/**
 * Custom React hook for robust, type-safe, hydrated local storage synchronization.
 * Syncs across multiple mounted components in the same tab (e.g. split-pane charts)
 * as well as across browser tabs.
 */
export function usePersistedState<T>(key: string, initialValue: T): [T, (valOrUpdater: T | ((prev: T) => T)) => void] {
  const [state, setState] = useState<T>(() => {
    return safeGetStorage<T>(key, initialValue);
  });

  // Update local state, persist to localStorage, and notify sibling components using the same key
  const setPersistedState = (valOrUpdater: T | ((prev: T) => T)) => {
    setState(prev => {
      const next = typeof valOrUpdater === 'function' ? (valOrUpdater as (p: T) => T)(prev) : valOrUpdater;
      safeSetStorage(key, next);
      try {
        window.dispatchEvent(new CustomEvent(SYNC_EVENT_NAME, { detail: { key, value: next } }));
      } catch {
        // Ignore dispatch errors in non-browser environments
      }
      return next;
    });
  };

  // Listen for same-tab updates from sibling components (e.g., Pane 1 <-> Pane 2)
  useEffect(() => {
    const handleSameTabSync = (event: Event) => {
      const custom = event as CustomEvent<{ key: string; value: T }>;
      if (custom.detail?.key === key) {
        setState(custom.detail.value);
      }
    };

    const handleCrossTabStorage = (event: StorageEvent) => {
      if (event.key === key) {
        setState(safeGetStorage<T>(key, initialValue));
      }
    };

    window.addEventListener(SYNC_EVENT_NAME, handleSameTabSync);
    window.addEventListener('storage', handleCrossTabStorage);
    return () => {
      window.removeEventListener(SYNC_EVENT_NAME, handleSameTabSync);
      window.removeEventListener('storage', handleCrossTabStorage);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  return [state, setPersistedState];
}
