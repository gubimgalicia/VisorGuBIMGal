import { roundTo } from './measurement';
import { conceptOf, type BreakdownLine, type Budget, type BudgetItem } from './types';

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

/** A percentage of other lines, and not something with a price. */
const isPercentCode = (code: string): boolean => /[%&]/.test(code);

/**
 * Some programs name a normal resource with `%`. Only one that has a real unit, a price and nothing before
 * it to be a percentage of is taken as such: many true percentages have a price, and no unit.
 */
function hasOwnPrice(budget: Budget, code: string, base: number): boolean {
  const concept = conceptOf(budget, code);
  const unit = concept?.unit.trim() ?? '';
  return base === 0 && unit !== '' && !unit.includes('%') && (concept?.prices[0] ?? 0) !== 0;
}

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
  private readonly byPercentCode = new Map<string, number>();

  constructor(codes: Iterable<string>) {
    for (const code of codes) if (isPercentCode(code)) this.byPrefix.set(code.slice(0, code.search(/[%&]/)), 0);
  }

  add(code: string, amount: number, percentCodes: readonly string[] = []): void {
    this.total += amount;
    for (const [prefix, sum] of this.byPrefix) if (code.startsWith(prefix)) this.byPrefix.set(prefix, sum + amount);
    for (const p of percentCodes) this.byPercentCode.set(p, (this.byPercentCode.get(p) ?? 0) + amount);
  }

  /** What a percentage applies to: the lines that name it or, if none does, those that its code covers. */
  baseOf(code: string): number {
    return this.byPercentCode.get(code) ?? this.byPrefix.get(code.slice(0, code.search(/[%&]/))) ?? 0;
  }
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
    return (from === 'written' ? written || direct : direct || written) || 0;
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
      const waiting = lines.filter((l) => !isPercentCode(l.code) && !this.calculated.has(l.code));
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
    const sum = new RunningSum(lines.map((l) => l.code));
    return lines.map((line) => {
      const quantity = lineYield(line, this.budget);
      const base = isPercentCode(line.code) ? sum.baseOf(line.code) : 0;
      const percent = isPercentCode(line.code) && !hasOwnPrice(this.budget, line.code, base);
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
    return calculated ? roundTo(calculated, decimals.auxiliaryPrice) : roundTo(this.written(key), decimals.simplePrice);
  }
}

interface TreeReading {
  priceOf(item: BudgetItem): number;
  /** `base` is the sum of what it would be a percentage of. */
  isPercent(item: BudgetItem, base: number): boolean;
  quantityOf(item: BudgetItem): number;
}

function amountsOfTree(budget: Budget, reading: TreeReading): Pick<BudgetAmounts, 'items' | 'percentItems'> {
  const { decimals } = budget;
  const items = new Map<string, ItemAmount>();
  const percentItems = new Set<string>();
  const visit = (item: BudgetItem): number => {
    let amount: number;
    let price: number;
    if (item.chapter) {
      const sum = new RunningSum(item.children.map((c) => c.code));
      for (const child of item.children) {
        if (child.chapter || !isPercentCode(child.code) || !reading.isPercent(child, sum.baseOf(child.code))) {
          sum.add(child.code, visit(child));
          continue;
        }
        // A percentage of the items before it, such as 1 % for quality control.
        const base = roundTo(sum.baseOf(child.code), decimals.amount);
        const part = roundTo(base * reading.quantityOf(child), decimals.amount);
        items.set(child.id, { price: base, amount: part });
        percentItems.add(child.id);
        sum.add(child.code, part);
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
  const { decimals, rates } = budget;
  return amountsOfTree(budget, {
    priceOf: ({ concept }) => {
      const direct = costs.ofItem(concept, basis.from);
      const indirect = basis.addIndirect ? roundTo((direct * rates.indirect) / 100, decimals.breakdownAmount) : 0;
      return roundTo(direct + indirect, decimals.itemPrice);
    },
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
  const { root, rates, decimals } = budget;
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
  const part = (amount: number, percent: number) => roundTo((amount * percent) / 100, decimals.amount);
  const overhead = part(pem, rates.overhead);
  const profit = part(pem, rates.profit);
  const pec = roundTo(pem + overhead + profit, decimals.amount);
  const discount = part(pec, rates.discount);
  const net = roundTo(pec - discount, decimals.amount);
  const vat = part(net, rates.vat);
  return {
    items,
    percentItems,
    pem,
    overhead,
    profit,
    pec,
    discount,
    vat,
    total: roundTo(net + vat, decimals.amount),
    basis: chosen.reading,
    stated,
    agrees: agrees(pem, items.size)
  };
}

/** The breakdown of a concept, line by line, and its direct cost. */
export function breakdownAmounts(budget: Budget, key: string): { lines: BreakdownAmount[]; direct: number } {
  const costs = new Costs(budget);
  const direct = costs.fromBreakdown(key) ?? 0;
  return { lines: costs.amountsOf(conceptOf(budget, key)?.breakdown ?? []), direct };
}
