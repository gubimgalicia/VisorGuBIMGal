import { certifiedPem, type Certification } from '../../domain/cost/certification';
import { leavesOf } from '../../domain/cost/costLinks';
import type { Bc3Charset } from '../../domain/cost/charset';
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
  /** The budget of `source`. */
  read: ReadBudget | null;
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
  /** The budget that another file, or closing it, took away with its certifications. */
  undo: Partial<BudgetState> | null;
  /** What happened to the certifications of the budget in `undo`. */
  replaced: Replaced | null;
  /** Another tab has kept this other budget for the next session. */
  elsewhere: string | null;
  /** How many times something outside the panel has asked to see an item. */
  shown: number;
}

export interface Replaced {
  /** They go on with the new budget. Otherwise they stay with the old one. */
  kept: boolean;
  /** The new budget has some of the items, so they could go on with it: only the user knows. */
  adoptable: boolean;
  /** What the last one amounts to, before and now, when both are known. */
  before?: number;
  now?: number;
}

type CertificationMoment = Pick<BudgetState, 'certifications' | 'certification'>;

const MAX_HISTORY = 50;

const EMPTY: BudgetState = { source: null, read: null, reading: null, error: null, selectedId: null, notSaved: false, certifications: [], certification: null, history: [], undo: null, replaced: null, elsewhere: null, shown: 0 };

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

/** The list with that certification in the place of number `was`, or added. Null when its new number is taken. */
export function withCertification(
  list: readonly Certification[],
  next: Certification,
  was: number | null
): readonly Certification[] | null {
  const others = list.filter((c) => c.number !== was);
  if (others.some((c) => c.number === next.number)) return null;
  return [...others, next].sort((a, b) => a.number - b.number);
}

type Before = Pick<BudgetState, 'source' | 'read' | 'certifications' | 'certification' | 'history'>;

/** The open budget. Kept apart from the plan: either is of use without the other. */
export function createBudgetStore(reader: Reader = readBudgetInWorker) {
  const store = createStore<BudgetState>(() => ({ ...EMPTY }));

  /** The budget of last time, until it has been read. If it never is, its certifications are still here. */
  let restoring: Before | null = null;
  const present = (): Before => {
    const { source, read, certifications, certification, history } = store.getState();
    return source || !restoring ? { source, read, certifications, certification, history } : restoring;
  };
  /** What to give back if a budget with certifications goes away: nothing else has them. */
  const lost = (): Pick<BudgetState, 'undo' | 'replaced'> => {
    const now = present();
    if (now.certifications.length > 0 && now.source) return { undo: now, replaced: { kept: false, adoptable: false } };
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
    kept?: readonly Certification[]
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
    const opened = { ...EMPTY, source: { name: source.name, file, charset: source.charset }, read: result.value };
    const { undo, replaced } = now;
    // The same file with another charset is the same budget, certified or not.
    if (kept !== undefined || now.source?.file === file) {
      const certifications = kept ?? now.certifications;
      const certification = now.certification ?? certifications.at(-1)?.number ?? null;
      store.setState({ ...opened, certifications, certification, history: now.history, undo, replaced });
    } else if (before.certifications.length === 0 || !before.source) {
      store.setState({ ...opened, undo, replaced });
    } else if (before.read && sameProject(before.read.budget, result.value.budget)) {
      const { certifications, certification, history } = before;
      const what = { kept: true, adoptable: false, ...comparison(before, result.value) };
      store.setState({ ...opened, certifications, certification, history, undo: before, replaced: what });
    } else {
      const adoptable = fits(result.value, before.certifications);
      store.setState({ ...opened, undo: before, replaced: { kept: false, adoptable } });
    }
  };

  return {
    ...store,

    open: (file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<void> =>
      load({ name: file.name, file, charset: null }),

    /** From the session of last time. */
    hydrate: (source: BudgetSource, certifications: readonly Certification[] = []): Promise<void> => {
      restoring = beforeOf(source, certifications);
      return load(source, certifications);
    },

    /** Another file was opened before the one of last time: its certifications wait, in case they are wanted. */
    remember(source: BudgetSource, certifications: readonly Certification[]): void {
      if (certifications.length === 0) return;
      const { read, undo } = store.getState();
      restoring = beforeOf(source, certifications);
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

    /** Changes the certification with that number, or adds it. False when its new number is taken. */
    putCertification(next: Certification, was: number | null = null): boolean {
      const { certifications } = store.getState();
      const list = withCertification(certifications, next, was);
      if (!list) return false;
      const { history } = store.getState();
      // A date is typed digit by digit, and each one is a date: they are undone together.
      const now = certifications.find((c) => c.number === was);
      const earlier = history.at(-1)?.certifications.find((c) => c.number === was);
      const onlyDate = (c: Certification | undefined) => c !== undefined && c.date !== next.date && c.quantities === next.quantities && c.number === next.number;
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
      const left = certifications.filter((c) => c.number !== number);
      store.setState({
        certifications: left,
        certification: left.at(-1)?.number ?? null,
        history: remembered()
      });
    },

    undoCertification(): void {
      const { history } = store.getState();
      const last = history.at(-1);
      if (last) store.setState({ ...last, history: history.slice(0, -1) });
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
        restoring = beforeOf(undo.source, undo.certifications ?? []);
        void load(undo.source, undo.certifications ?? []);
      }
    },

    dismissUndo(): void {
      store.setState({ undo: null, replaced: null });
    },

    /** Reads the open file again. Null lets the reader decide. */
    async setCharset(charset: Bc3Charset | null): Promise<void> {
      const { source } = store.getState();
      if (source) await load({ ...source, charset });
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

const beforeOf = (source: BudgetSource, certifications: readonly Certification[]): Before => ({
  source: { name: source.name, file: source.file, charset: source.charset },
  read: null,
  certifications,
  certification: certifications.at(-1)?.number ?? null,
  history: []
});

export type BudgetStore = ReturnType<typeof createBudgetStore>;

export const budgetStore: BudgetStore = createBudgetStore();
