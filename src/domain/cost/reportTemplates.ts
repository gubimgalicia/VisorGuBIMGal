import type { ReportOrientation, ReportPaper } from './budgetReport';

export type ReportColumnKey =
  | 'code'
  | 'unit'
  | 'description'
  | 'quantity'
  | 'price'
  | 'amount'
  | 'share'
  | 'dims'
  | 'priceInWords';

export const REPORT_CUSTOM_LABEL_KEYS: readonly ReportColumnKey[] = [
  'code',
  'unit',
  'description',
  'quantity',
  'price',
  'amount'
];

export interface ReportLogo {
  /** Data URL (`data:image/jpeg;base64,...`) embedded in SVG preview and PDF DCTDecode XObject. */
  dataUrl: string;
  width: number;
  height: number;
  position: 'left' | 'right';
}

export interface ReportTemplate {
  version: 1;
  id: string;
  name: string;
  paper?: ReportPaper;
  orientation?: ReportOrientation;
  accentColor: string;
  logo: ReportLogo | null;
  header: {
    subtitle: string;
    rightNote: string;
    showAuthor: boolean;
    showDate: boolean;
    showPageNumbers: boolean;
  };
  footer: {
    left: string;
    right: string;
  };
  columns: {
    showCode: boolean;
    showUnit: boolean;
    showQuantity: boolean;
    showPrice: boolean;
    showAmount: boolean;
    showShare: boolean;
    showDims: boolean;
    showLongText: boolean;
    showMeasurementLines: boolean;
    showPriceInWords: boolean;
  };
  columnLabels: Partial<Record<ReportColumnKey, string>>;
  texts: {
    titleOverride: string;
    introText: string;
    closingText: string;
    signatureLeft: string;
    signatureRight: string;
  };
  updatedAt: string;
}

export const DEFAULT_ACCENT_COLOR = '#1e3a8a';
export const MAX_LOGO_BYTES = 350 * 1024;
export const DEFAULT_TEMPLATE_ID = 'default';

export function createDefaultReportTemplate(overrides?: Partial<ReportTemplate>): ReportTemplate {
  return {
    version: 1,
    id: overrides?.id ?? DEFAULT_TEMPLATE_ID,
    name: overrides?.name ?? '',
    ...(overrides?.paper ? { paper: overrides.paper } : {}),
    ...(overrides?.orientation ? { orientation: overrides.orientation } : {}),
    accentColor: overrides?.accentColor ?? DEFAULT_ACCENT_COLOR,
    logo: overrides?.logo ?? null,
    header: {
      subtitle: '',
      rightNote: '',
      showAuthor: true,
      showDate: true,
      showPageNumbers: true,
      ...overrides?.header
    },
    footer: {
      left: '',
      right: '',
      ...overrides?.footer
    },
    columns: {
      showCode: true,
      showUnit: true,
      showQuantity: true,
      showPrice: true,
      showAmount: true,
      showShare: true,
      showDims: true,
      showLongText: true,
      showMeasurementLines: true,
      showPriceInWords: true,
      ...overrides?.columns
    },
    columnLabels: { ...overrides?.columnLabels },
    texts: {
      titleOverride: '',
      introText: '',
      closingText: '',
      signatureLeft: '',
      signatureRight: '',
      ...overrides?.texts
    },
    updatedAt: overrides?.updatedAt ?? ''
  };
}

export const DEFAULT_REPORT_TEMPLATE: Readonly<ReportTemplate> = createDefaultReportTemplate();

export interface JpegInfo {
  bytes: Uint8Array;
  width: number;
  height: number;
  components: 1 | 3;
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Pure base64 decoder that works identically in Node, Workers, and browsers without Buffer. */
export function decodeBase64(b64: string): Uint8Array | null {
  const clean = b64.replace(/[\r\n\s]+/g, '');
  if (clean.length === 0 || clean.length % 4 !== 0) return null;
  if (typeof atob === 'function') {
    try {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch {
      return null;
    }
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - pad);
  let oi = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = BASE64_CHARS.indexOf(clean[i]);
    const b = BASE64_CHARS.indexOf(clean[i + 1]);
    const c = clean[i + 2] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 2]);
    const d = clean[i + 3] === '=' ? 0 : BASE64_CHARS.indexOf(clean[i + 3]);
    if (a < 0 || b < 0 || c < 0 || d < 0) return null;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (oi < out.length) out[oi++] = (triple >> 16) & 0xff;
    if (oi < out.length) out[oi++] = (triple >> 8) & 0xff;
    if (oi < out.length) out[oi++] = triple & 0xff;
  }
  return out;
}

/** Pure base64 encoder that works identically in Node, Workers, and browsers. */
export function encodeBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : '=';
  }
  return out;
}

/**
 * Parses JPEG SOF markers (SOF0..SOF3, SOF5..SOF7, SOF9..SOF11) to obtain exact pixel dimensions
 * and color channels (1 = Grayscale, 3 = RGB) for PDF `/DCTDecode` XObjects.
 */
export function parseJpegInfo(bytes: Uint8Array): Omit<JpegInfo, 'bytes'> | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 3 < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) return null;
    const marker = bytes[i++];
    if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (i + 1 >= bytes.length) return null;
    const segLen = (bytes[i] << 8) | bytes[i + 1];
    if (segLen < 2 || i + segLen > bytes.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 8) {
      const height = (bytes[i + 3] << 8) | bytes[i + 4];
      const width = (bytes[i + 5] << 8) | bytes[i + 6];
      const comps = bytes[i + 7];
      if (width > 0 && height > 0 && (comps === 1 || comps === 3)) {
        return { width, height, components: comps };
      }
      return null;
    }
    i += segLen;
  }
  return null;
}

const JPEG_DATA_URL_RE = /^data:image\/jpe?g;base64,([A-Za-z0-9+/=\r\n\s]+)$/i;

/** Decodes and validates a JPEG data URL (`data:image/jpeg;base64,...`). */
export function decodeJpegDataUrl(dataUrl: string): JpegInfo | null {
  const m = JPEG_DATA_URL_RE.exec(dataUrl.trim());
  if (!m) return null;
  const bytes = decodeBase64(m[1]);
  if (!bytes || bytes.length === 0 || bytes.length > MAX_LOGO_BYTES) return null;
  const info = parseJpegInfo(bytes);
  if (!info) return null;
  return { bytes, ...info };
}

function clampString(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.slice(0, maxLen);
}

function validHexColor(val: unknown): string {
  if (typeof val === 'string' && /^#[0-9a-fA-F]{6}$/.test(val.trim())) {
    return val.trim().toLowerCase();
  }
  return DEFAULT_ACCENT_COLOR;
}

function boolOr(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

/** Validates and normalizes an untrusted template object (e.g. from localStorage or shared JSON). */
export function normalizeReportTemplate(raw: unknown): ReportTemplate | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.version !== undefined && obj.version !== 1) return null;

  const id = clampString(obj.id, 64).trim() || `tpl-${Date.now().toString(36)}`;
  const name = clampString(obj.name, 80).trim();
  const paper = obj.paper === 'A4' || obj.paper === 'A3' ? obj.paper : undefined;
  const orientation =
    obj.orientation === 'portrait' || obj.orientation === 'landscape' ? obj.orientation : undefined;
  const accentColor = validHexColor(obj.accentColor);

  let logo: ReportLogo | null = null;
  if (obj.logo && typeof obj.logo === 'object' && !Array.isArray(obj.logo)) {
    const l = obj.logo as Record<string, unknown>;
    if (typeof l.dataUrl === 'string') {
      const parsed = decodeJpegDataUrl(l.dataUrl);
      if (parsed) {
        logo = {
          dataUrl: l.dataUrl.trim(),
          width: parsed.width,
          height: parsed.height,
          position: l.position === 'right' ? 'right' : 'left'
        };
      }
    }
  }

  const hdr = obj.header && typeof obj.header === 'object' ? (obj.header as Record<string, unknown>) : {};
  const ftr = obj.footer && typeof obj.footer === 'object' ? (obj.footer as Record<string, unknown>) : {};
  const cols = obj.columns && typeof obj.columns === 'object' ? (obj.columns as Record<string, unknown>) : {};
  const labelsRaw =
    obj.columnLabels && typeof obj.columnLabels === 'object'
      ? (obj.columnLabels as Record<string, unknown>)
      : {};
  const txt = obj.texts && typeof obj.texts === 'object' ? (obj.texts as Record<string, unknown>) : {};

  const columnLabels: Partial<Record<ReportColumnKey, string>> = {};
  for (const key of REPORT_CUSTOM_LABEL_KEYS) {
    const val = clampString(labelsRaw[key], 36).trim();
    if (val) columnLabels[key] = val;
  }

  return {
    version: 1,
    id,
    name,
    ...(paper ? { paper } : {}),
    ...(orientation ? { orientation } : {}),
    accentColor,
    logo,
    header: {
      subtitle: clampString(hdr.subtitle, 140),
      rightNote: clampString(hdr.rightNote, 140),
      showAuthor: boolOr(hdr.showAuthor, true),
      showDate: boolOr(hdr.showDate, true),
      showPageNumbers: boolOr(hdr.showPageNumbers, true)
    },
    footer: {
      left: clampString(ftr.left, 180),
      right: clampString(ftr.right, 180)
    },
    columns: {
      showCode: boolOr(cols.showCode, true),
      showUnit: boolOr(cols.showUnit, true),
      showQuantity: boolOr(cols.showQuantity, true),
      showPrice: boolOr(cols.showPrice, true),
      showAmount: boolOr(cols.showAmount, true),
      showShare: boolOr(cols.showShare, true),
      showDims: boolOr(cols.showDims, true),
      showLongText: boolOr(cols.showLongText, true),
      showMeasurementLines: boolOr(cols.showMeasurementLines, true),
      showPriceInWords: boolOr(cols.showPriceInWords, true)
    },
    columnLabels,
    texts: {
      titleOverride: clampString(txt.titleOverride, 120),
      introText: clampString(txt.introText, 2000),
      closingText: clampString(txt.closingText, 2000),
      signatureLeft: clampString(txt.signatureLeft, 80),
      signatureRight: clampString(txt.signatureRight, 80)
    },
    updatedAt: clampString(obj.updatedAt, 40)
  };
}

/** Portable JSON export of a report template for sharing across users and machines. */
export function serializeReportTemplate(template: ReportTemplate): string {
  const clean = normalizeReportTemplate(template) ?? DEFAULT_REPORT_TEMPLATE;
  return JSON.stringify(clean, null, 2);
}

/** Parses and validates a shared report template JSON string. Returns `null` if invalid. */
export function parseReportTemplateJson(text: string): ReportTemplate | null {
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.version !== 1) return null;
    return normalizeReportTemplate(obj);
  } catch {
    return null;
  }
}

/** Returns true when `template` defines a custom footer strip inside the SVG page. */
export function hasCustomFooter(template: ReportTemplate | null | undefined): boolean {
  if (!template) return false;
  return template.footer.left.trim() !== '' || template.footer.right.trim() !== '';
}
