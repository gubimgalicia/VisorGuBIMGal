import type { IdChange } from './budgetPatch';
import { cleanOrder, followOrder, isNumber, type ChangeOrder } from './orderData';
import type { Bc3Charset } from './charset';
import { cleanCashTerms, cleanChart, cleanContract, cleanDelivery, cleanExpense, cleanInvoice, cleanRequest, cleanSupplier, followExpense, followPurchase, type AccountChart, type CashTerms, type Contract, type Delivery, type Expense, type Invoice, type PriceRequest, type Supplier } from './purchaseData';
import { cleanWasteRules, cleanWasteStudy, type WasteRule, type WasteStudyConfig } from './wasteData';
import { cleanCarbonStudy, cleanEnvironmentalFactor, type CarbonStudyMeta, type EnvironmentalFactor } from './carbonData';
import { cleanQualityCheck, followQualityCheck, type QualityCheck } from './qualityData';
import { cleanIndices, cleanRevision, type Indices, type RevisionTerms } from './revisionData';
import { cleanSafetyMeasure, cleanSafetyStudy, followSafetyMeasure, type SafetyMeasure, type SafetyStudyMeta } from './safetyData';
import { cleanMaintenanceManual, cleanMaintenanceTask, followMaintenanceTask, type MaintenanceManualMeta, type MaintenanceTask } from './maintenanceData';
import { conceptOf, type Budget, type BudgetItem } from './types';

/** A contractor bid stored alongside the base budget in `Budget.extras.offers` (A2). */
export interface ContractorOffer {
  /** Contractor / bidder display name. */
  name: string;
  /** Original filename when imported from disk. */
  fileName: string;
  /** ISO date (YYYY-MM-DD) of the offer. */
  date: string;
  /** Optional notes (conditions, validity, exclusions). */
  notes?: string;
  /** True when this offer is marked as the chosen / awarded bid. */
  selected?: boolean;
  /** Explicit BC3 charset override if auto-detection was overridden. */
  charset?: Bc3Charset;
  /** The contractor's offered budget as a BC3 Blob. */
  bc3: Blob;
}

/**
 * What belongs to a budget and a BC3 file has no place for. It is part of the `Budget`, in tables, so it is undone,
 * kept in the session and sent to the other tabs and to the budget window as any other change of it. `writeBc3`
 * passes it over: it goes into a file of its own (`extrasFile.ts`).
 *
 * A new table is one line in `ExtraTables`, its rules in `TABLES` and its name in `cost.extras.tables`. It is changed
 * with `budgetStore.edit({ do: 'extras', rows })`. A row is plain data, or has `Blob`s: it must survive a copy.
 */
/** An image or document attached to a concept in `Budget.extras.attachments`, referencing `extras.files` (A7). */
export interface ItemAttachment {
  /** Unique ID within the concept's attachment list. */
  id: string;
  /** Key in `Budget.extras.files` holding `{ name, data: Blob }`. */
  fileKey: string;
  /** Display filename. */
  name: string;
  /** MIME type (e.g. 'image/jpeg', 'application/pdf'). */
  mimeType: string;
  /** Original file size in bytes. */
  size: number;
  /** Visual image vs general document/CAD attachment. */
  kind: 'image' | 'file';
  /** Optional caption shown in detail view and printed under images in PDF reports. */
  caption?: string;
  /** Whether to include this attachment in PDF/Excel reports. */
  includeInReport: boolean;
  /** Original filename referenced by a BC3 `~G` or `~F` record when linked from disk. */
  bc3Ref?: string;
}

export interface ExtraTables {
  /** What one unit costs the builder, by concept: one item in two chapters is the same work with the same price. */
  costs: number;
  /** Files that other tables name by the key of their row. */
  files: { name: string; data: Blob };
  /** Changes of the work under way. See `changeOrders.ts`. */
  orders: ChangeOrder;
  /** Contractor bids compared against the base budget (A2). */
  offers: ContractorOffer;
  /** Images and files attached to a concept, pointing to `files` by `fileKey` (A7). */
  attachments: readonly ItemAttachment[];
  /** Who sells or does something for the work. */
  suppliers: Supplier;
  /** What is asked to several of them, with their prices. See `purchases.ts`. */
  requests: PriceRequest;
  /** What is agreed with one of them: contracts and orders. See `contracts.ts`. */
  contracts: Contract;
  /** What has come, and what is charged for it. See `invoices.ts`. */
  deliveries: Delivery;
  invoices: Invoice;
  /** What is spent without an invoice, such as the own workers. See `workResults.ts`. */
  expenses: Expense;
  /** What an item is going to cost in all, by item, when somebody knows better than what is worked out. */
  finals: number;
  /** One row. See `cashFlow.ts`. */
  cash: CashTerms;
  /** One row. See `accounting.ts`. */
  accounts: AccountChart;
  /** Construction & demolition waste generation rules by concept (C2). */
  waste: readonly WasteRule[];
  /** Waste management study metadata and standalone lines (C2). */
  wasteStudy: WasteStudyConfig;
  /** Environmental / carbon footprint factors by concept (C3). */
  environmental: EnvironmentalFactor;
  /** Carbon footprint study metadata (C3). */
  carbonStudy: CarbonStudyMeta;
  /** Quality control plan checks, test results and BCF non-conformity links (C4). */
  quality: QualityCheck;
  /** One row. See `priceRevision.ts`. */
  revision: RevisionTerms;
  /** Indices of materials, by month (`YYYY-MM`), besides those that the viewer brings. */
  indices: Indices;
  /** Safety & Health Study measures and budget items (C5 — RD 1627/1997). */
  safety: SafetyMeasure;
  /** Safety & Health Study metadata and general conditions (C5). */
  safetyStudy: SafetyStudyMeta;
  /** Building Operation & Maintenance preventive tasks linked to BIM elements (C6). */
  maintenance: MaintenanceTask;
  /** Operation & Maintenance Manual metadata and rules (C6). */
  maintenanceManual: MaintenanceManualMeta;
}
export type ExtraTable = keyof ExtraTables;
export type BudgetExtras = { readonly [T in ExtraTable]?: Readonly<Record<string, ExtraTables[T]>> };
/** What a row is from now on. Null: it goes. */
export type ExtraRow = { [T in ExtraTable]: readonly [table: T, key: string, value: ExtraTables[T] | null] }[ExtraTable];

/** What something is called now. Null: it is no longer in the budget. */
export interface Followed {
  item(id: string): string | null;
  concept(key: string): string | null;
}

interface TableRules<T> {
  /** What its keys are. Those of an item or a concept follow it when its code changes, and go away with it. */
  by: 'item' | 'concept' | 'own';
  /** A row that comes from a file, or null when it is not one. */
  clean(raw: unknown): T | null;
  /** For rows that name items or concepts inside: the same object when nothing changes, and null when it goes. */
  follow?(row: T, names: Followed): T | null;
  /** Of a concept: a copy of the item has it too. */
  copied?: boolean;
}

const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
const OFFER_CHARSETS = new Set<string>(['ANSI', '850', '437', 'UTF-8']);

function cleanOffer(raw: unknown): ContractorOffer | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.name !== 'string' || raw.name.trim() === '') return null;
  if (typeof raw.fileName !== 'string' || typeof raw.date !== 'string') return null;
  if (!(raw.bc3 instanceof Blob)) return null;
  const offer: ContractorOffer = {
    name: raw.name.trim(),
    fileName: raw.fileName,
    date: raw.date,
    bc3: raw.bc3
  };
  if (typeof raw.notes === 'string' && raw.notes.trim() !== '') offer.notes = raw.notes;
  if (raw.selected === true) offer.selected = true;
  if (typeof raw.charset === 'string' && OFFER_CHARSETS.has(raw.charset)) offer.charset = raw.charset as Bc3Charset;
  return offer;
}

function cleanAttachments(raw: unknown): readonly ItemAttachment[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: ItemAttachment[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    if (
      typeof entry.id !== 'string' ||
      entry.id.trim() === '' ||
      seen.has(entry.id) ||
      typeof entry.fileKey !== 'string' ||
      entry.fileKey.trim() === '' ||
      typeof entry.name !== 'string' ||
      entry.name.trim() === '' ||
      typeof entry.mimeType !== 'string' ||
      typeof entry.size !== 'number' ||
      !Number.isFinite(entry.size) ||
      entry.size < 0 ||
      (entry.kind !== 'image' && entry.kind !== 'file') ||
      typeof entry.includeInReport !== 'boolean'
    ) {
      return null;
    }
    seen.add(entry.id);
    const clean: ItemAttachment = {
      id: entry.id,
      fileKey: entry.fileKey,
      name: entry.name.trim(),
      mimeType: entry.mimeType,
      size: entry.size,
      kind: entry.kind,
      includeInReport: entry.includeInReport
    };
    if (typeof entry.caption === 'string' && entry.caption.trim() !== '') clean.caption = entry.caption;
    if (typeof entry.bc3Ref === 'string' && entry.bc3Ref.trim() !== '') clean.bc3Ref = entry.bc3Ref;
    out.push(clean);
  }
  return out;
}

export const TABLES: { readonly [T in ExtraTable]: TableRules<ExtraTables[T]> } = {
  costs: {
    by: 'concept',
    clean: (raw) => (typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) < 1e12 ? raw : null),
    copied: true
  },
  files: {
    by: 'own',
    clean: (raw) => (isRecord(raw) && typeof raw.name === 'string' && raw.data instanceof Blob ? { name: raw.name, data: raw.data } : null)
  },
  orders: { by: 'own', clean: cleanOrder, follow: followOrder },
  offers: {
    by: 'own',
    clean: cleanOffer
  },
  attachments: {
    by: 'concept',
    clean: cleanAttachments,
    copied: true
  },
  suppliers: { by: 'own', clean: cleanSupplier },
  requests: { by: 'own', clean: cleanRequest, follow: followPurchase },
  contracts: { by: 'own', clean: cleanContract, follow: followPurchase },
  deliveries: { by: 'own', clean: cleanDelivery, follow: followPurchase },
  invoices: { by: 'own', clean: cleanInvoice, follow: followPurchase },
  expenses: { by: 'own', clean: cleanExpense, follow: followExpense },
  finals: { by: 'item', clean: (raw) => (isNumber(raw) ? raw : null) },
  cash: { by: 'own', clean: cleanCashTerms },
  accounts: { by: 'own', clean: cleanChart },
  waste: { by: 'concept', clean: cleanWasteRules, copied: true },
  wasteStudy: { by: 'own', clean: cleanWasteStudy },
  environmental: { by: 'concept', clean: cleanEnvironmentalFactor, copied: true },
  carbonStudy: { by: 'own', clean: cleanCarbonStudy },
  quality: { by: 'own', clean: cleanQualityCheck, follow: followQualityCheck },
  revision: { by: 'own', clean: cleanRevision },
  indices: { by: 'own', clean: cleanIndices },
  safety: { by: 'own', clean: cleanSafetyMeasure, follow: followSafetyMeasure },
  safetyStudy: { by: 'own', clean: cleanSafetyStudy },
  maintenance: { by: 'own', clean: cleanMaintenanceTask, follow: followMaintenanceTask },
  maintenanceManual: { by: 'own', clean: cleanMaintenanceManual }
};
const NAMES = Object.keys(TABLES) as ExtraTable[];
export const isExtraTable = (name: string): name is ExtraTable => Object.hasOwn(TABLES, name);

/** The table, empty when the budget has none. */
export function extraTable<T extends ExtraTable>(budget: Pick<Budget, 'extras'>, table: T): Readonly<Record<string, ExtraTables[T]>> {
  return budget.extras?.[table] ?? {};
}

/** A key may be the name of something that every object has. */
export function extraOf<T extends ExtraTable>(budget: Pick<Budget, 'extras'>, table: T, key: string): ExtraTables[T] | undefined {
  const rows = extraTable(budget, table);
  return Object.hasOwn(rows, key) ? rows[key] : undefined;
}

export const rowsOf = (extras: BudgetExtras | undefined): ExtraRow[] =>
  NAMES.flatMap((table) => Object.entries(extras?.[table] ?? {}).map(([key, value]) => [table, key, value] as unknown as ExtraRow));

/** A key that no row of the table has. */
export function freeKey(rows: Readonly<Record<string, unknown>>, prefix: string): string {
  for (let i = 1; ; i++) if (!Object.hasOwn(rows, `${prefix}-${i}`)) return `${prefix}-${i}`;
}

/** The rows of the files that these ones name. */
export function filesNamedBy(extras: BudgetExtras | undefined, rows: readonly ExtraRow[]): ExtraRow[] {
  const keys = new Set(rows.flatMap(([table, , value]) => (table === 'attachments' && value ? value.map((a) => a.fileKey) : [])));
  return [...keys].flatMap((key): ExtraRow[] => {
    const file = extraOf({ extras }, 'files', key);
    return file ? [['files', key, file]] : [];
  });
}

/**
 * Rows that come from a clip, with the files that they name. The other budget has its own files under the same keys,
 * so they get free ones here, unless the very same file is here already. An attachment without its file does not come.
 */
export function withFilesHere(extras: BudgetExtras | undefined, rows: readonly ExtraRow[], clip: readonly ExtraRow[]): ExtraRow[] {
  const theirs = new Map(clip.flatMap(([table, key, value]) => (table === 'files' && value ? [[key, value] as const] : [])));
  const here: Record<string, ExtraTables['files']> = { ...extraTable({ extras }, 'files') };
  const keyOf = new Map(Object.entries(here).map(([key, { data }]) => [data, key]));
  const added: ExtraRow[] = [];
  const placed = (key: string): string | null => {
    const file = theirs.get(key);
    if (!file) return null;
    const known = keyOf.get(file.data);
    if (known !== undefined) return known;
    const free = freeKey(here, 'f');
    here[free] = file;
    keyOf.set(file.data, free);
    added.push(['files', free, file]);
    return free;
  };
  const named = rows.flatMap((row): ExtraRow[] => {
    if (row[0] !== 'attachments' || !row[2]) return [row];
    const list = row[2].flatMap((a) => {
      const fileKey = placed(a.fileKey);
      return fileKey === null ? [] : [{ ...a, fileKey }];
    });
    return list.length > 0 ? [['attachments', row[1], list]] : [];
  });
  return [...added, ...named];
}

/** How many rows there are of each thing, for those that have some. */
export const countExtras = (extras: BudgetExtras | undefined): Array<[table: ExtraTable, count: number]> =>
  NAMES.flatMap((table) => {
    const count = Object.keys(extras?.[table] ?? {}).length;
    return count > 0 ? [[table, count] as [ExtraTable, number]] : [];
  });

/** Whether two rows say the same. Two `Blob`s do only when they are one: to compare them they would have to be read. */
function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || a instanceof Blob || b instanceof Blob) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [x, y] = [a, b] as Array<Record<string, unknown>>;
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => Object.hasOwn(y, key) && same(x[key], y[key]));
}

/** With those rows. The same object when they say what it had, and undefined when nothing is left. */
export function withRows(extras: BudgetExtras | undefined, rows: readonly ExtraRow[]): BudgetExtras | undefined {
  const tables = new Map<ExtraTable, Map<string, unknown>>();
  for (const [table, key, value] of rows) {
    const old = extras?.[table] ?? {};
    const known = tables.get(table) ?? new Map<string, unknown>(Object.entries(old));
    if (value === null ? !known.delete(key) : known.has(key) && same(known.get(key), value)) continue;
    if (value !== null) known.set(key, value);
    tables.set(table, known);
  }
  if (tables.size === 0) return extras;
  const next: Record<string, unknown> = { ...extras };
  for (const [table, known] of tables) {
    // `fromEntries` keeps a key that is called `__proto__`.
    if (known.size > 0) next[table] = Object.fromEntries(known);
    else delete next[table];
  }
  return Object.keys(next).length > 0 ? (next as BudgetExtras) : undefined;
}

/** What takes one to the other. */
export function diffExtras(before: BudgetExtras | undefined, after: BudgetExtras | undefined): ExtraRow[] {
  if (before === after) return [];
  const rows: unknown[] = [];
  for (const table of NAMES) {
    const [was, now] = [before?.[table] ?? {}, after?.[table] ?? {}] as Array<Record<string, unknown>>;
    if (was === now) continue;
    for (const key of Object.keys(was)) if (!Object.hasOwn(now, key)) rows.push([table, key, null]);
    for (const [key, value] of Object.entries(now)) if (!Object.hasOwn(was, key) || !same(was[key], value)) rows.push([table, key, value]);
  }
  return rows as ExtraRow[];
}

/** The rows after the items and the concepts that they speak of change their names, or go. */
export function followedExtras(extras: BudgetExtras | undefined, names: Followed): BudgetExtras | undefined {
  if (!extras) return extras;
  const next: Record<string, unknown> = {};
  let changed = false;
  for (const table of NAMES) {
    const rows = extras[table];
    if (!rows) continue;
    const { by, follow } = TABLES[table] as TableRules<unknown>;
    let touched = false;
    const kept = Object.entries(rows).flatMap(([key, value]) => {
      const name = by === 'own' ? key : names[by](key);
      const row = name === null || !follow ? value : follow(value, names);
      touched ||= name !== key || row !== value;
      return name === null || row === null ? [] : [[name, row] as const];
    });
    if (kept.length > 0) next[table] = touched ? Object.fromEntries(kept) : rows;
    changed ||= touched;
  }
  // Prune `files` keys that were referenced by deleted/unmatched `attachments` rows and have no remaining references.
  if (extras.attachments && next.files) {
    const beforeRefs = new Set<string>();
    for (const list of Object.values(extras.attachments)) for (const a of list) beforeRefs.add(a.fileKey);
    const afterRefs = new Set<string>();
    const afterAtts = next.attachments as Record<string, readonly ItemAttachment[]> | undefined;
    if (afterAtts) for (const list of Object.values(afterAtts)) for (const a of list) afterRefs.add(a.fileKey);
    const dropped = [...beforeRefs].filter((k) => !afterRefs.has(k));
    if (dropped.length > 0) {
      const droppedSet = new Set(dropped);
      const filesEntries = Object.entries(next.files as Record<string, unknown>).filter(([k]) => !droppedSet.has(k));
      if (filesEntries.length > 0) next.files = Object.fromEntries(filesEntries);
      else delete next.files;
      changed = true;
    }
  }
  if (!changed) return extras;
  return Object.keys(next).length > 0 ? (next as BudgetExtras) : undefined;
}

/** After a change of the budget: `ids` are those of the items, and `keys` the concepts that have another key. */
export function extrasAfter(before: Budget, after: Pick<Budget, 'concepts'>, ids: IdChange, keys: ReadonlyMap<string, string>): BudgetExtras | undefined {
  return followedExtras(before.extras, {
    item: (id) => (ids.moved.has(id) ? ids.moved.get(id)! : id),
    concept: (key) => {
      const now = keys.get(key) ?? key;
      return conceptOf(after, now) || !conceptOf(before, key) ? now : null;
    }
  });
}

/** What of it speaks of something that this other version of the budget has, and how many rows do not. */
export function fittingExtras(extras: BudgetExtras | undefined, budget: Budget): { extras: BudgetExtras | undefined; left: number } {
  const ids = new Set<string>();
  const learn = (item: BudgetItem) => {
    ids.add(item.id);
    item.children.forEach(learn);
  };
  if (extras) learn(budget.root);
  const fit = followedExtras(extras, {
    item: (id) => (ids.has(id) ? id : null),
    concept: (key) => (conceptOf(budget, key) ? key : null)
  });
  return { extras: fit, left: rowsOf(extras).length - rowsOf(fit).length };
}
