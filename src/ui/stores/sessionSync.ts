import {
  sessionPersistence,
  type PersistedUiPrefs,
  type SessionPersistence
} from '../../infrastructure/storage/sessionDb';
import { bcfStore, type BcfStore } from './bcfStore';
import { budgetStore, type BudgetSource, type BudgetStore } from './budgetStore';
import { clashStore, type ClashStore } from './clashStore';
import { schedule4dStore, type Schedule4dStore } from './schedule4dStore';
import { selectionSetsStore, type SelectionSetsStore } from './selectionSetsStore';
import { viewsStore, type ViewsStore } from './viewsStore';
import { workspaceStore, type WorkspaceStore } from './workspaceStore';

export interface SessionStores {
  views: ViewsStore;
  bcf: BcfStore;
  clash: ClashStore;
  workspace: WorkspaceStore;
  selectionSets?: SelectionSetsStore;
  schedule4d?: Schedule4dStore;
  budget?: BudgetStore;
}

const DEFAULT_STORES: SessionStores = {
  views: viewsStore,
  bcf: bcfStore,
  clash: clashStore,
  workspace: workspaceStore,
  selectionSets: selectionSetsStore,
  schedule4d: schedule4dStore,
  budget: budgetStore
};

let clearing = false;
const cancelHooks = new Set<() => void>();
const clearHooks = new Set<() => Promise<void>>();

/** `hook` runs when the user clears the session, before storage is emptied. Returns its removal. */
export function onClearSession(hook: () => Promise<void>): () => void {
  clearHooks.add(hook);
  return () => clearHooks.delete(hook);
}

function extractUiPrefs(ws: WorkspaceStore): PersistedUiPrefs {
  const s = ws.getState();
  return {
    leftDrawerOpen: s.leftDrawerOpen,
    leftDrawerWidth: s.leftDrawerWidth,
    rightDrawerOpen: s.rightDrawerOpen,
    rightDrawerWidth: s.rightDrawerWidth,
    leftTab: s.leftTab,
    rightTab: s.rightTab,
    locale: s.locale,
    edges: s.edges,
    antialias: s.antialias,
    isGisExpanded: s.isGisExpanded,
    gisHeight: s.gisHeight,
    showMinimap: s.showMinimap,
    activeDockTool: s.activeDockTool,
    terrain: s.terrain,
    terrainOpacity: s.terrainOpacity,
    gisTerrain: s.gisTerrain,
    gisBase: s.gisBase,
    gisOverlays: s.gisOverlays,
    gisFolded: s.gisFolded
  };
}

function sameUiPrefs(a: PersistedUiPrefs, b: PersistedUiPrefs): boolean {
  return (Object.keys(a) as (keyof PersistedUiPrefs)[]).every((key) => a[key] === b[key]);
}

/**
 * Hydrates views, BCF topics, clash rules (including K1 threshold), and UI
 * layout preferences from IndexedDB, then persists subsequent mutations with
 * a short debounce and an immediate flush on `pagehide` / `visibilitychange`.
 */
export function startSessionSync(
  persistence: SessionPersistence = sessionPersistence,
  stores: SessionStores = DEFAULT_STORES,
  debounceMs = 80
): () => void {
  if (!persistence.available) {
    return () => {};
  }

  let disposed = false;
  let hydrated = false;
  let hydrating = false;

  const dirty = { views: false, bcf: false, clash: false, ui: false, selectionSets: false, schedule4d: false, budget: false };
  const pending = { views: false, bcf: false, clash: false, ui: false, selectionSets: false, schedule4d: false, budget: false };
  let lastUiPrefs = extractUiPrefs(stores.workspace);
  let lastScheduleRef = stores.schedule4d?.getState().schedule ?? null;
  let lastScheduleDate = stores.schedule4d?.getState().activeDate ?? '';
  let lastSchedulePreset = stores.schedule4d?.getState().visualPreset ?? 'status';
  let lastBudgetSource = stores.budget?.getState().source ?? null;
  /** What storage has, so that opening the session does not write the same file again. */
  let storedBudget: BudgetSource | null = null;
  let lastCertifications = stores.budget?.getState().certifications ?? null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancelTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    pending.views = false;
    pending.bcf = false;
    pending.clash = false;
    pending.ui = false;
    pending.selectionSets = false;
    pending.schedule4d = false;
    pending.budget = false;
  };
  cancelHooks.add(cancelTimer);

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (clearing || hydrating) return;
    if (pending.views) {
      pending.views = false;
      void persistence.saveViews(stores.views.getState());
    }
    if (pending.bcf) {
      pending.bcf = false;
      void persistence.saveBcf(stores.bcf.getState());
    }
    if (pending.clash) {
      pending.clash = false;
      void persistence.saveClashPrefs(stores.clash.getState());
    }
    if (pending.ui) {
      pending.ui = false;
      void persistence.saveUiPrefs(extractUiPrefs(stores.workspace));
    }
    if (pending.selectionSets && stores.selectionSets) {
      pending.selectionSets = false;
      void persistence.saveSelectionSets({ sets: stores.selectionSets.getState().sets });
    }
    if (pending.schedule4d && stores.schedule4d) {
      pending.schedule4d = false;
      const st = stores.schedule4d.getState();
      void persistence.saveSchedule4d({
        schedule: st.schedule,
        activeDate: st.activeDate,
        visualPreset: st.visualPreset
      });
    }
    if (pending.budget && stores.budget) {
      pending.budget = false;
      const { budget } = stores;
      const { source, certifications } = budget.getState();
      void persistence.saveBudget(source && { ...source, certifications: [...certifications] }).then((saved) => {
        if (budget.getState().source === source) budget.setNotSaved(!saved);
      });
    }
  };

  const schedule = (key: keyof typeof pending) => {
    if (clearing || hydrating || disposed) return;
    if (!hydrated) {
      dirty[key] = true;
      return;
    }
    pending[key] = true;
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  const unsubViews = stores.views.subscribe(() => schedule('views'));
  const unsubBcf = stores.bcf.subscribe(() => schedule('bcf'));
  const unsubClash = stores.clash.subscribe(() => schedule('clash'));
  const unsubSelectionSets = stores.selectionSets?.subscribe(() => schedule('selectionSets'));
  const unsubSchedule4d = stores.schedule4d?.subscribe(() => {
    const st = stores.schedule4d!.getState();
    if (
      st.schedule === lastScheduleRef &&
      st.activeDate === lastScheduleDate &&
      st.visualPreset === lastSchedulePreset
    ) {
      return;
    }
    lastScheduleRef = st.schedule;
    lastScheduleDate = st.activeDate;
    lastSchedulePreset = st.visualPreset;
    schedule('schedule4d');
  });
  const unsubBudget = stores.budget?.subscribe(({ source, reading }) => {
    // A file opened while the session loads must not be replaced by the one of last time.
    if (!hydrated && reading !== null) dirty.budget = true;
    const { certifications } = stores.budget!.getState();
    const changed = certifications !== lastCertifications;
    if (source === lastBudgetSource && !changed) return;
    lastBudgetSource = source;
    lastCertifications = certifications;
    const stored = storedBudget;
    storedBudget = null;
    if (stored && source?.file === stored.file && source.charset === stored.charset) return;
    schedule('budget');
  });
  const unsubWs = stores.workspace.subscribe(() => {
    const nextUi = extractUiPrefs(stores.workspace);
    if (sameUiPrefs(lastUiPrefs, nextUi)) return;
    lastUiPrefs = nextUi;
    schedule('ui');
  });

  const onPageHide = () => flush();
  const onVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      flush();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  void Promise.all([persistence.loadAll(), persistence.loadBudget()]).then(([loaded, budget]) => {
    if (disposed || clearing) return;
    hydrating = true;
    try {
      if (loaded.views && !dirty.views) {
        stores.views.hydrate(loaded.views.savedViews, loaded.views.nextIndex);
      }
      if (loaded.bcf && !dirty.bcf) {
        stores.bcf.hydrate(loaded.bcf.project, loaded.bcf.activeTopicGuid);
      }
      if (loaded.clash && !dirty.clash) {
        stores.clash.hydrate(loaded.clash);
      }
      if (loaded.ui && !dirty.ui) {
        stores.workspace.hydratePrefs(loaded.ui);
        lastUiPrefs = extractUiPrefs(stores.workspace);
      }
      if (loaded.selectionSets && !dirty.selectionSets && stores.selectionSets) {
        stores.selectionSets.hydrate(loaded.selectionSets.sets);
      }
      if (loaded.schedule4d && !dirty.schedule4d && stores.schedule4d) {
        stores.schedule4d.hydrate(
          loaded.schedule4d.schedule,
          loaded.schedule4d.activeDate,
          loaded.schedule4d.visualPreset
        );
        lastScheduleRef = stores.schedule4d.getState().schedule;
        lastScheduleDate = stores.schedule4d.getState().activeDate;
        lastSchedulePreset = stores.schedule4d.getState().visualPreset;
      }
    } finally {
      hydrating = false;
      hydrated = true;
    }
    if (budget && !dirty.budget) {
      storedBudget = budget;
      void stores.budget?.hydrate(budget, budget.certifications);
    }
    // Persist any edits that happened before async IndexedDB hydration finished.
    if (dirty.views) schedule('views');
    if (dirty.bcf) schedule('bcf');
    if (dirty.clash) schedule('clash');
    if (dirty.ui) schedule('ui');
    if (dirty.selectionSets) schedule('selectionSets');
    if (dirty.schedule4d) schedule('schedule4d');
    if (dirty.budget && lastBudgetSource) schedule('budget');
  });

  return () => {
    disposed = true;
    flush();
    cancelHooks.delete(cancelTimer);
    unsubViews();
    unsubBcf();
    unsubClash();
    unsubSelectionSets?.();
    unsubSchedule4d?.();
    unsubBudget?.();
    unsubWs();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    }
  };
}

/**
 * Cancels pending debounced saves, clears IndexedDB, and resets all four
 * persisted stores back to clean defaults without re-writing empty envelopes.
 */
export async function clearSessionAndReset(
  persistence: SessionPersistence = sessionPersistence,
  stores: SessionStores = DEFAULT_STORES
): Promise<void> {
  clearing = true;
  try {
    cancelHooks.forEach((cancel) => cancel());
    for (const hook of clearHooks) await hook();
    await persistence.clearAll();
    stores.views.clearAll();
    stores.bcf.reset();
    stores.clash.reset();
    stores.workspace.resetLayoutPrefs();
    stores.selectionSets?.clearAll();
    stores.schedule4d?.clearAll();
    stores.budget?.close();
  } finally {
    clearing = false;
  }
}
