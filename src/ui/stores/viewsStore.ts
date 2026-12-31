import { createStore } from './createStore';
import type { ModelId } from '../../domain/models/ModelRecord';
import { savedViewWithoutModel, type SavedView } from '../viewer/savedViews';

export interface ViewsState {
  savedViews: SavedView[];
  nextIndex: number;
  /** The browser could not keep them as they are now for the next session. */
  notSaved: boolean;
}

function initialViewsState(): ViewsState {
  return {
    savedViews: [],
    nextIndex: 1,
    notSaved: false
  };
}

/**
 * Saved camera/display/section views store (U0).
 * Designed with `hydrate()` for direct IndexedDB session persistence in P1.
 */
export function createViewsStore() {
  const store = createStore<ViewsState>(initialViewsState);

  return {
    ...store,

    addView(view: SavedView): void {
      store.setState((prev) => ({
        ...prev,
        savedViews: [...prev.savedViews, view],
        nextIndex: prev.nextIndex + 1
      }));
    },

    deleteView(id: string): void {
      store.setState((prev) => ({
        ...prev,
        savedViews: prev.savedViews.filter((v) => v.id !== id)
      }));
    },

    forgetModel(modelId: ModelId): void {
      store.setState((prev) => ({
        ...prev,
        savedViews: prev.savedViews.map((v) => savedViewWithoutModel(v, modelId))
      }));
    },

    hydrate(savedViews: readonly SavedView[], nextIndex?: number): void {
      const resolvedNext = nextIndex ?? Math.max(1, savedViews.length + 1);
      store.setState({
        savedViews: [...savedViews],
        nextIndex: resolvedNext
      });
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    },

    clearAll(): void {
      store.reset();
    }
  };
}

export type ViewsStore = ReturnType<typeof createViewsStore>;

export const viewsStore = createViewsStore();
