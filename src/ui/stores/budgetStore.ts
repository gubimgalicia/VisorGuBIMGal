import { canRemoveCertification, certificationRefusal, certifiedPem, type Certification } from '../../domain/cost/certification';
import { leavesOf } from '../../domain/cost/costLinks';
import { fittingExtras } from '../../domain/cost/budgetExtras';
import { withoutOldLines } from '../../domain/cost/certifiedLines';
import { diffBudgets, isOnlyExtras, type BudgetPatch } from '../../domain/cost/budgetPatch';
import { backwards, movedCertifications, newRevision, readWith, savedAfter, stepOf, type BudgetDraft, type BudgetMove, type BudgetStep, type LostQuantities } from '../../domain/cost/budgetStep';
import type { Bc3Charset } from '../../domain/cost/charset';
import { EditError, type BudgetChange, type EditRefusal } from '../../domain/cost/editBudget';
import type { BudgetReadResult, ReadBudget } from '../../domain/cost/readBudget';
import { conceptOf, type Budget } from '../../domain/cost/types';
import { readBudgetInWorker } from '../../infrastructure/cost/budgetReader';
import { createStore } from './createStore';

/** What the session keeps: the file itself. It is read again when the viewer opens. */
export interface BudgetSource {
  name: string;
  file: Blob;
  /** Chosen by the user, when the reader got it wrong. */
  charset: Bc3Charset | null;
}

export interface BudgetState {
  source: BudgetSource | null;
  /** The budget of `source`, with the changes that were made to it. */
  read: ReadBudget | null;
  /** As it was opened. `source` never changes: what is kept is that file and what is different. */
  base: ReadBudget | null;
  /** Names what `read` has now. Null: the same as the file. */
  revision: string | null;
  /** The revision that the user has in a BC3 file. */
  saved: string | null;
  /** The same for what a BC3 has no place for, which has a file of its own. */
  dataSaved: string | null;
  /** The last change, for the other windows and tabs. */
  move: BudgetMove | null;
  /** The changes, the last one at the end, and those undone. Not kept between sessions. */
  past: readonly BudgetStep[];
  future: readonly BudgetStep[];
  /** What the last change did to the money. */
  effect: EditEffect | null;
  /** The changes of last time could not be put back: this is the file as it was opened. */
  editsLost: boolean;
  /** Name of the file being read. */
  reading: string | null;
  /** The last file that could not be read. The budget before it stays. */
  error: { name: string; notBc3: boolean } | null;
  selectedId: string | null;
  /** The browser could not keep the file for the next session. */
  notSaved: boolean;
  /** In order of number. Their quantities belong to the items of the open budget. */
  certifications: readonly Certification[];
  /** The one on screen. */
  certification: number | null;
  /** What the certifications were before each change, the last one at the end. Not kept between sessions. */
  history: readonly CertificationMoment[];
  /** The budget that another file, or closing it, took away with its certifications or its changes. */
  undo: Partial<BudgetState> | null;
  /** What happened to the certifications of the budget in `undo`. */
  replaced: Replaced | null;
  /** Another tab has kept this other budget for the next session. */
  elsewhere: string | null;
  /** How many times something outside the panel has asked to see an item. */
  shown: number;
}

export interface EditEffect {
  before: number;
  now: number;
  /** The last certification, when what it is worth is another figure now. */
  certified: { number: number; before: number; now: number } | null;
}

export interface Replaced {
  /** They go on with the new budget. Otherwise they stay with the old one. */
  kept: boolean;
  /** The new budget has some of the items, so they could go on with it: only the user knows. */
  adoptable: boolean;
  /** What a BC3 has no place for goes on too, but for these rows, which speak of something that is not in the new one. */
  dataLeft?: number;
  /** What the last one amounts to, before and now, when both are known. */
  before?: number;
  now?: number;
}

type CertificationMoment = Pick<BudgetState, 'certifications' | 'certification'>;

const MAX_HISTORY = 50;
const MAX_STEPS = 100;

const EMPTY: BudgetState = { source: null, read: null, base: null, revision: null, saved: null, dataSaved: null, move: null, past: [], future: [], effect: null, editsLost: false, reading: null, error: null, selectedId: null, notSaved: false, certifications: [], certification: null, history: [], undo: null, replaced: null, elsewhere: null, shown: 0 };

type Reader = (bytes: Uint8Array, charset: Bc3Charset | undefined, signal: AbortSignal) => Promise<BudgetReadResult>;

/** Two files are versions of the same budget when their work has the same code and the same title. */
export function sameProject(a: Budget, b: Budget): boolean {
  const nameOf = ({ root, header, ...budget }: Budget) => {
    const title = conceptOf(budget, root.concept)?.summary || header.title;
    return [root.code, title].map((text) => text.trim().toLocaleLowerCase());
  };
  const [codeA, titleA] = nameOf(a);
  const [codeB, titleB] = nameOf(b);
  return codeA === codeB && titleA === titleB && titleA !== '';
}

/** The list with that certification in the place of number `was`, or added. Null when it cannot be: see `certificationRefusal`. */
export function withCertification(
  list: readonly Certification[],
  next: Certification,
  was: number | null
): readonly Certification[] | null {
  if (certificationRefusal(list, next, was)) return null;
  const clean = withoutOldLines(next, was === null ? undefined : list.find((c) => c.number === was));
  return [...list.filter((c) => c.number !== was), clean].sort((a, b) => a.number - b.number);
}

type Before = Pick<BudgetState, 'source' | 'read' | 'base' | 'revision' | 'saved' | 'dataSaved' | 'past' | 'future' | 'certifications' | 'certification' | 'history'>;

/** It has something that no file has. Of a budget that has not been read, its draft tells. */
const isUnsaved = ({ source, read, revision, saved, dataSaved }: Before): boolean => {
  const draft = source ? waitingDrafts.get(source) : undefined;
  const hasData = read ? read.budget.extras !== undefined : Boolean(draft?.patch.extras?.length);
  return revision !== saved || (hasData && revision !== dataSaved);
};

/** Tells whoever has the names of the items that they are others. The plan answers with the links it loses. */
type Renaming = (move: BudgetMove, token: object, restore: unknown) => unknown;

/** What went away with some items, to give it back with them. */
interface Memory {
  quantities: LostQuantities;
  links: unknown;
}

/** The open budget. Kept apart from the plan: either is of use without the other. */
export function createBudgetStore(reader: Reader = readBudgetInWorker) {
  const store = createStore<BudgetState>(() => ({ ...EMPTY }));

  /** The budget of last time, until it has been read. If it never is, its certifications are still here. */
  let restoring: Before | null = null;
  const present = (): Before => {
    const { source, read, base, revision, saved, dataSaved, past, future, certifications, certification, history } = store.getState();
    return source || !restoring ? { source, read, base, revision, saved, dataSaved, past, future, certifications, certification, history } : restoring;
  };
  /** What to give back if a budget with certifications, or changes that no file has, goes away. */
  const lost = (): Pick<BudgetState, 'undo' | 'replaced'> => {
    const now = present();
    if ((now.certifications.length > 0 || isUnsaved(now)) && now.source) return { undo: now, replaced: { kept: false, adoptable: false } };
    const { undo, replaced } = store.getState();
    return { undo, replaced };
  };
  const remembered = (): CertificationMoment[] => {
    const { certifications, certification, history } = store.getState();
    return [...history, { certifications, certification }].slice(-MAX_HISTORY);
  };
  const amountIn = (read: ReadBudget | null, certifications: readonly Certification[]) => {
    const last = certifications.at(-1);
    return read && last ? certifiedPem(read.budget, read.amounts, last) : undefined;
  };
  const comparison = (before: Before, read: ReadBudget): Pick<Replaced, 'before' | 'now'> => ({
    before: amountIn(before.read, before.certifications),
    now: amountIn(read, before.certifications)
  });
  /** Some of what was certified is in this budget. */
  const fits = (read: ReadBudget, certifications: readonly Certification[]): boolean => {
    const ids = new Set(leavesOf(read.budget.root).map((item) => item.id));
    const certified = certifications.flatMap((c) => Object.keys(c.quantities));
    return certified.some((id) => ids.has(id));
  };
  let current: AbortController | null = null;

  /** The last file asked for wins, whichever ends first. */
  const load = async (
    source: Pick<BudgetSource, 'name' | 'charset'> & { file: { arrayBuffer(): Promise<ArrayBuffer> } },
    kept?: { certifications: readonly Certification[]; draft: BudgetDraft | null }
  ) => {
    current?.abort();
    const mine = (current = new AbortController());
    store.setState({ reading: source.name, error: null });
    let result: BudgetReadResult = { ok: false, notBc3: false };
    let file: Blob | null = null;
    try {
      const bytes = new Uint8Array(await source.file.arrayBuffer());
      if (mine.signal.aborted) return;
      // A copy: the file on the disk may change or go away.
      file = source.file instanceof Blob && !(source.file instanceof File) ? source.file : new Blob([bytes]);
      result = await reader(bytes, source.charset ?? undefined, mine.signal);
    } catch {
      // The file could not be read from the disk.
    }
    if (mine.signal.aborted) return;
    current = null;
    if (!result.ok || !file) {
      store.setState({ reading: null, error: { name: source.name, notBc3: !result.ok && result.notBc3 } });
      return;
    }
    const now = store.getState();
    const before = present();
    restoring = null;
    const draft = kept?.draft;
    const drafted = draft ? readDraft(result.value, draft) : null;
    const opened = {
      ...EMPTY,
      source: { name: source.name, file, charset: source.charset },
      read: drafted ?? result.value,
      base: result.value,
      ...(drafted ? { revision: draft!.revision, saved: draft!.saved, dataSaved: draft!.dataSaved ?? null } : {}),
      editsLost: Boolean(draft) && !drafted
    };
    const { undo, replaced } = now;
    // The same file with another charset is the same budget, certified or not.
    if (kept !== undefined || now.source?.file === file) {
      const certifications = kept?.certifications ?? now.certifications;
      const certification = now.certification ?? certifications.at(-1)?.number ?? null;
      store.setState({ ...opened, certifications, certification, history: now.history, undo, replaced });
    } else if (before.source && before.read && (before.certifications.length > 0 || before.read.budget.extras) && sameProject(before.read.budget, result.value.budget)) {
      const { certifications, certification, history } = before;
      const had = before.read.budget.extras;
      const { extras, left } = fittingExtras(had, result.value.budget);
      const what = { kept: true, adoptable: false, ...comparison(before, result.value), ...(had ? { dataLeft: left } : {}) };
      // They are not in the file, so with them the budget is another revision of it.
      const revision = extras ? newRevision() : null;
      const isInFile = left === 0 && before.revision === before.dataSaved;
      const carried = extras
        ? { read: { ...result.value, budget: { ...result.value.budget, extras } }, revision, saved: revision, dataSaved: isInFile ? revision : null }
        : {};
      store.setState({ ...opened, ...carried, certifications, certification, history, undo: before, replaced: what });
    } else if (before.certifications.length === 0 && isUnsaved(before) && before.source) {
      store.setState({ ...opened, undo: before, replaced: { kept: false, adoptable: false } });
    } else if (before.certifications.length === 0 || !before.source) {
      store.setState({ ...opened, undo, replaced });
    } else {
      const adoptable = fits(result.value, before.certifications);
      store.setState({ ...opened, undo: before, replaced: { kept: false, adoptable } });
    }
  };

  let renaming: Renaming = () => undefined;
  const memories = new WeakMap<object, Memory>();
  /** The original of each certification that a step changed: undoing it gives back that one, and not a copy. */
  const originals = new WeakMap<Certification, { token: object; certification: Certification }>();
  /** The same step both ways has the same one. */
  const tokens = new WeakMap<BudgetPatch, object>();

  /** Takes the open budget to `read`, with everything that names its items, as a single step. */
  const go = (read: ReadBudget, step: BudgetStep, stacks: Pick<BudgetState, 'past' | 'future'>): void => {
    const now = store.getState();
    // Going back gives what the change took away, and going forward again what going back did.
    let token = tokens.get(step.patch) ?? tokens.get(step.back);
    if (!token) token = {};
    tokens.set(step.patch, token);
    tokens.set(step.back, token);
    const memory = memories.get(token);
    const { moved } = step.ids;
    const last = now.certifications.at(-1);
    const before = last && now.read ? certifiedPem(now.read.budget, now.read.amounts, last) : 0;
    let { certifications, history } = now;
    let lost: LostQuantities = new Map();
    if (moved.size > 0 || memory) {
      const seen = new Map<Certification, Certification>();
      const move = (list: readonly Certification[], isNow: boolean): readonly Certification[] =>
        list.map((c) => {
          const known = seen.get(c);
          if (known) return known;
          const original = originals.get(c);
          let next = c;
          if (original?.token === token) next = original.certification;
          else {
            const result = movedCertifications([c], step.ids, isNow ? memory?.quantities : undefined);
            next = result.list[0];
            if (isNow) lost = new Map([...lost, ...result.lost]);
            if (next !== c) originals.set(next, { token, certification: c });
          }
          seen.set(c, next);
          return next;
        });
      const same = (a: readonly Certification[], b: readonly Certification[]) => (a.every((c, i) => c === b[i]) ? a : b);
      certifications = same(certifications, move(certifications, true));
      history = history.map((moment) => ({ ...moment, certifications: same(moment.certifications, move(moment.certifications, false)) }));
    }
    const links = moved.size > 0 || memory?.links ? renaming(step, token, memory?.links) : undefined;
    memories.set(token, { quantities: lost, links });
    const current = certifications.at(-1);
    const after = current ? certifiedPem(read.budget, read.amounts, current) : 0;
    const { selectedId } = now;
    const renamed = selectedId !== null && moved.has(selectedId) ? moved.get(selectedId)! : selectedId;
    store.setState({
      read,
      revision: step.to,
      ...savedAfter(now, step),
      move: { from: step.from, to: step.to, patch: step.patch, ids: step.ids },
      ...stacks,
      certifications,
      history,
      effect: {
        before: now.read?.amounts.pem ?? 0,
        now: read.amounts.pem,
        certified: last && current && before !== after ? { number: current.number, before, now: after } : null
      },
      selectedId: step.select ?? renamed
    });
  };
  /** One step back or forward. */
  const travel = (from: 'past' | 'future'): void => {
    const { read, base, past, future } = store.getState();
    const step = (from === 'past' ? past : future).at(-1);
    if (!read || !step) return;
    const way = from === 'past' ? { ...backwards(step), select: undefined } : step;
    // The file itself, with what it says about its own total.
    const next = way.to === null ? base : readWith(read, way.patch);
    if (!next) return;
    go(next, way, from === 'past' ? { past: past.slice(0, -1), future: [...future, step] } : { past: [...past, step], future: future.slice(0, -1) });
  };

  return {
    ...store,

    /** Whoever keeps names of items hears here, in the same step, that they change. */
    onRename(hear: Renaming): void {
      renaming = hear;
    },

    /** Changes the budget. The reason, when it cannot be. `to` is the revision that whoever asks has given it. */
    edit(change: BudgetChange, to = newRevision()): EditRefusal | null {
      const { read, revision, past } = store.getState();
      if (!read) return 'notFound';
      try {
        const next = stepOf(read, change, revision, to);
        if (next) go(next.read, next.step, { past: [...past, next.step].slice(-MAX_STEPS), future: [] });
        return null;
      } catch (err) {
        if (err instanceof EditError) return err.reason;
        throw err;
      }
    },

    undoEdit: () => travel('past'),
    redoEdit: () => travel('future'),

    /** Another tab with the same budget changed it. False when this one no longer has that revision. */
    receiveEdit({ from, to, patch, ids }: BudgetMove): boolean {
      const { read, base, revision, past } = store.getState();
      if (!read || !base || revision !== from) return false;
      const next = to === null ? base : readWith(read, patch);
      if (!next) return false;
      const step: BudgetStep = { from, to, patch, ids, back: diffBudgets(next.budget, read.budget) };
      go(next, step, { past: [...past, step].slice(-MAX_STEPS), future: [] });
      return true;
    },

    /** The changes since the file, for the session and the budget window. Null when there are none. */
    draft(): BudgetDraft | null {
      const { read, base, revision, saved, dataSaved } = store.getState();
      if (!read || !base || revision === null) return null;
      return { revision, saved, dataSaved, patch: diffBudgets(base.budget, read.budget), pem: read.amounts.pem };
    },

    /** The user has a file with that revision. */
    markSaved(saved: string | null): void {
      store.setState({ saved });
    },

    /** The user has a file with the data of that revision that a BC3 has no place for. */
    markDataSaved(dataSaved: string | null): void {
      store.setState({ dataSaved });
    },

    dismissEffect(): void {
      store.setState({ effect: null, editsLost: false });
    },

    open: (file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<void> =>
      load({ name: file.name, file, charset: null }),

    /** From the session of last time. */
    hydrate: (source: BudgetSource, certifications: readonly Certification[] = [], draft: BudgetDraft | null = null): Promise<void> => {
      restoring = beforeOf(source, certifications, draft);
      return load(source, { certifications, draft });
    },

    /** Another file was opened before the one of last time: its certifications wait, in case they are wanted. */
    remember(source: BudgetSource, certifications: readonly Certification[], draft: BudgetDraft | null = null): void {
      const last = beforeOf(source, certifications, draft);
      if (certifications.length === 0 && !isUnsaved(last)) return;
      const { read, undo } = store.getState();
      restoring = last;
      if (!read || undo) return;
      const waiting = restoring;
      restoring = null;
      store.setState({ undo: waiting, replaced: { kept: false, adoptable: fits(read, certifications) } });
    },

    /** The certifications of the budget that went away go on with the one that is open. */
    adoptCertifications(): void {
      const { undo, replaced, read } = store.getState();
      if (!undo?.certifications || !replaced?.adoptable || !read) return;
      const before = undo as Before;
      store.setState({
        certifications: before.certifications,
        certification: before.certification ?? before.certifications.at(-1)?.number ?? null,
        history: remembered(),
        replaced: { kept: true, adoptable: false, ...comparison(before, read) }
      });
    },

    /** Another tab with this same budget changed them. */
    receiveCertifications(certifications: readonly Certification[]): void {
      const { certification } = store.getState();
      const still = certifications.some((c) => c.number === certification);
      store.setState({
        certifications,
        certification: still ? certification : (certifications.at(-1)?.number ?? null),
        history: remembered()
      });
    },

    setElsewhere(elsewhere: string | null): void {
      if (store.getState().elsewhere !== elsewhere) store.setState({ elsewhere });
    },

    selectCertification(certification: number): void {
      store.setState({ certification });
    },

    /** Changes the certification with that number, or adds it. False when it cannot be: see `certificationRefusal`. */
    putCertification(next: Certification, was: number | null = null): boolean {
      const { certifications } = store.getState();
      const now = was !== null ? certifications.find((c) => c.number === was) : undefined;
      const list = withCertification(certifications, next, was);
      if (!list) return false;
      const { history } = store.getState();
      // A date is typed digit by digit, and each one is a date: they are undone together.
      const earlier = history.at(-1)?.certifications.find((c) => c.number === was);
      const onlyDate = (c: Certification | undefined) => c !== undefined && c.date !== next.date && c.quantities === next.quantities && c.lines === next.lines && c.number === next.number && c.closed === next.closed && c.materialsOnSite === next.materialsOnSite;
      const typing = onlyDate(now) && earlier?.quantities === next.quantities && earlier !== now && earlier?.date !== now?.date;
      store.setState({
        certifications: list,
        certification: next.number,
        history: typing ? history : remembered()
      });
      return true;
    },

    removeCertification(number: number): void {
      const { certifications } = store.getState();
      if (!canRemoveCertification(certifications, number)) return;
      const left = certifications.filter((c) => c.number !== number);
      store.setState({
        certifications: left,
        certification: left.at(-1)?.number ?? null,
        history: remembered()
      });
    },

    /** What is closed stays closed, with all that goes before it: the changes that say otherwise are passed over. */
    undoCertification(): void {
      const { certifications, history } = store.getState();
      const closed = certifications.filter((c) => c.closed);
      const last = closed.at(-1)?.number ?? 0;
      for (let i = history.length - 1; i >= 0; i--) {
        const earlier = history[i];
        const restored = [...closed, ...earlier.certifications.filter((c) => c.number > last)];
        if (restored.length === certifications.length && restored.every((c, n) => c === certifications[n])) continue;
        const { certification } = earlier;
        const there = restored.some((c) => c.number === certification);
        store.setState({ certifications: restored, certification: there ? certification : (restored.at(-1)?.number ?? null), history: history.slice(0, i) });
        return;
      }
      store.setState({ history: [] });
    },

    /** Back to the budget that went away. The one that is open waits in its place, if it has certifications. */
    undo(): void {
      const { undo } = store.getState();
      if (!undo?.source) return;
      current?.abort();
      current = null;
      const other = lost();
      const waiting = other.undo === undo ? { undo: null, replaced: null } : other;
      if (undo.read) store.setState({ ...EMPTY, ...undo, ...waiting });
      else {
        // It was never read in this session.
        store.setState(waiting);
        const draft = waitingDrafts.get(undo.source) ?? null;
        restoring = beforeOf(undo.source, undo.certifications ?? [], draft);
        void load(undo.source, { certifications: undo.certifications ?? [], draft });
      }
    },

    dismissUndo(): void {
      store.setState({ undo: null, replaced: null });
    },

    /** Reads the open file again. Null lets the reader decide. */
    async setCharset(charset: Bc3Charset | null): Promise<void> {
      const { source, revision, past, future } = store.getState();
      // The changes speak of the names that the items have now.
      if (source && revision === null && past.length === 0 && future.length === 0) await load({ ...source, charset });
    },

    select(selectedId: string | null): void {
      store.setState({ selectedId });
    },

    /** From outside the panel: it goes to the item, whatever it was showing. */
    show(selectedId: string): void {
      store.setState({ selectedId, shown: store.getState().shown + 1 });
    },

    dismissError(): void {
      store.setState({ error: null });
    },

    setNotSaved(notSaved: boolean): void {
      store.setState({ notSaved });
    },

    close(): void {
      current?.abort();
      current = null;
      const waiting = lost();
      restoring = null;
      store.reset();
      if (waiting.undo) store.setState(waiting);
    },

    /** Closes it and gives nothing back: the user has cleared the session. */
    forget(): void {
      current?.abort();
      current = null;
      restoring = null;
      store.reset();
    }
  };
}

/** Null when they do not give what they gave: they are of another file, or they were damaged. */
function readDraft(base: ReadBudget, { patch, pem }: BudgetDraft): ReadBudget | null {
  try {
    const read = readWith(base, patch);
    // Costs say nothing of the total: they are not lost because this version adds up in another way.
    return read && (isOnlyExtras(patch) || read.amounts.pem === pem) ? read : null;
  } catch {
    return null;
  }
}

/** The changes of a budget that has not been read in this session. */
const waitingDrafts = new WeakMap<BudgetSource, BudgetDraft>();

function beforeOf(from: BudgetSource, certifications: readonly Certification[], draft: BudgetDraft | null): Before {
  const source = { name: from.name, file: from.file, charset: from.charset };
  if (draft) waitingDrafts.set(source, draft);
  return {
    source,
    read: null,
    base: null,
    revision: draft?.revision ?? null,
    saved: draft?.saved ?? null,
    dataSaved: draft?.dataSaved ?? null,
    past: [],
    future: [],
    certifications,
    certification: certifications.at(-1)?.number ?? null,
    history: []
  };
}

export type BudgetStore = ReturnType<typeof createBudgetStore>;

export const budgetStore: BudgetStore = createBudgetStore();
