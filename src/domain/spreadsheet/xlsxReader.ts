import { t } from '../../shared/i18n';
import { readZip } from '../archive/zipArchive';
import { child, children, parseXml, type XmlNode } from '../xml/xmlTree';

export interface XlsxWorkbookMeta {
  sheetNames: string[];
  externalUrls: string[];
}

export interface XlsxColumnRow {
  rowNumber: number;
  /** Values keyed by uppercase Excel column letters (`"A"`, `"G"`, `"AA"`, ...). */
  cells: Record<string, string>;
  /** Columns whose cell is a number and not a text: it has a point for its decimals, and nothing else. */
  numbers: ReadonlySet<string>;
  /** Columns whose cell is a formula that the file keeps without its result. */
  pending?: ReadonlySet<string>;
}

export interface XlsxTableResult {
  sheetName: string;
  headers: string[];
  rows: Array<Record<string, string>>;
  externalUrls: string[];
}

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes);
}

export function cellColumnLetters(cellRef: string): string {
  let out = '';
  for (let i = 0; i < cellRef.length; i++) {
    const code = cellRef.charCodeAt(i);
    if ((code >= 65 && code <= 90) || (code >= 97 && code <= 122)) {
      out += cellRef[i].toUpperCase();
    }
  }
  return out;
}

export function columnLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 65 + 1);
  }
  return idx - 1;
}

function indexToLetters(index: number): string {
  let out = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  return out;
}

/** The position is optional in the file: without it, a row or a cell comes right after the one before. */
function sheetRows(sheetData: XmlNode | undefined): Array<{ rowNumber: number; cells: Array<{ column: string; node: XmlNode }> }> {
  let rowNumber = 0;
  return children(sheetData, 'row').map((row) => {
    rowNumber = Number(row.attrs.r) || rowNumber + 1;
    let index = -1;
    const cells = children(row, 'c').map((node) => {
      const letters = cellColumnLetters(node.attrs.r ?? '');
      index = letters ? columnLettersToIndex(letters) : index + 1;
      return { column: letters || indexToLetters(index), node };
    });
    return { rowNumber, cells };
  });
}

const isPendingFormula = (cell: XmlNode): boolean => {
  const value = child(cell, 'v');
  return child(cell, 'f') !== undefined && (value === undefined || (value.text === '' && cell.attrs.t !== 'str'));
};

/** Characters that XML does not hold are written by their code, such as `_x000D_`. */
const unescapeText = (text: string): string => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));

/**
 * Converts an Excel 1900-system numeric serial date or common date string to ISO `YYYY-MM-DD`.
 * Serials `<= 1` (blank/epoch sentinel values) return `null`.
 */
export function excelSerialToIsoDate(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  const s = String(raw).trim();
  if (!s) return null;

  if (s.length >= 10 && s[4] === '-' && s[7] === '-') {
    const iso = s.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  }

  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(s);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  const serial = Number(s.replace(',', '.'));
  if (!Number.isFinite(serial)) return null;
  const days = Math.round(serial);
  if (days <= 1) return null;

  const utcMs = Date.UTC(1899, 11, 30) + days * 86_400_000;
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function collectTextRecursive(node: XmlNode): string {
  let acc = node.text;
  for (const ch of node.children) {
    if (ch.tag === 't') acc += ch.text;
    else acc += collectTextRecursive(ch);
  }
  return acc;
}

function readSharedStrings(entries: Map<string, Uint8Array>): string[] {
  const raw = entries.get('xl/sharedStrings.xml');
  if (!raw) return [];
  const root = parseXml(decodeUtf8(raw));
  return children(root, 'si').map((si) => unescapeText(collectTextRecursive(si)));
}

function extractCellValue(cNode: XmlNode, sharedStrings: readonly string[]): string {
  const cellType = cNode.attrs.t;
  if (cellType === 'inlineStr') {
    const isNode = child(cNode, 'is');
    return isNode ? unescapeText(collectTextRecursive(isNode)) : '';
  }
  const vNode = child(cNode, 'v');
  const raw = vNode ? vNode.text : '';
  if (cellType === 's' && raw !== '') {
    const idx = Number(raw);
    return Number.isInteger(idx) && idx >= 0 && idx < sharedStrings.length
      ? sharedStrings[idx]
      : '';
  }
  if (cellType === 'b') {
    return raw === '1' ? 'TRUE' : 'FALSE';
  }
  return cellType === 'str' ? unescapeText(raw) : raw;
}

interface SheetEntry {
  name: string;
  xmlPath: string;
}

function resolveWorkbookSheets(entries: Map<string, Uint8Array>): SheetEntry[] {
  const wbBytes = entries.get('xl/workbook.xml');
  const relsBytes = entries.get('xl/_rels/workbook.xml.rels');
  if (!wbBytes || !relsBytes) {
    throw new Error(t('xlsx.errMissingWorkbook'));
  }
  const wbRoot = parseXml(decodeUtf8(wbBytes));
  const relsRoot = parseXml(decodeUtf8(relsBytes));
  const relMap = new Map<string, string>();
  for (const rel of children(relsRoot, 'Relationship')) {
    if (rel.attrs.Id && rel.attrs.Target) {
      relMap.set(rel.attrs.Id, rel.attrs.Target);
    }
  }
  const sheetsNode = child(wbRoot, 'sheets');
  const out: SheetEntry[] = [];
  for (const sh of children(sheetsNode, 'sheet')) {
    const name = sh.attrs.name ?? '';
    const rid = sh.attrs.id ?? '';
    const xmlPath = resolveWorkbookTarget(relMap.get(rid) ?? '');
    if (!xmlPath) continue;
    out.push({ name, xmlPath });
  }
  return out;
}

/**
 * A workbook relationship target as a package path. Absolute targets (`/xl/...`, or `xl/...`)
 * start at the package root; relative ones (`worksheets/sheet1.xml`, `../xl/worksheets/sheet1.xml`) start at
 * `xl/`, the folder of `workbook.xml`. Returns `''` for a target that leaves the package.
 */
export function resolveWorkbookTarget(target: string): string {
  const raw = target.trim().replace(/\\/g, '/');
  if (!raw) return '';
  // Some writers give `xl/worksheets/...` without the leading slash: read it from the root too.
  const fromRoot = raw.startsWith('/') || raw.startsWith('xl/');
  const parts = fromRoot ? [] : ['xl'];
  for (const seg of raw.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (parts.length === 0) return '';
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  return parts.join('/');
}

function extractExternalUrls(entries: Map<string, Uint8Array>): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const [path, bytes] of entries.entries()) {
    if (!path.startsWith('xl/externalLinks/_rels/') || !path.endsWith('.rels')) continue;
    try {
      const root = parseXml(decodeUtf8(bytes));
      for (const rel of children(root, 'Relationship')) {
        const target = (rel.attrs.Target ?? '').trim();
        if (/^https?:\/\//i.test(target) && !seen.has(target)) {
          seen.add(target);
          urls.push(target);
        }
      }
    } catch {
      // Ignore malformed relationship XML
    }
  }
  return urls;
}

function pickSheet(sheets: readonly SheetEntry[], sheetName?: string): SheetEntry {
  if (sheets.length === 0) {
    throw new Error(t('xlsx.errNoSheets'));
  }
  if (!sheetName) return sheets[0];
  const needle = sheetName.trim().toUpperCase();
  const match = sheets.find((s) => s.name.trim().toUpperCase() === needle);
  if (!match) {
    throw new Error(
      t('xlsx.errSheetNotFound', { name: sheetName, available: sheets.map((s) => s.name).join(', ') })
    );
  }
  return match;
}

/** Lists worksheet names and external HTTP(S) links inside an `.xlsx` workbook. */
export async function listWorkbookSheets(bytes: Uint8Array): Promise<XlsxWorkbookMeta> {
  const entries = await readZip(bytes);
  const sheets = resolveWorkbookSheets(entries);
  return {
    sheetNames: sheets.map((s) => s.name),
    externalUrls: extractExternalUrls(entries)
  };
}

/**
 * Reads worksheet rows keyed by uppercase Excel column letters (`"A"`, `"G"`, `"AA"`, ...).
 * Ideal for structured spreadsheets whose header spans multiple rows.
 */
export async function readXlsxRowsByColumnLetters(
  bytes: Uint8Array,
  options: { sheetName?: string; startRow?: number } = {}
): Promise<{ sheetName: string; rows: XlsxColumnRow[]; externalUrls: string[] }> {
  const entries = await readZip(bytes);
  const sharedStrings = readSharedStrings(entries);
  const sheets = resolveWorkbookSheets(entries);
  const externalUrls = extractExternalUrls(entries);
  const sheet = pickSheet(sheets, options.sheetName);

  const xmlBytes = entries.get(sheet.xmlPath);
  if (!xmlBytes) {
    throw new Error(t('xlsx.errSheetUnreadable', { name: sheet.name }));
  }

  const root = parseXml(decodeUtf8(xmlBytes));
  const sheetData = child(root, 'sheetData');
  const startRow = options.startRow ?? 1;
  const rows: XlsxColumnRow[] = [];

  for (const { rowNumber, cells: nodes } of sheetRows(sheetData)) {
    if (rowNumber < startRow) continue;
    const cells: Record<string, string> = {};
    const numbers = new Set<string>();
    const pending = new Set<string>();
    let hasAny = false;
    for (const { column, node } of nodes) {
      const val = extractCellValue(node, sharedStrings);
      cells[column] = val;
      if ((node.attrs.t ?? 'n') === 'n') numbers.add(column);
      if (isPendingFormula(node)) pending.add(column);
      if (val.trim()) hasAny = true;
    }
    if (hasAny) {
      rows.push({ rowNumber, cells, numbers, ...(pending.size > 0 ? { pending } : {}) });
    }
  }

  return { sheetName: sheet.name, rows, externalUrls };
}

/** Reads a flat header-row worksheet into named column dictionaries. */
export async function readXlsxTable(
  bytes: Uint8Array,
  options: { sheetName?: string; headerRow?: number } = {}
): Promise<XlsxTableResult> {
  const entries = await readZip(bytes);
  const sharedStrings = readSharedStrings(entries);
  const sheets = resolveWorkbookSheets(entries);
  const externalUrls = extractExternalUrls(entries);
  const sheet = pickSheet(sheets, options.sheetName);

  const xmlBytes = entries.get(sheet.xmlPath);
  if (!xmlBytes) {
    throw new Error(t('xlsx.errSheetUnreadable', { name: sheet.name }));
  }

  const root = parseXml(decodeUtf8(xmlBytes));
  const sheetData = child(root, 'sheetData');
  const headerRow = options.headerRow ?? 1;

  const headersByCol = new Map<number, string>();
  const rows: Array<Record<string, string>> = [];

  for (const { rowNumber: rNum, cells: nodes } of sheetRows(sheetData)) {
    if (rNum < headerRow) continue;
    const rowVals = new Map<number, string>();
    for (const { column, node } of nodes) rowVals.set(columnLettersToIndex(column), extractCellValue(node, sharedStrings));

    if (rNum === headerRow) {
      for (const [ci, val] of rowVals.entries()) {
        if (val.trim()) headersByCol.set(ci, val.trim());
      }
    } else {
      let hasAny = false;
      const named: Record<string, string> = {};
      for (const [ci, val] of rowVals.entries()) {
        const h = headersByCol.get(ci);
        if (h) {
          named[h] = val;
          if (val.trim()) hasAny = true;
        }
      }
      if (hasAny) rows.push(named);
    }
  }

  const headers = Array.from(headersByCol.entries())
    .sort(([a], [b]) => a - b)
    .map(([, name]) => name);

  return { sheetName: sheet.name, headers, rows, externalUrls };
}
