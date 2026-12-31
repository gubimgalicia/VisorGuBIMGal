import type { Certification } from './certification';
import { leavesOf } from './costLinks';
import { lineValue, roundTo } from './measurement';
import type { Budget, BudgetItem, MeasurementLine } from './types';

export interface CertifiedLine {
  line: MeasurementLine;
  quantity: number;
  /** The place that it had in its item: of several equal lines, it says which one. */
  at?: number;
}

/**
 * Which lines of a measurement are certified. The certification keeps its own copy of each one: a line that is
 * changed in the budget, or goes away, takes nothing from what was certified. The certified quantity of the item
 * is still in `Certification.quantities`, where everything else reads it, and is what these add up to.
 */
export interface CertifiedLines {
  /** Certified with no line to say what of, in the unit of the item. */
  rest: number;
  /** Cumulative. Before the factor of the item, as the lines are. */
  rows: readonly CertifiedLine[];
}

/** A line as it is shown: those of the budget in their order and, after them, those that it no longer has. */
export interface LineRow {
  line: MeasurementLine;
  /** Its place in `BudgetItem.lines`. Null when it is not there any more. */
  at: number | null;
  /** What it measures. Nothing, in a line that is only text. */
  whole: number;
  quantity: number;
}

/**
 * A certified quantity with the decimals of the budget. All of an item is its own quantity, which may have
 * more decimals: rounding it would certify a little more, or less, than there is. What rounds to nothing, or
 * to another figure, is not all of it.
 */
export function certifiedQuantity(quantity: number, item: Pick<BudgetItem, 'quantity'>, decimals: number): number {
  if (quantity !== 0 && Math.abs(quantity - item.quantity) <= 1e-9) return item.quantity;
  const rounded = roundTo(quantity, decimals);
  return rounded !== 0 && rounded === roundTo(item.quantity, decimals) ? item.quantity : rounded;
}

const wholeOf = (line: MeasurementLine, { decimals }: Pick<Budget, 'decimals'>): number => roundTo(lineValue(line) ?? 0, decimals.lineQuantity);

/** There is something to certify line by line. */
export const hasLines = (item: BudgetItem, budget: Pick<Budget, 'decimals'>): boolean => item.lines.some((l) => wholeOf(l, budget) !== 0);

const measureOf = (l: MeasurementLine): string => JSON.stringify([l.kind, l.dims, l.formula ?? '', l.guids]);
/** What says that two lines are the same one: all of it; what it measures; or the element that it is of. */
const SAME: ReadonlyArray<(line: MeasurementLine) => string | null> = [
  (l) => l.comment + measureOf(l),
  measureOf,
  (l) => (l.guids.length > 0 ? JSON.stringify([l.comment, l.guids]) : null)
];

/** Where each certified line is in the budget, or null. Of several that are equal, in their order. */
function placesOf(lines: readonly MeasurementLine[], certified: readonly CertifiedLine[]): Array<number | null> {
  const taken = new Set<number>();
  const places = certified.map(({ line, at }): number | null => {
    if (at === undefined || taken.has(at) || !lines[at] || SAME[0](lines[at]) !== SAME[0](line)) return null;
    taken.add(at);
    return at;
  });
  for (const keyOf of SAME) {
    if (places.every((p) => p !== null)) break;
    const free = new Map<string, number[]>();
    lines.forEach((line, i) => {
      const key = taken.has(i) ? null : keyOf(line);
      if (key === null) return;
      const list = free.get(key);
      if (list) list.push(i);
      else free.set(key, [i]);
    });
    certified.forEach(({ line }, n) => {
      if (places[n] !== null) return;
      const key = keyOf(line);
      const place = key === null ? undefined : free.get(key)?.shift();
      if (place === undefined) return;
      places[n] = place;
      taken.add(place);
    });
  }
  return places;
}

const own = <T>(values: Readonly<Record<string, T>> | undefined, id: string): T | undefined =>
  values && Object.hasOwn(values, id) ? values[id] : undefined;

/** The lines of an item with what is certified of each. An item certified whole, by its quantity, has them all. */
export function linesOf(budget: Budget, item: BudgetItem, cert: Pick<Certification, 'quantities' | 'lines'> | null | undefined): { rows: LineRow[]; rest: number } {
  const quantity = own(cert?.quantities, item.id) ?? 0;
  const known = own(cert?.lines, item.id);
  const all = !known && quantity !== 0 && hasLines(item, budget) && certifiedQuantity(quantity, item, budget.decimals.quantity) === item.quantity;
  const rows = item.lines.map((line, at): LineRow => {
    const whole = wholeOf(line, budget);
    return { line, at, whole, quantity: all ? whole : 0 };
  });
  if (!known) return { rows, rest: all ? 0 : quantity };
  const places = placesOf(item.lines, known.rows);
  const gone: LineRow[] = [];
  known.rows.forEach((row, n) => {
    const place = places[n];
    if (place === null) gone.push({ line: row.line, at: null, whole: row.quantity, quantity: row.quantity });
    else rows[place] = { ...rows[place], quantity: row.quantity };
  });
  return { rows: [...rows, ...gone], rest: known.rest };
}

function quantityOf(budget: Budget, item: BudgetItem, rows: readonly LineRow[], rest: number): number {
  const { decimals } = budget;
  // The quantity of the item itself, which the file may not have as the sum of its lines.
  if (rest === 0 && rows.every((r) => r.at !== null && r.quantity === r.whole)) return item.quantity;
  const measured = roundTo(rows.reduce((sum, r) => sum + r.quantity, 0), decimals.quantity);
  const factored = item.factor === undefined ? measured : roundTo(measured * item.factor, decimals.quantity);
  return certifiedQuantity(rest + factored, item, decimals.quantity);
}

export interface LinesChange {
  item: BudgetItem;
  /** The new quantity of some of the rows of `linesOf`, by their place in it. */
  rows?: ReadonlyMap<number, number>;
  rest?: number;
}

/** The certification with those lines certified, and its quantities to match. The same one when nothing changes. */
export function certifyLines<C extends Pick<Certification, 'quantities' | 'lines' | 'closed'>>(budget: Budget, cert: C, changes: readonly LinesChange[]): C {
  if (cert.closed) return cert;
  const { decimals } = budget;
  const quantities = new Map(Object.entries(cert.quantities));
  const lines = new Map(Object.entries(cert.lines ?? {}));
  let changed = false;
  for (const { item, rows: next, rest: nextRest } of changes) {
    const now = linesOf(budget, item, cert);
    const rest = nextRest === undefined ? now.rest : roundTo(nextRest, decimals.quantity);
    const rows = now.rows.map((r, i) => (next?.has(i) ? { ...r, quantity: roundTo(next.get(i)!, decimals.lineQuantity) } : r));
    if (rest === now.rest && rows.every((r, i) => r.quantity === now.rows[i].quantity)) continue;
    changed = true;
    const certified = rows.filter((r) => r.quantity !== 0);
    if (certified.length === 0 && rest === 0) {
      quantities.delete(item.id);
      lines.delete(item.id);
      continue;
    }
    const left = rows.filter((r) => r.at !== null || r.quantity !== 0);
    quantities.set(item.id, quantityOf(budget, item, left, rest));
    if (certified.length === 0) lines.delete(item.id);
    else lines.set(item.id, { rest, rows: certified.map(({ line, quantity, at }) => ({ line, quantity, ...(at !== null ? { at } : {}) })) });
  }
  if (!changed) return cert;
  const { lines: _, ...others } = cert;
  return { ...others, quantities: Object.fromEntries(quantities), ...(lines.size > 0 ? { lines: Object.fromEntries(lines) } : {}) } as C;
}

export interface ElementLines<C> {
  certification: C;
  /** Lines that measure those elements and only those. */
  lines: number;
  items: number;
  /** Lines that also measure elements that are not among them: nobody knows which part is whose. */
  several: number;
  /** Elements that no line measures. */
  without: number;
}

/** Certifies the lines that measure those elements of the model, whole, or takes them off. */
export function certifyElements<C extends Pick<Certification, 'quantities' | 'lines' | 'closed'>>(
  { budget, percentItems }: { budget: Budget; percentItems: ReadonlySet<string> },
  cert: C,
  guids: ReadonlySet<string>,
  on: boolean
): ElementLines<C> {
  const measured = new Set<string>();
  const changes: LinesChange[] = [];
  let [lines, several] = [0, 0];
  for (const item of leavesOf(budget.root)) {
    if (percentItems.has(item.id) || !item.lines.some((l) => l.guids.some((g) => guids.has(g.trim())))) continue;
    const rows = new Map<number, number>();
    linesOf(budget, item, cert).rows.forEach(({ line, at, whole }, i) => {
      const own = line.guids.map((g) => g.trim());
      const found = own.filter((g) => guids.has(g));
      if (at === null || whole === 0 || found.length === 0) return;
      for (const guid of found) measured.add(guid);
      if (found.length < own.length) several++;
      else rows.set(i, on ? whole : 0);
    });
    if (rows.size === 0) continue;
    lines += rows.size;
    changes.push({ item, rows });
  }
  return { certification: certifyLines(budget, cert, changes), lines, items: changes.length, several, without: [...guids].filter((g) => !measured.has(g)).length };
}

/**
 * Lines go with the quantity that they add up to. One that is changed in another way, by hand or from the plan,
 * leaves them behind: they would say something else.
 */
export function withoutOldLines(next: Certification, before: Certification | undefined): Certification {
  if (!next.lines || !before) return next;
  const { lines: _, ...others } = next;
  const kept = Object.entries(next.lines).filter(
    ([id, lines]) => Object.hasOwn(next.quantities, id) && (own(before.lines, id) !== lines || own(before.quantities, id) === next.quantities[id])
  );
  if (kept.length === Object.keys(next.lines).length) return next;
  return { ...others, ...(kept.length > 0 ? { lines: Object.fromEntries(kept) } : {}) };
}

/** How much of each element is certified, 0 to 1, in the items that are certified by lines: one figure for each line. */
export function elementFractions(budget: Budget, cert: Certification): Map<string, Map<string, number[]>> {
  const found = new Map<string, Map<string, number[]>>();
  for (const item of leavesOf(budget.root)) {
    if (!own(cert.lines, item.id)) continue;
    const byGuid = new Map<string, number[]>();
    const { rows, rest } = linesOf(budget, item, cert);
    for (const { line, whole, quantity, at } of rows) {
      if (whole === 0 || at === null) continue;
      const part = Math.max(0, Math.min(1, quantity / whole));
      // Something is certified without saying what of: it may be this one.
      const fraction = part < 1 && rest !== 0 ? Math.max(part, 0.5) : part;
      for (const guid of line.guids) byGuid.set(guid.trim(), [...(byGuid.get(guid.trim()) ?? []), fraction]);
    }
    found.set(item.id, byGuid);
  }
  return found;
}

/** The lines to write in a file for a part of an item, or null when they would not add up to it. */
export function writtenLines(budget: Budget, item: BudgetItem, cert: Certification, quantity: number, restName: string): MeasurementLine[] | null {
  const known = own(cert.lines, item.id);
  // What is certified without a line is after the factor, and the lines are before it.
  if (!known || (known.rest !== 0 && item.factor !== undefined)) return null;
  const { rows, rest } = linesOf(budget, item, cert);
  if (quantityOf(budget, item, rows, rest) !== quantity) return null;
  const part = (comment: string, guids: readonly string[], amount: number): MeasurementLine => ({ kind: 'normal', comment, guids: [...guids], dims: [1, amount, null, null] });
  return [
    ...rows.filter((r) => r.quantity !== 0).map((r) => (r.quantity === wholeOf(r.line, budget) ? r.line : part(r.line.comment, r.line.guids, r.quantity))),
    ...(rest !== 0 ? [part(restName, [], rest)] : [])
  ];
}

/** The lines of an item in a file with a certification, when they are lines of the budget and add up to that. */
export function readLines(budget: Budget, item: BudgetItem, lines: readonly MeasurementLine[], quantity: number): CertifiedLines | null {
  const rows = lines.map((line) => ({ line, quantity: wholeOf(line, budget) })).filter((r) => r.quantity !== 0);
  if (rows.length === 0) return null;
  const places = placesOf(item.lines, rows);
  if (places.some((p) => p === null)) return null;
  const found = { rest: 0, rows: rows.map((r, n) => ({ line: item.lines[places[n]!], quantity: r.quantity, at: places[n]! })) };
  const all = linesOf(budget, item, { quantities: {}, lines: { [item.id]: found } });
  return quantityOf(budget, item, all.rows, 0) === quantity ? found : null;
}

/** As the session kept them: an item with something that is not a line loses them all, and keeps its quantity. */
export function cleanLines(raw: unknown, quantities: Record<string, number>): Record<string, CertifiedLines> | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
  const isLine = (value: unknown): value is MeasurementLine => {
    const line = value as Partial<MeasurementLine> | null;
    return (
      typeof line === 'object' && line !== null && typeof line.kind === 'string' && typeof line.comment === 'string' &&
      Array.isArray(line.guids) && line.guids.every((g) => typeof g === 'string') &&
      Array.isArray(line.dims) && line.dims.length === 4 && line.dims.every((d) => d === null || isNumber(d))
    );
  };
  const kept = Object.entries(raw as Record<string, Partial<CertifiedLines> | null>).filter(
    ([id, value]) =>
      Object.hasOwn(quantities, id) && isNumber(value?.rest) && Array.isArray(value.rows) &&
      value.rows.every((r: { line?: unknown; quantity?: unknown; at?: unknown } | null) => isNumber(r?.quantity) && isLine(r?.line) && (r?.at === undefined || isNumber(r.at)))
  );
  return kept.length > 0 ? (Object.fromEntries(kept) as Record<string, CertifiedLines>) : undefined;
}
