import { createStore } from './createStore';
import {
  SELECTION_SET_COLORS,
  type SelectionCriterion,
  type SelectionLogic,
  type SelectionSet,
  type SelectionSetMatches
} from '../../domain/selection/selectionSets';

export interface SelectionSetsState {
  sets: SelectionSet[];
  activeSetId: string | null;
  /** The browser could not keep them as they are now for the next session. */
  notSaved: boolean;
}

function initialSelectionSetsState(): SelectionSetsState {
  return {
    sets: [],
    activeSetId: null,
    notSaved: false
  };
}

let setSeq = 0;

/**
 * Persistent smart Selection Sets store (F6).
 * Saved to IndexedDB via P1 `sessionSync.ts` and reused by visibility, coloring,
 * `ClashPanel`, QTO (Q1), and 4D scheduling (S4D).
 */
export function createSelectionSetsStore() {
  const store = createStore<SelectionSetsState>(initialSelectionSetsState);
  // Transient per-session match cache (not persisted to IndexedDB).
  const matchCache = new Map<string, SelectionSetMatches>();

  return {
    ...store,

    addSet(input: {
      name: string;
      colorHex?: string;
      logic: SelectionLogic;
      criteria: SelectionCriterion[];
    }): SelectionSet {
      const now = Date.now();
      const idx = store.getState().sets.length;
      const created: SelectionSet = {
        id: `selset-${++setSeq}-${now.toString(36)}`,
        name: input.name.trim(),
        colorHex: input.colorHex || SELECTION_SET_COLORS[idx % SELECTION_SET_COLORS.length],
        logic: input.logic,
        criteria: input.criteria.map((c) => ({ ...c })),
        createdAt: now,
        updatedAt: now
      };
      store.setState((prev) => ({
        ...prev,
        sets: [...prev.sets, created],
        activeSetId: created.id
      }));
      return created;
    },

    updateSet(
      id: string,
      patch: Partial<Pick<SelectionSet, 'name' | 'colorHex' | 'logic' | 'criteria'>>
    ): SelectionSet | null {
      let updated: SelectionSet | null = null;
      matchCache.delete(id);
      store.setState((prev) => ({
        ...prev,
        sets: prev.sets.map((s) => {
          if (s.id !== id) return s;
          updated = {
            ...s,
            ...patch,
            name: patch.name !== undefined ? patch.name.trim() : s.name,
            criteria: patch.criteria ? patch.criteria.map((c) => ({ ...c })) : s.criteria,
            updatedAt: Date.now()
          };
          return updated;
        })
      }));
      return updated;
    },

    removeSet(id: string): void {
      matchCache.delete(id);
      store.setState((prev) => {
        const sets = prev.sets.filter((s) => s.id !== id);
        return {
          ...prev,
          sets,
          activeSetId: prev.activeSetId === id ? (sets[0]?.id ?? null) : prev.activeSetId
        };
      });
    },

    setActiveSetId(activeSetId: string | null): void {
      if (store.getState().activeSetId === activeSetId) return;
      store.setState({ activeSetId });
    },

    setCachedMatches(id: string, result: SelectionSetMatches): void {
      matchCache.set(id, result);
    },

    getCachedMatches(id: string): SelectionSetMatches | undefined {
      return matchCache.get(id);
    },

    clearCachedMatches(): void {
      matchCache.clear();
    },

    hydrate(sets: SelectionSet[]): void {
      matchCache.clear();
      const copied = sets.map((s) => ({ ...s, criteria: s.criteria.map((c) => ({ ...c })) }));
      store.setState({
        sets: copied,
        activeSetId: copied[0]?.id ?? null
      });
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    },

    clearAll(): void {
      matchCache.clear();
      store.reset();
    }
  };
}

export type SelectionSetsStore = ReturnType<typeof createSelectionSetsStore>;

export const selectionSetsStore = createSelectionSetsStore();
