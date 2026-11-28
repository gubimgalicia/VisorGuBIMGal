/**
 * Minimal framework-agnostic reactive store primitive (U0).
 *
 * Follows the same `getState()` / `subscribe()` contract as `MeasureController`,
 * so it works identically with React's `useSyncExternalStore` today (U0) and
 * SolidJS signals/effects after the U1 migration with zero framework coupling.
 */
export type StoreListener<T> = (state: T) => void;

export type StateUpdater<T> = Partial<T> | ((prev: T) => T);

export interface Store<T extends object> {
  getState: () => T;
  setState: (updater: StateUpdater<T>) => void;
  subscribe: (listener: StoreListener<T>) => () => void;
  reset: () => void;
}

export function createStore<T extends object>(initialFactory: () => T): Store<T> {
  let state = initialFactory();
  const listeners = new Set<StoreListener<T>>();

  const notify = (): void => {
    for (const listener of listeners) {
      listener(state);
    }
  };

  return {
    getState: () => state,

    setState: (updater: StateUpdater<T>): void => {
      const next =
        typeof updater === 'function'
          ? updater(state)
          : { ...state, ...updater };
      if (Object.is(next, state)) return;
      state = next;
      notify();
    },

    subscribe: (listener: StoreListener<T>): (() => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    reset: (): void => {
      state = initialFactory();
      notify();
    }
  };
}
