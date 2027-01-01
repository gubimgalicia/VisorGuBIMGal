import { createSignal, onCleanup, type Accessor } from 'solid-js';
import type { Store } from './createStore';

/**
 * SolidJS reactive bridge for framework-agnostic stores (U1).
 * Subscribes once and automatically unsubscribes on owner cleanup.
 */
/** What reading a store takes. */
type Readable<T extends object> = Pick<Store<T>, 'getState' | 'subscribe'>;

export function useStore<T extends object>(store: Readable<T>): Accessor<T> {
  const [state, setState] = createSignal<T>(store.getState(), { equals: Object.is });
  const stop = store.subscribe((next) => setState(() => next));
  onCleanup(stop);
  return state;
}

export function useStoreSelector<T extends object, S>(
  store: Readable<T>,
  selector: (state: T) => S
): Accessor<S> {
  const [selected, setSelected] = createSignal<S>(selector(store.getState()));
  const stop = store.subscribe((next) => setSelected(() => selector(next)));
  onCleanup(stop);
  return selected;
}
