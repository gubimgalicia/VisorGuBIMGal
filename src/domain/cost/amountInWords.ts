import { roundTo } from './measurement';

export type WordsLang = 'es' | 'gl' | 'en';

export interface AmountInWordsOptions {
  /** ISO 4217 currency code (e.g. `EUR`, `USD`, `GBP`, `ESP`) or empty for plain numbers. */
  currency?: string;
  /** Number of decimal places (defaults to 2). */
  decimals?: number;
  /** Locale string (`es`, `es-ES`, `gl`, `gl-ES`, `en`, `en-US`, ...). */
  locale: string;
}

type Gender = 'm' | 'f';

interface CurrencyInfo {
  singular: string;
  plural: string;
  gender: Gender;
  centSingular: string;
  centPlural: string;
  centGender: Gender;
}

function resolveLang(locale: string): WordsLang {
  const norm = (locale || 'es').trim().toLowerCase();
  if (norm.startsWith('gl')) return 'gl';
  if (norm.startsWith('en')) return 'en';
  return 'es';
}

const CURRENCIES: Record<WordsLang, Record<string, CurrencyInfo>> = {
  es: {
    EUR: { singular: 'euro', plural: 'euros', gender: 'm', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    USD: { singular: 'dólar', plural: 'dólares', gender: 'm', centSingular: 'centavo', centPlural: 'centavos', centGender: 'm' },
    GBP: { singular: 'libra', plural: 'libras', gender: 'f', centSingular: 'penique', centPlural: 'peniques', centGender: 'm' },
    ESP: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    PTS: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    PTA: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    MXN: { singular: 'peso', plural: 'pesos', gender: 'm', centSingular: 'centavo', centPlural: 'centavos', centGender: 'm' },
    CHF: { singular: 'franco suizo', plural: 'francos suizos', gender: 'm', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    JPY: { singular: 'yen', plural: 'yenes', gender: 'm', centSingular: 'sen', centPlural: 'sen', centGender: 'm' }
  },
  gl: {
    EUR: { singular: 'euro', plural: 'euros', gender: 'm', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    USD: { singular: 'dólar', plural: 'dólares', gender: 'm', centSingular: 'centavo', centPlural: 'centavos', centGender: 'm' },
    GBP: { singular: 'libra', plural: 'libras', gender: 'f', centSingular: 'penique', centPlural: 'peniques', centGender: 'm' },
    ESP: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    PTS: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    PTA: { singular: 'peseta', plural: 'pesetas', gender: 'f', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    MXN: { singular: 'peso', plural: 'pesos', gender: 'm', centSingular: 'centavo', centPlural: 'centavos', centGender: 'm' },
    CHF: { singular: 'franco suízo', plural: 'francos suízos', gender: 'm', centSingular: 'céntimo', centPlural: 'céntimos', centGender: 'm' },
    JPY: { singular: 'ien', plural: 'iens', gender: 'm', centSingular: 'sen', centPlural: 'sen', centGender: 'm' }
  },
  en: {
    EUR: { singular: 'euro', plural: 'euros', gender: 'm', centSingular: 'cent', centPlural: 'cents', centGender: 'm' },
    USD: { singular: 'dollar', plural: 'dollars', gender: 'm', centSingular: 'cent', centPlural: 'cents', centGender: 'm' },
    GBP: { singular: 'pound', plural: 'pounds', gender: 'm', centSingular: 'penny', centPlural: 'pence', centGender: 'm' },
    ESP: { singular: 'peseta', plural: 'pesetas', gender: 'm', centSingular: 'cent', centPlural: 'cents', centGender: 'm' },
    PTS: { singular: 'peseta', plural: 'pesetas', gender: 'm', centSingular: 'cent', centPlural: 'cents', centGender: 'm' },
    PTA: { singular: 'peseta', plural: 'pesetas', gender: 'm', centSingular: 'cent', centPlural: 'cents', centGender: 'm' },
    MXN: { singular: 'peso', plural: 'pesos', gender: 'm', centSingular: 'centavo', centPlural: 'centavos', centGender: 'm' },
    CHF: { singular: 'Swiss franc', plural: 'Swiss francs', gender: 'm', centSingular: 'centime', centPlural: 'centimes', centGender: 'm' },
    JPY: { singular: 'yen', plural: 'yen', gender: 'm', centSingular: 'sen', centPlural: 'sen', centGender: 'm' }
  }
};

function currencyInfo(raw: string | undefined, lang: WordsLang): CurrencyInfo | null {
  const code = (raw ?? '').trim().toUpperCase();
  if (!code) return null;
  if (Object.hasOwn(CURRENCIES[lang], code)) return CURRENCIES[lang][code];
  const cent = lang === 'en' ? { s: 'cent', p: 'cents' } : { s: 'céntimo', p: 'céntimos' };
  return { singular: code, plural: code, gender: 'm', centSingular: cent.s, centPlural: cent.p, centGender: 'm' };
}

// --- Spanish (es) ----------------------------------------------------------

const ES_UNITS = ['', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve'];
const ES_TEENS = [
  'diez', 'once', 'doce', 'trece', 'catorce', 'quince',
  'dieciséis', 'diecisiete', 'dieciocho', 'diecinueve'
];
const ES_TWENTIES = [
  'veinte', 'veintiuno', 'veintidós', 'veintitrés', 'veinticuatro',
  'veinticinco', 'veintiséis', 'veintisiete', 'veintiocho', 'veintinueve'
];
const ES_TENS = [
  '', '', 'veinte', 'treinta', 'cuarenta', 'cincuenta',
  'sesenta', 'setenta', 'ochenta', 'noventa'
];
const ES_HUNDREDS_M = [
  '', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos',
  'seiscientos', 'setecientos', 'ochocientos', 'novecientos'
];
const ES_HUNDREDS_F = [
  '', 'ciento', 'doscientas', 'trescientas', 'cuatrocientas', 'quinientas',
  'seiscientas', 'setecientas', 'ochocientas', 'novecientas'
];

function esUnder1000(n: number, gender: Gender, apocope: boolean): string {
  if (n === 0) return '';
  if (n === 100) return 'cien';
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (h > 0) parts.push(gender === 'f' ? ES_HUNDREDS_F[h] : ES_HUNDREDS_M[h]);
  if (rem > 0) {
    if (rem < 10) {
      if (rem === 1) parts.push(gender === 'f' ? 'una' : apocope ? 'un' : 'uno');
      else parts.push(ES_UNITS[rem]);
    } else if (rem < 20) {
      parts.push(ES_TEENS[rem - 10]);
    } else if (rem < 30) {
      if (rem === 21) parts.push(gender === 'f' ? 'veintiuna' : apocope ? 'veintiún' : 'veintiuno');
      else parts.push(ES_TWENTIES[rem - 20]);
    } else {
      const t = Math.floor(rem / 10);
      const u = rem % 10;
      if (u === 0) parts.push(ES_TENS[t]);
      else {
        const uWord = u === 1 ? (gender === 'f' ? 'una' : apocope ? 'un' : 'uno') : ES_UNITS[u];
        parts.push(`${ES_TENS[t]} y ${uWord}`);
      }
    }
  }
  return parts.join(' ');
}

function esUnderMillion(n: number, gender: Gender, apocope: boolean): string {
  if (n === 0) return '';
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (thousands === 1) {
    parts.push('mil');
  } else if (thousands > 1) {
    parts.push(`${esUnder1000(thousands, gender, true)} mil`);
  }
  if (rest > 0) {
    parts.push(esUnder1000(rest, gender, apocope));
  }
  return parts.join(' ');
}

function esInteger(n: bigint, gender: Gender, apocope: boolean): string {
  if (n === 0n) return 'cero';
  const trillionUnit = 1_000_000_000_000n;
  const millionUnit = 1_000_000n;
  const parts: string[] = [];

  const trillions = n / trillionUnit;
  const remAfterTrillions = n % trillionUnit;
  if (trillions > 0n) {
    if (trillions === 1n) parts.push('un billón');
    else parts.push(`${esInteger(trillions, 'm', true)} billones`);
  }

  const millions = Number(remAfterTrillions / millionUnit);
  const rest = Number(remAfterTrillions % millionUnit);
  if (millions > 0) {
    if (millions === 1) parts.push('un millón');
    else parts.push(`${esUnderMillion(millions, 'm', true)} millones`);
  }
  if (rest > 0) {
    parts.push(esUnderMillion(rest, gender, apocope));
  }
  return parts.join(' ');
}

// --- Galician (gl) ---------------------------------------------------------

const GL_UNITS_M = ['', 'un', 'dous', 'tres', 'catro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
const GL_UNITS_F = ['', 'unha', 'dúas', 'tres', 'catro', 'cinco', 'seis', 'sete', 'oito', 'nove'];
const GL_TEENS = [
  'dez', 'once', 'doce', 'trece', 'catorce', 'quince',
  'dezaseis', 'dezasete', 'dezaoito', 'dezanove'
];
const GL_TENS = [
  '', '', 'vinte', 'trinta', 'corenta', 'cincuenta',
  'sesenta', 'setenta', 'oitenta', 'noventa'
];
const GL_HUNDREDS_M = [
  '', 'cento', 'douscentos', 'trescentos', 'catrocentos', 'cincocentos',
  'seiscentos', 'setecentos', 'oitocentos', 'novecentos'
];
const GL_HUNDREDS_F = [
  '', 'cento', 'dúascentas', 'trescentas', 'catrocentas', 'cincocentas',
  'seiscentas', 'setecentas', 'oitocentas', 'novecentas'
];

function glUnder1000(n: number, gender: Gender): string {
  if (n === 0) return '';
  if (n === 100) return 'cen';
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (h > 0) parts.push(gender === 'f' ? GL_HUNDREDS_F[h] : GL_HUNDREDS_M[h]);
  if (rem > 0) {
    if (rem < 10) {
      parts.push(gender === 'f' ? GL_UNITS_F[rem] : GL_UNITS_M[rem]);
    } else if (rem < 20) {
      parts.push(GL_TEENS[rem - 10]);
    } else {
      const t = Math.floor(rem / 10);
      const u = rem % 10;
      if (u === 0) parts.push(GL_TENS[t]);
      else parts.push(`${GL_TENS[t]} e ${gender === 'f' ? GL_UNITS_F[u] : GL_UNITS_M[u]}`);
    }
  }
  return parts.join(' ');
}

function glUnderMillion(n: number, gender: Gender): string {
  if (n === 0) return '';
  const thousands = Math.floor(n / 1000);
  const rest = n % 1000;
  const parts: string[] = [];
  if (thousands === 1) {
    parts.push('mil');
  } else if (thousands > 1) {
    parts.push(`${glUnder1000(thousands, gender)} mil`);
  }
  if (rest > 0) {
    parts.push(glUnder1000(rest, gender));
  }
  return parts.join(' ');
}

function glInteger(n: bigint, gender: Gender): string {
  if (n === 0n) return 'cero';
  const trillionUnit = 1_000_000_000_000n;
  const millionUnit = 1_000_000n;
  const parts: string[] = [];

  const trillions = n / trillionUnit;
  const remAfterTrillions = n % trillionUnit;
  if (trillions > 0n) {
    if (trillions === 1n) parts.push('un billón');
    else parts.push(`${glInteger(trillions, 'm')} billóns`);
  }

  const millions = Number(remAfterTrillions / millionUnit);
  const rest = Number(remAfterTrillions % millionUnit);
  if (millions > 0) {
    if (millions === 1) parts.push('un millón');
    else parts.push(`${glUnderMillion(millions, 'm')} millóns`);
  }
  if (rest > 0) {
    parts.push(glUnderMillion(rest, gender));
  }
  return parts.join(' ');
}

// --- English (en) ----------------------------------------------------------

const EN_ONES = [
  '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine',
  'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen',
  'sixteen', 'seventeen', 'eighteen', 'nineteen'
];
const EN_TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const EN_SCALES = ['', 'thousand', 'million', 'billion', 'trillion', 'quadrillion'];

function enUnder1000(n: number): string {
  if (n === 0) return '';
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const rem = n % 100;
  if (h > 0) parts.push(`${EN_ONES[h]} hundred`);
  if (rem > 0) {
    if (h > 0) parts.push('and');
    if (rem < 20) parts.push(EN_ONES[rem]);
    else {
      const t = Math.floor(rem / 10);
      const u = rem % 10;
      parts.push(u > 0 ? `${EN_TENS[t]}-${EN_ONES[u]}` : EN_TENS[t]);
    }
  }
  return parts.join(' ');
}

function enInteger(n: bigint): string {
  if (n === 0n) return 'zero';
  const groups: number[] = [];
  let cur = n;
  while (cur > 0n) {
    groups.push(Number(cur % 1000n));
    cur /= 1000n;
  }
  const parts: string[] = [];
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (g === 0) continue;
    const words = enUnder1000(g);
    const scale = EN_SCALES[i] ?? '';
    if (i === 0 && parts.length > 0 && g < 100) {
      parts.push(`and ${words}`);
    } else {
      parts.push(scale ? `${words} ${scale}` : words);
    }
  }
  return parts.join(' ');
}

function integerInWords(n: bigint, lang: WordsLang, gender: Gender, apocope: boolean): string {
  if (lang === 'gl') return glInteger(n, gender);
  if (lang === 'en') return enInteger(n);
  return esInteger(n, gender, apocope);
}

/**
 * Converts a monetary amount (or plain number when `currency` is empty) into words in
 * Spanish (`es`), Galician (`gl`), or English (`en`).
 *
 * Handles negative values, grammatical gender (`un`/`una`/`unha`, `dous`/`dúas`, `doscientas`/`dúascentas`),
 * exact-million preposition (`un millón de euros`), cents, and sub-cent decimals cleanly.
 */
export function amountInWords(value: number, options: AmountInWordsOptions): string {
  if (!Number.isFinite(value)) return '';
  const lang = resolveLang(options.locale);
  const decimals = Math.max(0, Math.min(6, Math.abs(options.decimals ?? 2)));
  const rounded = roundTo(value, decimals);
  const negative = rounded < 0;
  const abs = Math.abs(rounded);

  const fixed = abs.toFixed(decimals);
  const [wholeStr, fracStr = ''] = fixed.split('.');
  const whole = BigInt(wholeStr);
  const cur = currencyInfo(options.currency, lang);

  const negPrefix = negative ? (lang === 'en' ? 'minus ' : 'menos ') : '';

  // Plain number without currency.
  if (!cur) {
    const wholeWords = integerInWords(whole, lang, 'm', false);
    const trimmedFrac = fracStr.replace(/0+$/, '');
    if (!trimmedFrac) return `${negPrefix}${wholeWords}`;
    if (trimmedFrac.length <= 2) {
      const centVal = BigInt(trimmedFrac.padEnd(2, '0'));
      const subUnit =
        lang === 'en'
          ? centVal === 1n ? 'hundredth' : 'hundredths'
          : centVal === 1n ? 'centésima' : 'centésimas';
      const subGender: Gender = lang === 'en' ? 'm' : 'f';
      const subWords = integerInWords(centVal, lang, subGender, true);
      const join = lang === 'en' ? 'and' : 'con';
      return `${negPrefix}${wholeWords} ${join} ${subWords} ${subUnit}`;
    }
    const subVal = BigInt(trimmedFrac);
    const subWords = integerInWords(subVal, lang, 'm', false);
    const sep = lang === 'en' ? 'point' : 'con';
    const leadingZeros = trimmedFrac.length - trimmedFrac.replace(/^0+/, '').length;
    const zeroWord = lang === 'en' ? 'zero ' : 'cero ';
    return `${negPrefix}${wholeWords} ${sep} ${zeroWord.repeat(leadingZeros)}${subWords}`;
  }

  // With currency.
  const wholeWords = integerInWords(whole, lang, cur.gender, true);
  const needsDe = lang !== 'en' && whole >= 1_000_000n && whole % 1_000_000n === 0n;
  const curWord = whole === 1n ? cur.singular : cur.plural;
  const mainPart = needsDe ? `${wholeWords} de ${curWord}` : `${wholeWords} ${curWord}`;

  if (decimals === 0 || !fracStr) return `${negPrefix}${mainPart}`;

  // When decimals <= 2 (or extra trailing digits are zeros), express fractional part in cents.
  const extraDigits = fracStr.slice(2);
  if (decimals <= 2 || /^0*$/.test(extraDigits)) {
    const cents = BigInt(fracStr.slice(0, 2).padEnd(2, '0'));
    if (cents === 0n) return `${negPrefix}${mainPart}`;
    const centWords = integerInWords(cents, lang, cur.centGender, true);
    const centUnit = cents === 1n ? cur.centSingular : cur.centPlural;
    const join = lang === 'en' ? 'and' : 'con';
    return `${negPrefix}${mainPart} ${join} ${centWords} ${centUnit}`;
  }

  // Sub-cent precision (e.g. 3 decimals in unit price: 1,235 €).
  const trimmed = fracStr.replace(/0+$/, '');
  const subVal = BigInt(trimmed);
  if (subVal === 0n) return `${negPrefix}${mainPart}`;
  const subGender: Gender = lang === 'en' ? 'm' : 'f';
  const subWords = integerInWords(subVal, lang, subGender, true);
  const denomNames: Record<WordsLang, Record<number, [string, string]>> = {
    es: {
      3: ['milésima', 'milésimas'],
      4: ['diezmilésima', 'diezmilésimas'],
      5: ['cienmilésima', 'cienmilésimas'],
      6: ['millonésima', 'millonésimas']
    },
    gl: {
      3: ['milésima', 'milésimas'],
      4: ['dezmilésima', 'dezmilésimas'],
      5: ['cenmilésima', 'cenmilésimas'],
      6: ['millonésima', 'millonésimas']
    },
    en: {
      3: ['thousandth', 'thousandths'],
      4: ['ten-thousandth', 'ten-thousandths'],
      5: ['hundred-thousandth', 'hundred-thousandths'],
      6: ['millionth', 'millionths']
    }
  };
  const [sing, plur] = denomNames[lang][trimmed.length] ?? denomNames[lang][3];
  const join = lang === 'en' ? 'and' : 'con';
  return `${negPrefix}${mainPart} ${join} ${subWords} ${subVal === 1n ? sing : plur}`;
}
