import { createStore } from './createStore';
import type { ClashPresetId } from '../viewer/clashDetector';

export interface ClashRulePrefs {
  preset: ClashPresetId;
  classA: string;
  classB: string;
  storeyA: string;
  storeyB: string;
  clearanceText: string;
  /** K1 penetration threshold (mm) persisted alongside clash rules in P1. */
  ignoreBelowText: string;
  showIgnored: boolean;
  mergeToleranceText: string;
}

export interface ClashRulePrefsState extends ClashRulePrefs {
  /** The browser could not keep them as they are now for the next session. */
  notSaved: boolean;
}

function initialClashRulePrefsState(): ClashRulePrefsState {
  return {
    preset: 'all-vs-all',
    classA: '',
    classB: '',
    storeyA: '',
    storeyB: '',
    clearanceText: '0',
    ignoreBelowText: '0',
    showIgnored: false,
    mergeToleranceText: '20',
    notSaved: false
  };
}

/**
 * Framework-agnostic clash rule & K1 threshold preferences store (P1).
 * Persists rule configuration across reloads via IndexedDB while keeping
 * heavy detection reports ephemeral per open model set.
 */
export function createClashStore() {
  const store = createStore<ClashRulePrefsState>(initialClashRulePrefsState);

  return {
    ...store,

    setRulePrefs(patch: Partial<ClashRulePrefs>): void {
      store.setState(patch);
    },

    hydrate(prefs: ClashRulePrefs): void {
      store.setState({ ...prefs });
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    }
  };
}

export type ClashStore = ReturnType<typeof createClashStore>;

export const clashStore = createClashStore();
