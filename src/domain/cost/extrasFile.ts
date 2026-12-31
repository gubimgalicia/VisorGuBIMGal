import { readZip, writeZip, type ZipEntry } from '../archive/zipArchive';
import { diffExtras, fittingExtras, isExtraTable, rowsOf, TABLES, withRows, type BudgetExtras, type ExtraRow } from './budgetExtras';
import { titleOf } from './budgetRows';
import type { Budget } from './types';

/** The file for what a BC3 cannot have: a ZIP with `data.json` and, apart, the files that some rows have. */
export const EXTRAS_EXTENSION = 'datos5d';
export const isExtrasFile = (name: string): boolean => name.toLowerCase().endsWith(`.${EXTRAS_EXTENSION}`);

const FORMAT = 'gubim-budget-data';
const VERSION = 1;
/** Takes the place of a `Blob` in the JSON. No row of ours has a field that is called so. */
const BLOB = '$file';

interface ExtrasJson {
  format: string;
  version: number;
  /** Whose they are. */
  budget: { code: string; title: string };
  rows: Array<[table: string, key: string, value: unknown]>;
}

const nameOf = (budget: Budget) => ({ code: budget.root.code, title: titleOf(budget, budget.root.concept) || budget.header.title });

export async function writeExtras(budget: Budget): Promise<Uint8Array> {
  const files: ZipEntry[] = [];
  const paths = new Map<Blob, string>();
  const plain = async (value: unknown): Promise<unknown> => {
    if (value instanceof Blob) {
      let path = paths.get(value);
      if (!path) {
        paths.set(value, (path = `files/${paths.size + 1}`));
        files.push({ name: path, data: new Uint8Array(await value.arrayBuffer()) });
      }
      return { [BLOB]: path, type: value.type };
    }
    if (Array.isArray(value)) return Promise.all(value.map(plain));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([key, v]) => [key, await plain(v)] as const)));
  };
  const rows: ExtrasJson['rows'] = [];
  for (const [table, key, value] of rowsOf(budget.extras)) rows.push([table, key, await plain(value)]);
  const json: ExtrasJson = { format: FORMAT, version: VERSION, budget: nameOf(budget), rows };
  return writeZip([{ name: 'data.json', data: new TextEncoder().encode(JSON.stringify(json)) }, ...files]);
}

export interface ReadExtras {
  extras: BudgetExtras | undefined;
  budget: { code: string; title: string };
  /** Rows that this version does not know, or that are damaged. */
  unread: number;
}
export type ExtrasRefusal = 'notExtras' | 'newer';

/** Throws nothing: a file that is not one says so. */
export async function readExtras(bytes: Uint8Array): Promise<ReadExtras | { refused: ExtrasRefusal }> {
  let files: Map<string, Uint8Array>;
  let json: ExtrasJson;
  try {
    files = await readZip(bytes);
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files.get('data.json') ?? new Uint8Array())) as ExtrasJson;
  } catch {
    return { refused: 'notExtras' };
  }
  if (json?.format !== FORMAT || !Array.isArray(json.rows)) return { refused: 'notExtras' };
  // What a later version says in another way would be read wrong, and saved so.
  if (!(json.version <= VERSION)) return { refused: 'newer' };
  const whole = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(whole);
    if (typeof value !== 'object' || value === null) return value;
    const path = (value as Record<string, unknown>)[BLOB];
    if (typeof path !== 'string') return Object.fromEntries(Object.entries(value).map(([key, v]) => [key, whole(v)]));
    const data = files.get(path);
    return data ? new Blob([data as Uint8Array<ArrayBuffer>], { type: String((value as { type?: unknown }).type ?? '') }) : null;
  };
  let unread = 0;
  const rows: ExtraRow[] = [];
  for (const row of json.rows) {
    const [table, key, raw] = Array.isArray(row) ? row : [];
    const value = typeof table === 'string' && typeof key === 'string' && isExtraTable(table) ? TABLES[table].clean(whole(raw)) : null;
    if (value === null) unread++;
    else rows.push([table, key, value] as unknown as ExtraRow);
  }
  const { code, title } = json.budget ?? {};
  return { extras: withRows(undefined, rows), budget: { code: String(code ?? ''), title: String(title ?? '') }, unread };
}

/**
 * What takes the open budget to have what the file has, and nothing else. `left`: rows of something that is not in
 * this budget. `other`: the file was saved with another work.
 */
export function openingExtras(budget: Budget, file: ReadExtras): { rows: ExtraRow[]; found: number; left: number; other: boolean } {
  const { extras, left } = fittingExtras(file.extras, budget);
  const mine = nameOf(budget);
  const same = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
  return {
    rows: diffExtras(budget.extras, extras),
    found: rowsOf(extras).length,
    left,
    other: !same(mine.code, file.budget.code) || !same(mine.title, file.budget.title)
  };
}
