import { listWorkbookSheets, readXlsxRowsByColumnLetters, columnLettersToIndex } from '../spreadsheet/xlsxReader';
import { indexToColumnLetters } from '../spreadsheet/xlsxWriter';
import { budgetAmounts, type BudgetAmounts } from './amounts';
import { isElementId } from './bc3Read';
import { roundTo } from './measurement';
import {
  DEFAULT_DECIMALS,
  type Budget,
  type BudgetItem,
  type BudgetRates,
  type Concept,
  type MeasurementLine
} from './types';

export type SpreadsheetFormat = 'xlsx' | 'csv';
export type CsvDelimiter = 'auto' | ';' | ',' | '\t';
export type DecimalMode = 'auto' | 'comma' | 'dot';

export type SpreadsheetColumnRole =
  | 'ignore'
  | 'chapter'
  | 'code'
  | 'unit'
  | 'summary'
  | 'text'
  | 'quantity'
  | 'price'
  | 'amount'
  | 'kind'
  | 'guid';

export const SPREADSHEET_COLUMN_ROLES: readonly SpreadsheetColumnRole[] = [
  'ignore',
  'chapter',
  'code',
  'unit',
  'summary',
  'text',
  'quantity',
  'price',
  'amount',
  'kind',
  'guid'
];

export interface RawSpreadsheetRow {
  /** 1-based row number in the original sheet or CSV file. */
  rowNumber: number;
  /** Dense cell strings aligned by 0-based column index. */
  cells: string[];
  /** Columns with a number of a workbook, which is not written in any format. */
  numbers?: ReadonlySet<number>;
  /** Columns whose cell is a formula that the file keeps without its result. */
  pending?: ReadonlySet<number>;
}

export interface SpreadsheetSheetData {
  format: SpreadsheetFormat;
  sheetName: string;
  sheetNames: string[];
  detectedDelimiter?: ';' | ',' | '\t';
  columnCount: number;
  /** Column labels (`A`, `B`, `C`, ...). */
  columnLetters: string[];
  rows: RawSpreadsheetRow[];
}

export interface SpreadsheetImportOptions {
  /** 1-based row number of the header row (0 = no header row, data starts at row 1). */
  headerRow: number;
  /** Role assigned to each 0-based column index. */
  mapping: Record<number, SpreadsheetColumnRole>;
  decimalMode: DecimalMode;
  title: string;
  currency: string;
  rates: BudgetRates;
  /** Default chapter name when items appear before any chapter. */
  defaultChapterTitle?: string;
}

export type SpreadsheetImportWarningKind =
  | 'badQuantity'
  | 'badPrice'
  | 'amountMismatch'
  | 'duplicateCodeRenamed'
  | 'codeAdjusted'
  | 'generatedCode'
  | 'skippedTotal'
  | 'noSummary'
  | 'inferredPrice'
  | 'noResult'
  | 'roundedPrice'
  | 'badGuid';

export interface SpreadsheetImportWarning {
  kind: SpreadsheetImportWarningKind;
  rowNumber: number;
  code?: string;
  detail?: string;
  expected?: number;
  actual?: number;
}

export type PreviewRowKind = 'chapter' | 'item' | 'skipped-total' | 'skipped-empty';

export interface SpreadsheetPreviewRow {
  rowNumber: number;
  kind: PreviewRowKind;
  depth: number;
  itemId: string | null;
  code: string;
  unit: string;
  summary: string;
  quantity: number;
  price: number;
  amount: number;
  warningKinds: SpreadsheetImportWarningKind[];
}

export interface SpreadsheetBudgetPreview {
  budget: Budget;
  amounts: BudgetAmounts;
  rows: SpreadsheetPreviewRow[];
  warnings: SpreadsheetImportWarning[];
  stats: {
    chapters: number;
    items: number;
    skippedTotals: number;
    skippedEmpty: number;
    negativeItems: number;
  };
}

const DEFAULT_RATES: BudgetRates = {
  indirect: 0,
  overhead: 13,
  profit: 6,
  discount: 0,
  vat: 21
};

export function defaultImportRates(): BudgetRates {
  return { ...DEFAULT_RATES };
}

/** Strips accents and lowercases text for header/keyword matching. */
function normText(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Decodes CSV bytes as UTF-8 (stripping BOM), falling back to Windows-1252 when invalid UTF-8 sequences appear. */
export function decodeSpreadsheetText(bytes: Uint8Array): string {
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return utf8.startsWith('\uFEFF') ? utf8.slice(1) : utf8;
  } catch {
    const latin = new TextDecoder('windows-1252').decode(bytes);
    return latin.startsWith('\uFEFF') ? latin.slice(1) : latin;
  }
}

/** Detects the most likely CSV delimiter (`;`, `,`, or `\t`) from the first non-empty lines outside quotes. */
export function detectCsvDelimiter(text: string): ';' | ',' | '\t' {
  const candidates: readonly (';' | ',' | '\t')[] = [';', ',', '\t'];
  const lines: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < text.length && lines.length < 25; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        current += '""';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
      current += ch;
    } else if (!inQuotes && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      if (current.trim() !== '') lines.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim() !== '' && lines.length < 25) lines.push(current);
  if (lines.length === 0) return ';';

  let best: ';' | ',' | '\t' = ';';
  let bestScore = -1;
  for (const delim of candidates) {
    const counts = lines.map((line) => {
      let q = false;
      let n = 0;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (c === '"') q = !q;
        else if (!q && c === delim) n++;
      }
      return n;
    });
    const nonZero = counts.filter((c) => c > 0);
    if (nonZero.length === 0) continue;
    const avg = nonZero.reduce((a, b) => a + b, 0) / nonZero.length;
    const variance = nonZero.reduce((a, b) => a + (b - avg) ** 2, 0) / nonZero.length;
    const consistency = 1 / (1 + variance);
    const coverage = nonZero.length / lines.length;
    const score = avg * coverage * (0.5 + consistency);
    if (score > bestScore) {
      bestScore = score;
      best = delim;
    }
  }
  return best;
}

/** RFC-4180 CSV parser supporting quoted newlines, escaped quotes (`""`), and configurable delimiter. */
export function parseCsvRows(text: string, delimiter: ';' | ',' | '\t'): RawSpreadsheetRow[] {
  const rows: RawSpreadsheetRow[] = [];
  let cells: string[] = [];
  let field = '';
  let inQuotes = false;
  let rowStartLine = 1;
  let currentLine = 1;

  const pushRow = () => {
    cells.push(field);
    field = '';
    if (cells.some((c) => c.trim() !== '')) {
      rows.push({ rowNumber: rowStartLine, cells });
    }
    cells = [];
    rowStartLine = currentLine + 1;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\r' && text[i + 1] === '\n') {
          field += '\n';
          i++;
          currentLine++;
        } else if (ch === '\n' || ch === '\r') {
          field += '\n';
          currentLine++;
        } else {
          field += ch;
        }
      }
      continue;
    }

    if (ch === '"' && field === '') {
      inQuotes = true;
    } else if (ch === delimiter) {
      cells.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
      currentLine++;
    } else {
      field += ch;
    }
  }
  if (field !== '' || cells.length > 0) {
    pushRow();
  }
  return rows;
}

function scoreBudgetSheetName(name: string): number {
  const n = normText(name);
  if (n.includes('presupuesto') || n.includes('orzamento') || n.includes('budget')) return 10;
  if (n.includes('medicion') || n.includes('partida') || n.includes('boq') || n.includes('items')) return 7;
  if (n.includes('resumen') || n.includes('resumo') || n.includes('summary')) return 3;
  return 1;
}

/** Reads an `.xlsx` or `.csv`/`.tsv` file into a uniform column-indexed sheet representation. */
export async function readSpreadsheetSource(
  bytes: Uint8Array,
  filename: string,
  options?: { sheetName?: string; delimiter?: CsvDelimiter }
): Promise<SpreadsheetSheetData> {
  const lower = filename.trim().toLowerCase();
  const isZipMagic = bytes.length >= 2 && bytes[0] === 0x50 && bytes[1] === 0x4b;
  const isXlsx = lower.endsWith('.xlsx') || (isZipMagic && !lower.endsWith('.csv') && !lower.endsWith('.tsv'));

  if (isXlsx) {
    const meta = await listWorkbookSheets(bytes);
    const chosenSheet =
      options?.sheetName && meta.sheetNames.includes(options.sheetName)
        ? options.sheetName
        : [...meta.sheetNames].sort((a, b) => scoreBudgetSheetName(b) - scoreBudgetSheetName(a))[0];
    const read = await readXlsxRowsByColumnLetters(bytes, { sheetName: chosenSheet, startRow: 1 });
    let maxCol = 0;
    for (const r of read.rows) {
      for (const letters of Object.keys(r.cells)) {
        const idx = columnLettersToIndex(letters);
        if (idx + 1 > maxCol) maxCol = idx + 1;
      }
    }
    const rows: RawSpreadsheetRow[] = read.rows.map((r) => {
      const dense = new Array<string>(maxCol).fill('');
      for (const [letters, val] of Object.entries(r.cells)) {
        dense[columnLettersToIndex(letters)] = val;
      }
      return { rowNumber: r.rowNumber, cells: dense, numbers: new Set([...r.numbers].map(columnLettersToIndex)), ...(r.pending ? { pending: new Set([...r.pending].map(columnLettersToIndex)) } : {}) };
    });
    const columnLetters = Array.from({ length: maxCol }, (_, i) => indexToColumnLetters(i));
    return {
      format: 'xlsx',
      sheetName: read.sheetName,
      sheetNames: meta.sheetNames,
      columnCount: maxCol,
      columnLetters,
      rows
    };
  }

  const text = decodeSpreadsheetText(bytes);
  const delimiter: ';' | ',' | '\t' =
    options?.delimiter && options.delimiter !== 'auto'
      ? options.delimiter
      : lower.endsWith('.tsv')
        ? '\t'
        : detectCsvDelimiter(text);
  const parsed = parseCsvRows(text, delimiter);
  let maxCol = 0;
  for (const r of parsed) if (r.cells.length > maxCol) maxCol = r.cells.length;
  const rows: RawSpreadsheetRow[] = parsed.map((r) => ({
    rowNumber: r.rowNumber,
    cells: r.cells.length === maxCol ? r.cells : [...r.cells, ...new Array<string>(maxCol - r.cells.length).fill('')]
  }));
  const columnLetters = Array.from({ length: maxCol }, (_, i) => indexToColumnLetters(i));
  return {
    format: 'csv',
    sheetName: filename,
    sheetNames: [filename],
    detectedDelimiter: delimiter,
    columnCount: maxCol,
    columnLetters,
    rows
  };
}

const ROLE_HEADER_PATTERNS: ReadonlyArray<{ role: SpreadsheetColumnRole; exact: RegExp; partial: RegExp }> = [
  {
    role: 'code',
    exact: /^(cod|cod\.|codigo|code|ref|ref\.|referencia|clave|id|num|n\.?o?|partida)$/,
    partial: /(codigo|code|referencia|\bcod\b)/
  },
  {
    role: 'chapter',
    exact: /^(cap|cap\.|capitulo|chapter|grupo|seccion|bloque|wbs)$/,
    partial: /(capitulo|chapter|subcapitulo)/
  },
  {
    role: 'unit',
    exact: /^(ud|ud\.|uds|uds\.|un|un\.|unid|unidad|unidade|unidades|unit|units|uom|med)$/,
    partial: /(\bud\b|unidad|unidade|\bunit\b)/
  },
  {
    role: 'summary',
    exact: /^(resumen|resumo|summary|concepto|descripcion|descricion|description|designacion|titulo|nombre|nome|item|partida|denominacion)$/,
    partial: /(resumen|resumo|summary|descripcion|descricion|description|concepto|designacion|denominacion)/
  },
  {
    role: 'text',
    exact: /^(texto|texto largo|detalle|observaciones|notas|long text|notes|especificacion)$/,
    partial: /(texto largo|observacion|especificacion|long text)/
  },
  {
    role: 'quantity',
    exact: /^(medicion|medicion total|cantidad|cant|cant\.|cantidade|qty|quantity|canpres|med\.|total medicion)$/,
    partial: /(medicion|cantidad|cantidade|\bqty\b|quantity)/
  },
  {
    role: 'price',
    exact: /^(precio|prezo|price|p\.u\.|pu|precio unitario|prezo unitario|unit price|unitario|pres|tarifa)$/,
    partial: /(precio|prezo|price|unitario)/
  },
  {
    role: 'amount',
    exact: /^(importe|import|total|subtotal|amount|imppres|valor|coste|custo|presupuesto|orzamento)$/,
    partial: /(importe|amount|\btotal\b)/
  },
  {
    role: 'kind',
    exact: /^(tipo|type|clase|nivel|nat|naturaleza)$/,
    partial: /(\btipo\b|\btype\b|naturaleza)/
  },
  {
    role: 'guid',
    exact: /^(guid|globalid|ifcguid|bim guid|id bim)$/,
    partial: /(globalid|\bguid\b)/
  }
];

function matchHeaderRole(cellText: string): { role: SpreadsheetColumnRole; score: number } | null {
  const n = normText(cellText);
  if (!n || n.length > 48) return null;
  for (const pat of ROLE_HEADER_PATTERNS) {
    if (pat.exact.test(n)) return { role: pat.role, score: 3 };
  }
  for (const pat of ROLE_HEADER_PATTERNS) {
    if (pat.partial.test(n)) return { role: pat.role, score: 1 };
  }
  return null;
}

/** Detects the most likely 1-based header row and column-to-role mapping from a sheet. */
export function detectHeaderAndMapping(sheet: SpreadsheetSheetData): {
  headerRow: number;
  mapping: Record<number, SpreadsheetColumnRole>;
} {
  let bestRowNumber = 0;
  let bestScore = 0;
  let bestMapping: Record<number, SpreadsheetColumnRole> = {};

  const scanLimit = Math.min(sheet.rows.length, 25);
  for (let rIdx = 0; rIdx < scanLimit; rIdx++) {
    const row = sheet.rows[rIdx];
    const candidates: Array<{ col: number; role: SpreadsheetColumnRole; score: number }> = [];
    for (let c = 0; c < row.cells.length; c++) {
      const m = matchHeaderRole(row.cells[c]);
      if (m) candidates.push({ col: c, ...m });
    }
    candidates.sort((a, b) => b.score - a.score || a.col - b.col);
    const usedRoles = new Set<SpreadsheetColumnRole>();
    const mapping: Record<number, SpreadsheetColumnRole> = {};
    let totalScore = 0;
    for (const cand of candidates) {
      if (usedRoles.has(cand.role)) continue;
      usedRoles.add(cand.role);
      mapping[cand.col] = cand.role;
      totalScore += cand.score;
    }
    // Require at least 2 recognized budget columns to consider it a header row
    if (usedRoles.size >= 2 && totalScore > bestScore) {
      bestScore = totalScore;
      bestRowNumber = row.rowNumber;
      bestMapping = mapping;
    }
  }

  return { headerRow: bestRowNumber, mapping: bestMapping };
}

/**
 * Parses a spreadsheet number string supporting European (`1.234,56`), US (`1,234.56`),
 * currency suffixes/prefixes (`12,50 €`, `EUR 12.50`), and accounting negatives (`(123,45)`).
 * Returns `null` for blank strings or non-numeric text.
 */
export function parseSpreadsheetNumber(raw: string, mode: DecimalMode = 'auto'): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let s = trimmed.replace(/\u00a0|\u202f/g, '').replace(/\s+/g, '');
  let neg = false;
  if (s.startsWith('(') && s.endsWith(')')) {
    neg = true;
    s = s.slice(1, -1);
  }
  s = s.replace(/^(?:[A-Z]{3}|[€$£])|(?:[A-Z]{3}|[€$£])$/gi, '');
  if (s.startsWith('−') || s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s) return null;

  // Scientific notation (e.g. raw Excel floats like `1.25e-3`)
  if (/^\d+(?:\.\d+)?[eE][+-]?\d+$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    const signed = neg ? -n : n;
    return signed === 0 ? 0 : signed;
  }

  if (!/^[\d.,]*\d[\d.,]*$/.test(s)) return null;
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  let normalized: string;

  const validGrouped = (whole: string, sep: string): boolean => {
    const parts = whole.split(sep);
    if (parts.length <= 1) return /^\d*$/.test(whole);
    return /^[1-9]\d{0,2}$/.test(parts[0]) && parts.slice(1).every((p) => /^\d{3}$/.test(p));
  };

  if (lastDot < 0 && lastComma < 0) {
    normalized = s;
  } else if (lastDot >= 0 && lastComma >= 0) {
    const decSep = lastDot > lastComma ? '.' : ',';
    const thouSep = decSep === '.' ? ',' : '.';
    const lastIdx = Math.max(lastDot, lastComma);
    const whole = s.slice(0, lastIdx);
    const frac = s.slice(lastIdx + 1);
    if (whole.includes(decSep) || frac.includes(thouSep) || !validGrouped(whole, thouSep)) return null;
    normalized = `${whole.replaceAll(thouSep, '') || '0'}.${frac}`;
  } else {
    const sep = lastDot >= 0 ? '.' : ',';
    const lastIdx = Math.max(lastDot, lastComma);
    const repeated = s.indexOf(sep) !== lastIdx;
    const whole = s.slice(0, lastIdx);
    const frac = s.slice(lastIdx + 1);
    if (repeated) {
      if (!validGrouped(s, sep)) return null;
      normalized = s.replaceAll(sep, '');
    } else if (frac.length === 3 && validGrouped(s, sep)) {
      // Single separator before 3 digits (e.g. `1.250` or `1,250`): disambiguate with decimalMode
      const isThousands =
        mode === 'comma' ? sep === '.' : mode === 'dot' ? sep === ',' : sep === ',';
      // Wait: in `auto`, raw Excel numeric strings always use `.` as decimal (`1.250` from XML),
      // while `,` before 3 digits in `1,250` with a leading 1-9 is likely thousands unless mode === 'comma'.
      normalized = isThousands ? s.replaceAll(sep, '') : `${whole || '0'}.${frac}`;
    } else {
      normalized = `${whole || '0'}.${frac}`;
    }
  }

  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  const signed = neg ? -n : n;
  return signed === 0 ? 0 : signed;
}

/**
 * `1,250` is one and a quarter or a thousand, and so is `1.250`. The numbers that can only be read one way say
 * which, and without any, what separates the columns: where the comma is for decimals it is the semicolon.
 */
export function detectDecimalMode(sheet: SpreadsheetSheetData, headerRow: number, columns: readonly number[]): 'comma' | 'dot' {
  let [comma, dot] = [0, 0];
  for (const row of sheet.rows) {
    if (row.rowNumber <= headerRow) continue;
    for (const col of columns) {
      const text = row.cells[col] ?? '';
      if (text === '' || row.numbers?.has(col)) continue;
      const [asComma, asDot] = [parseSpreadsheetNumber(text, 'comma'), parseSpreadsheetNumber(text, 'dot')];
      if (asComma === null || asComma !== asDot) continue;
      const marks = text.replace(/[^.,]/g, '');
      if (marks === '') continue;
      // Repeated, it is for the thousands.
      const last = marks.length > 1 && new Set(marks).size === 1 ? (marks[0] === ',' ? '.' : ',') : marks.at(-1);
      if (last === ',') comma++;
      else dot++;
    }
  }
  if (comma !== dot) return comma > dot ? 'comma' : 'dot';
  return sheet.detectedDelimiter === ',' ? 'dot' : 'comma';
}

const TOTAL_ROW_REGEX = /^(total|totales|totais|subtotal|suma|suma y sigue|suma e segue)\b/;
/** These also begin the name of a chapter («Baja tensión»): they are a total with nothing else but figures. */
const TOTAL_NAME_REGEX =
  /^(?:[\d.,]+ ?% ?(?:de )?)?(?:resumen|resumo|pem|pec|gastos generales|gastos xerais|beneficio industrial|iva|ive|vat|baja|baixa|presupuesto de ejecucion(?: material| por contrata)?|orzamento de execucion(?: material| por contrata)?)(?: (?:de(?:l)? )?(?:licitacion|adjudicacion|presupuesto|capitulos))?[\s\d.,:%()+-]*$/;
/** Figures of the whole budget, which can be checked. */
const PEM_NAME_REGEX = /\bpem\b|ejecucion material|execucion material/;
const WHOLE_NAME_REGEX = /^total(?: (?:general|presupuesto|orzamento))?:?$/;

const CHAPTER_KIND_REGEX = /^(cap|capitulo|subcap|subcapitulo|chapter|subchapter|grupo|seccion|c)$/;
const ITEM_KIND_REGEX = /^(part|partida|item|ud|u|p|trabajo|concepto)$/;
const TOTAL_KIND_REGEX = /^(total|subtotal|resumen|sum)$/;

function isSummaryOrTotalRow(code: string, unit: string, summary: string, kindVal: string): boolean {
  const k = normText(kindVal);
  if (k && TOTAL_KIND_REGEX.test(k)) return true;
  const s = normText(summary);
  const c = normText(code);
  if (k && CHAPTER_KIND_REGEX.test(k)) return false;
  return !unit && [s, c].some((name) => TOTAL_ROW_REGEX.test(name) || TOTAL_NAME_REGEX.test(name));
}

function sanitizeCode(raw: string): { code: string; adjusted: boolean } {
  const trimmed = raw.trim();
  let clean = trimmed
    .replace(/[~|\\#]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^%+/, '');
  let adjusted = clean !== trimmed;
  if (clean.length > 20) {
    clean = clean.slice(0, 20);
    adjusted = true;
  }
  return { code: clean, adjusted };
}

function uniqueCode(base: string, taken: ReadonlySet<string>): string {
  if (!taken.has(base)) return base;
  for (let n = 2; n < 100000; n++) {
    const suffix = `_${n}`;
    const candidate = `${base.slice(0, 20 - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base.slice(0, 12)}_${Date.now().toString(36).slice(-6)}`;
}

/** Checks if chapter code `child` looks hierarchically nested under `parent` (e.g. `01.02` under `01`). */
function isSubchapterCode(parentCode: string, childCode: string): boolean {
  if (!parentCode || !childCode || parentCode === childCode) return false;
  return childCode.startsWith(`${parentCode}.`) || childCode.startsWith(`${parentCode}-`);
}

/**
 * Converts a mapped spreadsheet into a valid FIEBDC-3 `Budget` with `budgetAmounts`,
 * row-by-row preview, and structured warnings for every money or data issue.
 */
export function buildBudgetFromSpreadsheet(
  sheet: SpreadsheetSheetData,
  options: SpreadsheetImportOptions
): SpreadsheetBudgetPreview {
  const colOf = (role: SpreadsheetColumnRole): number | null => {
    for (const [colStr, assigned] of Object.entries(options.mapping)) {
      if (assigned === role) return Number(colStr);
    }
    return null;
  };

  const colChapter = colOf('chapter');
  const colCode = colOf('code');
  const colUnit = colOf('unit');
  const colSummary = colOf('summary');
  const colText = colOf('text');
  const colQty = colOf('quantity');
  const colPrice = colOf('price');
  const colAmount = colOf('amount');
  const colKind = colOf('kind');
  const colGuid = colOf('guid');

  const cell = (row: RawSpreadsheetRow, col: number | null): string =>
    col !== null && col >= 0 && col < row.cells.length ? row.cells[col].trim() : '';

  const money = [colQty, colPrice, colAmount].filter((c): c is number => c !== null);
  const mode = options.decimalMode === 'auto' ? detectDecimalMode(sheet, options.headerRow, money) : options.decimalMode;
  const numberOf = (row: RawSpreadsheetRow, col: number | null, raw: string): number | null => {
    if (col === null || !row.numbers?.has(col)) return parseSpreadsheetNumber(raw, mode);
    return raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
  };

  const rootCode = 'OBRA';
  const title = options.title.trim() || sheet.sheetName || 'Presupuesto';
  const concepts: Record<string, Concept> = {
    [rootCode]: {
      code: rootCode,
      unit: '',
      summary: title,
      prices: [0],
      chapter: true,
      breakdown: []
    }
  };
  const root: BudgetItem = {
    id: '',
    concept: rootCode,
    code: rootCode,
    chapter: true,
    children: [],
    quantity: 1,
    lines: []
  };

  const takenCodes = new Set<string>([rootCode]);
  const chapterByKey = new Map<string, BudgetItem>();
  const chapterStack: BudgetItem[] = [];
  const warnings: SpreadsheetImportWarning[] = [];
  const previewRows: SpreadsheetPreviewRow[] = [];
  const createdItemRows: Array<{
    previewIdx: number;
    itemId: string;
    statedAmount: number | null;
    rowNumber: number;
    code: string;
  }> = [];

  let chapterSeq = 0;
  let itemSeq = 0;
  let skippedTotals = 0;
  let skippedEmpty = 0;
  let negativeItems = 0;

  const ensureChapter = (
    rawCode: string,
    rawTitle: string,
    rowNumber: number | null,
    explicitHierarchy: boolean
  ): { chapter: BudgetItem; depth: number; warningKinds: SpreadsheetImportWarningKind[] } => {
    const rowWarns: SpreadsheetImportWarningKind[] = [];
    const lookupKey = `${rawCode.trim()}|${rawTitle.trim()}`.toLowerCase();
    if (!explicitHierarchy && chapterByKey.has(lookupKey)) {
      const existing = chapterByKey.get(lookupKey)!;
      return { chapter: existing, depth: existing.id.split('/').length - 1, warningKinds: rowWarns };
    }

    let code: string;
    if (rawCode.trim()) {
      const san = sanitizeCode(rawCode);
      code = san.code;
      if (san.adjusted && rowNumber !== null) {
        rowWarns.push('codeAdjusted');
        warnings.push({ kind: 'codeAdjusted', rowNumber, code, detail: rawCode });
      }
      if (!code) {
        chapterSeq++;
        code = String(chapterSeq).padStart(2, '0');
      }
    } else {
      chapterSeq++;
      code = String(chapterSeq).padStart(2, '0');
    }

    if (takenCodes.has(code)) {
      const renamed = uniqueCode(code, takenCodes);
      if (rowNumber !== null) {
        rowWarns.push('duplicateCodeRenamed');
        warnings.push({ kind: 'duplicateCodeRenamed', rowNumber, code: renamed, detail: code });
      }
      code = renamed;
    }
    takenCodes.add(code);

    const summary = rawTitle.trim() || code;
    concepts[code] = {
      code,
      unit: '',
      summary,
      prices: [0],
      chapter: true,
      breakdown: []
    };

    // Determine parent chapter if explicit hierarchical codes (`01` -> `01.01`)
    let parent: BudgetItem = root;
    if (explicitHierarchy && chapterStack.length > 0) {
      while (chapterStack.length > 0 && !isSubchapterCode(chapterStack[chapterStack.length - 1].code, code)) {
        chapterStack.pop();
      }
      if (chapterStack.length > 0) {
        parent = chapterStack[chapterStack.length - 1];
      }
    }

    const id = parent.id ? `${parent.id}/${code}` : code;
    const chapterItem: BudgetItem = {
      id,
      concept: code,
      code,
      chapter: true,
      children: [],
      quantity: 1,
      lines: []
    };
    parent.children.push(chapterItem);
    if (explicitHierarchy) {
      chapterStack.push(chapterItem);
    } else {
      chapterStack.length = 0;
      chapterStack.push(chapterItem);
      chapterByKey.set(lookupKey, chapterItem);
    }
    const depth = id.split('/').length - 1;
    return { chapter: chapterItem, depth, warningKinds: rowWarns };
  };

  let defaultChapter: BudgetItem | null = null;
  const getCurrentChapter = (): BudgetItem => {
    if (chapterStack.length > 0) return chapterStack[chapterStack.length - 1];
    if (!defaultChapter) {
      defaultChapter = ensureChapter(
        '01',
        options.defaultChapterTitle?.trim() || title,
        null,
        false
      ).chapter;
    }
    return defaultChapter;
  };

  /**
   * A row with a name and an amount, and nothing else, is a chapter or a lump sum. It is a lump sum when it is
   * inside a chapter, by its code, and what comes next is not inside it but beside it.
   */
  const isLumpSum = (index: number, code: string): boolean => {
    const parent = [...chapterStack].reverse().find((c) => isSubchapterCode(c.code, code));
    if (!parent) return false;
    const next = sheet.rows.slice(index + 1, index + 20).find((r) => [colCode, colSummary].some((c) => cell(r, c) !== ''));
    if (!next) return true;
    const nextCode = cell(next, colCode);
    if (isSummaryOrTotalRow(nextCode, cell(next, colUnit), cell(next, colSummary), cell(next, colKind))) return true;
    if (nextCode === '' || isSubchapterCode(code, nextCode)) return false;
    const isChapter = cell(next, colUnit) === '' && cell(next, colQty) === '' && cell(next, colPrice) === '';
    return isChapter || isSubchapterCode(parent.code, nextCode);
  };
  const stated: Array<{ rowNumber: number; code: string; name: string; amount: number; chapterId: string | null; previewIdx: number }> = [];
  const siblings = new Map<string, number>();

  for (const [index, row] of sheet.rows.entries()) {
    if (options.headerRow > 0 && row.rowNumber <= options.headerRow) continue;

    const rawChapter = cell(row, colChapter);
    const rawCode = cell(row, colCode);
    const rawUnit = cell(row, colUnit);
    const rawSummary = cell(row, colSummary);
    const rawText = cell(row, colText);
    const rawQty = cell(row, colQty);
    const rawPrice = cell(row, colPrice);
    const rawAmount = cell(row, colAmount);
    const rawKind = cell(row, colKind);
    const rawGuid = cell(row, colGuid);

    const anyMapped =
      rawChapter || rawCode || rawUnit || rawSummary || rawText || rawQty || rawPrice || rawAmount || rawKind || rawGuid;
    if (!anyMapped) {
      skippedEmpty++;
      continue;
    }

    if (isSummaryOrTotalRow(rawCode, rawUnit, rawSummary, rawKind)) {
      skippedTotals++;
      warnings.push({ kind: 'skippedTotal', rowNumber: row.rowNumber, detail: rawSummary || rawCode });
      const total = numberOf(row, colAmount, rawAmount);
      if (total !== null) stated.push({ rowNumber: row.rowNumber, code: rawCode, name: normText(rawSummary || rawCode), amount: total, chapterId: null, previewIdx: previewRows.length });
      previewRows.push({
        rowNumber: row.rowNumber,
        kind: 'skipped-total',
        depth: 0,
        itemId: null,
        code: rawCode,
        unit: '',
        summary: rawSummary || rawCode,
        quantity: 0,
        price: 0,
        amount: total ?? 0,
        warningKinds: ['skippedTotal']
      });
      continue;
    }

    // Detect whether this row is an inline chapter header
    const kindNorm = normText(rawKind);
    const explicitChapterKind = kindNorm !== '' && CHAPTER_KIND_REGEX.test(kindNorm);
    const explicitItemKind = kindNorm !== '' && ITEM_KIND_REGEX.test(kindNorm);
    const isPending = (column: number | null | undefined): boolean => typeof column === 'number' && (row.pending?.has(column) ?? false);
    const hasQtyOrPrice = rawQty !== '' || rawPrice !== '' || isPending(colQty) || isPending(colPrice);
    const statedAmount = rawAmount !== '' ? numberOf(row, colAmount, rawAmount) : null;
    const codeEndsHash = rawCode.endsWith('#');
    const looksLikeInlineChapter =
      !explicitItemKind &&
      !rawChapter &&
      (explicitChapterKind ||
        codeEndsHash ||
        (!rawUnit && !hasQtyOrPrice && (rawCode !== '' || rawSummary !== '') && !(statedAmount && isLumpSum(index, sanitizeCode(rawCode).code))));

    if (looksLikeInlineChapter) {
      const { chapter, depth, warningKinds } = ensureChapter(rawCode, rawSummary, row.rowNumber, true);
      if (statedAmount !== null) stated.push({ rowNumber: row.rowNumber, code: chapter.code, name: '', amount: statedAmount, chapterId: chapter.id, previewIdx: previewRows.length });
      previewRows.push({
        rowNumber: row.rowNumber,
        kind: 'chapter',
        depth,
        itemId: chapter.id,
        code: chapter.code,
        unit: '',
        summary: concepts[chapter.concept].summary,
        quantity: 1,
        price: 0,
        amount: 0,
        warningKinds
      });
      continue;
    }

    // Flat-table chapter column: group items by chapter value
    let parentChapter: BudgetItem;
    if (rawChapter) {
      // Split `"01 Cimentación"` or `"01 - Cimentación"` into code + title when helpful
      const splitMatch = /^([A-Za-z0-9._-]{1,16})\s*[-·:]?\s+(.+)$/.exec(rawChapter);
      const chCode = splitMatch ? splitMatch[1] : '';
      const chTitle = splitMatch ? splitMatch[2] : rawChapter;
      parentChapter = ensureChapter(chCode, chTitle, null, false).chapter;
    } else {
      parentChapter = getCurrentChapter();
    }

    // Parse item numeric fields
    const rowWarns: SpreadsheetImportWarningKind[] = [];
    let quantity = 0;
    if (rawQty !== '') {
      const parsed = numberOf(row, colQty, rawQty);
      if (parsed === null) {
        rowWarns.push('badQuantity');
        warnings.push({ kind: 'badQuantity', rowNumber: row.rowNumber, code: rawCode, detail: rawQty });
      } else {
        quantity = parsed;
      }
    }

    let price = 0;
    const priceMissing = rawPrice === '';
    if (rawPrice !== '') {
      const parsed = numberOf(row, colPrice, rawPrice);
      if (parsed === null) {
        rowWarns.push('badPrice');
        warnings.push({ kind: 'badPrice', rowNumber: row.rowNumber, code: rawCode, detail: rawPrice });
      } else {
        price = parsed;
      }
    }

    const unsolved = [colQty, colPrice, ...(rawPrice === '' ? [colAmount] : [])].filter(isPending).map((column) => `${indexToColumnLetters(column as number)}${row.rowNumber}`);
    if (unsolved.length > 0) {
      rowWarns.push('noResult');
      warnings.push({ kind: 'noResult', rowNumber: row.rowNumber, code: rawCode, detail: unsolved.join(', ') });
    }
    if (Math.abs(roundTo(price, DEFAULT_DECIMALS.itemPrice) - price) > 1e-9) {
      rowWarns.push('roundedPrice');
      warnings.push({ kind: 'roundedPrice', rowNumber: row.rowNumber, code: rawCode, detail: rawPrice, actual: roundTo(price, DEFAULT_DECIMALS.itemPrice) });
    }

    if (!hasQtyOrPrice && statedAmount) quantity = 1;
    // If no price column (or blank price) but both quantity and amount exist, infer unit price and warn transparently
    if (priceMissing && statedAmount !== null && quantity !== 0) {
      price = roundTo(statedAmount / quantity, DEFAULT_DECIMALS.itemPrice);
      rowWarns.push('inferredPrice');
      warnings.push({ kind: 'inferredPrice', rowNumber: row.rowNumber, code: rawCode, actual: price });
    }

    if (quantity < 0 || price < 0) negativeItems++;

    // Item code resolution
    itemSeq++;
    let itemCode: string;
    if (rawCode !== '') {
      const san = sanitizeCode(rawCode);
      itemCode = san.code;
      if (san.adjusted) {
        rowWarns.push('codeAdjusted');
        warnings.push({ kind: 'codeAdjusted', rowNumber: row.rowNumber, code: itemCode, detail: rawCode });
      }
      if (!itemCode) {
        itemCode = `${parentChapter.code}.${String(itemSeq).padStart(2, '0')}`;
        rowWarns.push('generatedCode');
        warnings.push({ kind: 'generatedCode', rowNumber: row.rowNumber, code: itemCode });
      }
    } else {
      itemCode = `${parentChapter.code}.${String(itemSeq).padStart(2, '0')}`;
      rowWarns.push('generatedCode');
      warnings.push({ kind: 'generatedCode', rowNumber: row.rowNumber, code: itemCode });
    }

    const summary = rawSummary || rawText.split(/\r?\n/)[0]?.slice(0, 120) || '';
    if (!summary) {
      rowWarns.push('noSummary');
      warnings.push({ kind: 'noSummary', rowNumber: row.rowNumber, code: itemCode });
    }

    const unit = rawUnit || 'u';
    const existingConcept = Object.hasOwn(concepts, itemCode) ? concepts[itemCode] : undefined;
    if (existingConcept) {
      const sameItemConcept =
        !existingConcept.chapter &&
        existingConcept.unit === unit &&
        Math.abs((existingConcept.prices[0] ?? 0) - price) <= 1e-6 &&
        existingConcept.summary === (summary || itemCode) &&
        (rawText === '' || (existingConcept.text ?? rawText) === rawText);
      if (!sameItemConcept) {
        const renamed = uniqueCode(itemCode, takenCodes);
        rowWarns.push('duplicateCodeRenamed');
        warnings.push({
          kind: 'duplicateCodeRenamed',
          rowNumber: row.rowNumber,
          code: renamed,
          detail: itemCode
        });
        itemCode = renamed;
      } else if (rawText && !existingConcept.text) {
        concepts[itemCode] = { ...existingConcept, text: rawText };
      }
    }

    takenCodes.add(itemCode);
    if (!Object.hasOwn(concepts, itemCode)) {
      concepts[itemCode] = {
        code: itemCode,
        unit,
        summary: summary || itemCode,
        ...(rawText ? { text: rawText } : {}),
        prices: [price],
        breakdown: []
      };
    }

    // Ensure unique `BudgetItem.id` inside the parent chapter (matches FIEBDC-3 `#2` suffix convention)
    const baseItemId = parentChapter.id ? `${parentChapter.id}/${itemCode}` : itemCode;
    const siblingCount = siblings.get(baseItemId) ?? 0;
    siblings.set(baseItemId, siblingCount + 1);
    const itemId = siblingCount === 0 ? baseItemId : `${baseItemId}#${siblingCount + 1}`;

    const lines: MeasurementLine[] = [];
    if (rawGuid) {
      const guids = rawGuid
        .split(/[;,\s]+/)
        .map((g) => g.trim())
        .filter(Boolean)
        .filter((guid) => {
          if (isElementId(guid)) return true;
          // The file could not hold it.
          rowWarns.push('badGuid');
          warnings.push({ kind: 'badGuid', rowNumber: row.rowNumber, code: itemCode, detail: guid });
          return false;
        });
      if (guids.length > 0) {
        lines.push({
          kind: 'normal',
          comment: '',
          guids,
          dims: [quantity, null, null, null]
        });
      }
    }

    const item: BudgetItem = {
      id: itemId,
      concept: itemCode,
      code: itemCode,
      chapter: false,
      children: [],
      quantity,
      lines
    };
    parentChapter.children.push(item);

    const previewIdx = previewRows.length;
    previewRows.push({
      rowNumber: row.rowNumber,
      kind: 'item',
      depth: parentChapter.id ? parentChapter.id.split('/').length : 0,
      itemId,
      code: itemCode,
      unit,
      summary: concepts[itemCode].summary,
      quantity,
      price,
      amount: 0,
      warningKinds: rowWarns
    });
    createdItemRows.push({ previewIdx, itemId, statedAmount, rowNumber: row.rowNumber, code: itemCode });
  }

  const budget: Budget = {
    kind: 'budget',
    header: {
      owner: '',
      version: 'FIEBDC-3/2020',
      date: '',
      program: 'VisorGuBIMGal',
      title,
      priceLabels: [],
      comment: '',
      baseUrl: ''
    },
    currency: options.currency.trim().toUpperCase(),
    root,
    concepts,
    rates: { ...options.rates },
    decimals: { ...DEFAULT_DECIMALS },
    bimFiles: [],
    rawRecords: []
  };

  // Evaluate money exclusively via `budgetAmounts` (contract in docs/23 §4)
  const amounts = budgetAmounts(budget);

  // Fill evaluated prices/amounts into preview rows and check stated amounts
  for (const row of previewRows) {
    if (row.kind === 'chapter' && row.itemId) {
      row.amount = amounts.items.get(row.itemId)?.amount ?? 0;
    }
  }
  for (const entry of createdItemRows) {
    const fig = amounts.items.get(entry.itemId);
    const pRow = previewRows[entry.previewIdx];
    pRow.price = fig?.price ?? pRow.price;
    pRow.amount = fig?.amount ?? 0;
    if (entry.statedAmount !== null) {
      const diff = Math.abs(pRow.amount - entry.statedAmount);
      if (diff > 0.02 + Math.abs(entry.statedAmount) * 1e-4) {
        pRow.warningKinds.push('amountMismatch');
        warnings.push({
          kind: 'amountMismatch',
          rowNumber: entry.rowNumber,
          code: entry.code,
          expected: pRow.amount,
          actual: entry.statedAmount
        });
      }
    }
  }

  // What the sheet says of its chapters and of the whole, against what it comes to.
  const wholes = [amounts.pem, amounts.pec, amounts.total, ...previewRows.filter((r) => r.kind === 'chapter').map((r) => r.amount)];
  for (const { rowNumber, code, name, amount, chapterId, previewIdx } of stated) {
    const far = (value: number) => Math.abs(value - amount) > 0.02 + Math.abs(amount) * 1e-4;
    const isPem = PEM_NAME_REGEX.test(name);
    const expected = chapterId !== null ? (amounts.items.get(chapterId)?.amount ?? 0) : amounts.pem;
    const differs = chapterId !== null || isPem ? far(expected) : WHOLE_NAME_REGEX.test(name) && wholes.every(far);
    if (!differs) continue;
    previewRows[previewIdx].warningKinds.push('amountMismatch');
    warnings.push({ kind: 'amountMismatch', rowNumber, code: code || previewRows[previewIdx].summary, expected, actual: amount });
  }

  // Count chapters recursively
  let chapterCount = 0;
  const countCh = (node: BudgetItem) => {
    for (const ch of node.children) {
      if (ch.chapter) {
        chapterCount++;
        countCh(ch);
      }
    }
  };
  countCh(root);

  return {
    budget,
    amounts,
    rows: previewRows,
    warnings,
    stats: {
      chapters: chapterCount,
      items: createdItemRows.length,
      skippedTotals,
      skippedEmpty,
      negativeItems
    }
  };
}
