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
}

const EMPTY: BudgetState = { source: null, read: null, reading: null, error: null, selectedId: null, notSaved: false };

type Reader = (bytes: Uint8Array, charset: Bc3Charset | undefined, signal: AbortSignal) => Promise<BudgetReadResult>;

/** The open budget. Kept apart from the plan: either is of use without the other. */
export function createBudgetStore(reader: Reader = readBudgetInWorker) {
  const store = createStore<BudgetState>(() => ({ ...EMPTY }));
  let current: AbortController | null = null;

  /** The last file asked for wins, whichever ends first. */
  const load = async (source: Pick<BudgetSource, 'name' | 'charset'> & { file: { arrayBuffer(): Promise<ArrayBuffer> } }) => {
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
    store.setState({
      ...EMPTY,
      source: { name: source.name, file, charset: source.charset },
      read: result.value
    });
  };

  return {
    ...store,

    open: (file: { name: string; arrayBuffer(): Promise<ArrayBuffer> }): Promise<void> =>
      load({ name: file.name, file, charset: null }),

    /** From the session of last time. */
    hydrate: (source: BudgetSource): Promise<void> => load(source),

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
      store.reset();
    }
  };
}

export type BudgetStore = ReturnType<typeof createBudgetStore>;

export const budgetStore: BudgetStore = createBudgetStore();
