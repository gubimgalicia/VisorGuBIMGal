import { dateOf, isNumber, isRecord, textOf } from './orderData';

/** The materials of the official formulas, by their letter: Real Decreto 1359/2011, annex I. */
export const MATERIALS = ['A', 'B', 'C', 'E', 'F', 'L', 'M', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'X'] as const;
export type Material = (typeof MATERIALS)[number];
export type Indices = Readonly<Partial<Record<Material, number>>>;

/** How the prices of the contract follow those of the materials. There is one of them, in the row `REVISION`. */
export interface RevisionTerms {
  /** Code of an official formula. Empty: the one in `weights`. */
  formula: string;
  /** How much of the price each material is, from 0 to 1. What they leave does not change. */
  weights: Indices;
  /** When the contract was signed, and until when offers were taken: they say from which month prices are counted. */
  signed: string;
  offers: string;
  /** That month (`YYYY-MM`), when somebody knows better. */
  base: string;
  /** What is never revised: the first part of the contract, in percent, and what is done in the first months. */
  exempt: number;
  exemptMonths: number;
  /** What is contracted, before VAT. Null: what the budget says. */
  contract: number | null;
  /** Of the coefficient. */
  decimals: number;
  /** What somebody has written for a certification, by its number: the month of its work, and how much of it is revised. */
  own: Readonly<Record<string, { month?: string; amount?: number }>>;
}
export const REVISION = 'terms';
/** From 2023 on: the first 20 % and the first year. See article 103.5 of the Ley 9/2017. */
export const NEW_TERMS: RevisionTerms = { formula: '', weights: {}, signed: '', offers: '', base: '', exempt: 20, exemptMonths: 12, contract: null, decimals: 4, own: {} };

export const isMonth = (raw: unknown): raw is string => typeof raw === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(raw);
const isIndex = (raw: unknown): raw is number => isNumber(raw) && raw > 0;
const isWhole = (raw: unknown, most: number): raw is number => Number.isInteger(raw) && (raw as number) >= 0 && (raw as number) <= most;
export const MAX_EXEMPT_MONTHS = 120;
export const MAX_K_DECIMALS = 10;

/** Without what is left of adding decimals in binary. */
export const weightSum = (weights: Indices): number => Math.round(Object.values(weights).reduce((sum, w) => sum + w, 0) * 1e6) / 1e6;

export function cleanRevision(raw: unknown): RevisionTerms | null {
  if (!isRecord(raw) || !isRecord(raw.weights) || !isRecord(raw.own)) return null;
  const weights = Object.entries(raw.weights);
  if (!weights.every(([m, w]) => MATERIALS.includes(m as Material) && isNumber(w) && w > 0) || weightSum(raw.weights as Indices) > 1) return null;
  if (!isNumber(raw.exempt) || raw.exempt < 0 || raw.exempt > 100 || !isWhole(raw.exemptMonths, MAX_EXEMPT_MONTHS) || !isWhole(raw.decimals, MAX_K_DECIMALS)) return null;
  if (raw.contract !== null && !isNumber(raw.contract)) return null;
  const own = Object.entries(raw.own).flatMap(([number, one]) => {
    if (!/^[1-9]\d*$/.test(number) || !isRecord(one)) return [];
    const said = { ...(isMonth(one.month) ? { month: one.month } : {}), ...(isNumber(one.amount) ? { amount: one.amount } : {}) };
    return Object.keys(said).length > 0 ? [[number, said] as const] : [];
  });
  return {
    formula: textOf(raw.formula),
    weights: Object.fromEntries(weights) as Indices,
    signed: dateOf(raw.signed),
    offers: dateOf(raw.offers),
    base: isMonth(raw.base) ? raw.base : '',
    exempt: raw.exempt,
    exemptMonths: raw.exemptMonths,
    contract: raw.contract,
    decimals: raw.decimals,
    own: Object.fromEntries(own)
  };
}

/** The indices of a month that somebody has brought. Its key is the month. */
export function cleanIndices(raw: unknown): Indices | null {
  if (!isRecord(raw)) return null;
  const found = Object.entries(raw);
  return found.length > 0 && found.every(([m, v]) => MATERIALS.includes(m as Material) && isIndex(v)) ? (Object.fromEntries(found) as Indices) : null;
}
