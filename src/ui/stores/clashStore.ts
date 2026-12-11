import { createStore } from './createStore';
import type { ClashPresetId } from '../viewer/clashDetector';

export interface ClashRulePrefsState {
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
    mergeToleranceText: '20'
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

    setRulePrefs(patch: Partial<ClashRulePrefsState>): void {
      store.setState(patch);
    },

    hydrate(prefs: ClashRulePrefsState): void {
      store.setState({ ...prefs });
    }
  };
}

export type ClashStore = ReturnType<typeof createClashStore>;

export const clashStore = createClashStore();
