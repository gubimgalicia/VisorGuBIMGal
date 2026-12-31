import type { Bc3WriteWarning } from '../../../domain/cost/bc3Write';
import type { FileNotice } from './budgetFiles';
import type { BudgetPatch } from '../../../domain/cost/budgetPatch';
import type { BcfTopic } from '../../../domain/bcf/bcfTypes';
import type { PlanMonth } from '../../../domain/cost/cashFlow';
import type { CertifiedLines } from '../../../domain/cost/certifiedLines';
import { movedCertifications, newRevision, readWith, savedAfter, stepOf, type BudgetMove } from '../../../domain/cost/budgetStep';
import type { Bc3CertificationLimit, Certification, ClosedCertificationSnapshot, MaterialOnSite } from '../../../domain/cost/certification';
import type { Bc3Charset } from '../../../domain/cost/charset';
import { EditError, type BudgetChange, type EditRefusal } from '../../../domain/cost/editBudget';
import type { ItemQuantityComparison, QuantityComparisonResult } from '../../../domain/cost/compareQuantities';
import type { BudgetReadResult, ReadBudget } from '../../../domain/cost/readBudget';
import { createBridge, type BridgeTransport, type ChannelFactory } from '../../../domain/windowBridge';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import type { LocaleId } from '../../../shared/i18n';
import type { EarnedValue } from '../../../domain/schedule4d/earnedValue';
import { withCertification, type BudgetSource, type BudgetState } from '../../stores/budgetStore';
import { createStore } from '../../stores/createStore';
import type { ItemElements } from '../../viewer/budgetElements';
import type { BudgetStep, LinkReport } from './BudgetPlanBar';
import type { BudgetColors, Comparison, TopicName } from './budgetTools';

/**
 * The budget in a window of its own (`?view=budget&channel=<id>`). The viewer's window is the only one that
 * saves and that has the model: the other shows what it is told and asks for changes.
 *
 * The budget itself does not travel, only its file, which the browser passes by reference: the window reads
 * it in its own Worker. The same bytes give the same budget. The rest goes field by field, when it changes.
 *
 * What is changed in the budget goes as differences between two revisions. The window makes its own changes
 * at once and says which revision they give; when the viewer ends up with another one, it asks for everything.
 */

/** What the panel needs of a budget store. The window has its own, which asks the viewer. */
export interface BudgetPanelState
  extends Pick<
    BudgetState,
    'read' | 'reading' | 'error' | 'selectedId' | 'notSaved' | 'certifications' | 'certification' | 'replaced' | 'elsewhere' | 'shown'
    | 'revision' | 'saved' | 'dataSaved' | 'effect' | 'editsLost' | 'move'
  > {
  source: { name: string; charset: Bc3Charset | null } | null;
  /** There is another budget to go back to. */
  undo: object | null;
  history: { readonly length: number };
  /** Changes of the budget to undo, and to do again. */
  past: { readonly length: number };
  future: { readonly length: number };
}

export interface BudgetPanelStore {
  getState(): BudgetPanelState;
  subscribe(listener: (state: BudgetPanelState) => void): () => void;
  open(file: File): unknown;
  close(): void;
  select(id: string | null): void;
  setCharset(charset: Bc3Charset | null): unknown;
  undo(): void;
  dismissUndo(): void;
  adoptCertifications(): void;
  dismissError(): void;
  selectCertification(number: number): void;
  /** False when it cannot be: see `certificationRefusal`. */
  putCertification(next: Certification, was: number | null): boolean;
  removeCertification(number: number): void;
  undoCertification(): void;
  /** The reason, when it cannot be. */
  edit(change: BudgetChange): EditRefusal | null;
  undoEdit(): void;
  redoEdit(): void;
  dismissEffect(): void;
}

/** Everything that the window shows, but the budget, which comes in `source`. */
export interface BudgetHostState extends Omit<BudgetPanelState, 'read' | 'source' | 'undo' | 'history' | 'past' | 'future'> {
  /** Names the budget that is open in the viewer. Another file, or the same one read again, is another key. */
  key: string | null;
  source: BudgetSource | null;
  canGoBack: boolean;
  certificationSteps: number;
  undoSteps: number;
  redoSteps: number;
  /** A file is being written. */
  saving: boolean;
  fileNotice: FileNotice | null;
  /** How the last file that a window asked to save ended. */
  savedFile: { id: string; saved: boolean; error?: string } | null;
  /** GUID of the element selected in the 3D view. */
  picked: string | null;
  /** Items of the element selected in the 3D view. */
  marked: readonly string[];
  steps: readonly BudgetStep[] | null;
  linking: boolean;
  linkReport: LinkReport | null;
  canUndoLinks: boolean;
  elements: ItemElements | null;
  hasModels: boolean;
  colors: BudgetColors;
  comparison: Comparison | null;
  canPropose: boolean;
  /** Elements being chosen in the 3D view, or null. */
  picking?: readonly string[] | null;
  earnedValue: EarnedValue | null;
  planMonths: readonly PlanMonth[] | null;
  topics: readonly TopicName[];
  notice: { text: string; failed: boolean } | null;
  locale: LocaleId;
}

/** A certification with only the quantities that change: null for those that go. */
export interface CertificationEdit {
  was: number | null;
  number: number;
  date: string;
  quantities: Record<string, number | null>;
  lines?: Record<string, CertifiedLines | null>;
  closed?: ClosedCertificationSnapshot | null;
  materialsOnSite?: MaterialOnSite[] | null;
}

export type BudgetRequest =
  | { do: 'open'; file: File }
  /** What a BC3 has no place for: into a file, or out of one. */
  | { do: 'save-data' }
  | { do: 'open-data'; file: File }
  | { do: 'close' | 'go-back' | 'dismiss-undo' | 'adopt' | 'dismiss-error' | 'undo-certification' }
  | { do: 'select'; id: string | null }
  | { do: 'edit'; change: BudgetChange; from: string | null; to: string }
  | { do: 'undo-edit' | 'redo-edit' | 'dismiss-effect' | 'save' | 'dismiss-file-notice' }
  | { do: 'create'; title: string }
  | { do: 'charset'; charset: Bc3Charset | null }
  | { do: 'select-certification' | 'remove-certification'; number: number }
  | { do: 'edit-certification'; edit: CertificationEdit }
  | { do: 'add-certification' | 'propose' | 'dismiss-notice' }
  | { do: 'import-certification'; file: File }
  | { do: 'export-certification'; bytes: Uint8Array; filename: string; warnings: readonly Bc3WriteWarning[]; bc3Limitations?: readonly Bc3CertificationLimit[] }
  | { do: 'save-file'; id: string; file: SaveFileOptions }
  | { do: 'colors'; colors: BudgetColors }
  | { do: 'compare' | 'stop-comparing' }
  | { do: 'show-elements'; guids: readonly string[] | null }
  | { do: 'picking'; guids: readonly string[] | null }
  | { do: 'add-topic'; topic: BcfTopic }
  | { do: 'frame' | 'isolate' }
  | { do: 'auto-link' | 'remove-stale' | 'undo-links' | 'dismiss-report' }
  | { do: 'set-share'; itemId: string; stepId: string; share: number };

/** They do not speak of the budget on screen, so it does not matter if it is another one by now. */
const ANY_BUDGET: ReadonlySet<BudgetRequest['do']> = new Set(['open', 'create', 'dismiss-file-notice', 'dismiss-error', 'export-certification', 'save-file', 'dismiss-notice']);

type Patch = Partial<Omit<BudgetHostState, 'certifications'>> & {
  /** With everything: what is different from the file. */
  draft?: BudgetPatch;
  /** Which there are, and those that changed. */
  certifications?: { numbers: number[]; changed: Certification[] };
};

export type HostToBudgetMsg =
  /** `all`: from the beginning. `done`: the last request of each window that has been attended to. */
  | { kind: 'state'; all: boolean; done: Record<string, number>; patch: Patch }
  /** The rows of a comparison, in parts. The last one brings the summary. */
  | { kind: 'rows'; id: number; rows: ItemQuantityComparison[]; summary?: QuantityComparisonResult['summary'] }
  | { kind: 'pong' }
  | { kind: 'host-closing' };

export type BudgetToHostMsg =
  /** `last`: its last request. What the viewer of before did not attend to is lost. */
  | { kind: 'ready'; from: string; last: number }
  | { kind: 'ping'; from: string }
  | { kind: 'closing'; from: string }
  /** The panel goes on under the 3D model; its window closes next. */
  | { kind: 'dock' }
  | { kind: 'request'; from: string; seq: number; key: string | null; request: BudgetRequest };

const channelName = (id: string) => `gubim-budget-5d:${id}`;
export const budgetHostTransport = (id: string, factory?: ChannelFactory): BridgeTransport<HostToBudgetMsg, BudgetToHostMsg> =>
  createBridge(channelName(id), 'host', 'budget', factory);
export const budgetWindowTransport = (id: string, factory?: ChannelFactory): BridgeTransport<BudgetToHostMsg, HostToBudgetMsg> =>
  createBridge(channelName(id), 'budget', 'host', factory);

function changesOf<T>(before: Readonly<Record<string, T>> = {}, next: Readonly<Record<string, T>> = {}): Record<string, T | null> {
  const changes: Record<string, T | null> = {};
  for (const [id, value] of Object.entries(next)) if (before[id] !== value) changes[id] = value;
  for (const id of Object.keys(before)) if (!Object.hasOwn(next, id)) changes[id] = null;
  return changes;
}
function withChangesOf<T>(before: Readonly<Record<string, T>> = {}, changes: Readonly<Record<string, T | null>>): Record<string, T> {
  const next = { ...before };
  for (const [id, value] of Object.entries(changes)) {
    if (value === null) delete next[id];
    else next[id] = value;
  }
  return next;
}

/** What changes from one state of a certification to the next. */
export function certificationEdit(before: Certification | undefined, next: Certification, was: number | null): CertificationEdit {
  const quantities = changesOf(before?.quantities, next.quantities);
  const lines = changesOf(before?.lines, next.lines);
  return {
    was,
    number: next.number,
    date: next.date,
    quantities,
    ...(Object.keys(lines).length > 0 ? { lines } : {}),
    ...(next.closed !== before?.closed ? { closed: next.closed ?? null } : {}),
    ...(next.materialsOnSite !== before?.materialsOnSite ? { materialsOnSite: next.materialsOnSite ?? null } : {})
  };
}

export function applyEdit(before: Certification, edit: CertificationEdit): Certification {
  const next: Certification = { ...before, number: edit.number, date: edit.date };
  if (Object.keys(edit.quantities).length > 0) next.quantities = withChangesOf(before.quantities, edit.quantities);
  if (edit.lines) {
    const lines = withChangesOf(before.lines, edit.lines);
    if (Object.keys(lines).length > 0) next.lines = lines;
    else delete next.lines;
  }
  if (edit.closed !== undefined) {
    if (edit.closed === null) delete next.closed;
    else next.closed = edit.closed;
  }
  if (edit.materialsOnSite !== undefined) {
    if (edit.materialsOnSite === null) delete next.materialsOnSite;
    else next.materialsOnSite = edit.materialsOnSite;
  }
  return next;
}

/** 60,000 rows at once would stop both windows for a third of a second. */
const ROWS_PER_PART = 2000;
const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The viewer's side: tells the windows what changes, and does what they ask. */
export function createBudgetHost(options: {
  transport: BridgeTransport<HostToBudgetMsg, BudgetToHostMsg>;
  /** Everything as it is now. What has not changed must be the same object. */
  collect: () => BudgetHostState;
  act: (request: BudgetRequest) => void;
  /** What is different from the file, or null. */
  draft: () => BudgetPatch | null;
  /** The panel is wanted under the model again. */
  onDock: () => void;
  /** Whether there is some window. */
  onOpen: (open: boolean) => void;
}) {
  const { transport } = options;
  const done = new Map<string, number>();
  let last: BudgetHostState | null = null;
  let told = '';
  let queued = false;
  let sending = 0;

  const sendRows = async (result: QuantityComparisonResult): Promise<void> => {
    const id = ++sending;
    for (let i = 0; i === 0 || i < result.rows.length; i += ROWS_PER_PART) {
      if (i > 0) await nextTask();
      if (id !== sending) return;
      const rows = result.rows.slice(i, i + ROWS_PER_PART);
      const isLast = i + ROWS_PER_PART >= result.rows.length;
      transport.send({ kind: 'rows', id, rows, ...(isLast ? { summary: result.summary } : {}) });
    }
  };

  const send = (all: boolean): void => {
    if (done.size === 0) return;
    const now = options.collect();
    const before = all ? null : last;
    last = now;
    const { certifications, ...rest } = now;
    const patch: Patch = Object.fromEntries(
      Object.entries(rest).filter(([key, value]) => !before || !Object.is(value, before[key as keyof typeof rest]))
    );
    if (!before || certifications !== before.certifications) {
      const known = new Set(before?.certifications);
      patch.certifications = { numbers: certifications.map((c) => c.number), changed: certifications.filter((c) => !known.has(c)) };
    }
    if (!before && now.revision !== null) patch.draft = options.draft() ?? undefined;
    if ('comparison' in patch) sending++;
    const result = patch.comparison?.status === 'done' ? patch.comparison.result : null;
    if (result) patch.comparison = { status: 'running', done: result.rows.length, total: result.rows.length };
    const attended = JSON.stringify([...done]);
    if (Object.keys(patch).length === 0 && attended === told) return;
    told = attended;
    transport.send({ kind: 'state', all, done: Object.fromEntries(done), patch });
    if (result) void sendRows(result);
  };

  /** One message for everything that changes together: halfway, a budget could have the certifications of another. */
  const changed = (): void => {
    if (queued || done.size === 0) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      send(false);
    });
  };

  const stop = transport.onMessage((msg) => {
    switch (msg.kind) {
      case 'ready':
        done.set(msg.from, msg.last);
        options.onOpen(true);
        send(true);
        break;
      case 'ping':
        // From a window of before this page was loaded again: it asks for everything once it hears something.
        transport.send({ kind: 'pong' });
        break;
      case 'closing':
        done.delete(msg.from);
        if (done.size > 0) break;
        last = null;
        sending++;
        options.onOpen(false);
        break;
      case 'dock':
        options.onDock();
        break;
      case 'request':
        done.set(msg.from, msg.seq);
        try {
          if (msg.key === options.collect().key || ANY_BUDGET.has(msg.request.do)) options.act(msg.request);
        } finally {
          // Attended to, though it changed nothing: the window is waiting to know.
          changed();
        }
    }
  });

  const closing = () => transport.send({ kind: 'host-closing' });
  return {
    changed,
    /** This page goes away, maybe to be loaded again. */
    closing,
    dispose(): void {
      stop();
      sending++;
      closing();
      transport.dispose();
    }
  };
}

const NOTHING: BudgetHostState = {
  key: null, source: null, reading: null, error: null, selectedId: null, notSaved: false, certifications: [], certification: null,
  replaced: null, elsewhere: null, shown: 0, canGoBack: false, certificationSteps: 0,
  revision: null, saved: null, dataSaved: null, effect: null, editsLost: false, undoSteps: 0, redoSteps: 0, move: null, saving: false, fileNotice: null, savedFile: null, picked: null, marked: [], steps: null, linking: false,
  linkReport: null, canUndoLinks: false, elements: null, hasModels: false, colors: 'item', comparison: null, canPropose: false, earnedValue: null, planMonths: null, topics: [],
  notice: null, locale: 'es'
};

type Reader = (bytes: Uint8Array, charset: Bc3Charset | undefined, signal: AbortSignal) => Promise<BudgetReadResult>;

export type BudgetMirrorState = Omit<BudgetHostState, 'source'> & BudgetPanelState & {
  /** What is on screen is not the budget of the viewer yet: nothing can be asked of it. */
  behind: boolean;
};

const viewOf = (host: BudgetHostState, read: ReadBudget | null): BudgetMirrorState => ({
  ...host,
  read,
  source: host.source && { name: host.source.name, charset: host.source.charset },
  undo: host.canGoBack ? {} : null,
  history: { length: host.certificationSteps },
  past: { length: host.undoSteps },
  future: { length: host.redoSteps },
  behind: false
});

/** The window's side: what the viewer has said, and its budget read here. */
export function createBudgetMirror(options: { send: (msg: BudgetToHostMsg) => void; read: Reader; id?: string }) {
  const from = options.id ?? Math.random().toString(36).slice(2);
  const store = createStore<BudgetMirrorState>(() => viewOf(NOTHING, null));
  /** As the viewer has it. What is on screen may go ahead of it, or behind while a file is read. */
  let host = NOTHING;
  let seq = 0;
  let attended = 0;
  let mine: { key: string | null; read: ReadBudget | null; base: ReadBudget | null; revision: string | null; failed: boolean } =
    { key: null, read: null, base: null, revision: null, failed: false };
  /** What the viewer said that is different from the file, the last time it said everything. */
  let draft: { revision: string | null; patch: BudgetPatch } | null = null;
  let asked = false;
  let reading: AbortController | null = null;
  /** The budget that has been read, or is being. */
  let wanted: string | null = null;
  let rows: { id: number; list: ItemQuantityComparison[] } | null = null;

  const show = (): void => {
    if (mine.key !== host.key) {
      // The certifications of a budget are never shown against another.
      store.setState({ reading: host.source?.name ?? host.reading, locale: host.locale, behind: true });
      return;
    }
    // The answer to a request that is on its way will bring this and more.
    if (attended < seq) return;
    if (!catchUp()) return;
    const view = viewOf(host, mine.read);
    store.setState(mine.failed ? { ...view, error: { name: host.source?.name ?? '', notBc3: false } } : view);
  };

  /** To the revision of the viewer. False while it has to be asked for. */
  const catchUp = (): boolean => {
    const { move, revision } = host;
    if (!mine.read || !mine.base || revision === mine.revision) return true;
    const next =
      revision === null
        ? mine.base
        : draft?.revision === revision
          ? readWith(mine.base, draft.patch)
          : move && move.from === mine.revision && move.to === revision
            ? readWith(mine.read, move.patch)
            : null;
    if (next) {
      mine = { ...mine, read: next, revision };
      asked = false;
      return true;
    }
    if (!asked) {
      asked = true;
      store.setState({ behind: true });
      options.send({ kind: 'ready', from, last: seq });
    }
    return false;
  };

  const readBudget = async ({ key, source }: BudgetHostState): Promise<void> => {
    reading?.abort();
    reading = null;
    wanted = key;
    if (key === null || !source) {
      mine = { key, read: null, base: null, revision: null, failed: false };
      return;
    }
    const run = (reading = new AbortController());
    let result: BudgetReadResult = { ok: false, notBc3: false };
    try {
      const bytes = new Uint8Array(await source.file.arrayBuffer());
      if (run.signal.aborted) return;
      result = await options.read(bytes, source.charset ?? undefined, run.signal);
    } catch (err) {
      // The viewer that had the file may have gone meanwhile.
      console.error('Budget window:', err);
    }
    if (run.signal.aborted) return;
    reading = null;
    const read = result.ok ? result.value : null;
    mine = { key, read, base: read, revision: null, failed: !result.ok };
    show();
  };

  const ask = (request: BudgetRequest): void => {
    seq++;
    options.send({ kind: 'request', from, seq, key: mine.key, request });
  };

  const panel: BudgetPanelStore = {
    getState: store.getState,
    subscribe: store.subscribe,
    open: (file) => ask({ do: 'open', file }),
    close: () => ask({ do: 'close' }),
    // These are seen at once: the viewer may be busy with a model.
    select(id) {
      ask({ do: 'select', id });
      store.setState({ selectedId: id, elements: null });
    },
    selectCertification(number) {
      ask({ do: 'select-certification', number });
      store.setState({ certification: number });
    },
    putCertification(next, was) {
      const { certifications } = store.getState();
      const list = withCertification(certifications, next, was);
      if (!list) return false;
      // Only what changes: the viewer may have been told of something else by another tab.
      ask({ do: 'edit-certification', edit: certificationEdit(certifications.find((c) => c.number === was), next, was) });
      store.setState({ certifications: list, certification: next.number });
      return true;
    },
    setCharset: (charset) => ask({ do: 'charset', charset }),
    undo: () => ask({ do: 'go-back' }),
    dismissUndo: () => ask({ do: 'dismiss-undo' }),
    adoptCertifications: () => ask({ do: 'adopt' }),
    dismissError() {
      mine.failed = false;
      ask({ do: 'dismiss-error' });
    },
    removeCertification: (number) => ask({ do: 'remove-certification', number }),
    undoCertification: () => ask({ do: 'undo-certification' }),
    edit(change) {
      if (!mine.read) return 'notFound';
      const now = store.getState();
      try {
        const next = stepOf(mine.read, change, mine.revision, newRevision());
        if (!next) return null;
        ask({ do: 'edit', change, from: mine.revision, to: next.step.to! });
        const { ids, select } = next.step;
        mine = { ...mine, read: next.read, revision: next.step.to };
        const { selectedId } = now;
        store.setState({
          read: next.read,
          revision: next.step.to,
          ...savedAfter(now, next.step),
          move: next.step,
          certifications: movedCertifications(now.certifications, ids).list,
          selectedId: select ?? (selectedId !== null && ids.moved.has(selectedId) ? ids.moved.get(selectedId)! : selectedId),
          past: { length: now.past.length + 1 },
          future: { length: 0 },
          effect: { before: now.read?.amounts.pem ?? 0, now: next.read.amounts.pem, certified: null }
        });
        return null;
      } catch (err) {
        if (err instanceof EditError) return err.reason;
        throw err;
      }
    },
    undoEdit: () => ask({ do: 'undo-edit' }),
    redoEdit: () => ask({ do: 'redo-edit' }),
    dismissEffect: () => ask({ do: 'dismiss-effect' })
  };

  return {
    from,
    panel,
    getState: store.getState,
    subscribe: store.subscribe,
    ask,
    lastRequest: () => seq,

    receive(msg: HostToBudgetMsg): void {
      if (msg.kind === 'rows') {
        if (rows?.id !== msg.id) rows = { id: msg.id, list: [] };
        for (const row of msg.rows) rows.list.push(row);
        if (!msg.summary) return;
        host = { ...host, comparison: { status: 'done', result: { rows: rows.list, summary: msg.summary } } };
        rows = null;
        show();
        return;
      }
      if (msg.kind !== 'state') return;
      const { certifications, draft: whole, ...patch } = msg.patch;
      if (msg.all) {
        draft = whole ? { revision: patch.revision ?? null, patch: whole } : null;
        asked = false;
      }
      const before = msg.all ? NOTHING : host;
      host = { ...before, ...patch };
      if (certifications) {
        const known = new Map([...before.certifications, ...certifications.changed].map((c) => [c.number, c]));
        host.certifications = certifications.numbers.flatMap((number) => known.get(number) ?? []);
      }
      attended = msg.done[from] ?? 0;
      // What was coming of another comparison.
      if (msg.all || 'comparison' in patch) rows = null;
      if (host.key !== wanted) void readBudget(host);
      show();
    },

    dispose: () => reading?.abort()
  };
}

export type BudgetMirror = ReturnType<typeof createBudgetMirror>;
