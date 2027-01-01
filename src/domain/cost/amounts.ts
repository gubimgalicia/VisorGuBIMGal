import { carryIndex, usersOf } from './conceptIndex';
import { roundTo } from './measurement';
import { leavesOf } from './costLinks';
import { conceptOf, type BreakdownLine, type Budget, type BudgetItem, type Concept } from './types';

/** Where the price of an item comes from, and whether the indirect costs of the header are still to be added. */
export interface PriceBasis {
  /** The breakdown, or the price that is written next to the concept. Without one, the other counts. */
  from: 'breakdown' | 'written';
  addIndirect: boolean;
}

export interface ItemAmount {
  /** What one unit costs, with indirect costs. In a chapter, its amount. */
  price: number;
  amount: number;
}

/** A line of the breakdown of a price. */
export interface BreakdownAmount {
  line: BreakdownLine;
  /** Factor by yield. */
  quantity: number;
  /** For one unit or, in a percentage, what it applies to. */
  price: number;
  amount: number;
  /** `price` is what the line is a percentage of. */
  percent: boolean;
}

export interface BudgetAmounts {
  /** By `BudgetItem.id`, chapters and root included. */
  items: Map<string, ItemAmount>;
  /** Items that are a percentage of those before them in their chapter: their price is what it applies to. */
  percentItems: ReadonlySet<string>;
  /** Presupuesto de ejecución material: the sum of all items. */
  pem: number;
  overhead: number;
  profit: number;
  /** Presupuesto de ejecución por contrata, before VAT: PEM, overhead and profit. */
  pec: number;
  /** What the winning bid takes off; negative when it adds. */
  discount: number;
  vat: number;
  total: number;
  basis: PriceBasis;
  /** The total that the file gives, when it does. */
  stated: number | null;
  /** The file gives no total, or `pem` is that total but for the rounding. */
  agrees: boolean;
}

/** As the standard says: the breakdown prevails, and the header has the indirect costs. */
const STANDARD: PriceBasis = { from: 'breakdown', addIndirect: true };

/** Files read the standard in different ways, so its own reading goes first and the rest follow. */
const READINGS: readonly PriceBasis[] = [
  STANDARD,
  { from: 'written', addIndirect: true },
  { from: 'breakdown', addIndirect: false },
  { from: 'written', addIndirect: false }
];

interface Line {
  code: string;
  percentCodes?: readonly string[];
}

/** Which lines are a percentage of others: those with the mark in their code, and those that other lines name. */
function percentsAmong(lines: readonly Line[]): (code: string) => boolean {
  const named = new Set(lines.flatMap((l) => l.percentCodes ?? []));
  return (code) => PERCENT_MARK.test(code) || named.has(code);
}

const PERCENT_MARK = /[%&]/;

/** Measured in something of its own, and priced: by hand or by a breakdown. */
function hasUnitAndPrice(budget: Budget, code: string): boolean {
  const concept = conceptOf(budget, code);
  const unit = concept?.unit.trim() ?? '';
  return unit !== '' && !unit.includes('%') && ((concept?.prices[0] ?? 0) !== 0 || concept!.breakdown.length > 0);
}

/**
 * Some programs name a normal resource with `%`. Only one that has a real unit, a price and nothing before
 * it to be a percentage of is taken as such: many true percentages have a price, and no unit.
 */
const hasOwnPrice = (budget: Budget, code: string, base: number): boolean => base === 0 && hasUnitAndPrice(budget, code);

/** Decimals that a number is written with. */
function decimalsOf(value: number): number {
  const [digits, exponent = '0'] = String(value).split('e');
  return Math.max(0, (digits.split('.')[1]?.length ?? 0) - Number(exponent));
}

/** Factor by yield. The file rounds it, but never to fewer decimals than it writes the yield with. */
export function lineYield(line: BreakdownLine, budget: Budget): number {
  const decimals = Math.min(Math.max(Math.abs(budget.decimals.yield), decimalsOf(line.yield)), 12);
  return roundTo(line.factor * line.yield, decimals);
}

/** Adds up lines in order, some of which are percentages of those before. */
class RunningSum {
  total = 0;
  /** Sums by the start of the code, for the percentages that only look at those. */
  private readonly byPrefix = new Map<string, number>();
  private readonly prefixLengths: ReadonlySet<number>;
  private readonly byPercentCode = new Map<string, number>();

  constructor(lines: readonly Line[]) {
    for (const { code } of lines) if (PERCENT_MARK.test(code)) this.byPrefix.set(code.slice(0, code.search(PERCENT_MARK)), 0);
    this.prefixLengths = new Set([...this.byPrefix.keys()].map((prefix) => prefix.length));
  }

  add(code: string, amount: number, percentCodes: readonly string[] = []): void {
    this.total += amount;
    for (const length of this.prefixLengths) {
      const prefix = code.slice(0, length);
      const sum = this.byPrefix.get(prefix);
      if (sum !== undefined) this.byPrefix.set(prefix, sum + amount);
    }
    for (const p of percentCodes) this.byPercentCode.set(p, (this.byPercentCode.get(p) ?? 0) + amount);
  }

  /** What a percentage applies to: the lines that name it or, if none does, those that its code covers. */
  baseOf(code: string): number {
    const named = this.byPercentCode.get(code);
    if (named !== undefined || !PERCENT_MARK.test(code)) return named ?? 0;
    return this.byPrefix.get(code.slice(0, code.search(PERCENT_MARK))) ?? 0;
  }
}

/** Code of the line that makes a breakdown give the price that somebody has written. */
export const ADJUSTMENT = '%AJUSTE';
const isAdjusted = (concept: Concept | undefined): boolean => concept?.breakdown.some((l) => l.code === ADJUSTMENT) ?? false;

/** What one unit costs, from what is written and what its breakdown gives. Null: nobody has given it a price. */
export function costOfUnit(concept: Concept, direct: number | null, from: PriceBasis['from']): number | null {
  const written = concept.prices[0] || 0;
  // A breakdown that gives nothing has no prices, except when somebody has asked for a price of 0.
  const isMadeZero = direct === 0 && isAdjusted(concept);
  return (from === 'written' ? written || direct : direct || (isMadeZero ? 0 : written)) || (isMadeZero ? 0 : null);
}

/** Direct costs of the concepts, each calculated once. */
class Costs {
  /** Of the breakdowns, before rounding them as a price. Null: no breakdown, or one that gives nothing. */
  private readonly calculated = new Map<string, number | null>();
  private readonly budget: Budget;

  constructor(budget: Budget) {
    this.budget = budget;
  }

  /** Direct cost of an item, with the decimals of the partial amounts. */
  ofItem(key: string, from: PriceBasis['from']): number {
    const written = this.written(key);
    const direct = this.fromBreakdown(key);
    return (from === 'written' ? written || direct : direct || (this.isMadeZero(key) ? 0 : written)) || 0;
  }

  /** A breakdown that gives nothing has no prices, except when somebody has asked for a price of 0. */
  private isMadeZero(key: string): boolean {
    return this.calculated.get(key) === 0 && isAdjusted(conceptOf(this.budget, key));
  }

  written(key: string): number {
    return conceptOf(this.budget, key)?.prices[0] ?? 0;
  }

  /** By hand and not by recursion: breakdowns may nest as deep as the file likes. */
  fromBreakdown(key: string): number | null {
    const stack = [key];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      if (this.calculated.has(top)) {
        stack.pop();
        continue;
      }
      const lines = conceptOf(this.budget, top)?.breakdown ?? [];
      const isPercent = percentsAmong(lines);
      const waiting = lines.filter(
        (l) => !this.calculated.has(l.code) && (!isPercent(l.code) || hasUnitAndPrice(this.budget, l.code))
      );
      if (waiting.length > 0) for (const l of waiting) stack.push(l.code);
      else {
        this.calculated.set(top, lines.length > 0 ? this.sum(lines) : null);
        stack.pop();
      }
    }
    return this.calculated.get(key) ?? null;
  }

  /** The lines of a breakdown with their price and amount. Its own breakdowns must be calculated. */
  amountsOf(lines: readonly BreakdownLine[]): BreakdownAmount[] {
    const { decimals } = this.budget;
    const sum = new RunningSum(lines);
    const isPercent = percentsAmong(lines);
    return lines.map((line) => {
      const quantity = lineYield(line, this.budget);
      const base = isPercent(line.code) ? sum.baseOf(line.code) : 0;
      const percent = isPercent(line.code) && !hasOwnPrice(this.budget, line.code, base);
      const price = percent ? roundTo(base, decimals.breakdownAmount) : this.unitPrice(line.code);
      const amount = roundTo(quantity * price, decimals.breakdownAmount);
      sum.add(line.code, amount, line.percentCodes);
      return { line, quantity, price, amount, percent };
    });
  }

  private sum(lines: readonly BreakdownLine[]): number {
    const total = this.amountsOf(lines).reduce((sum, l) => sum + l.amount, 0);
    return roundTo(total, this.budget.decimals.breakdownAmount);
  }

  /** Price of a concept inside a breakdown, where there are no indirect costs. */
  private unitPrice(key: string): number {
    const { decimals } = this.budget;
    const calculated = this.calculated.get(key);
    if (calculated || this.isMadeZero(key)) return roundTo(calculated ?? 0, decimals.auxiliaryPrice);
    return roundTo(this.written(key), decimals.simplePrice);
  }
}

/** Price of an item from its direct cost. */
export function priceWithIndirect(direct: number, { rates, decimals }: Pick<Budget, 'rates' | 'decimals'>, basis: PriceBasis): number {
  const indirect = basis.addIndirect ? roundTo((direct * rates.indirect) / 100, decimals.breakdownAmount) : 0;
  return roundTo(direct + indirect, decimals.itemPrice);
}

interface TreeReading {
  priceOf(item: BudgetItem): number;
  /** `base` is the sum of what it would be a percentage of. */
  isPercent(item: BudgetItem, base: number): boolean;
  quantityOf(item: BudgetItem): number;
  /** The amount of a chapter, when nothing in it has changed: then it is not visited. */
  known?(item: BudgetItem): number | undefined;
}

function amountsOfTree(
  budget: Budget,
  reading: TreeReading,
  items = new Map<string, ItemAmount>(),
  percentItems = new Set<string>()
): Pick<BudgetAmounts, 'items' | 'percentItems'> {
  const { decimals } = budget;
  const visit = (item: BudgetItem): number => {
    const known = item.chapter ? reading.known?.(item) : undefined;
    if (known !== undefined) return known;
    let amount: number;
    let price: number;
    if (item.chapter) {
      const sum = new RunningSum(item.children);
      const isPercent = percentsAmong(item.children);
      for (const child of item.children) {
        if (child.chapter || !isPercent(child.code) || !reading.isPercent(child, sum.baseOf(child.code))) {
          percentItems.delete(child.id);
          sum.add(child.code, visit(child), child.percentCodes);
          continue;
        }
        // A percentage of the items before it, such as 1 % for quality control.
        const base = roundTo(sum.baseOf(child.code), decimals.amount);
        const part = roundTo(base * reading.quantityOf(child), decimals.amount);
        items.set(child.id, { price: base, amount: part });
        percentItems.add(child.id);
        sum.add(child.code, part, child.percentCodes);
      }
      amount = roundTo(sum.total, decimals.amount);
      price = amount;
    } else {
      price = reading.priceOf(item);
      amount = roundTo(reading.quantityOf(item) * price, decimals.amount);
    }
    items.set(item.id, { price, amount });
    return amount;
  };
  visit(budget.root);
  return { items, percentItems };
}

function itemsWith(budget: Budget, costs: Costs, basis: PriceBasis): Pick<BudgetAmounts, 'items' | 'percentItems'> {
  return amountsOfTree(budget, {
    priceOf: ({ concept }) => priceWithIndirect(costs.ofItem(concept, basis.from), budget, basis),
    isPercent: (item, base) => !hasOwnPrice(budget, item.concept, base),
    quantityOf: (item) => item.quantity
  });
}

/**
 * The same budget with other quantities, such as those certified: a percentage applies to what the items
 * before it amount to with them, and not to the whole of the budget.
 */
export function amountsOfQuantities(
  budget: Budget,
  amounts: Pick<BudgetAmounts, 'items' | 'percentItems'>,
  quantityOf: (item: BudgetItem) => number
): Map<string, ItemAmount> {
  return amountsOfTree(budget, {
    priceOf: (item) => amounts.items.get(item.id)?.price ?? 0,
    isPercent: (item) => amounts.percentItems.has(item.id),
    quantityOf
  }).items;
}

/**
 * Prices, amounts and totals of a budget. Without `basis`, it takes the reading of the standard that comes
 * closest to the total of the file, and the standard's own when none gives it or the file has no total.
 */
export function budgetAmounts(budget: Budget, basis?: PriceBasis): BudgetAmounts {
  const costs = new Costs(budget);
  const { root } = budget;
  const stated = costs.written(root.concept) || null;
  const calculate = (reading: PriceBasis) => {
    const { items, percentItems } = itemsWith(budget, costs, reading);
    return { reading, items, percentItems, pem: items.get(root.id)!.amount };
  };
  const agrees = (pem: number, count: number) =>
    // Older programs keep more decimals than they write: up to a cent in each item, or a hundred-thousandth.
    stated === null || Math.abs(pem - stated) <= Math.max(0.01 * count, Math.abs(stated) * 1e-5) + 1e-9;

  let chosen = calculate(basis ?? STANDARD);
  if (!basis && stated !== null && chosen.pem !== stated) {
    const gap = (pem: number) => Math.abs(pem - stated);
    for (const reading of READINGS.slice(1)) {
      const other = calculate(reading);
      if (agrees(other.pem, other.items.size) && gap(other.pem) < gap(chosen.pem)) chosen = other;
    }
  }

  const { items, percentItems, pem } = chosen;
  return { items, percentItems, ...totalsOf(budget, pem), basis: chosen.reading, stated, agrees: agrees(pem, items.size) };
}

const costsTheSame = (a: Concept | undefined, b: Concept | undefined): boolean =>
  a !== undefined && b !== undefined && a.unit === b.unit && a.prices[0] === b.prices[0] && a.breakdown === b.breakdown;

/** Overhead, profit, discount and VAT of a sum of items. */
export function totalsOf({ rates, decimals }: Budget, pem: number) {
  const part = (amount: number, percent: number) => roundTo((amount * percent) / 100, decimals.amount);
  const overhead = part(pem, rates.overhead);
  const profit = part(pem, rates.profit);
  const pec = roundTo(pem + overhead + profit, decimals.amount);
  const discount = part(pec, rates.discount);
  const net = roundTo(pec - discount, decimals.amount);
  const vat = part(net, rates.vat);
  return { pem, overhead, profit, pec, discount, vat, total: roundTo(net + vat, decimals.amount) };
}

/**
 * The same as `budgetAmounts(after, basis)` for a budget that comes from another one, but only what may be
 * different is worked out: with 60,000 items, the whole takes a quarter of a second. `changed` are the keys
 * of the concepts that are not as they were. The total of the file no longer says anything.
 */
export function amountsAfter(
  before: { budget: Budget; amounts: BudgetAmounts },
  after: Budget,
  changed: Iterable<string>
): BudgetAmounts {
  const { budget, amounts } = before;
  const { basis } = amounts;
  const keys = [...changed];
  carryIndex(budget, after, keys);
  const edited = { ...amounts, stated: null, agrees: true };
  if (after.rates.indirect !== budget.rates.indirect || after.decimals !== budget.decimals) {
    const { items, percentItems } = itemsWith(after, new Costs(after), basis);
    return { ...edited, items, percentItems, ...totalsOf(after, items.get(after.root.id)!.amount) };
  }
  // A new name changes no price.
  const affected = usersOf(after, keys.filter((key) => !costsTheSame(conceptOf(budget, key), conceptOf(after, key))));
  const old = new Map<string, BudgetItem>();
  // Of each chapter that is another object, the old one, to know which of its children are the same.
  const pair = (now: BudgetItem, was: BudgetItem | undefined) => {
    if (!was || now === was) return;
    old.set(now.id, was);
    const children = new Map(was.children.map((c) => [c.id, c]));
    for (const child of now.children) if (child.chapter) pair(child, children.get(child.id));
  };
  pair(after.root, budget.root);
  const same = new Set<BudgetItem>(after.root === budget.root ? [after.root] : []);
  for (const was of old.values()) for (const child of was.children) same.add(child);
  const touched = new Set<BudgetItem>();
  if (affected.size > 0) {
    const look = (item: BudgetItem): boolean => {
      let found = affected.has(item.concept);
      for (const child of item.children) found = look(child) || found;
      if (found && item.chapter) touched.add(item);
      return found;
    };
    look(after.root);
  }

  const items = new Map(amounts.items);
  const percentItems = new Set(amounts.percentItems);
  if (after.root !== budget.root) {
    // Whatever is no longer in its place. What is still there is written again below.
    const forget = (item: BudgetItem) => {
      items.delete(item.id);
      percentItems.delete(item.id);
      item.children.forEach(forget);
    };
    const kept = new Set<BudgetItem>();
    const keep = (item: BudgetItem) => {
      if (old.has(item.id)) item.children.forEach(keep);
      else kept.add(item);
    };
    keep(after.root);
    const clean = (was: BudgetItem) => {
      for (const child of was.children) {
        if (kept.has(child)) continue;
        if (old.get(child.id) === child) clean(child);
        else forget(child);
      }
    };
    clean(budget.root);
  }
  const costs = new Costs(after);
  amountsOfTree(
    after,
    {
      known(item) {
        if (!same.has(item)) return undefined;
        if (!touched.has(item)) return amounts.items.get(item.id)?.amount;
        for (const child of item.children) same.add(child);
        return undefined;
      },
      priceOf(item) {
        const known = same.has(item) && !affected.has(item.concept) && !amounts.percentItems.has(item.id);
        return known ? amounts.items.get(item.id)!.price : priceWithIndirect(costs.ofItem(item.concept, basis.from), after, basis);
      },
      isPercent: (item, base) => !hasOwnPrice(after, item.concept, base),
      quantityOf: (item) => item.quantity
    },
    items,
    percentItems
  );
  return { ...edited, items, percentItems, ...totalsOf(after, items.get(after.root.id)!.amount) };
}

/**
 * Items whose written price is not the one that their breakdown gives, and that counts. A cent or a
 * thousandth is only the rounding of another program.
 */
export function priceMismatches(budget: Budget, amounts: BudgetAmounts): Array<{ item: BudgetItem; written: number; used: number }> {
  if (amounts.basis.from !== 'breakdown') return [];
  const found = [];
  for (const item of leavesOf(budget.root)) {
    const concept = conceptOf(budget, item.concept);
    const written = concept?.prices[0] ?? 0;
    if (!concept?.breakdown.length || written === 0 || amounts.percentItems.has(item.id)) continue;
    const used = amounts.items.get(item.id)?.price ?? 0;
    if (Math.abs(used - written) > Math.max(0.011, Math.abs(written) * 1e-3)) found.push({ item, written, used });
  }
  return found;
}

/** Direct cost that the breakdown of each concept gives, or null without one. Each is worked out once. */
export function directCosts(budget: Budget): (key: string) => number | null {
  const costs = new Costs(budget);
  return (key) => costs.fromBreakdown(key);
}

/** The breakdown of a concept, line by line, and its direct cost. */
export function breakdownAmounts(budget: Budget, key: string): { lines: BreakdownAmount[]; direct: number } {
  const costs = new Costs(budget);
  const direct = costs.fromBreakdown(key) ?? 0;
  return { lines: costs.amountsOf(conceptOf(budget, key)?.breakdown ?? []), direct };
}
