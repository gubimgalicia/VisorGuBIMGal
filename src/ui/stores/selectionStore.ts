import { createStore } from './createStore';
import type { ElementRef, ModelId, SelectedElementDetails } from '../../domain/models/ModelRecord';

export interface SelectionState {
  selectedRef: ElementRef | null;
  hoveredRef: ElementRef | null;
  selectedElement: SelectedElementDetails | null;
}

function initialSelectionState(): SelectionState {
  return {
    selectedRef: null,
    hoveredRef: null,
    selectedElement: null
  };
}

/**
 * Element selection, hover, and bidirectional `ElementRef <-> GlobalId` cache (U0).
 */
export function createSelectionStore() {
  const store = createStore<SelectionState>(initialSelectionState);
  const refKeyToGuid = new Map<string, string>();
  const guidToRef = new Map<string, ElementRef>();

  return {
    ...store,

    setSelectedRef(selectedRef: ElementRef | null): void {
      store.setState((prev) => ({
        ...prev,
        selectedRef,
        selectedElement: selectedRef ? prev.selectedElement : null
      }));
    },

    setHoveredRef(hoveredRef: ElementRef | null): void {
      const prev = store.getState().hoveredRef;
      if (
        prev === hoveredRef ||
        (prev !== null &&
          hoveredRef !== null &&
          prev.modelId === hoveredRef.modelId &&
          prev.expressId === hoveredRef.expressId)
      ) {
        return;
      }
      store.setState({ hoveredRef });
    },

    setSelectedElement(selectedElement: SelectedElementDetails | null): void {
      store.setState({ selectedElement });
    },

    cacheGuid(ref: ElementRef, globalId: string): void {
      const trimmed = globalId.trim();
      if (!trimmed) return;
      refKeyToGuid.set(`${ref.modelId}:${ref.expressId}`, trimmed);
      guidToRef.set(trimmed, {
        modelId: ref.modelId,
        expressId: ref.expressId,
        globalId: trimmed
      });
    },

    getCachedGuid(ref: ElementRef): string | undefined {
      return refKeyToGuid.get(`${ref.modelId}:${ref.expressId}`);
    },

    getCachedRef(globalId: string): ElementRef | undefined {
      return guidToRef.get(globalId.trim());
    },

    forgetModel(modelId: ModelId): boolean {
      for (const [key, guid] of refKeyToGuid.entries()) {
        if (key.startsWith(`${modelId}:`)) {
          refKeyToGuid.delete(key);
          guidToRef.delete(guid);
        }
      }
      const prev = store.getState();
      const clearedSelection = prev.selectedRef?.modelId === modelId;
      if (
        clearedSelection ||
        prev.selectedElement?.modelId === modelId ||
        prev.hoveredRef?.modelId === modelId
      ) {
        store.setState({
          selectedRef: clearedSelection ? null : prev.selectedRef,
          hoveredRef: prev.hoveredRef?.modelId === modelId ? null : prev.hoveredRef,
          selectedElement: prev.selectedElement?.modelId === modelId ? null : prev.selectedElement
        });
      }
      return clearedSelection;
    },

    clearAll(): void {
      refKeyToGuid.clear();
      guidToRef.clear();
      store.reset();
    }
  };
}

export type SelectionStore = ReturnType<typeof createSelectionStore>;

export const selectionStore = createSelectionStore();
