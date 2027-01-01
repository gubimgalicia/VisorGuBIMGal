import type { Bc3Charset } from '../../domain/cost/charset';

export interface StoredPriceBank {
  id: string;
  name: string;
  charset: Bc3Charset | null;
  size: number;
  bytes: Uint8Array;
  savedAt: number;
}

export type BankSaveFailureReason = 'too-large' | 'quota' | 'unavailable';

export type BankSaveResult =
  | { saved: true }
  | { saved: false; reason: BankSaveFailureReason };

export interface PriceBankPersistence {
  loadAll(): Promise<StoredPriceBank[]>;
  save(entry: StoredPriceBank, maxTotalBytes: number): Promise<BankSaveResult>;
  remove(id: string): Promise<void>;
}

/** Default soft session cap (25 MB across remembered price banks) so giant banks do not freeze startup or exceed quota. */
export const DEFAULT_MAX_SESSION_BYTES = 25 * 1024 * 1024;

const DB_NAME = 'visor-gubimgal-price-banks';
const DB_VERSION = 1;
const STORE_NAME = 'banks';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name) : '';
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
}

async function estimateAvailableBytes(): Promise<number | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
    const { quota, usage } = await navigator.storage.estimate();
    if (typeof quota === 'number' && typeof usage === 'number' && quota > 0) {
      return Math.max(0, quota - usage);
    }
  } catch {
    // Ignore storage estimate errors in restricted contexts
  }
  return null;
}

/** IndexedDB-backed session persistence for open price banks, with explicit size and quota guards. */
export function createIndexedDbBankPersistence(): PriceBankPersistence {
  return {
    async loadAll(): Promise<StoredPriceBank[]> {
      const db = await openDb();
      if (!db) return [];
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const store = tx.objectStore(STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () => {
            const raw = Array.isArray(req.result) ? req.result : [];
            const entries: StoredPriceBank[] = [];
            for (const item of raw) {
              if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
              const bytes =
                item.bytes instanceof Uint8Array
                  ? item.bytes
                  : item.bytes instanceof ArrayBuffer
                    ? new Uint8Array(item.bytes)
                    : null;
              if (!bytes) continue;
              entries.push({
                id: item.id,
                name: item.name,
                charset: item.charset ?? null,
                size: typeof item.size === 'number' ? item.size : bytes.byteLength,
                bytes,
                savedAt: typeof item.savedAt === 'number' ? item.savedAt : 0
              });
            }
            entries.sort((a, b) => a.savedAt - b.savedAt);
            resolve(entries);
          };
          req.onerror = () => resolve([]);
        } catch {
          resolve([]);
        } finally {
          db.close();
        }
      });
    },

    async save(entry: StoredPriceBank, maxTotalBytes: number): Promise<BankSaveResult> {
      if (entry.size > maxTotalBytes) {
        return { saved: false, reason: 'too-large' };
      }
      const available = await estimateAvailableBytes();
      // Keep a small safety headroom (2 MB) below browser quota
      if (available !== null && entry.size + 2 * 1024 * 1024 > available) {
        return { saved: false, reason: 'quota' };
      }
      const db = await openDb();
      if (!db) return { saved: false, reason: 'unavailable' };

      // Check existing total size in DB so multiple banks together don't exceed `maxTotalBytes`
      const currentTotal = await new Promise<number>((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readonly');
          const req = tx.objectStore(STORE_NAME).getAll();
          req.onsuccess = () => {
            const list = Array.isArray(req.result) ? req.result : [];
            let sum = 0;
            for (const item of list) {
              if (item && item.id !== entry.id && typeof item.size === 'number') sum += item.size;
            }
            resolve(sum);
          };
          req.onerror = () => resolve(0);
        } catch {
          resolve(0);
        }
      });

      if (currentTotal + entry.size > maxTotalBytes) {
        db.close();
        return { saved: false, reason: 'too-large' };
      }

      return new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          const store = tx.objectStore(STORE_NAME);
          store.put(entry);
          tx.oncomplete = () => {
            db.close();
            resolve({ saved: true });
          };
          tx.onerror = () => {
            const reason: BankSaveFailureReason = isQuotaError(tx.error) ? 'quota' : 'unavailable';
            db.close();
            resolve({ saved: false, reason });
          };
          tx.onabort = () => {
            const reason: BankSaveFailureReason = isQuotaError(tx.error) ? 'quota' : 'unavailable';
            db.close();
            resolve({ saved: false, reason });
          };
        } catch (err) {
          db.close();
          resolve({ saved: false, reason: isQuotaError(err) ? 'quota' : 'unavailable' });
        }
      });
    },

    async remove(id: string): Promise<void> {
      const db = await openDb();
      if (!db) return;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => {
            db.close();
            resolve();
          };
        } catch {
          db.close();
          resolve();
        }
      });
    }
  };
}
