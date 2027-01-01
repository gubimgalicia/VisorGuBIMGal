export type LocaleId = 'es' | 'gl' | 'en';

export const SUPPORTED_LOCALES: readonly LocaleId[] = ['es', 'gl', 'en'];

export const DEFAULT_LOCALE: LocaleId = 'es';

const INTL_LOCALES: Record<LocaleId, string> = {
  es: 'es-ES',
  gl: 'gl-ES',
  en: 'en-US'
};

export function isLocaleId(value: unknown): value is LocaleId {
  return value === 'es' || value === 'gl' || value === 'en';
}

let activeLocale: LocaleId = DEFAULT_LOCALE;
let readLocaleHook: (() => LocaleId) | null = null;
let writeLocaleHook: ((locale: LocaleId) => void) | null = null;
const listeners = new Set<() => void>();

/**
 * Connects a reactive signal (for example from SolidJS in `src/ui/i18n`) without making
 * `src/shared/i18n` depend on any UI framework, so Workers and standalone Node scripts stay
 * dependency-free.
 */
export function bindLocaleSignal(read: () => LocaleId, write: (locale: LocaleId) => void): void {
  readLocaleHook = read;
  writeLocaleHook = write;
  write(activeLocale);
}

export function getLocale(): LocaleId {
  return readLocaleHook ? readLocaleHook() : activeLocale;
}

export function getIntlLocale(locale: LocaleId = getLocale()): string {
  return INTL_LOCALES[locale] ?? locale;
}

const known = new Map<string, string>();

/**
 * The language that `Intl` has to write and read in for that one. Some browsers know no Galician and would use their
 * own language: `1,250` became 1250 in one in English. Numbers are written in Galician as in Spanish.
 */
export function intlTag(locale: string): string {
  let tag = known.get(locale);
  if (tag === undefined) {
    const isMissing = /^gl\b/i.test(locale) && Intl.NumberFormat.supportedLocalesOf(locale).length === 0;
    known.set(locale, (tag = isMissing ? 'es-ES' : locale));
  }
  return tag;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyLocaleChange(): void {
  for (const listener of listeners) listener();
}

export function applyActiveLocale(locale: LocaleId, documentTitle?: string): void {
  const next: LocaleId = isLocaleId(locale) ? locale : DEFAULT_LOCALE;
  activeLocale = next;
  writeLocaleHook?.(next);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
    if (documentTitle) {
      document.title = documentTitle;
    }
  }
  notifyLocaleChange();
}

/**
 * Formats a number using `Intl.NumberFormat` for the active locale (defaults to `es-ES`).
 */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale: LocaleId = getLocale()
): string {
  return new Intl.NumberFormat(intlTag(getIntlLocale(locale)), options).format(value);
}

/**
 * Formats a date using `Intl.DateTimeFormat` for the active locale (defaults to `es-ES`).
 */
export function formatDate(
  value: Date | string | number,
  options?: Intl.DateTimeFormatOptions,
  locale: LocaleId = getLocale()
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return new Intl.DateTimeFormat(intlTag(getIntlLocale(locale)), options).format(date);
}

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * An ISO date (`2026-01-05`) as people read it: `05 ene 2026`. The month goes in letters, so day and
 * month cannot be confused with those of the date fields, which follow the browser.
 */
export function formatDay(iso: string, locale: LocaleId = getLocale()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  let formatter = dayFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlTag(getIntlLocale(locale)), {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    });
    dayFormatters.set(locale, formatter);
  }
  return formatter.format(time);
}

/**
 * Formats a fixed-decimal number via `Intl.NumberFormat` without thousands grouping.
 *
 * When `decimalStyle` is `'dot'` (default for CAD/engineering values so existing Spanish UI
 * outputs like `1.20 m` and `38.9 KB` remain unchanged), the decimal token from `formatToParts`
 * uses `'.'`; `'locale'` keeps the locale's standard decimal separator (`,` in `es-ES`).
 */
export function formatFixed(
  value: number,
  decimals: number,
  options?: {
    minimumFractionDigits?: number;
    decimalStyle?: 'dot' | 'locale';
    locale?: LocaleId;
  }
): string {
  const locale = options?.locale ?? getLocale();
  const decimalStyle = options?.decimalStyle ?? 'dot';
  const minFrac = options?.minimumFractionDigits ?? decimals;
  const nf = new Intl.NumberFormat(intlTag(getIntlLocale(locale)), {
    minimumFractionDigits: minFrac,
    maximumFractionDigits: decimals,
    useGrouping: false
  });
  if (decimalStyle === 'locale') return nf.format(value);
  return nf
    .formatToParts(value)
    .map((part) => (part.type === 'decimal' ? '.' : part.value))
    .join('');
}

/**
 * Formats a length in metres using `Intl.NumberFormat` (defaulting to `es-ES`).
 */
export function formatLength(
  meters: number,
  decimals = 2,
  options?: {
    unit?: boolean;
    signed?: boolean;
    decimalStyle?: 'dot' | 'locale';
    locale?: LocaleId;
  }
): string {
  const locale = options?.locale ?? getLocale();
  const decimalStyle = options?.decimalStyle ?? 'dot';
  const includeUnit = options?.unit ?? true;
  const signPrefix = options?.signed ? (meters >= 0 ? '+' : '-') : '';
  const magnitude = options?.signed ? Math.abs(meters) : meters;
  const nf = new Intl.NumberFormat(intlTag(getIntlLocale(locale)), {
    ...(includeUnit ? { style: 'unit' as const, unit: 'meter', unitDisplay: 'short' as const } : {}),
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false
  });
  const formatted =
    decimalStyle === 'locale'
      ? nf.format(magnitude)
      : nf
          .formatToParts(magnitude)
          .map((part) => (part.type === 'decimal' ? '.' : part.value))
          .join('');
  return `${signPrefix}${formatted}`;
}

/**
 * Formats a byte size into `B`, `KB`, `MB`, or `GB` using `Intl.NumberFormat`.
 */
export function formatBytes(
  bytes: number,
  options?: { minimumFractionDigits?: number; decimalStyle?: 'dot' | 'locale'; locale?: LocaleId }
): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx++;
  }
  const num = formatFixed(value, 1, {
    minimumFractionDigits: options?.minimumFractionDigits ?? 0,
    decimalStyle: options?.decimalStyle ?? 'dot',
    locale: options?.locale
  });
  return `${num} ${units[unitIdx]}`;
}

const monthFormatters = new Map<LocaleId, Intl.DateTimeFormat>();

/** Month of a date, such as "ene 2027". */
export function formatMonth(iso: string, locale: LocaleId = getLocale()): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return iso;
  let formatter = monthFormatters.get(locale);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(intlTag(getIntlLocale(locale)), { month: 'short', year: 'numeric', timeZone: 'UTC' });
    monthFormatters.set(locale, formatter);
  }
  return formatter.format(time);
}
