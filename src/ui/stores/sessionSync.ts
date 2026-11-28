import {
  sessionPersistence,
  type PersistedUiPrefs,
  type SessionPersistence
} from '../../infrastructure/storage/sessionDb';
import { bcfStore, type BcfStore } from './bcfStore';
import { clashStore, type ClashStore } from './clashStore';
import { viewsStore, type ViewsStore } from './viewsStore';
import { workspaceStore, type WorkspaceStore } from './workspaceStore';

export interface SessionStores {
  views: ViewsStore;
  bcf: BcfStore;
  clash: ClashStore;
  workspace: WorkspaceStore;
}

const DEFAULT_STORES: SessionStores = {
  views: viewsStore,
  bcf: bcfStore,
  clash: clashStore,
  workspace: workspaceStore
};

let clearing = false;
const cancelHooks = new Set<() => void>();

function extractUiPrefs(ws: WorkspaceStore): PersistedUiPrefs {
  const s = ws.getState();
  return {
    leftDrawerOpen: s.leftDrawerOpen,
    leftDrawerWidth: s.leftDrawerWidth,
    rightDrawerOpen: s.rightDrawerOpen,
    rightDrawerWidth: s.rightDrawerWidth,
    leftTab: s.leftTab,
    rightTab: s.rightTab,
    locale: s.locale
  };
}

function sameUiPrefs(a: PersistedUiPrefs, b: PersistedUiPrefs): boolean {
  return (
    a.leftDrawerOpen === b.leftDrawerOpen &&
    a.leftDrawerWidth === b.leftDrawerWidth &&
    a.rightDrawerOpen === b.rightDrawerOpen &&
    a.rightDrawerWidth === b.rightDrawerWidth &&
    a.leftTab === b.leftTab &&
    a.rightTab === b.rightTab &&
    a.locale === b.locale
  );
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

  const dirty = { views: false, bcf: false, clash: false, ui: false };
  const pending = { views: false, bcf: false, clash: false, ui: false };
  let lastUiPrefs = extractUiPrefs(stores.workspace);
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

  void persistence.loadAll().then((loaded) => {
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
    } finally {
      hydrating = false;
      hydrated = true;
    }
    // Persist any edits that happened before async IndexedDB hydration finished.
    if (dirty.views) schedule('views');
    if (dirty.bcf) schedule('bcf');
    if (dirty.clash) schedule('clash');
    if (dirty.ui) schedule('ui');
  });

  return () => {
    disposed = true;
    flush();
    cancelHooks.delete(cancelTimer);
    unsubViews();
    unsubBcf();
    unsubClash();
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
    await persistence.clearAll();
    stores.views.clearAll();
    stores.bcf.reset();
    stores.clash.reset();
    stores.workspace.resetLayoutPrefs();
  } finally {
    clearing = false;
  }
}
