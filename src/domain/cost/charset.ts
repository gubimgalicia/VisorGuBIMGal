/** Character sets that a BC3 file may be in: the three of the format, and UTF-8, which it does not allow but is used. */
export type Bc3Charset = 'ANSI' | '850' | '437' | 'UTF-8';

/** Characters 128 to 255 of the two MS-DOS sets, which `TextDecoder` does not know. */
const DOS: Record<'850' | '437', string> = {
  '850':
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0',
  '437':
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'
};

/** Characters 128 to 159 of Windows. The five that it leaves free stay as control characters. */
const ANSI_HIGH = new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 32 }, (_, i) => 128 + i));

const isAscii = (bytes: Uint8Array) => bytes.every((b) => b < 128);

function decodeAs(bytes: Uint8Array, charset: Bc3Charset): string {
  if (charset === 'UTF-8') return new TextDecoder('utf-8').decode(bytes);
  if (charset === 'ANSI') return new TextDecoder('windows-1252').decode(bytes);
  const high = DOS[charset];
  // Read as Latin-1 first, where every byte is the character of the same number.
  let latin = '';
  for (let i = 0; i < bytes.length; i += 8192) latin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return latin.replace(/[\x80-\xff]/g, (c) => high[c.charCodeAt(0) - 128]);
}

function decodeUtf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** The byte of a character in Windows, or null when it has none. */
export function ansiByte(char: string): number | null {
  const at = ANSI_HIGH.indexOf(char);
  if (at >= 0) return 128 + at;
  const code = char.charCodeAt(0);
  return char.length === 1 && code < 256 ? code : null;
}

/** What the letters, units and signs of a budget are, once the text is right. `Ø½` must not become Arabic. */
const EXPECTED = /^[\u00a1-\u024f\u2010-\u203a€™]+$/;

function isExpected(text: string): boolean {
  let expected = 0;
  let strange = 0;
  for (const char of text) if (char > '\x7f') EXPECTED.test(char) ? expected++ : strange++;
  return expected >= strange;
}

/** Text that was UTF-8, read as Windows and saved again: `HormigÃ³n`. Null when it is not that. */
function undoDoubleEncoding(text: string): string | null {
  let runs = 0;
  let fixed = 0;
  const result = text.replace(/[^\x00-\x7f]+/g, (run) => {
    runs++;
    const bytes = [...run].map(ansiByte);
    const once = bytes.includes(null) ? null : decodeUtf8(Uint8Array.from(bytes as number[]));
    if (once === null || !EXPECTED.test(once)) return run;
    fixed++;
    return once;
  });
  return fixed * 2 > runs ? result : null;
}

const SMALL = 'áéíóúüñçàèòï';
const CAPITAL = 'ÁÉÍÓÚÜÑÇÀÈÒÏ';
/** Signs that budgets use, and where: `m²`, `Nº`, `½"`. Between two letters they are something else. */
const SIGNS = new Set('ºª°²³½¼¾·€•…–—“”‘’´¨«»¿¡±×Øø÷µ§©®™');

type Alphabet = 'ANSI' | '850' | '437';

/** The high half of a set: what each byte would be. */
const highHalf = (charset: Alphabet): string =>
  charset === 'ANSI' ? new TextDecoder('windows-1252').decode(Uint8Array.from({ length: 128 }, (_, i) => 128 + i)) : DOS[charset];

const isLetter = (char: string): boolean => /[A-Za-z]/.test(char) || SMALL.includes(char) || CAPITAL.includes(char);

/**
 * How much the text looks like a budget in that set. The same byte is `Ó` in one and `à` in another, so what
 * tells them apart is the word around it: `CIMENTACIàN` and `mü` are not one.
 */
function likeness(bytes: Uint8Array, charset: Alphabet): number {
  const high = highHalf(charset);
  const at = (i: number): string => {
    const b = bytes[i];
    return b === undefined ? ' ' : b < 128 ? String.fromCharCode(b) : high[b - 128];
  };
  let score = 0;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] < 128) continue;
    const char = at(i);
    const before = at(i - 1);
    const after = at(i + 1);
    if (SMALL.includes(char)) {
      const inCapitals = /[A-Z]/.test(before) && (/[A-Z]/.test(after) || !isLetter(after));
      const alone = char === 'ü' ? !isLetter(after) : 'çèòï'.includes(char) && !isLetter(before) && !isLetter(after);
      score += inCapitals || alone ? -0.5 : 1;
    } else if (CAPITAL.includes(char)) {
      score += /[a-z]/.test(before) ? -0.5 : 1;
    } else if (SIGNS.has(char)) {
      score += isLetter(before) && isLetter(after) && char !== '·' && char !== '’' ? -2 : 1;
    } else score -= 2;
  }
  return score;
}

/** The other family when the text says so clearly. Files that lie about it are common. */
function checkedCharset(bytes: Uint8Array, declared: Alphabet): Alphabet {
  const other = declared === 'ANSI' ? '850' : 'ANSI';
  const said = likeness(bytes, declared);
  const instead = likeness(bytes, other);
  return instead > 0 && instead > said * 1.5 ? other : declared;
}

/** UTF-8 but for a byte or two, as when a program cuts a text in the middle of a letter. */
function almostUtf8(bytes: Uint8Array): string | null {
  const text = new TextDecoder('utf-8').decode(bytes);
  let letters = 0;
  let broken = 0;
  for (const char of text) {
    if (char === '\ufffd') broken++;
    else if (char > '\x7f') letters++;
  }
  return letters > broken * 10 ? text : null;
}

export interface DecodedBc3 {
  text: string;
  charset: Bc3Charset;
  /** What the header says; an empty field means 850. */
  declared: string;
  /** The text is not in the set that the header says, or had been converted twice. */
  corrected: boolean;
}

/** Text of a BC3 file. The bytes decide over the header; `charset` decides over both. */
export function decodeBc3(bytes: Uint8Array, charset?: Bc3Charset): DecodedBc3 {
  const start = new TextDecoder('windows-1252').decode(bytes.subarray(0, 8192));
  const header = /~\s*V\s*\|([^~]*)/.exec(start)?.[1].split('|') ?? [];
  const declared = (header[4] ?? '').trim().toUpperCase();
  if (charset) return { text: decodeAs(bytes, charset), charset, declared, corrected: false };
  if (isAscii(bytes)) return { text: decodeAs(bytes, 'ANSI'), charset: 'ANSI', declared, corrected: false };
  const utf8 = decodeUtf8(bytes) ?? almostUtf8(bytes);
  // `Ø½` of Windows is also valid UTF-8, for a letter that no budget has.
  if (utf8 !== null && (/^UTF-?8$/.test(declared) || isExpected(utf8))) {
    const once = undoDoubleEncoding(utf8);
    return { text: once ?? utf8, charset: 'UTF-8', declared, corrected: once !== null || !/^UTF-?8$/.test(declared) };
  }
  const said = declared === 'ANSI' || declared === '437' ? declared : '850';
  const used = checkedCharset(bytes, said);
  return { text: decodeAs(bytes, used), charset: used, declared, corrected: used !== said };
}
