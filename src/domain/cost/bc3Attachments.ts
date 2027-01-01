import { conceptOf, type Budget } from './types';

export type Bc3AttachmentKind = 'image' | 'drawing' | 'document' | 'other';

export interface Bc3AttachmentRef {
  /** Bare concept code as written in the `~G` or `~F` record. */
  conceptCode: string;
  /** Source BC3 record tag (`G` for graphic files, `F` for attached files). */
  recordTag: 'G' | 'F';
  /** Filename or relative path as written in the BC3 record. */
  fileName: string;
  /** Optional FIEBDC-3 `~F` numeric type code (e.g. '1' datasheet, '4' standards, '13' image). */
  typeCode?: string;
  /** Optional description from `~F`. */
  description?: string;
  /** Inferred attachment category. */
  kind: Bc3AttachmentKind;
  /** Absolute HTTP(S) URL if `fileName` is a URL or can be resolved against `budget.header.baseUrl`. */
  url?: string;
}

const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|bmp|svg|tif|tiff)$/i;
const DRAWING_EXT_RE = /\.(?:dxf|dwg|dgn|ifc|rvt|skp|3ds|obj|glb|gltf)$/i;
const DOC_EXT_RE = /\.(?:pdf|docx?|xlsx?|pptx?|odt|ods|rtf|txt|html?|xml|csv)$/i;
const HTTP_URL_RE = /^https?:\/\//i;

/** True for FIEBDC-3 attachment record tags (`~G` graphics, `~F` attached files). Called in one line by `bc3Read.ts`. */
export function isBc3AttachmentRecord(tag: string | undefined): boolean {
  const clean = (tag ?? '').trim().toUpperCase();
  return clean === 'G' || clean === 'F';
}

function bareCode(code: string): string {
  return code.trim().replace(/#+$/, '');
}

/** The types of document that the format has: 13 is an image, and the others are papers of one kind or another. */
function inferKind(fileName: string, recordTag: 'G' | 'F', typeCode?: string): Bc3AttachmentKind {
  if (IMAGE_EXT_RE.test(fileName)) return 'image';
  if (DRAWING_EXT_RE.test(fileName)) return 'drawing';
  if (DOC_EXT_RE.test(fileName)) return 'document';
  return recordTag === 'G' || typeCode === '13' ? 'image' : 'other';
}

const folder = (url: string): string => (url === '' || url.endsWith('/') ? url : `${url}/`);

/** The address of the budget, then that of the record, then the file. Undefined unless it is a web address. */
function resolveUrl(fileName: string, baseUrl: string, recordUrl: string): string | undefined {
  const relative = (text: string) => text.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (HTTP_URL_RE.test(fileName.trim())) return fileName.trim();
  const base = HTTP_URL_RE.test(recordUrl.trim()) ? folder(recordUrl.trim()) : `${folder(baseUrl.trim())}${folder(relative(recordUrl))}`;
  if (!HTTP_URL_RE.test(base)) return undefined;
  try {
    return new URL(relative(fileName), base).toString();
  } catch {
    return undefined;
  }
}

function basenameOf(fileName: string): string {
  const clean = fileName.trim().replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/** They are asked for with every item that is chosen, and a budget may have thousands. An edit makes another list. */
const parsedRecords = new WeakMap<readonly string[], { baseUrl: string; byCode: Map<string, Bc3AttachmentRef[]> }>();

/**
 * Parses `~G` (graphic files) and `~F` (attached files) records stored verbatim in `budget.rawRecords`.
 * Never mutates `rawRecords`, so BC3 export preserves every original record losslessly.
 */
export function parseBc3Attachments(
  rawRecords: readonly string[],
  baseUrl = ''
): Map<string, Bc3AttachmentRef[]> {
  const known = parsedRecords.get(rawRecords);
  if (known?.baseUrl === baseUrl) return known.byCode;
  const byCode = new Map<string, Bc3AttachmentRef[]>();

  const pushRef = (ref: Bc3AttachmentRef) => {
    const list = byCode.get(ref.conceptCode) ?? [];
    if (!list.some((existing) => existing.fileName === ref.fileName && existing.recordTag === ref.recordTag)) {
      list.push(ref);
      byCode.set(ref.conceptCode, list);
    }
  };

  for (const raw of rawRecords) {
    const fields = raw.split('|');
    const tag = (fields[0] ?? '').trim().toUpperCase();
    if (tag !== 'G' && tag !== 'F') continue;
    const conceptCode = bareCode(fields[1] ?? '');
    if (!conceptCode) continue;

    const cells = (fields[2] ?? '').split('\\').map((s) => s.trim());
    const recordUrl = fields[3] ?? '';
    const push = (fileName: string, typeCode?: string, description?: string) =>
      pushRef({ conceptCode, recordTag: tag, fileName, typeCode, description, kind: inferKind(fileName, tag, typeCode), url: resolveUrl(fileName, baseUrl, recordUrl) });

    if (tag === 'G') {
      // ~G | CODE | FILE \ FILE \ | [URL] |
      for (const fileName of cells.filter(Boolean)) push(fileName);
      continue;
    }

    // ~F | CODE | TYPE \ FILE ; LINKED FILE \ [DESCRIPTION] \ TYPE \ ... | [URL] |
    for (let i = 0; i < cells.length; ) {
      const typeCode = /^\d{1,2}$/.test(cells[i]) ? cells[i++] : undefined;
      const files = (cells[i++] ?? '').split(';').map((s) => s.trim()).filter(Boolean);
      const description = cells[i++] || undefined;
      for (const fileName of files) push(fileName, typeCode, description);
    }
  }

  parsedRecords.set(rawRecords, { baseUrl, byCode });
  return byCode;
}

/** Returns external BC3 `~G`/`~F` attachment references for a concept (matching its code and aliases). */
export function bc3AttachmentsForConcept(budget: Budget, conceptKey: string): Bc3AttachmentRef[] {
  if (budget.rawRecords.length === 0) return [];
  const parsed = parseBc3Attachments(budget.rawRecords, budget.header.baseUrl);
  if (parsed.size === 0) return [];
  const concept = conceptOf(budget, conceptKey);
  const candidateCodes = [concept?.code ?? conceptKey, ...(concept?.aliases ?? [])].map(bareCode).filter(Boolean);
  const out: Bc3AttachmentRef[] = [];
  const seen = new Set<string>();
  for (const code of candidateCodes) {
    for (const ref of parsed.get(code) ?? []) {
      const k = `${ref.recordTag}:${ref.fileName}`;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(ref);
      }
    }
  }
  return out;
}

/** Normalizes a BC3 reference filename for case-insensitive matching against a local uploaded file. */
export function normalizedRefFileName(fileName: string): string {
  return basenameOf(fileName).toLowerCase();
}
