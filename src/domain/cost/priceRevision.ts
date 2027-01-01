import type { BudgetAmounts } from './amounts';
import { totalsOf } from './amounts';
import { extraOf, extraTable, type ExtraRow } from './budgetExtras';
import type { Certification } from './certification';
import { certifiedPeriods, counts } from './invoices';
import { roundTo } from './measurement';
import { formulaOf } from './priceFormulas';
import { FIRST_INDEX, INDEX_SERIES, LAST_INDEX } from './priceIndices';
import type { InvoiceLine } from './purchaseData';
import { lineAmount, papersOf, sumOf } from './purchases';
import { isMonth, MATERIALS, REVISION, type Indices, type Material, type RevisionTerms } from './revisionData';
import type { Budget } from './types';

/**
 * What the prices of a public contract go up or down with those of its materials: for the work of each month,
 * K = Σ weight · index of that month / index of the month it was signed + what does not change. Ley 9/2017, articles
 * 103 to 105, and Real Decreto 1098/2001, article 106. It is worked out again each time, and never kept: the indices
 * come out months later, and meanwhile the last ones are used.
 */
type WithExtras = Pick<Budget, 'extras'>;
type Read = { budget: Budget; amounts: BudgetAmounts };

export const revisionTerms = (budget: WithExtras): RevisionTerms | undefined => extraOf(budget, 'revision', REVISION);

// --- Months -----------------------------------------------------------------------------------------

const monthOf = (date: string): string => date.slice(0, 7);
/** Months since the year 0. */
const count = (month: string): number => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
const monthAt = (n: number): string => `${String(Math.floor(n / 12)).padStart(4, '0')}-${String((n % 12) + 1).padStart(2, '0')}`;
/** The same day some months later, or the last one of that month. */
function monthsLater(date: string, months: number): string {
  const month = monthAt(count(date) + months);
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  return `${month}-${String(Math.min(last, Number(date.slice(8, 10)))).padStart(2, '0')}`;
}

/**
 * The month that prices are counted from: that of the signature or, when it came more than three months after the
 * offers, that of the day on which those three months ended. Empty when nobody has said when.
 */
export function baseMonth({ base, signed, offers }: Pick<RevisionTerms, 'base' | 'signed' | 'offers'>): string {
  if (base !== '' || signed === '') return base;
  const limit = offers === '' ? '' : monthsLater(offers, 3);
  return monthOf(limit !== '' && limit < signed ? limit : signed);
}

// --- Indices ------------------------------------------------------------------------------------------

/** By definition, all of them were 100 in the month before the first one. */
const START = monthAt(count(FIRST_INDEX) - 1);
let series: ReadonlyMap<Material, readonly number[]> | null = null;
function official(material: Material, month: string): number | undefined {
  if (month === START) return 100;
  series ??= new Map(MATERIALS.map((m) => [m, INDEX_SERIES[m].split(' ').map(Number)]));
  return series.get(material)![count(month) - count(FIRST_INDEX)];
}
export const indexOf = (budget: WithExtras, material: Material, month: string): number | undefined => extraOf(budget, 'indices', month)?.[material] ?? official(material, month);

/** The last month up to that one with all of those indices. */
function lastWith(budget: WithExtras, materials: readonly Material[], month: string): string | null {
  const own = Object.keys(extraTable(budget, 'indices'));
  const first = own.reduce((min, m) => (m < min ? m : min), START);
  const last = own.reduce((max, m) => (m > max ? m : max), LAST_INDEX);
  for (let n = Math.min(count(month), count(last)); n >= count(first); n--) {
    const at = monthAt(n);
    if (materials.every((m) => indexOf(budget, m, at) !== undefined)) return at;
  }
  return null;
}

export interface CoefficientPart {
  material: Material;
  weight: number;
  from: number;
  to: number;
}
export interface Coefficient {
  k: number;
  parts: readonly CoefficientPart[];
  /** What does not change. */
  fixed: number;
  /** Those whose indices are used. */
  from: string;
  to: string;
  /** Some of them is not that of its month, which is not published yet. */
  provisional: boolean;
}

export const weightsOf = (terms: Pick<RevisionTerms, 'formula' | 'weights'>): Indices => (terms.formula === '' ? terms.weights : (formulaOf(terms.formula)?.weights ?? {}));

/** Null without a formula or a month, or before there were indices. */
export function coefficient(budget: WithExtras, terms: RevisionTerms, month: string): Coefficient | null {
  const weights = weightsOf(terms);
  const materials = MATERIALS.filter((m) => (weights[m] ?? 0) > 0);
  const base = baseMonth(terms);
  if (materials.length === 0 || base === '' || month === '') return null;
  const [from, to] = [lastWith(budget, materials, base), lastWith(budget, materials, month)];
  if (from === null || to === null) return null;
  const parts = materials.map((material) => ({ material, weight: weights[material]!, from: indexOf(budget, material, from)!, to: indexOf(budget, material, to)! }));
  const fixed = roundTo(1 - parts.reduce((sum, p) => sum + p.weight, 0), 6);
  const k = roundTo(parts.reduce((sum, p) => sum + (p.weight * p.to) / p.from, fixed), terms.decimals);
  return { k, parts, fixed, from, to, provisional: from !== base || to !== month };
}

// --- The certifications ----------------------------------------------------------------------------------

export interface RevisedPeriod {
  number: number;
  date: string;
  /** Of its work. */
  month: string;
  /** What is new in it: with overhead and profit, less the discount, before VAT. */
  net: number;
  /** Of that, what is revised. */
  revisable: number;
  /** Null when it cannot be known. */
  coefficient: Coefficient | null;
  amount: number;
  /** Its work began before the first year was over, and all of it is counted as if it had not. */
  straddles: boolean;
  /** It has work of several months, and only the indices of the last one are used. */
  long: boolean;
}
export interface Revision {
  terms: RevisionTerms;
  base: string;
  contract: number;
  /** The part of it that is never revised. */
  exempt: number;
  /** The last day of what is not revised. Empty when nobody has said when it was signed. */
  since: string;
  periods: readonly RevisedPeriod[];
  total: number;
  /** Of the total, what still depends on indices that are not published. */
  provisional: number;
  /** Already in invoices, and what is not. */
  invoiced: number;
  pending: number;
}

/** Null when nobody has said how the contract is revised. */
export function priceRevision({ budget, amounts }: Read, certifications: readonly Certification[]): Revision | null {
  const terms = revisionTerms(budget);
  if (!terms) return null;
  const decimals = budget.decimals.amount;
  const totals = totalsOf(budget, amounts.pem);
  const contract = terms.contract ?? sumOf(budget, [totals.pec, -totals.discount]);
  const exempt = roundTo((contract * terms.exempt) / 100, decimals);
  const since = terms.signed === '' ? '' : monthsLater(terms.signed, terms.exemptMonths);
  const nets = certifiedPeriods(budget, amounts, certifications);
  const periods: RevisedPeriod[] = [];
  let whole = 0;
  let floor = exempt;
  let before = terms.signed;
  for (const { number, date } of [...certifications].sort((a, b) => a.number - b.number)) {
    const net = nets.get(number)!;
    const was = Math.max(0, whole - floor);
    whole = sumOf(budget, [whole, net]);
    const isFree = since !== '' && date > since;
    // What is done in the first year is not revised: what it comes to at its end, corrections included.
    if (!isFree) floor = Math.max(exempt, whole);
    const own = Object.hasOwn(terms.own, number) ? terms.own[number] : {};
    const revisable = own.amount ?? (isFree ? sumOf(budget, [Math.max(0, whole - floor), -was]) : 0);
    const month = own.month ?? monthOf(date);
    const found = coefficient(budget, terms, month);
    periods.push({
      number, date, month, net, revisable, coefficient: found,
      amount: found ? roundTo(revisable * (found.k - 1), decimals) : 0,
      straddles: isFree && revisable !== 0 && own.amount === undefined && before < since,
      long: revisable !== 0 && own.month === undefined && before !== '' && count(month) - count(before) > 1
    });
    before = date;
  }
  const total = sumOf(budget, periods.map((p) => p.amount));
  const invoiced = revisionInvoiced(budget);
  return {
    terms, base: baseMonth(terms), contract, exempt, since, periods, total,
    provisional: sumOf(budget, periods.map((p) => (p.coefficient?.provisional ? p.amount : 0))),
    invoiced, pending: sumOf(budget, [total, -invoiced])
  };
}

// --- Invoices ---------------------------------------------------------------------------------------------

const issuedOf = (budget: WithExtras, except?: string) => papersOf(budget, 'invoices').flatMap(([key, i]) => (key !== except && i.kind === 'issued' && counts(i) ? [i] : []));
const revisionIn = (budget: Budget, lines: readonly InvoiceLine[]): number => sumOf(budget, lines.flatMap((l) => (l.revision ? [lineAmount(budget, l.quantity, l.price)] : [])));
const revisionInvoiced = (budget: Budget, except?: string): number => sumOf(budget, issuedOf(budget, except).map((i) => revisionIn(budget, i.lines)));

/**
 * What an invoice of that certification has to charge for the revision: that of its work, and what the others up to it
 * have changed since they were charged. When a later one has charged already, it went up to that one. One that does not
 * say its certification may be of any of them: it counts against all.
 */
export function revisionToInvoice(budget: Budget, revision: Revision | null, certification: number, own?: string): number {
  if (!revision) return 0;
  const upTo = issuedOf(budget, own).reduce((max, i) => (i.lines.some((l) => l.revision) ? Math.max(max, i.certification ?? Infinity) : max), certification);
  return sumOf(budget, [...revision.periods.flatMap((p) => (p.number <= upTo ? [p.amount] : [])), -revisionInvoiced(budget, own)]);
}

// --- Indices from somewhere else ------------------------------------------------------------------------------

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
const NAMES: ReadonlyArray<readonly [start: string, material: Material]> = [
  ['aluminio', 'A'], ['materiales bituminosos', 'B'], ['cemento', 'C'], ['energia', 'E'], ['focos y luminarias', 'F'], ['materiales ceramicos', 'L'], ['madera', 'M'], ['plantas', 'O'],
  ['productos plasticos', 'P'], ['productos quimicos', 'Q'], ['aridos y rocas', 'R'], ['materiales siderurgicos', 'S'], ['materiales electronicos', 'T'], ['cobre', 'U'], ['vidrio', 'V'], ['materiales explosivos', 'X']
];
function materialOf(text: string): Material | null {
  const name = plain(text);
  const letter = /^([a-z])\s*(?:\.|$)/.exec(name)?.[1].toUpperCase();
  if (letter) return MATERIALS.includes(letter as Material) ? (letter as Material) : null;
  return NAMES.find(([start]) => name.startsWith(start))?.[1] ?? null;
}
const SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
/** `Abr-26`, `abril 2026`, `2026M04`, `2026-04`, `04/2026`. */
function monthIn(text: string): string | null {
  const clean = plain(text).replace(/\.$/, '');
  const named = /^([a-z]{3})[a-z]*\.?[-\s/]*(?:de\s+)?(\d{4}|\d{2})$/.exec(clean);
  const [year, month] = named ? [named[2], SHORT.indexOf(named[1]) + 1] : ((m) => (m ? [m[1] ?? m[4], Number(m[2] ?? m[3])] : ['', 0]))(/^(?:(\d{4})[m\-/](\d{1,2})|(\d{1,2})[-/](\d{4}))$/.exec(clean));
  const at = `${year.length === 2 ? `20${year}` : year}-${String(month).padStart(2, '0')}`;
  return isMonth(at) ? at : null;
}
/** An index has three decimals, so a single mark is never one of thousands, whatever the language of the viewer. */
function indexIn(text: string): number | null {
  const clean = text.trim();
  if (!/^\d+(?:[.,]\d+)*$/.test(clean)) return null;
  const at = Math.max(clean.lastIndexOf('.'), clean.lastIndexOf(','));
  const value = at < 0 ? Number(clean) : Number(`${clean.slice(0, at).replace(/[.,]/g, '')}.${clean.slice(at + 1)}`);
  return value > 0 && value < 1e6 ? value : null;
}
const MONTH_TEXT = /[a-záéíóú]{3,10}\.?[-\s/]*(?:de\s+)?\d{2,4}|\d{4}[Mm\-/]\d{1,2}|\d{1,2}[-/]\d{4}/giu;

export interface PastedIndices {
  rows: ExtraRow[];
  months: readonly string[];
  /** Rows of a material that do not have an index for each month. None of them is taken. */
  wrong: readonly string[];
}
/**
 * The tables of the orders of the BOE and those of the INE, copied from the page or from the PDF: a material in each row
 * and a month in each column, or the other way round. Other tables on the page are passed over.
 */
export function pastedIndices(budget: WithExtras, text: string): PastedIndices {
  const found = new Map<string, Partial<Record<Material, number>>>();
  const wrong: string[] = [];
  let months: Array<string | null> = [];
  let materials: Array<Material | null> = [];
  const put = (month: string | null, material: Material | null, value: number | null) => {
    if (month !== null && material !== null && value !== null) found.set(month, { ...found.get(month), [material]: value });
  };
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const cells = /[\t;]/.test(line) ? line.split(/[\t;]/) : null;
    // Of a PDF there are only spaces: the figures are what is at the end.
    const split = /^(.*?)((?:\s+\d[\d.,]*)+)\s*$/.exec(line);
    const [name, ...rest] = cells ?? (split && monthIn(line.trim()) === null ? [split[1], ...split[2].trim().split(/\s+/)] : [line]);
    const material = materialOf(name);
    const values = rest.map(indexIn);
    if (material !== null && months.length > 0 && values.some((v) => v !== null)) {
      if (values.length !== months.length || values.includes(null)) wrong.push(line.trim());
      else values.forEach((value, i) => put(months[i], material, value));
      continue;
    }
    const asMonth = monthIn(name);
    if (asMonth !== null && materials.length > 0 && values.some((v) => v !== null)) {
      if (values.length !== materials.length || values.includes(null)) wrong.push(line.trim());
      else values.forEach((value, i) => put(asMonth, materials[i], value));
      continue;
    }
    const heads = cells ? cells.slice(1).map(monthIn) : (line.match(MONTH_TEXT) ?? []).map(monthIn);
    if (heads.length > 0 && heads.every((m) => m !== null)) [months, materials] = [heads, []];
    else if (cells && rest.length > 0 && rest.every((c) => materialOf(c) !== null)) [months, materials] = [[], rest.map(materialOf)];
    // The titles of another table: what is under them is not of these months.
    else if (values.length === 0 || values.every((v) => v === null)) if (cells) [months, materials] = [[], []];
  }
  if (wrong.length > 0) return { rows: [], months: [], wrong };
  const at = [...found.keys()].sort();
  return { rows: at.map((month): ExtraRow => ['indices', month, { ...extraOf(budget, 'indices', month), ...found.get(month) }]), months: at, wrong };
}
