import { intlTag } from '../../shared/i18n/format';

/**
 * An amount as people write it: `1.234,5`, `1,234.5`, `1234.50 €`. Null when it is no number. Only a single
 * mark before three digits is doubtful, and then it is read as this language writes thousands.
 */
export function parseAmount(text: string, locale: string): number | null {
  const clean = text.replace(/\s/g, '').replace(/^(?:[A-Z]{3}|[€$£])|(?:[A-Z]{3}|[€$£])$/g, '');
  if (!/^-?[\d.,]*\d[\d.,]*$/.test(clean)) return null;
  const sign = clean.startsWith('-') ? -1 : 1;
  const digits = clean.replace('-', '');
  const last = Math.max(digits.lastIndexOf('.'), digits.lastIndexOf(','));
  if (last < 0) return sign * Number(digits);
  const mark = digits[last];
  const thousands = new Intl.NumberFormat(intlTag(locale), { useGrouping: true }).format(1234567).replace(/\d/g, '')[0];
  /** `0.500` and `1234.567` are not thousands, whatever the language: nobody writes them so. */
  const ungroup = (whole: string, by: string): string | null => {
    const [first, ...groups] = whole.split(by);
    if (groups.length === 0) return /^\d*$/.test(first) ? first : null;
    return /^[1-9]\d{0,2}$/.test(first) && groups.every((g) => /^\d{3}$/.test(g)) ? whole.replaceAll(by, '') : null;
  };
  const repeated = digits.indexOf(mark) !== last;
  const other = mark === '.' ? ',' : '.';
  const asWhole = digits.includes(other) ? null : ungroup(digits, mark);
  if (asWhole !== null && (repeated || mark === thousands)) return sign * Number(asWhole);
  const whole = repeated ? null : ungroup(digits.slice(0, last), other);
  return whole === null ? null : sign * Number(`${whole || '0'}.${digits.slice(last + 1)}`);
}
