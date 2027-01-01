import { ansiByte, decodeBc3, type Bc3Charset } from './charset';
import { lineValue, roundTo } from './measurement';
import {
  conceptOf,
  type BreakdownLine,
  type Budget,
  type BudgetItem,
  type BudgetKind,
  type Concept,
  type MeasurementLine
} from './types';

export type Bc3WriteWarningKind =
  /** Character not representable in the target charset; replaced with `?`. */
  | 'charset'
  /** Reserved FIEBDC-3 delimiter (`~`, `|`, `\`, or `#` in a comment) replaced. */
  | 'sanitizedText'
  /** Concept code exceeds the 20-character FIEBDC-3 limit. */
  | 'longCode';

export interface Bc3WriteWarning {
  kind: Bc3WriteWarningKind;
  count: number;
  /** First occurrences: 1-based record index and the offending code or text snippet. */
  samples: Array<{ record: number; about: string }>;
}

export interface Bc3WriteOptions {
  /** Character set to encode the file in. Defaults to `ANSI` (Windows-1252). */
  charset?: Bc3Charset;
}

export interface Bc3WriteResult {
  bytes: Uint8Array;
  warnings: Bc3WriteWarning[];
}

const MAX_SAMPLES = 20;
const MAX_CODE_LEN = 20;

const KIND_CODES: Record<BudgetKind, string> = {
  priceBank: '1',
  budget: '2',
  certification: '3',
  priceUpdate: '4'
};

class WriteWarnings {
  private readonly byKind = new Map<Bc3WriteWarningKind, Bc3WriteWarning>();

  add(kind: Bc3WriteWarningKind, record: number, about: string): void {
    let warning = this.byKind.get(kind);
    if (!warning) this.byKind.set(kind, (warning = { kind, count: 0, samples: [] }));
    warning.count++;
    if (warning.samples.length < MAX_SAMPLES) {
      warning.samples.push({ record, about: about.slice(0, 80) });
    }
  }

  list(): Bc3WriteWarning[] {
    return [...this.byKind.values()];
  }
}

/** Lazy reverse byte maps for MS-DOS code pages, derived directly from `decodeBc3` so they stay exact inverses. */
let dosMaps: Record<'850' | '437', Map<string, number>> | null = null;

function getDosMap(charset: '850' | '437'): Map<string, number> {
  if (!dosMaps) {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    const build = (set: '850' | '437') => {
      const decoded = decodeBc3(all, set).text;
      const map = new Map<string, number>();
      for (let i = 0; i < 256; i++) map.set(decoded[i], i);
      return map;
    };
    dosMaps = { '850': build('850'), '437': build('437') };
  }
  return dosMaps[charset];
}

/**
 * Formats a finite number for FIEBDC-3 without losing precision on round-trip.
 * Positive `decimals` pads to at least that many places; negative means at most that many
 * (no forced trailing zeros). Values with finer precision keep all significant digits.
 */
function formatNumber(value: number, decimals: number): string {
  if (!Number.isFinite(value)) return '0';
  const clean = Object.is(value, -0) ? 0 : value;
  const fixedDigits = Math.min(10, Math.trunc(Math.abs(decimals)));
  if (decimals >= 0) {
    const fixed = clean.toFixed(fixedDigits);
    if (Number(fixed) === clean) return fixed;
  }
  const plain = String(clean);
  if (!/[eE]/.test(plain)) return plain;
  // Avoid scientific notation, which older BC3 programs reject.
  const abs = Math.abs(clean);
  if (abs < 1 && abs > 0) {
    const exp = Math.min(15, Math.max(fixedDigits, Math.ceil(-Math.log10(abs)) + 6));
    return clean.toFixed(exp).replace(/\.?0+$/, '');
  }
  return clean.toFixed(0);
}

/** Encodes a single record text into the chosen BC3 charset, substituting `?` for unencodable characters. */
function encodeRecord(
  text: string,
  charset: Bc3Charset,
  recordIndex: number,
  warnings: WriteWarnings
): Uint8Array {
  if (charset === 'UTF-8') return new TextEncoder().encode(text);
  const dosMap = charset === 'ANSI' ? null : getDosMap(charset);
  const out: number[] = [];
  for (const ch of text) {
    const byte = dosMap ? (dosMap.get(ch) ?? null) : ansiByte(ch);
    if (byte === null) {
      out.push(0x3f); // '?'
      warnings.add('charset', recordIndex, ch);
    } else {
      out.push(byte);
    }
  }
  return Uint8Array.from(out);
}

class Writer {
  private readonly budget: Budget;
  private readonly charset: Bc3Charset;
  private readonly warnings = new WriteWarnings();
  private readonly records: string[] = [];
  private readonly emittedConcepts = new Set<string>();
  private readonly checkedCodes = new Set<string>();

  constructor(budget: Budget, charset: Bc3Charset) {
    this.budget = budget;
    this.charset = charset;
  }

  write(): Bc3WriteResult {
    this.emitHeader();
    this.emitCoefficients();
    this.emitBimFiles();
    this.emitTree();
    this.emitRemainingConcepts();
    this.emitRawRecords();

    const chunks: Uint8Array[] = [];
    let totalLen = 0;
    const crlf = Uint8Array.of(0x0d, 0x0a);
    for (let i = 0; i < this.records.length; i++) {
      const encoded = encodeRecord(this.records[i], this.charset, i + 1, this.warnings);
      chunks.push(encoded, crlf);
      totalLen += encoded.byteLength + 2;
    }
    const bytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return { bytes, warnings: this.warnings.list() };
  }

  private nextRecordIndex(): number {
    return this.records.length + 1;
  }

  private push(record: string): void {
    this.records.push(record);
  }

  private sanitize(text: string, options?: { multiline?: boolean; stripHash?: boolean }): string {
    if (!text) return '';
    const multiline = options?.multiline ?? false;
    const stripHash = options?.stripHash ?? false;
    let out = text;
    let changed = false;

    if (!multiline && /[\r\n]/.test(out)) {
      out = out.replace(/[\r\n]+/g, ' ');
      changed = true;
    }
    if (/[~|\\]/.test(out)) {
      out = out.replace(/~/g, '-').replace(/[|\\]/g, '/');
      changed = true;
    }
    if (stripHash && out.includes('#')) {
      out = out.replace(/#/g, '-');
      changed = true;
    }
    if (changed) {
      this.warnings.add('sanitizedText', this.nextRecordIndex(), text.trim() || text);
    }
    return out;
  }

  private formatCode(bareCode: string, suffix: '' | '#' | '##'): string {
    const clean = this.sanitize(bareCode.trim().replace(/#+$/, ''));
    const full = `${clean}${suffix}`;
    if (full.length > MAX_CODE_LEN && !this.checkedCodes.has(full)) {
      this.checkedCodes.add(full);
      this.warnings.add('longCode', this.nextRecordIndex(), full);
    }
    return full;
  }

  private writtenCodeOfKey(key: string, isRoot: boolean, isChapter: boolean): string {
    const concept = conceptOf(this.budget, key);
    const bareCode = concept ? concept.code : key;
    const suffix = isRoot ? '##' : isChapter || concept?.chapter ? '#' : '';
    return this.formatCode(bareCode, suffix);
  }

  private emitHeader(): void {
    const { header, kind, certification } = this.budget;
    const owner = this.sanitize(header.owner);
    const version = this.sanitize(header.version);
    const date = this.sanitize(header.date);
    const versionField = date ? `${version}\\${date}` : version;
    const program = this.sanitize(header.program);
    const titleParts = [this.sanitize(header.title), ...header.priceLabels.map((l) => this.sanitize(l))];
    while (titleParts.length > 0 && titleParts[titleParts.length - 1] === '') titleParts.pop();
    const titleField = titleParts.join('\\');
    const comment = this.sanitize(header.comment);
    const kindCode = KIND_CODES[kind] ?? '2';
    const certNum = kind === 'certification' && certification ? formatNumber(certification.number, 0) : '';
    const certDate = kind === 'certification' && certification ? this.sanitize(certification.date) : '';
    const baseUrl = this.sanitize(header.baseUrl);
    this.push(
      `~V|${owner}|${versionField}|${program}|${titleField}|${this.charset}|${comment}|${kindCode}|${certNum}|${certDate}|${baseUrl}|`
    );
  }

  private emitCoefficients(): void {
    const { decimals: d, rates: r, currency } = this.budget;
    const curr = this.sanitize(currency.trim().toUpperCase());
    const dec = (n: number) => formatNumber(n, 0);
    // Field 1 (FIEBDC-3/95): DN\DD\DS\DR\DI\DP\DC\DM\DIVISA\
    const oldParts = [
      dec(d.units),
      dec(d.dimensions),
      dec(d.quantity),
      dec(d.yield),
      dec(d.breakdownAmount),
      dec(d.itemPrice),
      dec(d.itemPrice),
      dec(d.amount)
    ];
    if (curr) oldParts.push(curr);
    const oldField = `${oldParts.join('\\')}\\`;

    // Field 2: CI\GG\BI\BAJA\IVA
    const ratesField = [r.indirect, r.overhead, r.profit, r.discount, r.vat]
      .map((v) => formatNumber(v, -4))
      .join('\\');

    // Field 3 (FIEBDC-3/2007..2024): positions 3 and 6 are intentionally empty (suppressed fields).
    const fullParts = [
      dec(d.chapterYield),
      dec(d.amount),
      '',
      dec(d.factor),
      dec(d.yield),
      '',
      dec(d.itemPrice),
      dec(d.breakdownAmount),
      dec(d.simplePrice),
      dec(d.units),
      dec(d.dimensions),
      dec(d.quantity),
      dec(d.lineQuantity),
      dec(d.auxiliaryPrice)
    ];
    if (curr) fullParts.push(curr);
    if (curr && this.budget.otherCurrencies) fullParts.push(...this.budget.otherCurrencies.split('\\').map((c) => this.sanitize(c)));
    const fullField = `${fullParts.join('\\')}\\`;

    this.push(`~K|${oldField}|${ratesField}|${fullField}||`);
  }

  private emitBimFiles(): void {
    const files = this.budget.bimFiles.map((f) => this.sanitize(f.trim())).filter(Boolean);
    if (files.length === 0) return;
    this.push(`~I|${files.join('\\')}|`);
  }

  private emitConceptRecords(key: string, isRoot: boolean, isChapter: boolean): void {
    if (this.emittedConcepts.has(key)) return;
    this.emittedConcepts.add(key);
    const concept = conceptOf(this.budget, key);
    if (!concept) return;
    if (concept.missing) {
      // The file breaks it down without saying what it is.
      const code = this.formatCode(concept.code, concept.chapter ? '#' : '');
      if (concept.text?.trimEnd()) this.push(`~T|${code}|${this.sanitize(concept.text.trimEnd(), { multiline: true })}|`);
      if (!concept.chapter && concept.breakdown.length > 0) this.emitPriceBreakdown(code, concept);
      return;
    }

    const suffix = isRoot ? '##' : isChapter || concept.chapter ? '#' : '';
    const writtenCode = this.formatCode(concept.code, suffix);
    const codeParts = [writtenCode];
    if (concept.aliases) {
      for (const alias of concept.aliases) {
        const cleanAlias = this.formatCode(alias, suffix === '##' ? '' : suffix);
        if (cleanAlias) codeParts.push(cleanAlias);
      }
    }

    const priceDecimals = isRoot || isChapter || concept.chapter
      ? this.budget.decimals.amount
      : concept.breakdown.length > 0
        ? this.budget.decimals.itemPrice
        : this.budget.decimals.simplePrice;

    const unit = this.sanitize(concept.unit);
    const summary = this.sanitize(concept.summary);
    const prices = concept.prices.map((p) => formatNumber(p, priceDecimals)).join('\\');
    const dates = (concept.dates ?? []).map((dt) => this.sanitize(dt)).join('\\');
    const type = concept.type !== undefined ? this.sanitize(concept.type) : '';

    this.push(`~C|${codeParts.join('\\')}|${unit}|${summary}|${prices}|${dates}|${type}|`);

    if (concept.text && concept.text.trimEnd()) {
      const text = this.sanitize(concept.text.trimEnd(), { multiline: true });
      this.push(`~T|${writtenCode}|${text}|`);
    }

    if (!isChapter && !concept.chapter && concept.breakdown.length > 0) {
      this.emitPriceBreakdown(writtenCode, concept);
    }
  }

  private emitPriceBreakdown(writtenCode: string, concept: Concept): void {
    const { factor: factorDec, yield: yieldDec } = this.budget.decimals;
    const hasPercentCodes = concept.breakdown.some((b) => b.percentCodes && b.percentCodes.length > 0);
    const compat: string[] = [];
    const full: string[] = [];
    for (const line of concept.breakdown) {
      const childCode = this.breakdownChildCode(line);
      const f = formatNumber(line.factor, factorDec);
      const y = formatNumber(line.yield, yieldDec);
      compat.push(childCode, f, y);
      if (hasPercentCodes) {
        const pct = (line.percentCodes ?? []).map((p) => this.sanitize(p.trim())).filter(Boolean).join(';');
        full.push(childCode, f, y, pct);
      }
    }
    if (hasPercentCodes) {
      this.push(`~D|${writtenCode}|${compat.join('\\')}\\|${full.join('\\')}\\|`);
    } else {
      this.push(`~D|${writtenCode}|${compat.join('\\')}\\|`);
    }
  }

  private breakdownChildCode(line: BreakdownLine): string {
    const target = conceptOf(this.budget, line.code);
    const raw = target ? target.code : line.code;
    return this.formatCode(raw, target?.chapter ? '#' : '');
  }

  /** Returns the unfactored measured quantity (`~M` total / `~D` yield) of an item. */
  private measuredQuantityOf(item: BudgetItem): number {
    const factor = item.factor;
    if (item.measured !== undefined) return item.measured;
    if (factor === undefined || factor === 1) return item.quantity;
    if (item.lines.some((l) => l.kind === 'formula' || l.dims.some((d) => d !== null))) {
      const sum = item.lines.reduce(
        (acc, l) => acc + roundTo(lineValue(l) ?? 0, this.budget.decimals.lineQuantity),
        0
      );
      return roundTo(sum, this.budget.decimals.quantity);
    }
    return factor !== 0 ? roundTo(item.quantity / factor, this.budget.decimals.quantity) : 0;
  }

  /**
   * Emits the budget tree in depth-first order without recursion. Each chapter emits its own
   * `~C`, `~T`, `~D` and direct children's `~M` before moving to the next sibling chapter so
   * repeated chapter codes stay separated when read back.
   */
  private emitTree(): void {
    interface Frame {
      item: BudgetItem;
      isRoot: boolean;
      parentCode: string | null;
      positions: number[];
    }
    const stack: Frame[] = [{ item: this.budget.root, isRoot: true, parentCode: null, positions: [] }];
    const emittedChapterBreakdowns = new Set<string>();

    while (stack.length > 0) {
      const { item, isRoot, parentCode, positions } = stack.pop()!;
      const writtenCode = this.writtenCodeOfKey(item.concept, isRoot, item.chapter);

      this.emitConceptRecords(item.concept, isRoot, item.chapter);

      if (item.chapter) {
        if (!isRoot && parentCode !== null && item.label) {
          const posField = `${positions.join('\\')}\\`;
          this.push(`~M|${parentCode}\\${writtenCode}|${posField}|1||${this.sanitize(item.label)}|`);
        }
        if (item.children.length > 0 && !emittedChapterBreakdowns.has(item.concept)) {
          emittedChapterBreakdowns.add(item.concept);
          const cells: string[] = [];
          const full: string[] = [];
          const hasPercentCodes = item.children.some((c) => c.percentCodes?.length);
          for (const child of item.children) {
            const childCode = this.writtenCodeOfKey(child.concept, false, child.chapter);
            const factor =
              child.chapter || child.factor === undefined
                ? '1'
                : formatNumber(child.factor, this.budget.decimals.factor);
            const qty = child.chapter
              ? formatNumber(1, this.budget.decimals.chapterYield)
              : formatNumber(this.measuredQuantityOf(child), this.budget.decimals.quantity);
            cells.push(childCode, factor, qty);
            full.push(childCode, factor, qty, (child.percentCodes ?? []).map((p) => this.sanitize(p)).join(';'));
          }
          this.push(`~D|${writtenCode}|${cells.join('\\')}\\|${hasPercentCodes ? `${full.join('\\')}\\|` : ''}`);
        }
        // Push children in reverse so stack pops them in document order.
        for (let i = item.children.length - 1; i >= 0; i--) {
          const child = item.children[i];
          stack.push({
            item: child,
            isRoot: false,
            parentCode: writtenCode,
            positions: [...positions, i + 1]
          });
        }
      } else if (parentCode !== null && (item.lines.length > 0 || item.label || this.budget.kind !== 'priceBank')) {
        // Always, as the standard asks: a chapter in several places has one breakdown, and other quantities in each.
        this.emitMeasurement(parentCode, writtenCode, positions, item);
      }
    }
  }

  private emitMeasurement(
    parentCode: string,
    childCode: string,
    positions: number[],
    item: BudgetItem
  ): void {
    const { units: unitDec, dimensions: dimDec, quantity: qtyDec } = this.budget.decimals;
    const posField = positions.length > 0 ? `${positions.join('\\')}\\` : '';
    // Without zeros at the end: they would claim more precision than a total that a program rounded has.
    const totalField = formatNumber(this.measuredQuantityOf(item), -Math.abs(qtyDec));
    const lineCells: string[] = [];
    let activeFormula = '';

    for (const line of item.lines) {
      const typeCode =
        line.kind === 'partial'
          ? '1'
          : line.kind === 'cumulative'
            ? '2'
            : line.kind === 'formula'
              ? '3'
              : '';
      const commentCell = this.formatMeasurementComment(line, activeFormula);
      if (line.kind === 'formula') {
        const nextFormula = line.comment.trim() || line.formula?.trim() || '';
        if (nextFormula) activeFormula = nextFormula;
      }
      const dims = line.dims.map((d, idx) =>
        d === null ? '' : formatNumber(d, idx === 0 ? unitDec : dimDec)
      );
      lineCells.push(typeCode, commentCell, dims[0], dims[1], dims[2], dims[3]);
    }

    const linesField = lineCells.length > 0 ? `${lineCells.join('\\')}\\` : '';
    const labelField = item.label ? this.sanitize(item.label) : '';
    this.push(`~M|${parentCode}\\${childCode}|${posField}|${totalField}|${linesField}|${labelField}|`);
  }

  private formatMeasurementComment(line: MeasurementLine, activeFormula: string): string {
    let base: string;
    if (line.kind === 'formula') {
      const own = line.comment.trim();
      const expr = own ? line.comment : line.formula && line.formula !== activeFormula ? line.formula : '';
      base = this.sanitize(expr, { stripHash: true });
    } else {
      base = this.sanitize(line.comment, { stripHash: true });
    }
    if (line.guids.length === 0) return base;
    const guids = line.guids
      .map((g) => this.sanitize(g.trim(), { stripHash: true }))
      .filter(Boolean);
    return guids.length > 0 ? `${base}#${guids.join('#')}` : base;
  }

  private emitRemainingConcepts(): void {
    for (const key of Object.keys(this.budget.concepts)) {
      const concept = conceptOf(this.budget, key);
      if (!concept) continue;
      this.emitConceptRecords(key, false, Boolean(concept.chapter));
    }
  }

  private emitRawRecords(): void {
    for (const raw of this.budget.rawRecords) {
      if (!raw) continue;
      const body = raw.startsWith('~') ? raw.slice(1) : raw;
      this.push(`~${body.endsWith('|') ? body : `${body}|`}`);
    }
  }
}

/**
 * Serializes a `Budget` back to FIEBDC-3 (`.bc3`) bytes.
 * Round-trips chapters, items, measurements, GUIDs, breakdowns, `~K` settings, `~I` files
 * and uninterpreted `rawRecords`.
 */
export function writeBc3(budget: Budget, options?: Bc3WriteOptions): Bc3WriteResult {
  const charset = options?.charset ?? 'ANSI';
  return new Writer(budget, charset).write();
}
