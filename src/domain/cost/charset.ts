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

/** Text that was UTF-8, read as Windows and saved again: `HormigÃ³n`. Null when it is not that. */
function undoDoubleEncoding(text: string): string | null {
  let runs = 0;
  let fixed = 0;
  const result = text.replace(/[^\x00-\x7f]+/g, (run) => {
    runs++;
    const bytes = [...run].map(ansiByte);
    const once = bytes.includes(null) ? null : decodeUtf8(Uint8Array.from(bytes as number[]));
    if (once === null) return run;
    fixed++;
    return once;
  });
  return fixed * 2 > runs ? result : null;
}

/** Letters of Spanish, Galician and Catalan, and the ² and ³ of the units, by their byte in each family of sets. */
const DOS_LETTERS = new Set([0x81, 0x82, 0x85, 0x87, 0x8a, 0x95, 0xa0, 0xa1, 0xa2, 0xa3, 0xa4, 0xa5, 0x90, 0xfd]);
const ANSI_LETTERS = new Set([
  0xe0, 0xe1, 0xe7, 0xe8, 0xe9, 0xed, 0xf1, 0xf2, 0xf3, 0xfa, 0xfc, 0xc1, 0xc9, 0xcd, 0xd1, 0xd3, 0xda, 0xb2, 0xb3
]);

/** The other family when the letters say so clearly. Files that lie about it are common. */
function checkedCharset(bytes: Uint8Array, declared: 'ANSI' | '850' | '437'): 'ANSI' | '850' | '437' {
  let dos = 0;
  let ansi = 0;
  for (const b of bytes) {
    if (DOS_LETTERS.has(b)) dos++;
    else if (ANSI_LETTERS.has(b)) ansi++;
  }
  if (declared === 'ANSI') return dos > ansi * 4 ? '850' : 'ANSI';
  return ansi > dos * 4 ? 'ANSI' : declared;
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
  const utf8 = decodeUtf8(bytes);
  if (utf8 !== null) {
    return { text: undoDoubleEncoding(utf8) ?? utf8, charset: 'UTF-8', declared, corrected: true };
  }
  const said = declared === 'ANSI' || declared === '437' ? declared : '850';
  const used = checkedCharset(bytes, said);
  return { text: decodeAs(bytes, used), charset: used, declared, corrected: used !== said };
}
