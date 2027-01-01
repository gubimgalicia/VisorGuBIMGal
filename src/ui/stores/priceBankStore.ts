import type { Bc3Charset } from '../../domain/cost/charset';
import type { BudgetReadResult, ReadBudget } from '../../domain/cost/readBudget';
import { readBudgetInWorker } from '../../infrastructure/cost/budgetReader';
import {
  createIndexedDbBankPersistence,
  DEFAULT_MAX_SESSION_BYTES,
  type BankSaveFailureReason,
  type PriceBankPersistence
} from '../../infrastructure/cost/priceBankStorage';
import { createStore } from './createStore';

export interface OpenPriceBank {
  id: string;
  name: string;
  size: number;
  charset: Bc3Charset | null;
  status: 'reading' | 'ready' | 'error';
  read: ReadBudget | null;
  error?: { notBc3: boolean };
  savedInSession: boolean;
  notSavedReason?: BankSaveFailureReason;
}

export interface PriceBankStoreState {
  banks: readonly OpenPriceBank[];
  activeId: string | null;
  restoring: boolean;
}

type BankReader = (bytes: Uint8Array, charset: Bc3Charset | undefined, signal: AbortSignal) => Promise<BudgetReadResult>;

export interface CreatePriceBankStoreOptions {
  reader?: BankReader;
  persistence?: PriceBankPersistence;
  maxSessionBytes?: number;
}

let seq = 0;
const nextBankId = () => `bank-${Date.now().toString(36)}-${(++seq).toString(36)}`;

/**
 * Manages one or more read-only BC3 price banks open alongside the active budget.
 * Banks are parsed in the BC3 Web Worker without closing or altering the open budget,
 * and remembered in IndexedDB if they fit within the session quota.
 */
export function createPriceBankStore(options: CreatePriceBankStoreOptions = {}) {
  const reader = options.reader ?? readBudgetInWorker;
  const persistence = options.persistence ?? createIndexedDbBankPersistence();
  const maxSessionBytes = options.maxSessionBytes ?? DEFAULT_MAX_SESSION_BYTES;

  const store = createStore<PriceBankStoreState>(() => ({
    banks: [],
    activeId: null,
    restoring: false
  }));

  const controllers = new Map<string, AbortController>();
  const rawBytes = new Map<string, Uint8Array>();
  let restoredOnce = false;

  const updateBank = (id: string, fn: (b: OpenPriceBank) => OpenPriceBank) => {
    store.setState((prev) => ({
      ...prev,
      banks: prev.banks.map((b) => (b.id === id ? fn(b) : b))
    }));
  };

  const parseBank = async (id: string, bytes: Uint8Array, charset: Bc3Charset | null): Promise<boolean> => {
    controllers.get(id)?.abort();
    const controller = new AbortController();
    controllers.set(id, controller);

    // Worker transfers the underlying ArrayBuffer, so always pass a copy while keeping `rawBytes` for charset changes.
    const copy = bytes.slice();
    const result = await reader(copy, charset ?? undefined, controller.signal);
    if (controller.signal.aborted) return false;
    controllers.delete(id);

    if (!result.ok) {
      updateBank(id, (b) => ({
        ...b,
        status: 'error',
        read: null,
        error: { notBc3: result.notBc3 }
      }));
      return false;
    }

    updateBank(id, (b) => ({
      ...b,
      status: 'ready',
      read: result.value,
      error: undefined
    }));
    return true;
  };

  const openBytes = async (
    name: string,
    bytes: Uint8Array,
    opts?: { id?: string; charset?: Bc3Charset | null; alreadySaved?: boolean }
  ): Promise<string> => {
    const id = opts?.id ?? nextBankId();
    const charset = opts?.charset ?? null;
    rawBytes.set(id, bytes);

    const entry: OpenPriceBank = {
      id,
      name,
      size: bytes.byteLength,
      charset,
      status: 'reading',
      read: null,
      savedInSession: Boolean(opts?.alreadySaved)
    };

    store.setState((prev) => ({
      ...prev,
      banks: [...prev.banks.filter((b) => b.id !== id), entry],
      activeId: prev.activeId ?? id
    }));
    if (!opts?.alreadySaved) {
      store.setState((prev) => ({ ...prev, activeId: id }));
    }

    const ok = await parseBank(id, bytes, charset);
    if (!ok) {
      rawBytes.delete(id);
      return id;
    }

    if (!opts?.alreadySaved) {
      const saveResult = await persistence.save(
        { id, name, charset, size: bytes.byteLength, bytes, savedAt: Date.now() },
        maxSessionBytes
      );
      if (store.getState().banks.some((b) => b.id === id)) {
        updateBank(id, (b) => ({
          ...b,
          savedInSession: saveResult.saved,
          notSavedReason: saveResult.saved ? undefined : saveResult.reason
        }));
      }
    }

    return id;
  };

  const openFile = async (file: File): Promise<string> => {
    const buffer = await file.arrayBuffer();
    return openBytes(file.name, new Uint8Array(buffer));
  };

  const setCharset = async (id: string, charset: Bc3Charset | null): Promise<void> => {
    const bytes = rawBytes.get(id);
    const bank = store.getState().banks.find((b) => b.id === id);
    if (!bytes || !bank) return;
    updateBank(id, (b) => ({ ...b, charset, status: 'reading' }));
    const ok = await parseBank(id, bytes, charset);
    if (ok && bank.savedInSession) {
      const res = await persistence.save(
        { id, name: bank.name, charset, size: bank.size, bytes, savedAt: Date.now() },
        maxSessionBytes
      );
      updateBank(id, (b) => ({
        ...b,
        savedInSession: res.saved,
        notSavedReason: res.saved ? undefined : res.reason
      }));
    }
  };

  const select = (id: string | null) => {
    store.setState((prev) => ({ ...prev, activeId: id }));
  };

  const close = (id: string) => {
    controllers.get(id)?.abort();
    controllers.delete(id);
    rawBytes.delete(id);
    store.setState((prev) => {
      const banks = prev.banks.filter((b) => b.id !== id);
      const activeId = prev.activeId === id ? (banks[0]?.id ?? null) : prev.activeId;
      return { ...prev, banks, activeId };
    });
    void persistence.remove(id);
  };

  const restore = async (): Promise<void> => {
    if (restoredOnce) return;
    restoredOnce = true;
    store.setState((prev) => ({ ...prev, restoring: true }));
    try {
      const entries = await persistence.loadAll();
      for (const entry of entries) {
        if (store.getState().banks.some((b) => b.id === entry.id)) continue;
        await openBytes(entry.name, entry.bytes, {
          id: entry.id,
          charset: entry.charset,
          alreadySaved: true
        });
      }
    } finally {
      store.setState((prev) => ({ ...prev, restoring: false }));
    }
  };

  return {
    getState: store.getState,
    subscribe: store.subscribe,
    openFile,
    openBytes,
    setCharset,
    select,
    close,
    restore
  };
}

export const priceBankStore = createPriceBankStore();
