import {
  sessionPersistence,
  type PersistedBudgetData,
  type PersistedUiPrefs,
  type SessionPersistence
} from '../../infrastructure/storage/sessionDb';
import type { BudgetMove } from '../../domain/cost/budgetStep';
import { changesBetween, everyChange, withChanges, type CertificationChange } from '../../domain/cost/certificationSync';
import { bcfStore, type BcfStore } from './bcfStore';
import { budgetStore, type BudgetStore } from './budgetStore';
import { clashStore, type ClashRulePrefs, type ClashStore } from './clashStore';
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

/** Between the tabs of this browser. They share what is stored, and without a word each would undo the others. */
type TabMessage =
  /** I have just opened this budget: who has it? */
  | { kind: 'open'; print: string }
  | { kind: 'changes'; print: string; changes: CertificationChange[] }
  /** The budget itself was changed: `print` is what it was before. */
  | { kind: 'edit'; print: string; move: BudgetMove }
  /** The next session will open this one, or none. */
  | { kind: 'stored'; print: string | null; name: string };

export interface TabChannel {
  post(message: TabMessage): void;
  listen(hear: (message: TabMessage) => void): void;
  close(): void;
}

function openTabChannel(): TabChannel | null {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel('visorgubimgal-budget');
  return {
    post: (message) => channel.postMessage(message),
    listen: (hear) => (channel.onmessage = ({ data }: MessageEvent<TabMessage>) => hear(data)),
    close: () => channel.close()
  };
}

const prints = new WeakMap<Blob, Promise<string>>();
/** The same for the same bytes, whatever the file is called. */
function printOf(file: Blob): Promise<string> {
  let print = prints.get(file);
  if (!print) {
    print = file.arrayBuffer().then(async (buffer) => {
      // Not every address has it: a viewer served in a local network may not.
      if (globalThis.crypto?.subtle) {
        return [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map((b) => b.toString(16).padStart(2, '0')).join('');
      }
      let a = 0x811c9dc5;
      let b = 0x9e3779b9;
      for (const byte of new Uint8Array(buffer)) {
        a = Math.imul(a ^ byte, 0x01000193);
        b = Math.imul(b ^ byte, 0x5bd1e995);
      }
      return `${buffer.byteLength}-${a >>> 0}-${b >>> 0}`;
    });
    prints.set(file, print);
  }
  return print;
}

/** A budget that was changed is not the one of the file, nor the same one changed in another way. */
const nameOf = async (file: Blob, revision: string | null): Promise<string> => named(await printOf(file), revision);
const named = (print: string, revision: string | null) => (revision === null ? print : `${print}+${revision}`);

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

/** The rules alone: whether they are stored is not one of them. */
function clashRulesOf(clash: ClashStore): ClashRulePrefs {
  const { notSaved: _, ...rules } = clash.getState();
  return rules;
}

function sameClashRules(a: ClashRulePrefs, b: ClashRulePrefs): boolean {
  return (Object.keys(a) as (keyof ClashRulePrefs)[]).every((key) => a[key] === b[key]);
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
  debounceMs = 80,
  tabs: TabChannel | null = openTabChannel()
): () => void {
  if (!persistence.available) {
    // Nothing will be kept, and this is work of hours.
    const { schedule4d, budget, views, bcf, clash, selectionSets } = stores;
    // There are always rules: only those that the user has changed can be missed.
    const firstRules = clashRulesOf(clash);
    const tell = () => {
      schedule4d?.setNotSaved(schedule4d.getState().schedule !== null);
      budget?.setNotSaved(budget.getState().source !== null);
      views.setNotSaved(views.getState().savedViews.length > 0);
      bcf.setNotSaved(bcf.getState().project.topics.length > 0);
      clash.setNotSaved(!sameClashRules(firstRules, clashRulesOf(clash)));
      selectionSets?.setNotSaved(selectionSets.getState().sets.length > 0);
    };
    const stops = [views, bcf, clash, selectionSets, schedule4d, budget].map((store) => store?.subscribe(tell));
    tell();
    return () => stops.forEach((stop) => stop?.());
  }

  let disposed = false;
  let hydrated = false;
  let hydrating = false;

  const dirty = { views: false, bcf: false, clash: false, ui: false, selectionSets: false, schedule4d: false, budget: false };
  const pending = { views: false, bcf: false, clash: false, ui: false, selectionSets: false, schedule4d: false, budget: false };
  let lastUiPrefs = extractUiPrefs(stores.workspace);
  let lastViews = stores.views.getState();
  let lastBcf = stores.bcf.getState();
  let lastClash = clashRulesOf(stores.clash);
  let lastSets = stores.selectionSets?.getState().sets ?? null;
  let lastScheduleRef = stores.schedule4d?.getState().schedule ?? null;
  let lastScheduleDate = stores.schedule4d?.getState().activeDate ?? '';
  let lastSchedulePreset = stores.schedule4d?.getState().visualPreset ?? 'status';
  let lastBudgetSource = stores.budget?.getState().source ?? null;
  let lastRevision = stores.budget?.getState().revision ?? null;
  let lastSaved = stores.budget?.getState().saved ?? null;
  let lastDataSaved = stores.budget?.getState().dataSaved ?? null;
  /** What storage has, so that opening the session does not write the same file again. */
  let storedBudget: PersistedBudgetData | null = null;
  let lastCertifications = stores.budget?.getState().certifications ?? null;
  /** Of the certifications of the open budget. */
  let clock = new Map<number, number>();
  /** Of its file, once it is known. */
  let print: string | null = null;
  let receiving = false;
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

  let planSaves = 0;
  const savePlan = async (plan: Schedule4dStore): Promise<void> => {
    const mine = ++planSaves;
    const { schedule, activeDate, visualPreset } = plan.getState();
    const saved = await persistence.saveSchedule4d({ schedule, activeDate, visualPreset });
    // Only the last one tells how the plan of now is.
    if (mine === planSaves && !clearing && !disposed) plan.setNotSaved(!saved);
  };
  let viewSaves = 0;
  const saveViews = async (): Promise<void> => {
    const mine = ++viewSaves;
    const { savedViews, nextIndex } = stores.views.getState();
    const saved = await persistence.saveViews({ savedViews, nextIndex });
    if (mine === viewSaves && !clearing && !disposed) stores.views.setNotSaved(!saved);
  };
  let bcfSaves = 0;
  const saveBcf = async (): Promise<void> => {
    const mine = ++bcfSaves;
    const { project, activeTopicGuid } = stores.bcf.getState();
    const saved = await persistence.saveBcf({ project, activeTopicGuid });
    if (mine === bcfSaves && !clearing && !disposed) stores.bcf.setNotSaved(!saved);
  };
  let clashSaves = 0;
  const saveClash = async (): Promise<void> => {
    const mine = ++clashSaves;
    const saved = await persistence.saveClashPrefs(clashRulesOf(stores.clash));
    if (mine === clashSaves && !clearing && !disposed) stores.clash.setNotSaved(!saved);
  };
  let setSaves = 0;
  const saveSets = async (selectionSets: SelectionSetsStore): Promise<void> => {
    const mine = ++setSaves;
    const saved = await persistence.saveSelectionSets({ sets: selectionSets.getState().sets });
    if (mine === setSaves && !clearing && !disposed) selectionSets.setNotSaved(!saved);
  };
  let saves: Promise<unknown> = Promise.resolve();
  /** With `now`, the page is closing: there is no time to look at what another tab may have stored. */
  const saveBudget = async (now: boolean): Promise<void> => {
    const budget = stores.budget!;
    const { source, revision } = budget.getState();
    const mine = source && (now ? print && named(print, revision) : await nameOf(source.file, revision));
    const isSame = () => budget.getState().source === source && budget.getState().revision === revision;
    if (source && !now) {
      const stored = await persistence.loadBudget();
      // Saved while the page was closing, it may have no print.
      const print = stored && (stored.print ?? (await nameOf(stored.file, stored.draft?.revision ?? null)));
      if (stored && print === mine && !clearing && isSame()) {
        receive(everyChange(stored.certifications ?? [], new Map(stored.clock)));
      }
    }
    // Another change meanwhile has its own save on the way.
    if (clearing || !isSame()) return;
    const draft = source && budget.draft();
    const saved = await persistence.saveBudget(
      source && {
        ...source,
        ...(draft ? { draft } : {}),
        certifications: [...budget.getState().certifications],
        clock: [...clock],
        ...(mine ? { print: mine } : {})
      }
    );
    if (clearing || budget.getState().source !== source) return;
    budget.setNotSaved(!saved);
    if (!saved) return;
    budget.setElsewhere(null);
    tabs?.post({ kind: 'stored', print: mine, name: source?.name ?? '' });
  };
  /** What another tab did goes in the store, and does not come out as a change of this one. */
  const receive = (changes: readonly CertificationChange[]) => {
    const budget = stores.budget!;
    const { certifications } = budget.getState();
    const next = withChanges(certifications, changes, clock);
    if (next === certifications) return;
    receiving = true;
    try {
      budget.receiveCertifications(next);
    } finally {
      receiving = false;
    }
  };
  const flush = (now = false) => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (clearing || hydrating) return;
    if (pending.views) {
      pending.views = false;
      void saveViews();
    }
    if (pending.bcf) {
      pending.bcf = false;
      void saveBcf();
    }
    if (pending.clash) {
      pending.clash = false;
      void saveClash();
    }
    if (pending.ui) {
      pending.ui = false;
      void persistence.saveUiPrefs(extractUiPrefs(stores.workspace));
    }
    if (pending.selectionSets && stores.selectionSets) {
      pending.selectionSets = false;
      void saveSets(stores.selectionSets);
    }
    if (pending.schedule4d && stores.schedule4d) {
      pending.schedule4d = false;
      void savePlan(stores.schedule4d);
    }
    if (pending.budget && stores.budget) {
      pending.budget = false;
      if (now) void saveBudget(true);
      else saves = saves.then(() => saveBudget(false)).catch((err: unknown) => console.error('Budget session:', err));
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
    timer = setTimeout(() => flush(), debounceMs);
  };

  // Whether they are stored is no change of theirs: it would start another save, and so for ever.
  const unsubViews = stores.views.subscribe((now) => {
    const was = lastViews;
    lastViews = now;
    if (now.savedViews !== was.savedViews || now.nextIndex !== was.nextIndex) schedule('views');
  });
  const unsubBcf = stores.bcf.subscribe((now) => {
    const was = lastBcf;
    lastBcf = now;
    if (now.project !== was.project || now.activeTopicGuid !== was.activeTopicGuid) schedule('bcf');
  });
  const unsubClash = stores.clash.subscribe(() => {
    const was = lastClash;
    lastClash = clashRulesOf(stores.clash);
    if (!sameClashRules(was, lastClash)) schedule('clash');
  });
  const unsubSelectionSets = stores.selectionSets?.subscribe(({ sets }) => {
    if (sets === lastSets) return;
    lastSets = sets;
    schedule('selectionSets');
  });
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
  const unsubBudget = stores.budget?.subscribe(({ source, reading, revision, saved, dataSaved, move }) => {
    // A file opened while the session loads must not be replaced by the one of last time.
    if (!hydrated && reading !== null) dirty.budget = true;
    const { certifications } = stores.budget!.getState();
    const changed = certifications !== lastCertifications;
    const wasRevision = lastRevision;
    const isEdit = source === lastBudgetSource && revision !== wasRevision;
    const wasSaved = saved !== lastSaved || dataSaved !== lastDataSaved;
    if (source === lastBudgetSource && !changed && !isEdit && !wasSaved) return;
    lastRevision = revision;
    lastSaved = saved;
    lastDataSaved = dataSaved;
    const before = lastCertifications ?? [];
    const sameFile = source?.file === lastBudgetSource?.file;
    lastBudgetSource = source;
    lastCertifications = certifications;
    if (receiving) return;
    const stored = storedBudget;
    storedBudget = null;
    const asStored = Boolean(stored && source?.file === stored.file && source.charset === stored.charset && revision === (stored.draft?.revision ?? null));
    let changes: CertificationChange[] = [];
    // With other names for the items, the certifications say what they did.
    if (isEdit) changes = [];
    else if (sameFile) changes = changesBetween(before, certifications, clock);
    else {
      clock = new Map(asStored ? stored!.clock : []);
      print = null;
      if (!asStored) changesBetween([], certifications, clock);
    }
    if (source) {
      // The times of this same moment: a later one without its certification would say that it was removed.
      const times = new Map(clock);
      void printOf(source.file).then((found) => {
        if (disposed || stores.budget!.getState().source?.file !== source.file) return;
        print = found;
        if (isEdit && move && move.from === wasRevision && move.to === revision) {
          tabs?.post({ kind: 'edit', print: named(found, wasRevision), move });
        }
        if (!sameFile) {
          tabs?.post({ kind: 'open', print: named(found, revision) });
          changes = everyChange(certifications, times);
        }
        if (changes.length > 0) tabs?.post({ kind: 'changes', print: named(found, revision), changes });
      });
    }
    if (!asStored) schedule('budget');
  });
  const unsubWs = stores.workspace.subscribe(() => {
    const nextUi = extractUiPrefs(stores.workspace);
    if (sameUiPrefs(lastUiPrefs, nextUi)) return;
    lastUiPrefs = nextUi;
    schedule('ui');
  });

  tabs?.listen((message) => {
    const budget = stores.budget;
    const source = budget?.getState().source;
    if (!budget || !source || clearing || disposed) return;
    if (message.kind === 'stored') {
      if (message.print === null) schedule('budget');
      else {
        void nameOf(source.file, budget.getState().revision).then((mine) => budget.setElsewhere(mine === message.print ? null : message.name));
      }
      return;
    }
    void printOf(source.file).then((file) => {
      if (budget.getState().source?.file !== source.file) return;
      // Of now: several messages may come together.
      let mine = named(file, budget.getState().revision);
      if (mine !== message.print) return;
      if (message.kind === 'edit') {
        receiving = true;
        try {
          if (!budget.receiveEdit(message.move)) return;
        } finally {
          receiving = false;
        }
        mine = named(file, message.move.to);
        // What was certified here while the change was on its way, which spoke of the budget of before.
        const changes = everyChange(budget.getState().certifications, clock);
        if (changes.length > 0) tabs.post({ kind: 'changes', print: mine, changes });
        return;
      }
      if (message.kind === 'changes') receive(message.changes);
      else {
        const changes = everyChange(budget.getState().certifications, clock);
        if (changes.length > 0) tabs.post({ kind: 'changes', print: mine, changes });
      }
    });
  });

  const onPageHide = () => flush(true);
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
    const open = stores.budget?.getState();
    // Opened and closed before this: the user does not want it. One that could not be read changes nothing.
    const closed = dirty.budget && open?.source === null && open.reading === null && open.error === null;
    const other = dirty.budget && (Boolean(open?.source) || open?.reading != null);
    if (budget && !closed && !other) {
      storedBudget = budget;
      void stores.budget?.hydrate(budget, budget.certifications, budget.draft);
    } else if (budget && other) stores.budget?.remember(budget, budget.certifications ?? [], budget.draft);
    // Persist any edits that happened before async IndexedDB hydration finished.
    if (dirty.views) schedule('views');
    if (dirty.bcf) schedule('bcf');
    if (dirty.clash) schedule('clash');
    if (dirty.ui) schedule('ui');
    if (dirty.selectionSets) schedule('selectionSets');
    if (dirty.schedule4d) schedule('schedule4d');
    if (closed || (dirty.budget && lastBudgetSource)) schedule('budget');
  });

  return () => {
    flush(true);
    disposed = true;
    tabs?.close();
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
    stores.schedule4d?.setNotSaved(false);
    stores.budget?.forget();
  } finally {
    clearing = false;
  }
}
