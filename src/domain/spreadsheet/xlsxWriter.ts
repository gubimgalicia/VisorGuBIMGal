import { writeZip } from '../archive/zipArchive';

export type XlsxCellValue = string | number | boolean | null | undefined;

export type XlsxStyleName =
  | 'default'
  | 'header'
  | 'title'
  | 'chapter'
  | 'subtotal'
  | 'total'
  | 'number'
  | 'quantity'
  | 'money'
  | 'price'
  | 'percent'
  | 'chapterMoney'
  | 'subtotalMoney'
  | 'totalMoney'
  | 'chapterPercent'
  | 'totalPercent'
  | 'muted'
  | 'wrap';

export interface XlsxCellSpec {
  /** Cached value (or literal value when `formula` is omitted). */
  value?: XlsxCellValue;
  /** Excel formula without leading `=` (e.g. `ROUND(D5*E5,2)`). */
  formula?: string;
  /** Named cell style from the built-in stylesheet. */
  style?: XlsxStyleName;
}

export type XlsxCellInput = XlsxCellValue | XlsxCellSpec;

export interface XlsxWriteSheet {
  name: string;
  headers: readonly string[];
  rows: readonly (readonly XlsxCellInput[])[];
  /** Optional explicit column widths in Excel character units (1-indexed order). */
  colWidths?: readonly number[];
  /** Optional 1-based row number to freeze above (e.g. `1` freezes row 1). */
  freezeRow?: number;
  /** Optional merged cell ranges in A1 notation (e.g. `A1:G1`). */
  merges?: readonly string[];
}

export interface XlsxWorkbookOptions {
  /** Custom Excel number format codes (e.g. `#,##0.00 "€";-#,##0.00 "€"`). */
  numberFormats?: {
    money?: string;
    price?: string;
    quantity?: string;
    percent?: string;
  };
}

const STYLE_INDEX: Readonly<Record<XlsxStyleName, number>> = {
  default: 0,
  header: 1,
  title: 2,
  chapter: 3,
  subtotal: 4,
  total: 5,
  number: 6,
  quantity: 7,
  money: 8,
  price: 9,
  percent: 10,
  chapterMoney: 11,
  subtotalMoney: 12,
  totalMoney: 13,
  chapterPercent: 14,
  totalPercent: 15,
  muted: 16,
  wrap: 17
};

/** What Excel takes in a formula and in a cell. A file with more is refused, whole. */
export const MAX_FORMULA_LENGTH = 8192;
const MAX_TEXT_LENGTH = 32767;

const encoder = new TextEncoder();

function escapeXml(raw: string): string {
  // Strip XML 1.0 illegal control characters while keeping \t, \n, \r.
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c < 0xfffe)) {
      clean += raw[i];
    }
  }
  return clean
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/** 0-based column index -> Excel column letters (`0 -> "A"`, `26 -> "AA"`). */
export function indexToColumnLetters(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function sanitizeSheetName(name: string, used: Set<string>, fallbackIndex: number): string {
  let base = name
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Excel refuses a sheet name that starts or ends with an apostrophe.
    .replace(/^'+|'+$/g, '')
    .trim();
  if (!base) base = `Sheet ${fallbackIndex}`;
  if (base.length > 31) base = base.slice(0, 31).replace(/'+$/, '').trim();
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    const tag = ` (${suffix++})`;
    candidate = `${base.slice(0, 31 - tag.length).trim()}${tag}`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

function isCellSpec(input: XlsxCellInput): input is XlsxCellSpec {
  return typeof input === 'object' && input !== null;
}

function renderCellXml(ref: string, input: XlsxCellInput, fallbackStyleIdx?: number): string {
  let value: XlsxCellValue;
  let formula: string | undefined;
  let styleIdx = fallbackStyleIdx;

  if (isCellSpec(input)) {
    value = input.value;
    formula = input.formula;
    if (input.style !== undefined && !(input.style === 'default' && styleIdx !== undefined)) styleIdx = STYLE_INDEX[input.style];
  } else {
    value = input;
  }

  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : '';

  // Too long, only its value is written.
  if (formula !== undefined && formula !== '' && formula.length <= MAX_FORMULA_LENGTH) {
    const cleanFormula = formula.startsWith('=') ? formula.slice(1) : formula;
    let cachedXml = '';
    let typeAttr = '';
    if (typeof value === 'number' && Number.isFinite(value)) {
      cachedXml = `<v>${value}</v>`;
    } else if (typeof value === 'boolean') {
      typeAttr = ' t="b"';
      cachedXml = `<v>${value ? 1 : 0}</v>`;
    } else if (typeof value === 'string') {
      typeAttr = ' t="str"';
      cachedXml = `<v>${escapeXml(value)}</v>`;
    }
    return `<c r="${ref}"${sAttr}${typeAttr}><f>${escapeXml(cleanFormula)}</f>${cachedXml}</c>`;
  }

  if (value === null || value === undefined || value === '') {
    return styleIdx !== undefined ? `<c r="${ref}"${sAttr}/>` : '';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      return `<c r="${ref}"${sAttr} t="inlineStr"><is><t>${escapeXml(String(value))}</t></is></c>`;
    }
    return `<c r="${ref}"${sAttr} t="n"><v>${value}</v></c>`;
  }
  if (typeof value === 'boolean') {
    return `<c r="${ref}"${sAttr} t="b"><v>${value ? 1 : 0}</v></c>`;
  }
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value.slice(0, MAX_TEXT_LENGTH))}</t></is></c>`;
}

/** A plain text that does not fit in its column, where the next cell would hide the rest of it. */
function isCut(row: readonly XlsxCellInput[], col: number, width: number): boolean {
  const cell = row[col];
  if (isCellSpec(cell) && (cell.formula || (cell.style ?? 'default') !== 'default')) return false;
  const value = isCellSpec(cell) ? cell.value : cell;
  if (typeof value !== 'string' || value.length <= width) return false;
  const next = row[col + 1];
  const beside = isCellSpec(next) ? (next.formula ?? next.value) : next;
  return beside !== undefined && beside !== null && beside !== '';
}

function buildWorksheetXml(sheet: XlsxWriteSheet): string {
  // A loop, not `Math.max(...rows)`: one argument per row overflows the stack past ~100k rows.
  let colCount = Math.max(sheet.headers.length, sheet.colWidths?.length ?? 0, 1);
  for (const row of sheet.rows) {
    if (row.length > colCount) colCount = row.length;
  }
  const colWidths = new Array<number>(colCount).fill(10);
  const bumpWidth = (col: number, input: XlsxCellInput) => {
    const val = isCellSpec(input) ? input.value : input;
    if (val === null || val === undefined) return;
    const len = typeof val === 'number' ? val.toFixed(3).length + 3 : String(val).length + 2;
    if (len > colWidths[col]) colWidths[col] = Math.min(48, len);
  };

  if (sheet.colWidths && sheet.colWidths.length > 0) {
    for (let i = 0; i < colCount; i++) {
      // A heading is in bold, and it is never cut.
      if (sheet.colWidths[i] !== undefined) colWidths[i] = Math.max(sheet.colWidths[i], Math.min(48, (sheet.headers[i]?.length ?? 0) + 2));
    }
  } else {
    sheet.headers.forEach((h, i) => bumpWidth(i, h));
    for (const row of sheet.rows) {
      for (let i = 0; i < row.length; i++) bumpWidth(i, row[i]);
    }
  }

  const colsXml = colWidths
    .map(
      (w, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
    )
    .join('');

  const viewsXml =
    sheet.freezeRow && sheet.freezeRow > 0
      ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="${sheet.freezeRow}" topLeftCell="A${sheet.freezeRow + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
      : '';

  const rowXmls: string[] = [];
  if (sheet.headers.length > 0) {
    const headerCells = sheet.headers
      .map((h, c) => renderCellXml(`${indexToColumnLetters(c)}1`, h, 1))
      .filter(Boolean)
      .join('');
    rowXmls.push(`<row r="1">${headerCells}</row>`);
  }

  const rowOffset = sheet.headers.length > 0 ? 2 : 1;
  for (let r = 0; r < sheet.rows.length; r++) {
    const excelRow = r + rowOffset;
    const row = sheet.rows[r];
    const parts: string[] = [];
    for (let c = 0; c < row.length; c++) {
      const xml = renderCellXml(`${indexToColumnLetters(c)}${excelRow}`, row[c], isCut(row, c, colWidths[c]) ? STYLE_INDEX.wrap : undefined);
      if (xml) parts.push(xml);
    }
    rowXmls.push(`<row r="${excelRow}">${parts.join('')}</row>`);
  }

  const mergesXml =
    sheet.merges && sheet.merges.length > 0
      ? `<mergeCells count="${sheet.merges.length}">${sheet.merges.map((ref) => `<mergeCell ref="${escapeXml(ref)}"/>`).join('')}</mergeCells>`
      : '';

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    viewsXml +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowXmls.join('')}</sheetData>` +
    mergesXml +
    `</worksheet>`
  );
}

function buildStylesXml(options?: XlsxWorkbookOptions): string {
  const moneyFmt = options?.numberFormats?.money ?? '#,##0.00;-#,##0.00';
  const priceFmt = options?.numberFormats?.price ?? moneyFmt;
  const qtyFmt = options?.numberFormats?.quantity ?? '#,##0.000;-#,##0.000';
  const pctFmt = options?.numberFormats?.percent ?? '0.0%';

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<numFmts count="4">` +
    `<numFmt numFmtId="164" formatCode="${escapeXml(moneyFmt)}"/>` +
    `<numFmt numFmtId="165" formatCode="${escapeXml(priceFmt)}"/>` +
    `<numFmt numFmtId="166" formatCode="${escapeXml(qtyFmt)}"/>` +
    `<numFmt numFmtId="167" formatCode="${escapeXml(pctFmt)}"/>` +
    `</numFmts>` +
    `<fonts count="5">` +
    `<font><sz val="11"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="13"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
    `<font><b/><sz val="11"/><color rgb="FF0F172A"/><name val="Calibri"/></font>` +
    `<font><sz val="10"/><color rgb="FF475569"/><name val="Calibri"/></font>` +
    `</fonts>` +
    `<fills count="6">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FF005BBF"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFE2E8F0"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFF1F5F9"/><bgColor indexed="64"/></patternFill></fill>` +
    `<fill><patternFill patternType="solid"><fgColor rgb="FFDBEAFE"/><bgColor indexed="64"/></patternFill></fill>` +
    `</fills>` +
    `<borders count="3">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `<border><left/><right/><top style="thin"><color rgb="FF94A3B8"/></top><bottom style="thin"><color rgb="FF94A3B8"/></bottom><diagonal/></border>` +
    `<border><left/><right/><top style="thin"><color rgb="FF1E3A8A"/></top><bottom style="double"><color rgb="FF1E3A8A"/></bottom><diagonal/></border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="18">` +
    // 0: default
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 1: header (exact existing style)
    `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
    // 2: title
    `<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    // 3: chapter
    `<xf numFmtId="0" fontId="3" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 4: subtotal
    `<xf numFmtId="0" fontId="3" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 5: total
    `<xf numFmtId="0" fontId="3" fillId="5" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 6: number
    `<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 7: quantity
    `<xf numFmtId="166" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 8: money
    `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 9: price
    `<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 10: percent
    `<xf numFmtId="167" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top"/></xf>` +
    // 11: chapterMoney
    `<xf numFmtId="164" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 12: subtotalMoney
    `<xf numFmtId="164" fontId="3" fillId="4" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 13: totalMoney
    `<xf numFmtId="164" fontId="3" fillId="5" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 14: chapterPercent
    `<xf numFmtId="167" fontId="3" fillId="3" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 15: totalPercent
    `<xf numFmtId="167" fontId="3" fillId="5" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1"/>` +
    // 16: muted
    `<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    // 17: wrap
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf>` +
    `</cellXfs>` +
    `</styleSheet>`
  );
}

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
  `</Relationships>`;

/**
 * Generates a valid multi-sheet Excel `.xlsx` (Office Open XML) binary workbook with zero
 * external dependencies using the app's native ZIP writer.
 */
export async function writeXlsxWorkbook(
  sheets: readonly XlsxWriteSheet[],
  options?: XlsxWorkbookOptions
): Promise<Uint8Array> {
  const safeList = sheets.length > 0 ? sheets : [{ name: 'Sheet1', headers: [], rows: [] }];
  const usedNames = new Set<string>();
  const normalized = safeList.map((sh, i) => ({
    ...sh,
    name: sanitizeSheetName(sh.name, usedNames, i + 1)
  }));

  const sheetOverrides = normalized
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    )
    .join('');

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    sheetOverrides +
    `</Types>`;

  const sheetEntriesXml = normalized
    .map(
      (sh, i) =>
        `<sheet name="${escapeXml(sh.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
    )
    .join('');

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>${sheetEntriesXml}</sheets>` +
    `<calcPr calcId="191029" calcMode="auto"/>` +
    `</workbook>`;

  const wbRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    normalized
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="rId${normalized.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const entries: { name: string; data: Uint8Array }[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(ROOT_RELS_XML) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(wbRelsXml) },
    { name: 'xl/styles.xml', data: encoder.encode(buildStylesXml(options)) }
  ];

  for (let i = 0; i < normalized.length; i++) {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(buildWorksheetXml(normalized[i]))
    });
  }

  return writeZip(entries);
}
