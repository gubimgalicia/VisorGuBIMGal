/**
 * Pure TypeScript zero-dependency PDF plan reader and DWG header inspector for A10.
 *
 * PDF support:
 * - Reads `/Type /Page` objects, `/MediaBox` / `/CropBox` (in PDF points, 1 pt = 1/72 in = 0.352778 mm).
 * - Decompresses `/FlateDecode` streams using built-in `DecompressionStream('deflate')` (browser & Node 18+).
 * - Extracts 2D vector paths (`m`, `l`, `re`, `c`, `v`, `y`, `h`, `S`, `s`, `f`, `F`, `f*`, `B`, `cm`, `q`, `Q`)
 *   and `/Form` XObjects as measurable, snappable `PlanVectorEntity` items.
 * - Extracts embedded `/Subtype /Image` XObjects (`/DCTDecode` JPEG bytes or `/FlateDecode` RGB/Gray pixels)
 *   for scanned architectural plans.
 * - Explicitly detects `/Encrypt` (password-protected PDFs) and unsupported image codecs.
 *
 * DWG support:
 * - Detects binary AutoCAD DWG version header (`AC1009`..`AC1032`) and distinguishes misnamed ASCII DXF.
 */

import type { PlanBounds, PlanPoint, PlanVectorEntity } from './dxfPlanReader';

export interface PdfEmbeddedImage {
  /** Destination rectangle in PDF page coordinates (points, origin bottom-left). */
  x: number;
  y: number;
  width: number;
  height: number;
  pixelWidth: number;
  pixelHeight: number;
  /** Either JPEG bytes (for `/DCTDecode`) or raw RGBA pixels (for `/FlateDecode`). */
  format: 'jpeg' | 'rgba';
  bytes: Uint8Array;
  /** Where its unit square goes in the page: an image may be turned or mirrored. */
  matrix: readonly [number, number, number, number, number, number];
}

/** The size of a canvas that covers the rectangle of the image, and the transform that draws the pixels in it as the page has them. */
export function imageOnCanvas({ x, y, width, height, pixelWidth, pixelHeight, matrix }: Omit<PdfEmbeddedImage, 'format' | 'bytes'>): {
  width: number;
  height: number;
  transform: [number, number, number, number, number, number];
} {
  const [a, b, c, d, e, f] = matrix;
  const [w, h] = Math.abs(b) > Math.abs(a) ? [pixelHeight, pixelWidth] : [pixelWidth, pixelHeight];
  const sx = w / width;
  const sy = h / height;
  return {
    width: w,
    height: h,
    transform: [(a / pixelWidth) * sx, (-b / pixelWidth) * sy, (-c / pixelHeight) * sx, (d / pixelHeight) * sy, (c + e - x) * sx, (y + height - d - f) * sy]
  };
}

export interface ParsedPdfPage {
  pageNumber: number;
  /** Page dimensions in PDF points (1 pt = 1/72 in). */
  widthPt: number;
  heightPt: number;
  bounds: PlanBounds;
  entities: readonly PlanVectorEntity[];
  images: readonly PdfEmbeddedImage[];
  warnings: readonly string[];
}

export interface ParsedPdfPlan {
  pages: readonly ParsedPdfPage[];
  encrypted: boolean;
  warnings: readonly string[];
}

export interface DwgInspection {
  isBinaryDwg: boolean;
  isAsciiDxf: boolean;
  versionCode: string;
  versionLabel: string;
}

const DWG_VERSIONS: Record<string, string> = {
  AC1006: 'R10',
  AC1009: 'R11/R12',
  AC1012: 'R13',
  AC1014: 'R14',
  AC1015: '2000',
  AC1018: '2004',
  AC1021: '2007',
  AC1024: '2010',
  AC1027: '2013',
  AC1032: '2018+'
};

/** Inspects the header bytes of a `.dwg` file to detect its binary AutoCAD version or misnamed ASCII DXF. */
export function inspectDwgBytes(bytes: Uint8Array): DwgInspection {
  const head = latin1(bytes.subarray(0, Math.min(256, bytes.length)));
  const sig = head.slice(0, 6);
  if (/^AC10\d\d$/.test(sig)) {
    return {
      isBinaryDwg: true,
      isAsciiDxf: false,
      versionCode: sig,
      versionLabel: DWG_VERSIONS[sig] ?? sig
    };
  }
  if (/^\s*0\r?\n\s*SECTION\b/i.test(head)) {
    return { isBinaryDwg: false, isAsciiDxf: true, versionCode: 'DXF', versionLabel: 'DXF' };
  }
  return { isBinaryDwg: false, isAsciiDxf: false, versionCode: '', versionLabel: '' };
}

function latin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + chunk)));
  }
  return out;
}

async function inflateBytes(compressed: Uint8Array): Promise<Uint8Array | null> {
  const tryFormat = async (fmt: 'deflate' | 'deflate-raw'): Promise<Uint8Array | null> => {
    try {
      if (typeof DecompressionStream === 'undefined') return null;
      const ds = new DecompressionStream(fmt);
      const writer = ds.writable.getWriter();
      const copy = new Uint8Array(compressed.byteLength);
      copy.set(compressed);
      void writer.write(copy).then(() => writer.close()).catch(() => {});
      const reader = ds.readable.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.byteLength;
      }
      const res = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        res.set(c, offset);
        offset += c.byteLength;
      }
      return res;
    } catch {
      return null;
    }
  };
  return (await tryFormat('deflate')) ?? (await tryFormat('deflate-raw'));
}

interface PdfRawObject {
  id: number;
  dict: string;
  stream?: Uint8Array;
}

/** The length of a stream: written there, or in another object. */
function statedLength(dict: string, numberAt: (id: string) => number | undefined): number | null {
  const m = /\/Length\s+(\d+)(?:\s+(\d+)\s+R\b)?/.exec(dict);
  if (!m) return null;
  if (m[2] === undefined) return Number(m[1]);
  return numberAt(`${Number(m[1])} ${Number(m[2])}`) ?? null;
}

/** Extracts indirect `N G obj ... endobj` definitions from a PDF byte buffer. */
function parsePdfObjects(bytes: Uint8Array): Map<number, PdfRawObject> {
  const text = latin1(bytes);
  const objects = new Map<number, PdfRawObject>();
  /** The objects that are only a number. All are found at once: a file may have thousands of streams that ask for theirs. */
  let numbers: Map<string, number> | undefined;
  const numberAt = (id: string): number | undefined => {
    if (!numbers) {
      numbers = new Map();
      for (const [, n, generation, value] of text.matchAll(/(\d+)\s+(\d+)\s+obj\s+(\d+)\s+endobj/g)) {
        const key = `${Number(n)} ${Number(generation)}`;
        if (!numbers.has(key)) numbers.set(key, Number(value));
      }
    }
    return numbers.get(id);
  };
  const objRe = /(\d+)\s+\d+\s+obj\b/g;
  let match: RegExpExecArray | null;

  while ((match = objRe.exec(text)) !== null) {
    const id = Number(match[1]);
    const bodyStart = match.index + match[0].length;
    let endObjIdx = text.indexOf('endobj', bodyStart);
    if (endObjIdx < 0) break;

    const streamIdx = text.indexOf('stream', bodyStart);
    if (streamIdx >= 0 && streamIdx < endObjIdx) {
      const dict = text.slice(bodyStart, streamIdx).trim();
      let dataStart = streamIdx + 6;
      if (bytes[dataStart] === 0x0d && bytes[dataStart + 1] === 0x0a) dataStart += 2;
      else if (bytes[dataStart] === 0x0a || bytes[dataStart] === 0x0d) dataStart += 1;
      const stated = statedLength(dict, numberAt);
      let dataEnd: number;
      if (stated !== null && /^\s*endstream/.test(text.slice(dataStart + stated, dataStart + stated + 20))) {
        dataEnd = dataStart + stated;
        // The data may have that word inside.
        endObjIdx = text.indexOf('endobj', dataEnd);
        if (endObjIdx < 0) endObjIdx = text.length;
      } else {
        const endStreamIdx = text.lastIndexOf('endstream', endObjIdx);
        dataEnd = endStreamIdx >= dataStart ? endStreamIdx : endObjIdx;
        // Only one line break is not of the data.
        if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0a) dataEnd--;
        if (dataEnd > dataStart && bytes[dataEnd - 1] === 0x0d) dataEnd--;
      }
      objects.set(id, { id, dict, stream: bytes.subarray(dataStart, dataEnd) });
    } else {
      objects.set(id, { id, dict: text.slice(bodyStart, endObjIdx).trim() });
    }
    objRe.lastIndex = endObjIdx + 6;
  }
  return objects;
}

/** Those of a compressed file: several objects in one stream. */
async function readObjectStreams(objects: Map<number, PdfRawObject>): Promise<void> {
  for (const holder of [...objects.values()]) {
    if (!/\/Type\s*\/ObjStm\b/.test(holder.dict)) continue;
    const decoded = await decodeStream(holder);
    const first = getNumberForKey(holder.dict, 'First');
    if (!decoded || first === null) continue;
    const text = latin1(decoded);
    const numbers = text.slice(0, first).trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < numbers.length; i += 2) {
      const end = numbers[i + 3] === undefined ? undefined : first + numbers[i + 3];
      if (!objects.has(numbers[i])) objects.set(numbers[i], { id: numbers[i], dict: text.slice(first + numbers[i + 1], end).trim() });
    }
  }
}

/** The pages in their order. Each one with what it takes from the nodes above it. */
function pagesOf(objects: Map<number, PdfRawObject>): PdfRawObject[] {
  const isPage = (dict: string) => /\/Type\s*\/Page\b(?!s\b)/.test(dict);
  const pages: PdfRawObject[] = [];
  const seen = new Set<number>();
  const visit = (id: number, above: string) => {
    const node = objects.get(id);
    if (!node || seen.has(id)) return;
    seen.add(id);
    // The first one that is found is the nearest.
    if (isPage(node.dict)) return void pages.push({ ...node, dict: `${node.dict}\n${above}` });
    const kids = /\/Kids\s*\[([^\]]*)\]/.exec(node.dict)?.[1] ?? '';
    const own = [/\/(?:MediaBox|CropBox)\s*\[[^\]]*\]/g, /\/Resources\s+\d+\s+\d+\s+R\b/g, /\/Rotate\s+-?\d+/g].flatMap((re) => node.dict.match(re) ?? []);
    for (const kid of getRefs(kids)) visit(kid, `${own.join('\n')}\n${above}`);
  };
  for (const { id, dict } of objects.values()) if (/\/Type\s*\/Pages\b/.test(dict) && !/\/Parent\b/.test(dict)) visit(id, '');
  return pages.length > 0 ? pages : [...objects.values()].filter((o) => isPage(o.dict));
}

function getBox(dict: string, key: 'MediaBox' | 'CropBox'): [number, number, number, number] | null {
  const m = new RegExp(`/${key}\\s*\\[\\s*([^\\]]+)\\]`).exec(dict);
  if (!m) return null;
  const nums = m[1].trim().split(/\s+/).map(Number);
  if (nums.length >= 4 && nums.every(Number.isFinite)) {
    return [nums[0], nums[1], nums[2], nums[3]];
  }
  return null;
}

function getRefs(text: string): number[] {
  const out: number[] = [];
  const re = /(\d+)\s+\d+\s+R\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) out.push(Number(m[1]));
  return out;
}

function getRefForKey(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R\\b`).exec(dict);
  return m ? Number(m[1]) : null;
}

function getNumberForKey(dict: string, key: string): number | null {
  const m = new RegExp(`/${key}\\s+([-+]?\\d+(?:\\.\\d+)?)\\b`).exec(dict);
  return m ? Number(m[1]) : null;
}

function parseXObjectMap(dict: string, objects: Map<number, PdfRawObject>): Map<string, number> {
  const map = new Map<string, number>();
  let resDict = dict;
  const resRef = getRefForKey(dict, 'Resources');
  if (resRef !== null) resDict = objects.get(resRef)?.dict ?? resDict;

  let xobjSection = '';
  const xobjRef = getRefForKey(resDict, 'XObject');
  if (xobjRef !== null) {
    xobjSection = objects.get(xobjRef)?.dict ?? '';
  } else {
    const inline = /\/XObject\s*<<([\s\S]*?)>>/.exec(resDict);
    if (inline) xobjSection = inline[1];
  }

  const re = /\/([A-Za-z0-9_.-]+)\s+(\d+)\s+\d+\s+R\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xobjSection)) !== null) {
    map.set(m[1], Number(m[2]));
  }
  return map;
}

async function decodeStream(obj: PdfRawObject): Promise<Uint8Array | null> {
  if (!obj.stream) return null;
  if (/\/Filter\s*(?:\[\s*)?\/FlateDecode\b/.test(obj.dict)) {
    return inflateBytes(obj.stream);
  }
  if (/\/Filter\b/.test(obj.dict)) {
    return null;
  }
  return obj.stream;
}

interface PixelFormat {
  channels: number;
  bits: number;
  /** In an image of grays, 0 is white. */
  inverted: boolean;
}

/** How its pixels are written. Null: in a way that is not read here. */
function pixelFormatOf(dict: string, objects: Map<number, PdfRawObject>): PixelFormat | null {
  const isMask = /\/ImageMask\s+true\b/.test(dict);
  const bits = isMask ? 1 : (getNumberForKey(dict, 'BitsPerComponent') ?? 8);
  if (![1, 2, 4, 8].includes(bits)) return null;
  const ref = getRefForKey(dict, 'ColorSpace');
  const space = ref !== null ? (objects.get(ref)?.dict ?? '') : (/\/ColorSpace\s*(\/\w+|\[[\s\S]*)/.exec(dict)?.[1] ?? '');
  const isIndexed = /^\s*\[?\s*\/(?:Indexed|I)\b/.test(space);
  const icc = /^\s*\[\s*\/ICCBased\s+(\d+)\s+\d+\s+R/.exec(space)?.[1];
  const channels = isMask || /^\s*\[?\s*\/(?:DeviceGray|CalGray|G)\b/.test(space) ? 1
    : isIndexed ? null
    : /^\s*\[?\s*\/(?:DeviceRGB|CalRGB|RGB)\b/.test(space) ? 3
    : icc ? getNumberForKey(objects.get(Number(icc))?.dict ?? '', 'N')
    : null;
  return channels === 1 || channels === 3 ? { channels, bits, inverted: /\/Decode\s*\[\s*1(?:\.0*)?\s+0/.test(dict) } : null;
}

/** Takes off the filter that says each row by the one above. Null: it is another filter, or data is missing. */
function withoutPredictor(data: Uint8Array, dict: string, rowBytes: number, pixelBytes: number, height: number): Uint8Array | null {
  const predictor = getNumberForKey(dict, 'Predictor') ?? 1;
  if (predictor === 1) return data.length >= rowBytes * height ? data : null;
  if (predictor < 10 || data.length < (rowBytes + 1) * height) return null;
  const out = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const kind = data[y * (rowBytes + 1)];
    for (let x = 0; x < rowBytes; x++) {
      const at = y * rowBytes + x;
      const left = x >= pixelBytes ? out[at - pixelBytes] : 0;
      const up = y > 0 ? out[at - rowBytes] : 0;
      const corner = x >= pixelBytes && y > 0 ? out[at - rowBytes - pixelBytes] : 0;
      let guess = 0;
      if (kind === 1) guess = left;
      else if (kind === 2) guess = up;
      else if (kind === 3) guess = (left + up) >> 1;
      else if (kind === 4) {
        const p = left + up - corner;
        const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[at] = data[y * (rowBytes + 1) + 1 + x] + guess;
    }
  }
  return out;
}

function pixelsToRgba(data: Uint8Array, dict: string, format: PixelFormat, width: number, height: number): Uint8Array | null {
  const { channels, bits, inverted } = format;
  const rowBytes = Math.ceil((width * channels * bits) / 8);
  const rows = withoutPredictor(data, dict, rowBytes, Math.max(1, (channels * bits) >> 3), height);
  if (!rows) return null;
  const top = (1 << bits) - 1;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const to = (y * width + x) * 4;
      for (let k = 0; k < 3; k++) {
        const sample = x * channels + (channels === 3 ? k : 0);
        const bit = sample * bits;
        const raw = (rows[y * rowBytes + (bit >> 3)] >> (8 - bits - (bit & 7))) & top;
        rgba[to + k] = ((inverted ? top - raw : raw) * 255) / top;
      }
      rgba[to + 3] = 255;
    }
  }
  return rgba;
}

type Matrix6 = [number, number, number, number, number, number];
const ID_MAT: Matrix6 = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5]
  ];
}

/** A form may have a scale of its own. */
function formMatrix(ctm: Matrix6, dict: string): Matrix6 {
  const own = /\/Matrix\s*\[\s*([^\]]+)\]/.exec(dict)?.[1].trim().split(/\s+/).map(Number);
  return own?.length === 6 && own.every(Number.isFinite) ? mulMat(ctm, own as Matrix6) : ctm;
}

function applyMat(m: Matrix6, x: number, y: number): PlanPoint {
  return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

function shoelaceAbs(pts: readonly PlanPoint[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) * 0.5;
}

function polyLen(pts: readonly PlanPoint[], closed: boolean): number {
  let sum = 0;
  for (let i = 1; i < pts.length; i++) sum += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  if (closed && pts.length >= 2) {
    sum += Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y);
  }
  return sum;
}

function tokenizePdfStream(content: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = content.length;
  while (i < n) {
    const ch = content[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++;
      continue;
    }
    if (ch === '(') {
      let depth = 1;
      i++;
      while (i < n && depth > 0) {
        if (content[i] === '\\') i += 2;
        else {
          if (content[i] === '(') depth++;
          else if (content[i] === ')') depth--;
          i++;
        }
      }
      tokens.push('""');
      continue;
    }
    if (ch === '<') {
      if (content[i + 1] === '<') { i += 2; tokens.push('<<'); continue; }
      while (i < n && content[i] !== '>') i++;
      i++;
      tokens.push('""');
      continue;
    }
    if (ch === '>' && content[i + 1] === '>') { i += 2; tokens.push('>>'); continue; }
    if (ch === '[' || ch === ']') { tokens.push(ch); i++; continue; }
    if (ch === '/') {
      const start = i++;
      while (i < n && !/[\s()<>[\]{}/%]/.test(content[i])) i++;
      tokens.push(content.slice(start, i));
      continue;
    }
    const start = i;
    while (i < n && !/[\s()<>[\]{}/%]/.test(content[i])) i++;
    // A brace alone is no word of a drawing.
    if (i === start) i++;
    const word = content.slice(start, i);
    if (word === 'ID') {
      // The pixels of an image that is written here are not commands.
      const end = /\sEI(?=\s|$)/g;
      end.lastIndex = i;
      i = end.exec(content) ? end.lastIndex : n;
      continue;
    }
    tokens.push(word);
  }
  return tokens;
}

async function interpretContentStream(
  content: string,
  initialMat: Matrix6,
  xobjects: Map<string, number>,
  objects: Map<number, PdfRawObject>,
  entities: PlanVectorEntity[],
  images: PdfEmbeddedImage[],
  warnings: string[],
  depth: number
): Promise<void> {
  if (depth > 4) return;
  const tokens = tokenizePdfStream(content);
  const stack: string[] = [];
  const matStack: Matrix6[] = [];
  let ctm: Matrix6 = [...initialMat];
  let strokeColor = '#334155';
  let subPaths: Array<{ pts: PlanPoint[]; closed: boolean }> = [];
  let curPts: PlanPoint[] = [];

  const popNum = (): number => Number(stack.pop() ?? 0);
  const popPoint = (): [number, number] => {
    const y = popNum();
    return [popNum(), y];
  };

  /** `s` and `b` close the last one only. */
  const flushPath = (closeCurrent: boolean) => {
    if (curPts.length >= 2) {
      subPaths.push({ pts: curPts, closed: closeCurrent });
    }
    curPts = [];
    for (const sp of subPaths) {
      if (sp.pts.length < 2) continue;
      const { closed } = sp;
      const length = polyLen(sp.pts, closed);
      if (length < 1e-4) continue;
      entities.push({
        id: `pdf-${entities.length + 1}`,
        kind: closed ? 'polygon' : sp.pts.length === 2 ? 'line' : 'polyline',
        layer: 'PDF',
        color: strokeColor,
        points: sp.pts,
        closed,
        length,
        area: closed ? shoelaceAbs(sp.pts) : 0
      });
    }
    subPaths = [];
  };

  for (const tok of tokens) {
    // Numbers, names, strings, array delimiters push onto operand stack
    if (
      /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(tok) ||
      tok.startsWith('/') ||
      tok === '""' ||
      tok === '[' ||
      tok === ']' ||
      tok === '<<' ||
      tok === '>>'
    ) {
      stack.push(tok);
      continue;
    }

    switch (tok) {
      case 'q':
        matStack.push([...ctm]);
        stack.length = 0;
        break;
      case 'Q':
        ctm = matStack.pop() ?? [...initialMat];
        stack.length = 0;
        break;
      case 'cm': {
        const f = popNum();
        const e = popNum();
        const d = popNum();
        const c = popNum();
        const b = popNum();
        const a = popNum();
        ctm = mulMat(ctm, [a, b, c, d, e, f]);
        stack.length = 0;
        break;
      }
      case 'RG':
      case 'rg': {
        const b = Math.round(Math.max(0, Math.min(1, popNum())) * 255);
        const g = Math.round(Math.max(0, Math.min(1, popNum())) * 255);
        const r = Math.round(Math.max(0, Math.min(1, popNum())) * 255);
        strokeColor = `rgb(${r},${g},${b})`;
        stack.length = 0;
        break;
      }
      case 'G':
      case 'g': {
        const g = Math.round(Math.max(0, Math.min(1, popNum())) * 255);
        strokeColor = `rgb(${g},${g},${g})`;
        stack.length = 0;
        break;
      }
      case 'm': {
        if (curPts.length >= 2) subPaths.push({ pts: curPts, closed: false });
        const y = popNum();
        const x = popNum();
        curPts = [applyMat(ctm, x, y)];
        stack.length = 0;
        break;
      }
      case 'l': {
        const y = popNum();
        const x = popNum();
        curPts.push(applyMat(ctm, x, y));
        stack.length = 0;
        break;
      }
      case 'c':
      case 'v':
      case 'y': {
        const p3 = applyMat(ctm, ...popPoint());
        const second = tok === 'y' ? p3 : applyMat(ctm, ...popPoint());
        const p0 = curPts.at(-1) ?? second;
        const p1 = tok === 'v' ? p0 : applyMat(ctm, ...popPoint());
        const steps = 16;
        for (let k = 1; k <= steps; k++) {
          const t = k / steps;
          const u = 1 - t;
          curPts.push({
            x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * second.x + t * t * t * p3.x,
            y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * second.y + t * t * t * p3.y
          });
        }
        stack.length = 0;
        break;
      }
      case 're': {
        if (curPts.length >= 2) subPaths.push({ pts: curPts, closed: false });
        curPts = [];
        const h = popNum();
        const w = popNum();
        const y = popNum();
        const x = popNum();
        subPaths.push({
          pts: [
            applyMat(ctm, x, y),
            applyMat(ctm, x + w, y),
            applyMat(ctm, x + w, y + h),
            applyMat(ctm, x, y + h)
          ],
          closed: true
        });
        stack.length = 0;
        break;
      }
      case 'h':
        if (curPts.length >= 2) subPaths.push({ pts: curPts, closed: true });
        // What comes after goes on from where it began.
        curPts = curPts.slice(0, 1);
        stack.length = 0;
        break;
      case 'S':
      case 'f':
      case 'F':
      case 'f*':
      case 'B':
      case 'B*':
        flushPath(false);
        stack.length = 0;
        break;
      case 's':
      case 'b':
      case 'b*':
        flushPath(true);
        stack.length = 0;
        break;
      case 'n':
        subPaths = [];
        curPts = [];
        stack.length = 0;
        break;
      case 'Do': {
        const rawName = stack.pop() ?? '';
        stack.length = 0;
        const name = rawName.startsWith('/') ? rawName.slice(1) : rawName;
        const objId = xobjects.get(name);
        if (objId === undefined) break;
        const obj = objects.get(objId);
        if (!obj || !obj.stream) break;
        if (/\/Subtype\s*\/Form\b/.test(obj.dict)) {
          const decoded = await decodeStream(obj);
          if (!decoded) warnings.push('unreadableStream');
          else {
            const subXobjs = parseXObjectMap(obj.dict, objects);
            await interpretContentStream(
              latin1(decoded),
              formMatrix(ctm, obj.dict),
              subXobjs.size > 0 ? subXobjs : xobjects,
              objects,
              entities,
              images,
              warnings,
              depth + 1
            );
          }
        } else if (/\/Subtype\s*\/Image\b/.test(obj.dict)) {
          const pixelWidth = getNumberForKey(obj.dict, 'Width') ?? 0;
          const pixelHeight = getNumberForKey(obj.dict, 'Height') ?? 0;
          const corners = [applyMat(ctm, 0, 0), applyMat(ctm, 1, 0), applyMat(ctm, 0, 1), applyMat(ctm, 1, 1)];
          const x = Math.min(...corners.map((p) => p.x));
          const y = Math.min(...corners.map((p) => p.y));
          const width = Math.max(...corners.map((p) => p.x)) - x;
          const height = Math.max(...corners.map((p) => p.y)) - y;
          const matrix: Matrix6 = [...ctm];
          if (width <= 0 || height <= 0 || pixelWidth <= 0 || pixelHeight <= 0) break;

          if (/\/DCTDecode\b/.test(obj.dict)) {
            images.push({ x, y, width, height, pixelWidth, pixelHeight, format: 'jpeg', bytes: obj.stream, matrix });
          } else if (/\/FlateDecode\b/.test(obj.dict) || !/\/Filter\b/.test(obj.dict)) {
            const rawPixels = /\/FlateDecode\b/.test(obj.dict) ? await inflateBytes(obj.stream) : obj.stream;
            const pixels = pixelFormatOf(obj.dict, objects);
            const rgba = rawPixels && pixels ? pixelsToRgba(rawPixels, obj.dict, pixels, pixelWidth, pixelHeight) : null;
            if (rgba) images.push({ x, y, width, height, pixelWidth, pixelHeight, format: 'rgba', bytes: rgba, matrix });
            else warnings.push('unsupportedImageCodec');
          } else {
            warnings.push('unsupportedImageCodec');
          }
        }
        break;
      }
      default:
        stack.length = 0;
        break;
    }
  }
}

/**
 * Parses a PDF file into measurable vector paths and embedded raster images per page.
 * Works fully offline in browser and Node with zero external libraries.
 */
export async function parsePdfPlan(bytes: Uint8Array): Promise<ParsedPdfPlan> {
  const head = latin1(bytes.subarray(0, Math.min(32, bytes.length)));
  if (!head.includes('%PDF-')) {
    return { pages: [], encrypted: false, warnings: ['notPdf'] };
  }
  const fullText = latin1(bytes);
  const encrypted = /\/Encrypt\s+\d+\s+\d+\s+R\b|\/Encrypt\s*<</.test(fullText);
  if (encrypted) {
    return { pages: [], encrypted: true, warnings: ['encrypted'] };
  }

  const objects = parsePdfObjects(bytes);
  await readObjectStreams(objects);
  const pageObjs = pagesOf(objects);

  if (pageObjs.length === 0) {
    return { pages: [], encrypted: false, warnings: ['noPages'] };
  }

  // Inherit default MediaBox from /Pages parent if a page omits its own
  let defaultBox: [number, number, number, number] = [0, 0, 595.28, 841.89];
  for (const obj of objects.values()) {
    if (/\/Type\s*\/Pages\b/.test(obj.dict)) {
      const box = getBox(obj.dict, 'MediaBox');
      if (box) {
        defaultBox = box;
        break;
      }
    }
  }

  const pages: ParsedPdfPage[] = [];
  const globalWarnings: string[] = [];

  for (let idx = 0; idx < pageObjs.length; idx++) {
    const pObj = pageObjs[idx];
    const box = getBox(pObj.dict, 'CropBox') ?? getBox(pObj.dict, 'MediaBox') ?? defaultBox;
    const [bx0, by0, bx1, by1] = box;
    // Large sheets may have a unit of their own.
    const unit = getNumberForKey(pObj.dict, 'UserUnit') || 1;
    const ownWidth = Math.max(1, Math.abs(bx1 - bx0) * unit);
    const ownHeight = Math.max(1, Math.abs(by1 - by0) * unit);
    const turn = (((getNumberForKey(pObj.dict, 'Rotate') ?? 0) % 360) + 360) % 360;
    const [widthPt, heightPt] = turn === 90 || turn === 270 ? [ownHeight, ownWidth] : [ownWidth, ownHeight];

    // Collect /Contents object ids (either single ref or array of refs)
    const contentRefs: number[] = [];
    const singleRef = getRefForKey(pObj.dict, 'Contents');
    if (singleRef !== null) {
      contentRefs.push(singleRef);
    } else {
      const arrMatch = /\/Contents\s*\[([\s\S]*?)\]/.exec(pObj.dict);
      if (arrMatch) contentRefs.push(...getRefs(arrMatch[1]));
    }

    const xobjects = parseXObjectMap(pObj.dict, objects);
    const entities: PlanVectorEntity[] = [];
    const images: PdfEmbeddedImage[] = [];
    const pageWarnings: string[] = [];

    // Several streams are one: the scale that the first one sets holds for the rest.
    const parts: string[] = [];
    for (const refId of contentRefs) {
      const streamObj = objects.get(refId);
      if (!streamObj) continue;
      const decoded = await decodeStream(streamObj);
      if (!decoded) {
        pageWarnings.push('unreadableStream');
        continue;
      }
      parts.push(latin1(decoded));
    }
    // Shift coordinates so MediaBox origin is (0, 0)
    const shiftMat: Matrix6 = [unit, 0, 0, unit, -Math.min(bx0, bx1) * unit, -Math.min(by0, by1) * unit];
    const turnMat: Matrix6 =
      turn === 90 ? [0, -1, 1, 0, 0, ownWidth] : turn === 180 ? [-1, 0, 0, -1, ownWidth, ownHeight] : turn === 270 ? [0, 1, -1, 0, ownHeight, 0] : ID_MAT;
    await interpretContentStream(parts.join('\n'), mulMat(turnMat, shiftMat), xobjects, objects, entities, images, pageWarnings, 0);

    pages.push({
      pageNumber: idx + 1,
      widthPt,
      heightPt,
      bounds: { minX: 0, minY: 0, maxX: widthPt, maxY: heightPt },
      entities,
      images,
      warnings: [...new Set(pageWarnings)]
    });
  }

  return { pages, encrypted: false, warnings: globalWarnings };
}
