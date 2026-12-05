import { writeZip } from '../../ui/viewer/zipArchive';

export type XlsxCellValue = string | number | boolean | null | undefined;

export interface XlsxWriteSheet {
  name: string;
  headers: readonly string[];
  rows: readonly (readonly XlsxCellValue[])[];
}

const encoder = new TextEncoder();

function escapeXml(raw: string): string {
  // Strip XML 1.0 illegal control characters while keeping \t, \n, \r.
  let clean = '';
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    if (c === 0x9 || c === 0xa || c === 0xd || c >= 0x20) {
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

function renderCellXml(ref: string, value: XlsxCellValue, styleIdx?: number): string {
  const sAttr = styleIdx !== undefined ? ` s="${styleIdx}"` : '';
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
  return `<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function buildWorksheetXml(sheet: XlsxWriteSheet): string {
  // A loop, not `Math.max(...rows)`: one argument per row overflows the stack past ~100k rows.
  let colCount = Math.max(sheet.headers.length, 1);
  for (const row of sheet.rows) {
    if (row.length > colCount) colCount = row.length;
  }
  const colWidths = new Array<number>(colCount).fill(10);
  const bumpWidth = (col: number, val: XlsxCellValue) => {
    if (val === null || val === undefined) return;
    const len = typeof val === 'number' ? val.toFixed(3).length + 2 : String(val).length + 2;
    if (len > colWidths[col]) colWidths[col] = Math.min(48, len);
  };

  sheet.headers.forEach((h, i) => bumpWidth(i, h));
  for (const row of sheet.rows) {
    for (let i = 0; i < row.length; i++) bumpWidth(i, row[i]);
  }

  const colsXml = colWidths
    .map(
      (w, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`
    )
    .join('');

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
    const cells = sheet.rows[r]
      .map((v, c) => renderCellXml(`${indexToColumnLetters(c)}${excelRow}`, v))
      .filter(Boolean)
      .join('');
    rowXmls.push(`<row r="${excelRow}">${cells}</row>`);
  }

  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<cols>${colsXml}</cols>` +
    `<sheetData>${rowXmls.join('')}</sheetData>` +
    `</worksheet>`
  );
}

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
  `<fonts count="2">` +
  `<font><sz val="11"/><name val="Calibri"/></font>` +
  `<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>` +
  `</fonts>` +
  `<fills count="3">` +
  `<fill><patternFill patternType="none"/></fill>` +
  `<fill><patternFill patternType="gray125"/></fill>` +
  `<fill><patternFill patternType="solid"><fgColor rgb="FF005BBF"/><bgColor indexed="64"/></patternFill></fill>` +
  `</fills>` +
  `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="2">` +
  `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
  `<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
  `</cellXfs>` +
  `</styleSheet>`;

const ROOT_RELS_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
  `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
  `</Relationships>`;

/**
 * Generates a valid multi-sheet Excel `.xlsx` (Office Open XML) binary workbook with zero
 * external dependencies using the app's native ZIP writer.
 */
export async function writeXlsxWorkbook(sheets: readonly XlsxWriteSheet[]): Promise<Uint8Array> {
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
    { name: 'xl/styles.xml', data: encoder.encode(STYLES_XML) }
  ];

  for (let i = 0; i < normalized.length; i++) {
    entries.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      data: encoder.encode(buildWorksheetXml(normalized[i]))
    });
  }

  return writeZip(entries);
}
