import type { BudgetExtras } from './budgetExtras';

/** What a FIEBDC-3 file holds (`~V`): a price bank, a budget, a certification or new prices. */
export type BudgetKind = 'priceBank' | 'budget' | 'certification' | 'priceUpdate';

/** A line of the breakdown of a price: labour, material, machine, or a percentage of other lines. */
export interface BreakdownLine {
  /** Key in `Budget.concepts`, or a code that the file does not describe. */
  code: string;
  factor: number;
  yield: number;
  /** Percentages that apply to this line, when the file names them. */
  percentCodes?: string[];
}

/** Anything with a code: the work itself, a chapter, an item, a material... */
export interface Concept {
  /** Without the `#` of a chapter. Two chapters of one file may share it (see `BudgetItem.concept`). */
  code: string;
  /** Other codes of the same concept. */
  aliases?: string[];
  unit: string;
  summary: string;
  text?: string;
  /** One for each label of the header (zones, dates). Empty when the file gives none. */
  prices: number[];
  /** As written: the format allows partial dates. */
  dates?: string[];
  /** 1 labour, 2 machinery, 3 materials, or the letters of annex 4. */
  type?: string;
  chapter?: boolean;
  /** Referred to, but not described in the file. */
  missing?: boolean;
  /** Only of an item or an auxiliary price: the content of a chapter is in the tree. */
  breakdown: BreakdownLine[];
  /** Marks a new price ("precio contradictorio") introduced during execution (G3). */
  contradictory?: {
    certificationNumber: number;
    date?: string;
  };
}

/** Units, length, width and height. Null is an empty cell, which is not a zero: it does not multiply. */
export type LineDims = [number | null, number | null, number | null, number | null];

export interface MeasurementLine {
  /** Subtotals add nothing. In a formula, `a` to `d` are the four dimensions. */
  kind: 'normal' | 'partial' | 'cumulative' | 'formula';
  comment: string;
  /** Elements of the model that it measures: GUID of IFC, or unique id of Revit. */
  guids: string[];
  dims: LineDims;
  /** Only in a formula. */
  formula?: string;
}

/** A chapter or an item in its place of the budget. */
export interface BudgetItem {
  /** Codes from the first chapter down, parted by `/`, with `#2`... when one repeats. The same file gives the same ids. */
  id: string;
  /** Key in `Budget.concepts`. It is the code, but for the second chapter with the same one. */
  concept: string;
  code: string;
  chapter: boolean;
  children: BudgetItem[];
  /** What was measured, by the factor. 1 in a chapter. */
  quantity: number;
  /** Multiplies the measurement, as for waste. Only when it is not 1. */
  factor?: number;
  /** Before the factor. Only with one: rounding the way back from `quantity` would change it. */
  measured?: number;
  /** Percentages of its chapter that apply to it, when the file names them. */
  percentCodes?: string[];
  lines: MeasurementLine[];
  /** Number that the program prints for it, such as `2.10`. */
  label?: string;
}

/** Decimals of each figure (`~K`). Negative: that many at most. */
export interface BudgetDecimals {
  /** Yield and factor of the chapters, and their product. */
  chapterYield: number;
  /** Amounts of the budget, its chapters and its items. */
  amount: number;
  factor: number;
  yield: number;
  /** Price of an item. */
  itemPrice: number;
  /** Yield by price, their sum and the indirect costs. */
  breakdownAmount: number;
  simplePrice: number;
  units: number;
  dimensions: number;
  /** Total of a measurement. */
  quantity: number;
  /** Each of its lines. */
  lineQuantity: number;
  auxiliaryPrice: number;
}

/** Those of the format, for files that say nothing. */
export const DEFAULT_DECIMALS: Readonly<BudgetDecimals> = {
  chapterYield: 3,
  amount: 2,
  factor: 3,
  yield: 3,
  itemPrice: 2,
  breakdownAmount: 2,
  simplePrice: 2,
  units: 2,
  dimensions: 2,
  quantity: 2,
  lineQuantity: 2,
  auxiliaryPrice: 2
};

/** Percentages: 13 is 13 %. */
export interface BudgetRates {
  indirect: number;
  overhead: number;
  profit: number;
  discount: number;
  vat: number;
}

export interface Budget {
  kind: BudgetKind;
  header: {
    owner: string;
    /** Version of the format, such as `FIEBDC-3/2020`. */
    version: string;
    date: string;
    program: string;
    title: string;
    /** What each price of a concept is for. */
    priceLabels: string[];
    comment: string;
    baseUrl: string;
  };
  certification?: { number: number; date: string };
  /** ISO 4217, or empty when the file does not say: old ones are in pesetas. */
  currency: string;
  /** Decimals of the other currencies of the file, as written after those of the first one. */
  otherCurrencies?: string;
  root: BudgetItem;
  concepts: Record<string, Concept>;
  rates: BudgetRates;
  decimals: BudgetDecimals;
  /** Names of the IFC files that the GUIDs belong to. */
  bimFiles: string[];
  /** Records that the viewer does not use, without the `~`. They go back into the file on saving. */
  rawRecords: string[];
  /** What the file has no place for: costs, for example. It is not written in a BC3. See `budgetExtras.ts`. */
  extras?: BudgetExtras;
}

/** A concept by key. A code may be the name of something that every object has, such as `constructor`. */
export function conceptOf(budget: Pick<Budget, 'concepts'>, key: string): Concept | undefined {
  return Object.hasOwn(budget.concepts, key) ? budget.concepts[key] : undefined;
}
