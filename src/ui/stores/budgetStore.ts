import type { Certification } from '../../domain/cost/certification';
import { leavesOf } from '../../domain/cost/costLinks';
import type { Bc3Charset } from '../../domain/cost/charset';
import type { BudgetReadResult, ReadBudget } from '../../domain/cost/readBudget';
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
}

type CertificationMoment = Pick<BudgetState, 'certifications' | 'certification'>;

const MAX_HISTORY = 50;

const EMPTY: BudgetState = { source: null, read: null, reading: null, error: null, selectedId: null, notSaved: false, certifications: [], certification: null, history: [], undo: null };

type Reader = (bytes: Uint8Array, charset: Bc3Charset | undefined, signal: AbortSignal) => Promise<BudgetReadResult>;

/** The open budget. Kept apart from the plan: either is of use without the other. */
export function createBudgetStore(reader: Reader = readBudgetInWorker) {
  const store = createStore<BudgetState>(() => ({ ...EMPTY }));

  /** What to give back if a budget with certifications goes away: nothing else has them. */
  const lost = (): Partial<BudgetState> | null => {
    const { source, read, certifications, certification, history, undo } = store.getState();
    return certifications.length > 0 && source ? { source, read, certifications, certification, history } : undo;
  };
  const remembered = (): CertificationMoment[] => {
    const { certifications, certification, history } = store.getState();
    return [...history, { certifications, certification }].slice(-MAX_HISTORY);
  };
  /** A new version of the budget keeps its certifications; another budget has nothing to do with them. */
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
    const certifications = kept ?? now.certifications;
    // The same file with another charset is the same budget, certified or not.
    const keep = kept !== undefined || now.source?.file === file || fits(result.value, certifications);
    store.setState({
      ...EMPTY,
      source: { name: source.name, file, charset: source.charset },
      read: result.value,
      ...(keep
        ? {
            certifications,
            certification: now.certification ?? certifications.at(-1)?.number ?? null,
            history: now.history,
            undo: now.undo
          }
        : { undo: lost() })
    });
  };

  return {
    ...store,

    open: (file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<void> =>
      load({ name: file.name, file, charset: null }),

    /** From the session of last time. */
    hydrate: ({ name, file, charset }: BudgetSource, certifications: readonly Certification[] = []): Promise<void> =>
      load({ name, file, charset }, certifications),

    selectCertification(certification: number): void {
      store.setState({ certification });
    },

    /** Changes the certification with that number, or adds it. False when its new number is taken. */
    putCertification(next: Certification, was: number | null = null): boolean {
      const { certifications } = store.getState();
      const others = certifications.filter((c) => c.number !== was);
      if (others.some((c) => c.number === next.number)) return false;
      store.setState({
        certifications: [...others, next].sort((a, b) => a.number - b.number),
        certification: next.number,
        history: remembered()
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
      if (!undo) return;
      current?.abort();
      current = null;
      const other = lost();
      store.setState({ ...EMPTY, ...undo, undo: other === undo ? null : other });
    },

    dismissUndo(): void {
      store.setState({ undo: null });
    },

    /** Reads the open file again. Null lets the reader decide. */
    async setCharset(charset: Bc3Charset | null): Promise<void> {
      const { source } = store.getState();
      if (source) await load({ ...source, charset });
    },

    select(selectedId: string | null): void {
      store.setState({ selectedId });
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
      const undo = lost();
      store.reset();
      if (undo) store.setState({ undo });
    }
  };
}

export type BudgetStore = ReturnType<typeof createBudgetStore>;

export const budgetStore: BudgetStore = createBudgetStore();
