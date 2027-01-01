import {
  bc3AttachmentsForConcept,
  normalizedRefFileName,
  parseBc3Attachments,
  type Bc3AttachmentRef
} from './bc3Attachments';
import { extraOf, extraTable, freeKey, type ExtraRow, type ItemAttachment } from './budgetExtras';
import { encodeBase64, parseJpegInfo } from './reportTemplates';
import { conceptOf, type Budget } from './types';

export type { ItemAttachment };

/** Soft per-file limit (10 MB) to keep browser IndexedDB sessions and `.datos5d` archives responsive. */
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** Maximum JPEG payload size accepted directly by `svgToPdf.ts` (512 KB). */
export const MAX_PDF_EMBED_BYTES = 512 * 1024;

const IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp|gif|bmp)$/i;
const IMAGE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp)$/i;

export interface ReportImageAsset {
  id: string;
  name: string;
  caption?: string;
  /** `data:image/jpeg;base64,...` ready for SVG preview and `/DCTDecode` PDF embedding. */
  dataUrl: string;
  widthPx: number;
  heightPx: number;
}

export interface ReportFileAsset {
  id: string;
  name: string;
  caption?: string;
  mimeType: string;
  size: number;
}

export interface ReportConceptAttachments {
  images: ReportImageAsset[];
  files: ReportFileAsset[];
  externalRefs: Bc3AttachmentRef[];
}

export interface Bc3AttachmentMatch {
  ref: Bc3AttachmentRef;
  linked: ItemAttachment | null;
}

export type AddAttachmentInput = {
  name: string;
  blob: Blob;
  caption?: string;
  includeInReport?: boolean;
  bc3Ref?: string;
};

export type AddAttachmentResult =
  | { ok: true; attachment: ItemAttachment; rows: ExtraRow[] }
  | { ok: false; reason: 'empty' | 'tooLarge' };

/** Infers `'image'` vs `'file'` from MIME type and filename extension. */
export function inferAttachmentKind(name: string, mimeType: string): 'image' | 'file' {
  if (IMAGE_MIME_RE.test(mimeType)) return 'image';
  if (IMAGE_EXT_RE.test(name)) return 'image';
  return 'file';
}

/** Attachments stored on a concept (`Budget.extras.attachments[conceptKey]`). */
export function attachmentsOf(budget: Pick<Budget, 'extras'>, conceptKey: string): readonly ItemAttachment[] {
  return extraOf(budget, 'attachments', conceptKey) ?? [];
}

/** Stored binary file entry from `Budget.extras.files[fileKey]`, if present. */
export function attachmentFileOf(
  budget: Pick<Budget, 'extras'>,
  fileKey: string
): { name: string; data: Blob } | undefined {
  return extraOf(budget, 'files', fileKey);
}

/** Total attachment entries across all concepts in the budget. */
export function totalAttachmentsCount(budget: Pick<Budget, 'extras'>): number {
  const table = extraTable(budget, 'attachments');
  let count = 0;
  for (const list of Object.values(table)) count += list.length;
  return count;
}

/** All `fileKey` values currently referenced by any concept in `extras.attachments`. */
export function referencedFileKeys(budget: Pick<Budget, 'extras'>): Set<string> {
  const used = new Set<string>();
  const table = extraTable(budget, 'attachments');
  for (const list of Object.values(table)) {
    for (const att of list) used.add(att.fileKey);
  }
  return used;
}

/** Keys in `extras.files` that are not referenced by any `extras.attachments` row. */
export function orphanFileKeys(budget: Pick<Budget, 'extras'>): string[] {
  const files = extraTable(budget, 'files');
  const used = referencedFileKeys(budget);
  return Object.keys(files).filter((key) => !used.has(key));
}

/** Builds `ExtraRow[]` deleting all unreferenced keys in `extras.files`. */
export function pruneOrphanFileRows(budget: Pick<Budget, 'extras'>): ExtraRow[] {
  return orphanFileKeys(budget).map((key): ExtraRow => ['files', key, null]);
}

/**
 * Prepares `ExtraRow[]` to attach an image or file to a concept (in one atomic undoable `do: 'extras'` edit).
 * Writes the binary payload into `extras.files[fileKey]` and appends metadata to `extras.attachments[conceptKey]`.
 */
export function addAttachmentRows(
  budget: Pick<Budget, 'extras'>,
  conceptKey: string,
  input: AddAttachmentInput
): AddAttachmentResult {
  const cleanName = input.name.trim();
  if (!cleanName || input.blob.size === 0) return { ok: false, reason: 'empty' };
  if (input.blob.size > MAX_ATTACHMENT_BYTES) return { ok: false, reason: 'tooLarge' };

  const filesTable = extraTable(budget, 'files');
  const current = attachmentsOf(budget, conceptKey);
  const existingIds = new Set(current.map((a) => a.id));
  let idNum = current.length + 1;
  while (existingIds.has(`att-${idNum}`)) idNum++;
  const id = `att-${idNum}`;
  const fileKey = freeKey(filesTable, 'f');
  const mimeType = input.blob.type || (inferAttachmentKind(cleanName, '') === 'image' ? 'image/jpeg' : 'application/octet-stream');
  const kind = inferAttachmentKind(cleanName, mimeType);

  const attachment: ItemAttachment = {
    id,
    fileKey,
    name: cleanName,
    mimeType,
    size: input.blob.size,
    kind,
    includeInReport: input.includeInReport !== false,
    ...(input.caption?.trim() ? { caption: input.caption.trim() } : {}),
    ...(input.bc3Ref?.trim() ? { bc3Ref: input.bc3Ref.trim() } : {})
  };

  const rows: ExtraRow[] = [
    ['files', fileKey, { name: cleanName, data: input.blob }],
    ['attachments', conceptKey, [...current, attachment]]
  ];
  return { ok: true, attachment, rows };
}

/** Prepares `ExtraRow[]` to update an attachment's caption or report inclusion flag. */
export function updateAttachmentRows(
  budget: Pick<Budget, 'extras'>,
  conceptKey: string,
  attachmentId: string,
  patch: { caption?: string; includeInReport?: boolean }
): ExtraRow[] {
  const current = attachmentsOf(budget, conceptKey);
  const idx = current.findIndex((a) => a.id === attachmentId);
  if (idx < 0) return [];
  const item = current[idx];
  const nextItem: ItemAttachment = {
    ...item,
    includeInReport: patch.includeInReport ?? item.includeInReport
  };
  if (patch.caption !== undefined) {
    if (patch.caption.trim() === '') delete nextItem.caption;
    else nextItem.caption = patch.caption;
  }
  const nextList = current.map((a, i) => (i === idx ? nextItem : a));
  return [['attachments', conceptKey, nextList]];
}

/**
 * Prepares `ExtraRow[]` to remove an attachment from a concept AND delete its `extras.files` entry
 * whenever no other concept references that `fileKey` (orphan prevention).
 */
export function removeAttachmentRows(
  budget: Pick<Budget, 'extras'>,
  conceptKey: string,
  attachmentId: string
): ExtraRow[] {
  const current = attachmentsOf(budget, conceptKey);
  const target = current.find((a) => a.id === attachmentId);
  if (!target) return [];

  const remaining = current.filter((a) => a.id !== attachmentId);
  const rows: ExtraRow[] = [
    ['attachments', conceptKey, remaining.length > 0 ? remaining : null]
  ];

  // Check if any other attachment (in this concept or any other) still references `target.fileKey`
  let stillUsed = remaining.some((a) => a.fileKey === target.fileKey);
  if (!stillUsed) {
    const all = extraTable(budget, 'attachments');
    for (const [k, list] of Object.entries(all)) {
      if (k === conceptKey) continue;
      if (list.some((a) => a.fileKey === target.fileKey)) {
        stillUsed = true;
        break;
      }
    }
  }
  if (!stillUsed && extraOf(budget, 'files', target.fileKey)) {
    rows.push(['files', target.fileKey, null]);
  }
  return rows;
}

/** Matches external BC3 `~G`/`~F` references for a concept against already-attached local files. */
export function matchBc3Attachments(budget: Budget, conceptKey: string): Bc3AttachmentMatch[] {
  const refs = bc3AttachmentsForConcept(budget, conceptKey);
  if (refs.length === 0) return [];
  const local = attachmentsOf(budget, conceptKey);
  return refs.map((ref) => {
    const refBase = normalizedRefFileName(ref.fileName);
    const linked =
      local.find((a) => a.bc3Ref === ref.fileName) ??
      local.find((a) => normalizedRefFileName(a.name) === refBase) ??
      null;
    return { ref, linked };
  });
}

/** Whether the camera says that the photo has to be turned to look at it. A PDF does not read that. */
function isTurned(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff; at += 2 + view.getUint16(at + 2)) {
    if (bytes[at + 1] === 0xda) return false;
    // The segment of the camera: 'Exif', and a TIFF with its first directory.
    if (bytes[at + 1] !== 0xe1 || at + 18 > bytes.length || view.getUint32(at + 4) !== 0x45786966) continue;
    const tiff = at + 10;
    const little = bytes[tiff] === 0x49;
    const directory = tiff + view.getUint32(tiff + 4, little);
    if (directory + 2 > bytes.length) return false;
    for (let i = 0, entry = directory + 2; i < view.getUint16(directory, little) && entry + 12 <= bytes.length; i++, entry += 12) {
      if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little) > 1;
    }
    return false;
  }
  return false;
}

/** Pure JS JPEG byte decoder -> data URL + pixel dimensions when valid and ≤ `MAX_PDF_EMBED_BYTES`. */
export function jpegBytesToReportImage(
  bytes: Uint8Array
): { dataUrl: string; widthPx: number; heightPx: number } | null {
  if (bytes.length < 4 || bytes.length > MAX_PDF_EMBED_BYTES) return null;
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const dims = parseJpegInfo(bytes);
  if (!dims || isTurned(bytes)) return null;
  return {
    dataUrl: `data:image/jpeg;base64,${encodeBase64(bytes)}`,
    widthPx: dims.width,
    heightPx: dims.height
  };
}

export type ImageTranscoder = (
  blob: Blob
) => Promise<{ dataUrl: string; widthPx: number; heightPx: number } | null>;

/**
 * Collects all report-eligible images, file listings, and BC3 external references by concept key.
 * Pure JPEG blobs ≤ 512 KB work without a DOM; PNG/WebP or larger JPEGs use the optional browser
 * canvas `transcodeImage` callback to produce compact JPEG thumbnails for PDF embedding.
 */
export async function prepareReportAttachments(
  budget: Budget,
  transcodeImage?: ImageTranscoder
): Promise<Record<string, ReportConceptAttachments>> {
  // Without the names that every object has, which a code may be.
  const result: Record<string, ReportConceptAttachments> = Object.create(null);
  const ensure = (key: string): ReportConceptAttachments => {
    let bucket = result[key];
    if (!bucket) {
      bucket = { images: [], files: [], externalRefs: [] };
      result[key] = bucket;
    }
    return bucket;
  };

  // 1. Local attachments stored in `Budget.extras.attachments` + `files`
  const attTable = extraTable(budget, 'attachments');
  for (const [conceptKey, list] of Object.entries(attTable)) {
    for (const att of list) {
      if (!att.includeInReport) continue;
      if (att.kind === 'image') {
        const fileEntry = attachmentFileOf(budget, att.fileKey);
        if (fileEntry) {
          const bytes = new Uint8Array(await fileEntry.data.arrayBuffer());
          let asset = jpegBytesToReportImage(bytes);
          if (!asset && transcodeImage) {
            asset = await transcodeImage(fileEntry.data);
          }
          if (asset) {
            ensure(conceptKey).images.push({
              id: att.id,
              name: att.name,
              caption: att.caption,
              ...asset
            });
            continue;
          }
        }
      }
      // Non-image files (or images that could not be transcoded) are still listed as attached documents
      ensure(conceptKey).files.push({
        id: att.id,
        name: att.name,
        caption: att.caption,
        mimeType: att.mimeType,
        size: att.size
      });
    }
  }

  // 2. External BC3 `~G`/`~F` references (unlinked ones noted in reports)
  if (budget.rawRecords.length > 0) {
    const parsed = parseBc3Attachments(budget.rawRecords, budget.header.baseUrl);
    if (parsed.size > 0) {
      for (const conceptKey of Object.keys(budget.concepts)) {
        const concept = conceptOf(budget, conceptKey);
        if (!concept) continue;
        const codes = [concept.code, ...(concept.aliases ?? [])].map((c) => c.trim().replace(/#+$/, ''));
        const local = attachmentsOf(budget, conceptKey);
        for (const code of codes) {
          for (const ref of parsed.get(code) ?? []) {
            const refBase = normalizedRefFileName(ref.fileName);
            const alreadyLinked = local.some(
              (a) => a.bc3Ref === ref.fileName || normalizedRefFileName(a.name) === refBase
            );
            if (!alreadyLinked) {
              ensure(conceptKey).externalRefs.push(ref);
            }
          }
        }
      }
    }
  }

  return result;
}
