import { conceptOf, type Budget } from './types';

export type Bc3AttachmentKind = 'image' | 'drawing' | 'document' | 'other';

export interface Bc3AttachmentRef {
  /** Bare concept code as written in the `~G` or `~F` record. */
  conceptCode: string;
  /** Source BC3 record tag (`G` for graphic files, `F` for attached files). */
  recordTag: 'G' | 'F';
  /** Filename or relative path as written in the BC3 record. */
  fileName: string;
  /** Optional FIEBDC-3 `~F` numeric type code (e.g. '1' image, '2' detail, '4' datasheet). */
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

function inferKind(fileName: string, recordTag: 'G' | 'F', typeCode?: string): Bc3AttachmentKind {
  if (IMAGE_EXT_RE.test(fileName)) return 'image';
  if (DRAWING_EXT_RE.test(fileName)) return 'drawing';
  if (DOC_EXT_RE.test(fileName)) return 'document';
  if (recordTag === 'G') return 'image';
  if (typeCode === '1') return 'image';
  if (typeCode === '2' || typeCode === '3') return 'drawing';
  if (typeCode === '4' || typeCode === '5') return 'document';
  return 'other';
}

function resolveUrl(fileName: string, baseUrl: string): string | undefined {
  const trimmed = fileName.trim();
  if (HTTP_URL_RE.test(trimmed)) return trimmed;
  const base = baseUrl.trim();
  if (!base || !HTTP_URL_RE.test(base)) return undefined;
  const normalizedBase = base.endsWith('/') ? base : `${base}/`;
  const normalizedRel = trimmed.replace(/^[/\\]+/, '').replace(/\\/g, '/');
  try {
    return new URL(normalizedRel, normalizedBase).toString();
  } catch {
    return undefined;
  }
}

function basenameOf(fileName: string): string {
  const clean = fileName.trim().replace(/\\/g, '/');
  const idx = clean.lastIndexOf('/');
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

/**
 * Parses `~G` (graphic files) and `~F` (attached files) records stored verbatim in `budget.rawRecords`.
 * Never mutates `rawRecords`, so BC3 export preserves every original record losslessly.
 */
export function parseBc3Attachments(
  rawRecords: readonly string[],
  baseUrl = ''
): Map<string, Bc3AttachmentRef[]> {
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

    if (tag === 'G') {
      // ~G|CODE|file1\file2\...|
      const files = (fields[2] ?? '').split('\\').map((s) => s.trim()).filter(Boolean);
      for (const fileName of files) {
        pushRef({
          conceptCode,
          recordTag: 'G',
          fileName,
          kind: inferKind(fileName, 'G'),
          url: resolveUrl(fileName, baseUrl)
        });
      }
      continue;
    }

    // ~F|CODE|TYPE\FILE1\FILE2\...\DESC\...|  OR  ~F|CODE|TYPE\FILE1|DESC|
    const groups = fields.slice(2).filter((f) => f.trim() !== '');
    if (groups.length === 0) continue;

    // FIEBDC-3/2007+ can list multiple pipe-separated triplets or one backslash group
    for (let i = 0; i < groups.length; i++) {
      const cells = groups[i].split('\\').map((s) => s.trim());
      if (cells.every((c) => c === '')) continue;

      let typeCode: string | undefined;
      let startIdx = 0;
      if (/^\d{1,2}$/.test(cells[0] ?? '')) {
        typeCode = cells[0];
        startIdx = 1;
      }

      const rest = cells.slice(startIdx).filter(Boolean);
      if (rest.length === 0) continue;

      // Distinguish filenames (contain '.' or '/' or '\' or http) from trailing free-text description
      const looksLikeFile = (token: string) =>
        HTTP_URL_RE.test(token) || /[./\\]/.test(token) || token.includes(':');

      const fileTokens: string[] = [];
      const descTokens: string[] = [];
      for (const token of rest) {
        if (fileTokens.length === 0 || looksLikeFile(token)) fileTokens.push(token);
        else descTokens.push(token);
      }

      // If the next pipe field is a plain text description (no file token and not starting with a type digit), attach it
      let nextFieldDesc = '';
      if (i + 1 < groups.length) {
        const nextCells = groups[i + 1].split('\\').map((s) => s.trim()).filter(Boolean);
        if (nextCells.length === 1 && !looksLikeFile(nextCells[0]) && !/^\d{1,2}$/.test(nextCells[0])) {
          nextFieldDesc = nextCells[0];
          i++;
        }
      }

      const description = [...descTokens, ...(nextFieldDesc ? [nextFieldDesc] : [])].join(' · ') || undefined;
      for (const fileName of fileTokens) {
        pushRef({
          conceptCode,
          recordTag: 'F',
          fileName,
          typeCode,
          description,
          kind: inferKind(fileName, 'F', typeCode),
          url: resolveUrl(fileName, baseUrl)
        });
      }
    }
  }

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
