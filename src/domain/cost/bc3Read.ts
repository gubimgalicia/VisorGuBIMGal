import { isBc3AttachmentRecord } from './bc3Attachments';
import { isBc3EnvironmentalRecord } from './bc3Environmental';
import { isBc3ParametricRecord } from './parametricPrices';
import { isBc3SpecRecord } from './bc3Specs';
import { decodeBc3, type Bc3Charset } from './charset';
import { lineValue, roundTo, withFactor } from './measurement';
import {
  DEFAULT_DECIMALS,
  type BreakdownLine,
  type Budget,
  type BudgetDecimals,
  type BudgetItem,
  type BudgetKind,
  type BudgetRates,
  type Concept,
  type LineDims,
  type MeasurementLine
} from './types';

export type Bc3WarningKind =
  /** Text in another character set than the header says, or converted twice. */
  | 'charset'
  /** Not a number where one was expected; it counts as empty. */
  | 'badNumber'
  /** Text after the last separator of a record, which the format tells to ignore. */
  | 'ignoredText'
  /** A concept that others use and the file does not describe. */
  | 'missingConcept'
  /** Two different chapters with the same code. Both are read. */
  | 'repeatedChapter'
  /** A chapter inside itself, or too many levels or rows: cut there. */
  | 'cycle'
  | 'tooLarge'
  /** The file has no single root, or measurements without a budget: they hang from a new root. */
  | 'noRoot'
  /** Measurements of something that its chapter does not contain. */
  | 'orphanMeasurement'
  /** Zeros that stand for empty cells: only so do the lines give the total of the file. */
  | 'zerosAsEmpty'
  /** The lines do not give the total of the file. The lines count. */
  | 'quantityMismatch'
  /** The chapter and the measurement give different quantities. The measurement counts. */
  | 'yieldMismatch'
  /** A chapter that counts more or less than once. It counts as one. */
  | 'chapterQuantity'
  | 'badFormula'
  | 'noCurrency'
  /** Chapters that no other one contains, in a file with a root. They stay out of the budget. */
  | 'looseChapter'
  /** The written price of an item is not the one of its breakdown. */
  | 'priceMismatch'
  /** Records that the viewer keeps but does not use, such as attached files. */
  | 'unusedRecords';

export interface Bc3Warning {
  kind: Bc3WarningKind;
  count: number;
  /** The first ones: number of the record, from 1, and code or text that it is about. */
  samples: Array<{ record: number; about: string }>;
}

export interface Bc3Import {
  budget: Budget;
  warnings: Bc3Warning[];
  charset: Bc3Charset;
}

/** The file has nothing that can be read as FIEBDC-3. */
export class NotBc3Error extends Error {
  constructor() {
    super('not a FIEBDC-3 file');
    this.name = 'NotBc3Error';
  }
}

const MAX_SAMPLES = 20;
const MAX_LEVELS = 60;
/** Chapters shared by others are repeated in the tree: a small file could ask for millions of rows. */
const MAX_ITEMS = 300_000;

class Warnings {
  private readonly byKind = new Map<Bc3WarningKind, Bc3Warning>();

  add(kind: Bc3WarningKind, record: number, about: string): void {
    let warning = this.byKind.get(kind);
    if (!warning) this.byKind.set(kind, (warning = { kind, count: 0, samples: [] }));
    warning.count++;
    if (warning.samples.length < MAX_SAMPLES) warning.samples.push({ record, about: about.slice(0, 80) });
  }

  list(): Bc3Warning[] {
    return [...this.byKind.values()];
  }
}

const bare = (code: string): string => code.trim().replace(/#+$/, '');
/** Blanks before a separator do not count. */
const cells = (field: string | undefined): string[] => (field ?? '').split('\\').map((c) => c.trimEnd());
const isBlank = (field: string | undefined): boolean => !field || field.trim() === '';

interface Measurement {
  record: number;
  parent: string | null;
  child: string;
  positions: number[];
  total: number | null;
  /** Decimals that the total is written with. */
  totalDecimals: number;
  lines: MeasurementLine[];
  /** The last one, for the lines that come without their own. */
  formula: string;
  label: string;
}

/** Measurements of one item in one chapter. Indexed, as a file may repeat an item thousands of times. */
class MeasurementSet {
  readonly all: Measurement[] = [];
  private readonly byPath = new Map<string, Measurement>();
  private readonly byLast = new Map<number, Measurement[]>();
  /** Without a position. */
  private readonly unplaced: Measurement[] = [];
  private readonly claimed = new Set<Measurement>();
  private firstFree = 0;

  /** Without positions, the last one that has none. */
  at(positions: readonly number[]): Measurement | undefined {
    return positions.length > 0 ? this.byPath.get(positions.join()) : this.unplaced.at(-1);
  }

  add(m: Measurement): void {
    this.all.push(m);
    if (m.positions.length === 0) {
      this.unplaced.push(m);
      return;
    }
    const path = m.positions.join();
    if (!this.byPath.has(path)) this.byPath.set(path, m);
    const last = m.positions.at(-1) ?? 0;
    const same = this.byLast.get(last);
    if (same) same.push(m);
    else this.byLast.set(last, [m]);
  }

  isClaimed(m: Measurement): boolean {
    return this.claimed.has(m);
  }

  claim(m: Measurement): Measurement {
    this.claimed.add(m);
    return m;
  }

  /**
   * The one for this place. Files that only give the last position, or count in another way, get the next free one.
   * `nth` is which of its brothers with the same code it is. Null when it is the only one.
   */
  take(positions: readonly number[], nth: number | null): Measurement | undefined {
    const exact = this.byPath.get(positions.join());
    if (exact) return this.claim(exact);
    const same = this.byLast.get(positions.at(-1) ?? 0) ?? [];
    while (same.length > 0 && this.claimed.has(same[0])) same.shift();
    if (same.length > 0) return this.claim(same[0]);
    if (this.unplaced.length > 0) {
      const m = nth === null ? this.unplaced.at(-1) : this.unplaced[nth];
      return m && this.claim(m);
    }
    if (nth !== null) return undefined;
    while (this.firstFree < this.all.length && this.claimed.has(this.all[this.firstFree])) this.firstFree++;
    // A chapter that others share comes up more than once, with the same measurements.
    return this.claim(this.all[this.firstFree] ?? this.all[0]);
  }
}

/** A child of a chapter, as `~D` or `~Y` gives it. */
interface Child {
  code: string;
  chapter: boolean;
  /** Factor by yield. */
  quantity: number;
  factor: number;
  yield: number;
  percentCodes?: string[];
  record: number;
}

/** What a file says of one concept, while it is read. */
interface Draft {
  concept: Concept;
  root: boolean;
  children: Child[];
  breakdown: BreakdownLine[];
  described: boolean;
  /** Record of its breakdown, or 0. */
  brokenDown: number;
  record: number;
}

/** GUID of IFC, or unique id of Revit. A shorter word after a `#` is part of the comment. */
const ELEMENT_ID = /^(?:[0-3][0-9A-Za-z_$]{21}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:-[0-9a-f]{8})?)$/i;

export const isElementId = (text: string): boolean => ELEMENT_ID.test(text.trim());

/** Parts the elements from the end of a comment. What does not look like one stays in the comment. */
export function splitElementIds(text: string): { comment: string; guids: string[] } {
  const parts = text.split('#');
  const guids: string[] = [];
  while (parts.length > 1 && ELEMENT_ID.test(parts[parts.length - 1].trim())) guids.unshift(parts.pop()!.trim());
  return { comment: parts.join('#').trimEnd(), guids };
}

const KINDS: Record<string, BudgetKind> = { '1': 'priceBank', '2': 'budget', '3': 'certification', '4': 'priceUpdate' };

class Reader {
  readonly warnings = new Warnings();
  private readonly drafts = new Map<string, Draft>();
  /** Code, or synonym, to the keys of its concepts: more than one only for repeated chapters. */
  private readonly keys = new Map<string, string[]>();
  private readonly measurements = new Map<string, MeasurementSet>();
  private readonly raw: string[] = [];
  private readonly bimFiles: string[] = [];
  private header: Budget['header'] = {
    owner: '', version: '', date: '', program: '', title: '', priceLabels: [], comment: '', baseUrl: ''
  };
  private kind: BudgetKind | undefined;
  private certification: Budget['certification'];
  private currency = '';
  private otherCurrencies = '';
  private decimals: BudgetDecimals = { ...DEFAULT_DECIMALS };
  private rates: BudgetRates = { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 0 };
  private record = 0;
  /** Keys of concepts that turned out to be another one. */
  private readonly joined = new Map<string, string>();

  read(text: string): Budget {
    // A `~` inside a text does not start a record: a letter and a separator must follow.
    const records = text.split(/~(?=\s*[A-Za-z]\s*\|)/);
    if (records.length < 2) throw new NotBc3Error();
    for (let i = 1; i < records.length; i++) {
      this.record = i;
      this.readRecord(records[i]);
    }
    if (this.drafts.size === 0 && this.measurements.size === 0) throw new NotBc3Error();
    for (const set of this.measurements.values()) {
      for (const m of set.all) while (m.parent !== null && this.joined.has(m.parent)) m.parent = this.joined.get(m.parent)!;
    }
    const builder = new TreeBuilder(this.drafts, this.keys, this.measurements, this.warnings, this.decimals);
    const root = builder.build();
    this.raw.push(...builder.looseChapters());
    if (!this.currency) this.warnings.add('noCurrency', 0, '');
    return {
      // A bank has no total. A budget may well have one of everything.
      kind:
        this.kind ??
        (this.measurements.size > 0 || hasQuantities(root) || (this.drafts.get(root.concept)?.concept.prices[0] ?? 0) !== 0
          ? 'budget'
          : 'priceBank'),
      header: this.header,
      ...(this.certification ? { certification: this.certification } : {}),
      currency: this.currency,
      ...(this.otherCurrencies ? { otherCurrencies: this.otherCurrencies } : {}),
      root,
      concepts: Object.fromEntries(
        [...this.drafts].map(([key, d]) => [key, { ...d.concept, breakdown: d.concept.chapter ? [] : d.breakdown }])
      ),
      rates: this.rates,
      decimals: this.decimals,
      bimFiles: this.bimFiles,
      rawRecords: this.raw
    };
  }

  private readRecord(source: string): void {
    const fields = source.split('|');
    const rest = fields.pop()!;
    // The end-of-file mark of MS-DOS is not text.
    if (rest.replace(/[\s\x1a]/g, '')) this.warnings.add('ignoredText', this.record, rest.trim());
    switch (fields[0].trim().toUpperCase()) {
      case 'V': return this.readHeader(fields);
      case 'K': return this.readCoefficients(fields);
      case 'C': return this.readConcept(fields);
      case 'D': return this.readBreakdown(fields, false);
      case 'Y': return this.readBreakdown(fields, true);
      case 'T': return this.readText(fields);
      case 'M': return this.readMeasurement(fields, false);
      case 'N': return this.readMeasurement(fields, true);
      case 'B': return this.readRename(fields);
      case 'I': {
        for (const name of cells(fields[1])) if (name.trim()) this.bimFiles.push(name.trim());
        return;
      }
      default:
        this.raw.push(`${fields.join('|')}|`);
        if (
          !isBc3AttachmentRecord(fields[0]) &&
          !isBc3EnvironmentalRecord(fields[0], fields.slice(2).join('|')) &&
          !isBc3ParametricRecord(fields[0]) &&
          !isBc3SpecRecord(fields[0])
        ) {
          this.warnings.add('unusedRecords', this.record, `~${fields[0].trim()} ${(fields[1] ?? '').trim()}`);
        }
    }
  }

  private number(text: string | undefined): number | null {
    const clean = (text ?? '').trim();
    if (!clean) return null;
    // The format asks for a point. A single comma can only be a decimal one.
    const value = Number(/^[-+]?\d*,\d*$/.test(clean) ? clean.replace(',', '.') : clean);
    if (Number.isFinite(value)) return value;
    this.warnings.add('badNumber', this.record, clean);
    return null;
  }

  /** How many decimals: a whole number, and not one that no figure has. */
  private decimalsIn(text: string | undefined): number | null {
    const value = this.number(text);
    if (value === null) return null;
    const whole = Math.max(-10, Math.min(10, Math.trunc(value)));
    if (whole !== value) this.warnings.add('badNumber', this.record, String(text).trim());
    return whole;
  }

  private readHeader(f: string[]): void {
    const [version = '', date = ''] = cells(f[2]);
    const [title = '', ...labels] = cells(f[4]);
    while (labels.at(-1) === '') labels.pop();
    const text = (i: number) => (f[i] ?? '').trim();
    this.header = {
      owner: text(1),
      version: version.trim(),
      date: date.trim(),
      program: text(3),
      title: title.trim(),
      priceLabels: labels.map((l) => l.trim()),
      comment: text(6),
      baseUrl: text(10)
    };
    this.kind = KINDS[text(7)];
    if (this.kind === 'certification') this.certification = { number: this.number(f[8]) ?? 0, date: text(9) };
  }

  private readCoefficients(f: string[]): void {
    // What a second record leaves empty stays as the first one said.
    const rates = cells(f[2]).map((c) => this.number(c));
    const known = this.rates;
    this.rates = {
      indirect: rates[0] ?? known.indirect,
      overhead: rates[1] ?? known.overhead,
      profit: rates[2] ?? known.profit,
      discount: rates[3] ?? known.discount,
      vat: rates[4] ?? known.vat
    };

    // Only the first currency: the price that is used is the first one too.
    const upToCurrency = (field: string | undefined) => {
      const list = cells(field).map((c) => c.trim());
      const at = list.findIndex((c) => /^[A-Za-z]/.test(c));
      if (at >= 0) this.currency = list[at].toUpperCase();
      const rest = at < 0 ? [] : list.slice(at + 1);
      while (rest.at(-1) === '') rest.pop();
      const values = (at < 0 ? list : list.slice(0, at)).map((c) => this.decimalsIn(c));
      while (at < 0 && values.at(-1) === null) values.pop();
      return { values, at, rest: rest.join('\\') };
    };
    const old = upToCurrency(f[1]);
    const full = upToCurrency(f[3]);
    const or = (value: number | null | undefined, other: number) => value ?? other;
    if (full.rest) this.otherCurrencies = full.rest;
    const d = this.decimals;
    if (full.values.some((v) => v !== null)) {
      // Two places are empty, as their fields no longer exist. Some files leave them out.
      const compact = full.at === 12 || (full.at < 0 && full.values.length === 12 && full.values[2] !== null && full.values[5] !== null);
      const v = compact ? full.values : full.values.filter((_, i) => i !== 2 && i !== 5);
      this.decimals = {
        chapterYield: or(v[0], d.chapterYield),
        amount: or(v[1], d.amount),
        factor: or(v[2], d.factor),
        yield: or(v[3], d.yield),
        itemPrice: or(v[4], d.itemPrice),
        breakdownAmount: or(v[5], d.breakdownAmount),
        simplePrice: or(v[6], d.simplePrice),
        units: or(v[7], d.units),
        dimensions: or(v[8], d.dimensions),
        quantity: or(v[9], d.quantity),
        lineQuantity: or(v[10], d.lineQuantity),
        auxiliaryPrice: or(v[11], d.auxiliaryPrice)
      };
    } else if (old.values.some((v) => v !== null)) {
      const [units, dimensions, quantity, yields, line, , price, amount] = old.values;
      this.decimals = {
        chapterYield: or(yields, d.chapterYield),
        amount: or(amount, d.amount),
        factor: or(yields, d.factor),
        yield: or(yields, d.yield),
        itemPrice: or(price, d.itemPrice),
        breakdownAmount: or(line, d.breakdownAmount),
        simplePrice: or(price, d.simplePrice),
        units: or(units, d.units),
        dimensions: or(dimensions, d.dimensions),
        quantity: or(quantity, d.quantity),
        lineQuantity: or(quantity, d.lineQuantity),
        auxiliaryPrice: or(price, d.auxiliaryPrice)
      };
    }
  }

  private newDraft(code: string, key = code): Draft {
    const concept: Concept = { code, unit: '', summary: '', prices: [], breakdown: [] };
    const draft: Draft = { concept, root: false, children: [], breakdown: [], described: false, brokenDown: 0, record: 0 };
    this.drafts.set(key, draft);
    const list = this.keys.get(code);
    if (list) list.push(key);
    else this.keys.set(code, [key]);
    return draft;
  }

  /** The concept that a record is about: the last one with that code. */
  private draftOf(written: string): Draft {
    const code = bare(written);
    const key = this.keys.get(code)?.at(-1);
    const draft = (key !== undefined && this.drafts.get(key)) || this.newDraft(code);
    if (written.trim().endsWith('##')) draft.root = true;
    if (written.trim().endsWith('#')) draft.concept.chapter = true;
    return draft;
  }

  private readConcept(f: string[]): void {
    const [written, ...others] = cells(f[1]).filter((c) => c.trim());
    if (written === undefined) return;
    // An empty field says nothing, and leaves what an earlier record said. `NUL` is what empties it.
    const said = (field: string | undefined, before: string) => {
      const text = (field ?? '').trim();
      return text === 'NUL' ? '' : text || before;
    };
    const summary = said(f[3], '');
    let draft = this.draftOf(written);
    const isChapter = written.trim().endsWith('#') && !written.trim().endsWith('##');
    // Another chapter with the same code, or new data for the first: how many times it is used will tell.
    const known = draft.concept.summary;
    if (draft.described && isChapter && (draft.brokenDown > 0 || (known && summary && known !== summary))) {
      const code = bare(written);
      draft = this.newDraft(code, `${code}@${this.keys.get(code)!.length + 1}`);
      draft.concept.chapter = true;
    }
    if (!draft.described) draft.record = this.record;
    draft.described = true;
    const { concept } = draft;
    concept.unit = said(f[2], concept.unit);
    concept.summary = said(f[3], concept.summary);
    const prices = cells(f[4]).map((c) => this.number(c));
    while (prices.length > 0 && prices.at(-1) === null) prices.pop();
    if (prices.length > 0) concept.prices = prices.map((p) => p ?? 0);
    // Each date is of the price in its place: one that is empty keeps it.
    const dates = cells(f[5]).map((c) => c.trim());
    while (dates.at(-1) === '') dates.pop();
    if (dates.length > 0) concept.dates = dates;
    if (!isBlank(f[6])) concept.type = said(f[6], '') || undefined;
    for (const other of others.map(bare)) {
      if (!other || (this.keys.has(other) && !this.join(other, draft))) continue;
      this.keys.set(other, this.keys.get(concept.code)!);
      (concept.aliases ??= []).push(other);
    }
  }

  /** A code that others used before its concept said that it is one of its synonyms: what they said is about it. */
  private join(code: string, draft: Draft): boolean {
    const [key, ...more] = this.keys.get(code)!;
    const early = this.drafts.get(key);
    if (!early || early === draft || early.described || more.length > 0 || early.concept.code !== code) return false;
    draft.root ||= early.root;
    if (early.concept.chapter) draft.concept.chapter = true;
    if (early.concept.text) draft.concept.text ??= early.concept.text;
    if (early.brokenDown > 0 && draft.brokenDown === 0) {
      ({ children: draft.children, breakdown: draft.breakdown, brokenDown: draft.brokenDown } = early);
    }
    this.drafts.delete(key);
    this.joined.set(key, this.keys.get(draft.concept.code)!.at(-1)!);
    return true;
  }

  private readText(f: string[]): void {
    if (isBlank(f[1])) return;
    const text = (f[2] ?? '').trimEnd();
    if (text.trim() === 'NUL') delete this.draftOf(f[1]).concept.text;
    else if (text) this.draftOf(f[1]).concept.text = text;
  }

  private readRename(f: string[]): void {
    const from = bare(f[1] ?? '');
    const to = bare(f[2] ?? '');
    const keys = this.keys.get(from);
    if (!keys) return;
    if (!to) {
      const codes = new Set([...this.keys].filter(([, list]) => list === keys).map(([code]) => code));
      for (const code of codes) this.keys.delete(code);
      for (const key of keys) this.drafts.delete(key);
      const measured = [...this.measurements].filter(([, { all: [m] }]) => codes.has(m.child) || keys.includes(m.parent ?? ''));
      for (const [key] of measured) this.measurements.delete(key);
      const isOther = (line: { code: string }) => !codes.has(line.code);
      for (const d of this.drafts.values()) {
        d.children = d.children.filter(isOther);
        d.breakdown = d.breakdown.filter(isOther);
      }
    } else if (!this.keys.has(to)) {
      this.keys.set(to, keys);
      for (const key of keys) this.drafts.get(key)!.concept.code = to;
    }
  }

  private readBreakdown(f: string[], add: boolean): void {
    if (isBlank(f[1])) return;
    const draft = this.draftOf(f[1]);
    if (!add) this.makeRoom(bare(f[1]));
    // The third field is the full one. The second is for programs from before it.
    const full = !isBlank(f[3]);
    const list = cells(full ? f[3] : f[2]);
    const width = full ? 4 : 3;
    const children: Child[] = [];
    const breakdown: BreakdownLine[] = [];
    for (let i = 0; i < list.length; i += width) {
      const written = list[i].trim();
      if (!written) continue;
      const factor = this.number(list[i + 1]) ?? 1;
      const amount = this.number(list[i + 2]) ?? 1;
      const percentCodes = full ? (list[i + 3] ?? '').split(';').map((c) => c.trim()).filter(Boolean) : [];
      const code = bare(written);
      const percents = percentCodes.length > 0 ? { percentCodes } : {};
      children.push({ code, chapter: written.endsWith('#'), quantity: factor * amount, factor, yield: amount, ...percents, record: this.record });
      breakdown.push({ code, factor, yield: amount, ...percents });
    }
    if (!add) {
      draft.children = [];
      draft.breakdown = [];
    }
    draft.brokenDown = this.record;
    for (const c of children) draft.children.push(c);
    for (const b of breakdown) draft.breakdown.push(b);
  }

  /**
   * Some files describe all their chapters first and break them down later. The breakdowns of those that share
   * a code come in the same order, so each new one moves the others to the chapter before.
   */
  private makeRoom(code: string): void {
    const drafts = (this.keys.get(code) ?? []).map((key) => this.drafts.get(key)!);
    if (drafts.length < 2 || drafts.at(-1)!.brokenDown === 0) return;
    let empty = drafts.length - 1;
    while (empty >= 0 && drafts[empty].brokenDown > 0) empty--;
    // Only when it was described before the breakdowns: otherwise it is a chapter without content.
    if (empty < 0 || drafts.at(-1)!.record > drafts[empty + 1].brokenDown) return;
    for (let i = empty; i < drafts.length - 1; i++) {
      ({ children: drafts[i].children, breakdown: drafts[i].breakdown, brokenDown: drafts[i].brokenDown } = drafts[i + 1]);
    }
  }

  private readMeasurement(f: string[], add: boolean): void {
    const codes = cells(f[1]).map((c) => c.trim()).filter(Boolean);
    if (codes.length === 0) return;
    const child = bare(codes[codes.length - 1]);
    const parentDraft = codes.length > 1 ? this.draftOf(codes[0]) : null;
    const parent = parentDraft && this.keys.get(bare(codes[0]))!.at(-1)!;
    const positions = cells(f[2]).map((c) => Number(c.trim())).filter((n) => Number.isInteger(n) && n > 0);
    const list = cells(f[4]);
    const lines: MeasurementLine[] = [];
    const key = measurementKey(parent, child);
    let set = this.measurements.get(key);
    if (!set) this.measurements.set(key, (set = new MeasurementSet()));
    const known = set.at(positions);
    let formula = (add && known?.formula) || '';
    for (let i = 0; i + 1 < list.length; i += 6) {
      const type = list[i].trim();
      const { comment, guids } = splitElementIds(list[i + 1] ?? '');
      const dims = [2, 3, 4, 5].map((n) => this.number(list[i + n])) as LineDims;
      if (!type && !comment && guids.length === 0 && dims.every((d) => d === null)) {
        // The last separator of the field, or a blank row that someone left between others.
        if (i + 6 < list.length) lines.push({ kind: 'normal', comment, guids, dims });
        continue;
      }
      if (type === '3') {
        // Without one of its own, it goes on with the formula before.
        if (comment.trim()) formula = comment.trim();
        const line: MeasurementLine = { kind: 'formula', comment, guids, dims, formula };
        if (lineValue(line) === null) this.warnings.add('badFormula', this.record, formula || child);
        lines.push(line);
      } else {
        lines.push({ kind: type === '1' ? 'partial' : type === '2' ? 'cumulative' : 'normal', comment, guids, dims });
      }
    }
    const written = (f[3] ?? '').trim();
    const read: Measurement = {
      record: this.record,
      parent,
      child,
      positions,
      total: this.number(written),
      totalDecimals: /[.,](\d*)/.exec(written)?.[1].length ?? 0,
      lines,
      formula,
      label: (f[5] ?? '').trim()
    };
    // Without positions, another record may be for a brother with the same code.
    if (!known || (!add && positions.length === 0)) set.add(read);
    else if (add) {
      for (const line of lines) known.lines.push(line);
      known.formula = formula;
      if (read.total !== null) known.total = (known.total ?? 0) + read.total;
      known.totalDecimals = Math.max(known.totalDecimals, read.totalDecimals);
    } else Object.assign(known, read);
  }
}

/** `/` parts the steps of an id and `#` numbers them, so neither may come from a code. */
export const encodeId = (code: string): string => code.replace(/[%/#]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

/** A price bank lists each item once. */
function hasQuantities(item: BudgetItem): boolean {
  return item.chapter ? item.children.some(hasQuantities) : item.quantity !== 1;
}

const measurementKey = (parent: string | null, child: string): string => JSON.stringify([parent, child]);

/** Puts chapters, items and measurements in their places. */
class TreeBuilder {
  private items = 0;
  /** How many times each code of a repeated chapter has come up. */
  private readonly seen = new Map<string, number>();

  /** Chapters that are in the tree. A second time, their measurements are those of another place. */
  private readonly placed = new Set<string>();

  private readonly drafts: Map<string, Draft>;
  private readonly keys: Map<string, string[]>;
  private readonly measurements: Map<string, MeasurementSet>;
  private readonly warnings: Warnings;
  private readonly decimals: BudgetDecimals;

  constructor(
    drafts: Map<string, Draft>,
    keys: Map<string, string[]>,
    measurements: Map<string, MeasurementSet>,
    warnings: Warnings,
    decimals: BudgetDecimals
  ) {
    this.drafts = drafts;
    this.keys = keys;
    this.measurements = measurements;
    this.warnings = warnings;
    this.decimals = decimals;
  }

  build(): BudgetItem {
    this.mergeRepetitions();
    this.useMainCodes();
    for (const [, d] of this.drafts) {
      if (d.described) continue;
      d.concept.missing = true;
      this.warnings.add('missingConcept', 0, d.concept.code);
    }
    this.markChapters();
    this.addMeasuredChildren();

    const root = this.buildRoot();
    for (const set of this.measurements.values()) {
      for (const m of set.all) {
        // Those of a chapter only give it a label.
        if (set.isClaimed(m) || this.isChapter(this.keys.get(m.child)?.[0] ?? '')) continue;
        this.warnings.add('orphanMeasurement', m.record, m.child);
      }
    }
    this.checkBreakdowns();
    return root;
  }

  /** The breakdowns of the chapters that did not find a place, to write them again. */
  looseChapters(): string[] {
    const records: string[] = [];
    for (const [key, { concept, children, record }] of this.drafts) {
      if (!concept.chapter || children.length === 0 || this.placed.has(key)) continue;
      this.warnings.add('looseChapter', record, `${concept.code} ${concept.summary}`.trim());
      const lines = children.map((c) => {
        const mark = c.chapter || this.isChapter(this.keys.get(c.code)?.[0] ?? '') ? '#' : '';
        return `${c.code}${mark}\\${c.factor}\\${c.yield}\\${(c.percentCodes ?? []).join(';')}\\`;
      });
      records.push(`D|${concept.code}#||${lines.join('')}|`);
    }
    return records;
  }

  /** Some files do not mark their chapters. Without a unit, whoever has measurements or chapters inside is one. */
  private markChapters(): void {
    const parents = new Map<string, string[]>();
    const found: string[] = [];
    const mark = (key: string) => {
      const concept = this.drafts.get(key)?.concept;
      if (!concept || concept.chapter) return;
      concept.chapter = true;
      found.push(key);
    };
    for (const [key, d] of this.drafts) {
      if (d.concept.chapter) found.push(key);
      for (const child of d.children) {
        const list = parents.get(child.code);
        if (list) list.push(key);
        else parents.set(child.code, [key]);
      }
    }
    for (const d of this.drafts.values()) {
      for (const c of d.children) if (c.chapter) for (const key of this.keys.get(c.code) ?? []) mark(key);
    }
    const markWithoutUnit = (key: string | null) => {
      if (key !== null && !this.drafts.get(key)?.concept.unit) mark(key);
    };
    for (const { all } of this.measurements.values()) markWithoutUnit(all[0].parent);
    while (found.length > 0) for (const p of parents.get(this.drafts.get(found.pop()!)!.concept.code) ?? []) markWithoutUnit(p);
  }

  /** A file of measurements alone has chapters that say nothing of what they contain. */
  private addMeasuredChildren(): void {
    const empty = new Set([...this.drafts].filter(([, d]) => d.concept.chapter && d.children.length === 0).map(([k]) => k));
    const last = (m: Measurement) => m.positions.at(-1) ?? 0;
    for (const m of [...this.measurements.values()].flatMap((set) => set.all).sort((a, b) => last(a) - last(b))) {
      if (m.parent === null || !empty.has(m.parent)) continue;
      const child = { code: m.child, chapter: false, quantity: m.total ?? 1, factor: 1, yield: m.total ?? 1, record: m.record };
      this.drafts.get(m.parent)!.children.push(child);
    }
  }

  /** Synonyms and old codes, wherever they are used, become the code of the concept. */
  private useMainCodes(): void {
    const main = (code: string) => this.drafts.get(this.keys.get(code)?.[0] ?? '')?.concept.code ?? code;
    for (const d of this.drafts.values()) for (const line of [...d.children, ...d.breakdown]) {
      line.code = main(line.code);
      if (line.percentCodes) line.percentCodes = line.percentCodes.map((code) => main(bare(code)));
    }
    const all = [...this.measurements.values()].flatMap((set) => set.all);
    this.measurements.clear();
    for (const m of all) {
      m.child = main(m.child);
      const key = measurementKey(m.parent, m.child);
      let set = this.measurements.get(key);
      if (!set) this.measurements.set(key, (set = new MeasurementSet()));
      set.add(m);
    }
  }

  private isChapter(key: string): boolean {
    return Boolean(this.drafts.get(key)?.concept.chapter);
  }

  /** A chapter that is described twice but used once is one chapter: the later data complete the first. */
  private mergeRepetitions(): void {
    const uses = new Map<string, number>();
    for (const d of this.drafts.values()) for (const c of d.children) uses.set(c.code, (uses.get(c.code) ?? 0) + 1);
    const moved = new Map<string, string>();
    for (const [code, list] of this.keys) {
      if (list.length < 2) continue;
      if ((uses.get(code) ?? 0) >= list.length) {
        for (const key of list.slice(1)) {
          const { concept, record } = this.drafts.get(key)!;
          this.warnings.add('repeatedChapter', record, `${code} ${concept.summary}`);
        }
        continue;
      }
      const first = this.drafts.get(list[0])!;
      for (const key of list.splice(1)) {
        const later = this.drafts.get(key)!;
        const { unit, summary, prices } = first.concept;
        first.concept = { ...first.concept, ...later.concept, code: first.concept.code };
        first.concept.unit ||= unit;
        first.concept.summary ||= summary;
        if (first.concept.prices.length === 0) first.concept.prices = prices;
        if (later.children.length > 0) ({ children: first.children, breakdown: first.breakdown } = later);
        this.drafts.delete(key);
        moved.set(key, list[0]);
      }
    }
    for (const set of this.measurements.values()) for (const m of set.all) m.parent = moved.get(m.parent ?? '') ?? m.parent;
  }

  private buildRoot(): BudgetItem {
    const roots = [...this.drafts].filter(([, d]) => d.root).map(([key]) => key);
    const hasChapters = [...this.drafts.values()].some((d) => d.concept.chapter && !d.root);
    if (roots.length === 1 && !hasChapters && this.drafts.get(roots[0])!.children.length === 0) {
      const root = this.drafts.get(roots[0])!;
      root.children = this.unused().map(({ code }) => ({ code, chapter: false, quantity: 1, factor: 1, yield: 1, record: root.record }));
    }
    if (roots.length === 1) return this.item(roots[0], { path: '', positions: [], quantity: 1, open: new Set() });

    // Without a root of its own: whatever nothing else contains.
    const inside = new Set([...this.drafts.values()].flatMap((d) => d.children.map((c) => c.code)));
    const tops = [...this.drafts].filter(([, d]) => !inside.has(d.concept.code) && d.concept.chapter).map(([key]) => key);
    // Every chapter is inside another one: some of them go round in circles.
    const round = tops.length === 0 ? [...this.drafts].find(([, d]) => d.concept.chapter) : undefined;
    if (round) tops.push(round[0]);
    if (roots.length === 0 && tops.length === 1) {
      return this.item(tops[0], { path: '', positions: [], quantity: 1, open: new Set() });
    }
    this.warnings.add('noRoot', 0, tops.map((k) => this.drafts.get(k)!.concept.code).join(', '));
    const concept: Concept = { code: '', unit: '', summary: '', prices: [], chapter: true, breakdown: [] };
    this.drafts.set('', { concept, root: true, children: [], breakdown: [], described: true, brokenDown: 0, record: 0 });
    const root: BudgetItem = { id: '', concept: '', code: '', chapter: true, children: [], quantity: 1, lines: [] };
    const ids = new Map<string, number>();
    const place = (key: string, code: string, loose?: Measurement) => {
      const at = root.children.length + 1;
      root.children.push(
        this.item(key, { path: this.freeId(ids, '', code), positions: [at], quantity: loose?.total ?? 1, open: new Set(), loose })
      );
    };
    for (const key of tops) place(key, this.drafts.get(key)!.concept.code);
    // A list of measurements that belongs to no budget.
    for (const set of this.measurements.values()) {
      for (const m of set.all) if (m.parent === null) place(this.keyOf(m.child, m.record), m.child, set.claim(m));
    }
    // A list of prices, and nothing else.
    if (root.children.length === 0) for (const { key, code } of this.unused().slice(0, MAX_ITEMS)) place(key, code);
    return root;
  }

  /** The prices that no other one uses. */
  private unused(): Array<{ key: string; code: string }> {
    const used = new Set([...this.drafts.values()].flatMap((d) => d.children.map((c) => c.code)));
    return [...this.drafts]
      .filter(([, d]) => d.described && !d.root && !d.concept.chapter && !used.has(d.concept.code))
      .map(([key, d]) => ({ key, code: d.concept.code }));
  }

  /** `ids` counts how many brothers have each code. */
  private freeId(ids: Map<string, number>, parent: string, code: string): string {
    const n = (ids.get(code) ?? 0) + 1;
    ids.set(code, n);
    // The separator, inside a code, would make two paths the same.
    const step = encodeId(code);
    return `${parent ? `${parent}/` : ''}${step}${n > 1 ? `#${n}` : ''}`;
  }

  /** The concept with this code. Each use of a repeated one takes the next. */
  private keyOf(code: string, record: number): string {
    const list = this.keys.get(code);
    if (list) {
      if (list.length === 1) return list[0];
      const n = this.seen.get(code) ?? 0;
      this.seen.set(code, n + 1);
      return list[Math.min(n, list.length - 1)];
    }
    this.warnings.add('missingConcept', record, code);
    const concept: Concept = { code, unit: '', summary: '', prices: [], missing: true, breakdown: [] };
    this.drafts.set(code, { concept, root: false, children: [], breakdown: [], described: false, brokenDown: 0, record: 0 });
    this.keys.set(code, [code]);
    return code;
  }

  private item(
    key: string,
    at: {
      path: string;
      positions: number[];
      quantity: number;
      open: ReadonlySet<string>;
      parent?: string;
      child?: Child;
      /** See `MeasurementSet.take`. */
      nth?: number | null;
      loose?: Measurement;
      /** Its chapter came up before, in another place. */
      again?: boolean;
    }
  ): BudgetItem {
    this.items++;
    const draft = this.drafts.get(key)!;
    const { concept } = draft;
    const chapter = this.isChapter(key);
    const measurement = at.loose ?? this.measurementOf(at.parent, concept.code, at.positions, at.nth ?? null);
    const factor = chapter ? 1 : (at.child?.factor ?? 1);
    const measured = chapter ? 1 : this.measuredIn(measurement, at.child?.yield ?? at.quantity, concept.code);
    const item: BudgetItem = {
      id: at.path,
      concept: key,
      code: concept.code,
      chapter,
      children: [],
      quantity: factor === 1 ? measured : withFactor(measured, factor, concept.code, this.decimals.quantity),
      ...(factor === 1 ? {} : { factor, measured }),
      ...(at.child?.percentCodes ? { percentCodes: at.child.percentCodes } : {}),
      lines: chapter ? [] : (measurement?.lines ?? []),
      ...(measurement?.label ? { label: measurement.label } : {})
    };
    if (!chapter) {
      if (measurement && !at.again) this.checkQuantity(measurement, item.quantity, at.quantity, concept.code);
      return item;
    }
    const again = this.placed.has(key);
    this.placed.add(key);

    const open = new Set(at.open).add(key);
    const ids = new Map<string, number>();
    const times = new Map<string, number>();
    for (const c of draft.children) times.set(c.code, (times.get(c.code) ?? 0) + 1);
    const seen = new Map<string, number>();
    for (const [i, child] of draft.children.entries()) {
      const nth = seen.get(child.code) ?? 0;
      seen.set(child.code, nth + 1);
      const childKey = this.keyOf(child.code, child.record);
      if (child.chapter) this.drafts.get(childKey)!.concept.chapter = true;
      if (open.has(childKey)) {
        this.warnings.add('cycle', child.record, child.code);
        continue;
      }
      if (open.size >= MAX_LEVELS || this.items >= MAX_ITEMS) {
        this.warnings.add('tooLarge', child.record, child.code);
        break;
      }
      if (this.isChapter(childKey) && child.quantity !== 1) {
        this.warnings.add('chapterQuantity', child.record, `${child.code}: ${child.quantity}`);
      }
      item.children.push(
        this.item(childKey, {
          path: this.freeId(ids, at.path, child.code),
          positions: [...at.positions, i + 1],
          quantity: child.quantity,
          child,
          open,
          parent: key,
          nth: times.get(child.code)! > 1 ? nth : null,
          again
        })
      );
    }
    return item;
  }

  private measurementOf(parent: string | undefined, code: string, positions: number[], nth: number | null): Measurement | undefined {
    if (parent === undefined) return undefined;
    const own = this.measurements.get(measurementKey(parent, code));
    // The position tells apart chapters with the same code better than the order of the records.
    for (const other of this.keys.get(this.drafts.get(parent)!.concept.code) ?? []) {
      const set = other === parent ? own : this.measurements.get(measurementKey(other, code));
      const exact = positions.length > 1 ? set?.at(positions) : undefined;
      if (exact) return set!.claim(exact);
    }
    return own?.take(positions, nth);
  }

  /** Before the factor. */
  private measuredIn(m: Measurement | undefined, inChapter: number, code: string): number {
    if (!m) return inChapter;
    // Only a total, text or subtotals: nothing to add up.
    const adds = m.lines.some((l) => l.kind === 'formula' || (l.kind === 'normal' && l.dims.some((d) => d !== null)));
    return adds ? this.sumOf(m, code) : (m.total ?? inChapter);
  }

  private checkQuantity(m: Measurement, quantity: number, inChapter: number, code: string): void {
    const decimals = Math.min(Math.max(Math.abs(this.decimals.quantity), 2), m.totalDecimals || Infinity);
    const margin = 0.5 * 10 ** -decimals * (1 + 1e-6) + Math.abs(quantity) * 1e-9;
    if (Math.abs(quantity - inChapter) > margin) {
      this.warnings.add('yieldMismatch', m.record, `${code}: ${inChapter} / ${quantity}`);
    }
  }

  /** The sum of the lines. The total of the file stays when it is the same but for the rounding. */
  private sumOf(m: Measurement, code: string): number {
    const decimals = this.decimals.lineQuantity;
    const add = (lines: readonly MeasurementLine[]) =>
      lines.reduce((sum, l) => sum + roundTo(lineValue(l) ?? 0, decimals), 0);
    const exact = (lines: readonly MeasurementLine[]) => lines.reduce((sum, l) => sum + (lineValue(l) ?? 0), 0);
    const { total } = m;
    // Whoever wrote the file could work out what we cannot.
    if (total !== null && m.lines.some((l) => lineValue(l) === null)) return total;
    const agrees = (lines: readonly MeasurementLine[]) => {
      if (total === null) return true;
      const margin = (0.5 * 10 ** -m.totalDecimals) * (1 + 1e-6) + Math.abs(total) * 1e-9;
      // Programs round each line, or only the total.
      return Math.abs(add(lines) - total) <= margin || Math.abs(exact(lines) - total) <= margin;
    };
    const rounded = () => roundTo(add(m.lines), this.decimals.quantity);
    if (agrees(m.lines)) return total ?? rounded();

    // First the zeros of the dimensions, and only if need be those of the units: 0 units is a way to cancel a line.
    for (const from of [1, 0]) {
      const withoutZeros = m.lines.map((l) =>
        l.kind === 'normal' ? { ...l, dims: l.dims.map((d, i) => (d === 0 && i >= from ? null : d)) as LineDims } : l
      );
      if (!agrees(withoutZeros)) continue;
      m.lines = withoutZeros;
      this.warnings.add('zerosAsEmpty', m.record, code);
      return total!;
    }
    this.warnings.add('quantityMismatch', m.record, `${code}: ${total} / ${rounded()}`);
    return rounded();
  }

  /** Breakdowns of prices: who is missing, and what goes round in circles. */
  private checkBreakdowns(): void {
    const reported = new Set<string>();
    const done = new Set<string>();
    for (const start of [...this.drafts.keys()]) {
      if (done.has(start) || this.isChapter(start)) continue;
      // By hand and not by recursion: a file may nest as deep as it likes.
      const open = new Set([start]);
      const stack = [{ key: start, next: 0 }];
      while (stack.length > 0) {
        const top = stack[stack.length - 1];
        const { breakdown, children } = this.drafts.get(top.key)!;
        if (top.next >= breakdown.length) {
          stack.pop();
          open.delete(top.key);
          done.add(top.key);
          continue;
        }
        const { code } = breakdown[top.next];
        const { record } = children[top.next];
        const key = this.keys.get(code)?.at(-1);
        if (key === undefined) {
          if (!reported.has(code)) this.warnings.add('missingConcept', record, code);
          reported.add(code);
          top.next++;
        } else if (open.has(key)) {
          // Without the line, whoever adds up the price will not go round for ever.
          this.warnings.add('cycle', record, code);
          breakdown.splice(top.next, 1);
          children.splice(top.next, 1);
        } else {
          breakdown[top.next].code = key;
          top.next++;
          if (!done.has(key)) {
            open.add(key);
            stack.push({ key, next: 0 });
          }
        }
      }
    }
  }
}

/** Reads a FIEBDC-3 file. Throws `NotBc3Error` when it is not one; anything else ends in `warnings`. */
export function parseBc3(bytes: Uint8Array, charset?: Bc3Charset): Bc3Import {
  const decoded = decodeBc3(bytes, charset);
  const reader = new Reader();
  if (decoded.corrected) reader.warnings.add('charset', 1, `${decoded.declared || '850'} / ${decoded.charset}`);
  const budget = reader.read(decoded.text);
  return { budget, warnings: reader.warnings.list(), charset: decoded.charset };
}
