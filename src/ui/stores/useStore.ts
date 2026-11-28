import { useSyncExternalStore } from 'react';
import type { Store } from './createStore';

/**
 * Temporary React 18 bridge for framework-agnostic stores (U0).
 * Replaced by a SolidJS `from()` / signal adapter in U1.
 */
export function useStore<T extends object>(store: Store<T>): T {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}

export function useStoreSelector<T extends object, S>(
  store: Store<T>,
  selector: (state: T) => S
): S {
  return useSyncExternalStore(
    store.subscribe,
    () => selector(store.getState()),
    () => selector(store.getState())
  );
}
