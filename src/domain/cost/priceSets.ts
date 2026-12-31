import { budgetAmounts, directCosts, priceWithIndirect, type BudgetAmounts, type PriceBasis } from './amounts';
import { roundTo } from './measurement';
import { conceptOf, type Budget, type BudgetItem, type Concept } from './types';

/**
 * A file may give several prices to each concept, one for each label of its header: zones, dates or suppliers.
 * The one that counts is always the first: choosing another puts it there, in the labels and in every concept.
 * So the amounts, the file and whoever reads it speak of the same price.
 */
export interface PriceSet {
  /** The one of now that it comes from, by its place. */
  from: number;
  name: string;
  /** A new one that is another by a number: 1.05 is 5 % more. */
  times?: number;
}

export const MAX_PRICE_SETS = 50;
const PERCENT = /[%&]/;

const counted = new WeakMap<object, number>();
/** How many prices there are to choose from. At least one. */
export function priceSetCount({ header, concepts }: Pick<Budget, 'header' | 'concepts'>): number {
  let most = counted.get(concepts);
  if (most === undefined) {
    most = 1;
    for (const { prices } of Object.values(concepts)) if (prices.length > most) most = prices.length;
    counted.set(concepts, most);
  }
  return Math.max(most, header.priceLabels.length);
}

/** `after` comes from `before`, and only these concepts are different: 60,000 are not looked through at each change. */
export function carryPriceSetCount(before: Pick<Budget, 'concepts'>, after: Pick<Budget, 'concepts'>, changed: Iterable<string>): void {
  let most = counted.get(before.concepts);
  if (most === undefined || counted.has(after.concepts)) return;
  for (const key of changed) {
    const [was, now] = [conceptOf(before, key)?.prices.length ?? 0, conceptOf(after, key)?.prices.length ?? 0];
    // It may have been the only one with so many.
    if (was > 1 && was === most && now < was) return;
    if (now > most) most = now;
  }
  counted.set(after.concepts, most);
}

/** Labels without a price of their own have the last one, as the format says. */
const at = <T>(list: readonly T[], index: number): T | undefined => list[Math.min(index, list.length - 1)];
export const priceAt = ({ prices }: Pick<Concept, 'prices'>, index: number): number => at(prices, index) ?? 0;

/** What the last one repeats goes without saying. */
function short<T>(list: T[]): T[] {
  let length = list.length;
  while (length > 1 && list[length - 1] === list[length - 2]) length--;
  return list.slice(0, length);
}

/** The prices with another one in that place, and the others as they were. */
export function withPriceAt(prices: readonly number[], index: number, price: number, count: number): number[] {
  if (prices.length === 0) return [price];
  if (at(prices, index) === price) return [...prices];
  const all = Array.from({ length: Math.max(count, prices.length) }, (_, i) => at(prices, i)!);
  all[index] = price;
  return short(all);
}

/** The budget as it would be with the price of that place. Only to work out amounts: its labels say nothing of it. */
export function pricedAt(budget: Budget, index: number): Budget {
  if (index === 0) return budget;
  const concepts = Object.fromEntries(
    Object.entries(budget.concepts).map(([key, c]) => [key, c.prices.length > 1 ? { ...c, prices: [priceAt(c, index)] } : c])
  );
  return { ...budget, concepts };
}

/** Its prices and dates in another order, with some more or some less. The same object when they say the same. */
export function conceptWithSets(concept: Concept, sets: readonly PriceSet[], { decimals }: Pick<Budget, 'decimals'>): Concept {
  const { prices, dates } = concept;
  if (prices.length === 0) return concept;
  const isPercent = PERCENT.test(concept.code) && (concept.unit.trim() === '' || concept.unit.includes('%'));
  const places = concept.chapter ? decimals.amount : concept.breakdown.length > 0 ? decimals.itemPrice : decimals.simplePrice;
  const next = short(
    sets.map(({ from, times }) => {
      const price = at(prices, from)!;
      return times === undefined || isPercent ? price : roundTo(price * times, places);
    })
  );
  const nextDates = dates?.length ? short(sets.map(({ from }) => at(dates, from)!)) : undefined;
  const same = (a: readonly unknown[] = [], b: readonly unknown[] = []) => a.length === b.length && a.every((v, i) => v === b[i]);
  if (same(prices, next) && same(dates, nextDates)) return concept;
  return { ...concept, prices: next, ...(nextDates ? { dates: nextDates } : {}) };
}

/** Where each label is in another budget, or -1. Without names, only the same list says the same. */
export function setIn(budget: Pick<Budget, 'header' | 'concepts'>, index: number, other: Pick<Budget, 'header' | 'concepts'>): number {
  const mine = budget.header.priceLabels;
  const theirs = other.header.priceLabels;
  if (mine.length === theirs.length && mine.every((name, i) => name === theirs[i])) return index < priceSetCount(other) ? index : -1;
  const name = mine[index];
  // The same place with another name, and neither name anywhere else: it was only renamed.
  if (index < theirs.length && mine.length === theirs.length && !theirs.includes(name) && !mine.includes(theirs[index])) return index;
  if (!name || mine.indexOf(name) !== mine.lastIndexOf(name) || theirs.indexOf(name) !== theirs.lastIndexOf(name)) return -1;
  return theirs.indexOf(name);
}

/** Concepts of another budget with the prices that ours has, by the names of the labels. The rest have the first one. */
export function fittedPrices(concepts: Record<string, Concept>, labels: readonly string[], budget: Pick<Budget, 'header' | 'decimals'>): Record<string, Concept> {
  const here = budget.header.priceLabels;
  if (here.length === labels.length && here.every((name, i) => name === labels[i])) return concepts;
  const plain = (name: string) => name.trim().toLocaleLowerCase();
  const theirs = labels.map(plain);
  const places = here.map((name) => (name.trim() ? Math.max(0, theirs.indexOf(plain(name))) : 0));
  if (places.length === 0) places.push(0);
  return Object.fromEntries(
    Object.entries(concepts).map(([key, c]) => {
      if (c.prices.length < 2 && (c.dates?.length ?? 0) < 2) return [key, c];
      return [key, conceptWithSets(c, places.map((from) => ({ from, name: '' })), budget)];
    })
  );
}

/** Concepts that are chapters or items in the tree: their price has the indirect costs on top. */
export function conceptsInTree(root: BudgetItem): Set<string> {
  const found = new Set<string>();
  const visit = (item: BudgetItem) => {
    found.add(item.concept);
    item.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** What each concept costs with each price, as the budget shows it. Worked out when it is asked for. */
export function priceTable(budget: Budget, basis: PriceBasis): (key: string, index: number) => number {
  const inTree = conceptsInTree(budget.root);
  const direct = Array.from({ length: priceSetCount(budget) }, (_, i) => {
    let costs: ((key: string) => number | null) | null = null;
    return (key: string) => (costs ??= directCosts(pricedAt(budget, i)))(key);
  });
  return (key, index) => {
    const concept = conceptOf(budget, key);
    if (!concept) return 0;
    const written = priceAt(concept, index);
    const calculated = concept.breakdown.length > 0 ? direct[index](key) : null;
    if (!inTree.has(key)) return calculated ? roundTo(calculated, budget.decimals.auxiliaryPrice) : roundTo(written, budget.decimals.simplePrice);
    const cost = (basis.from === 'written' ? written || calculated : calculated || written) || 0;
    return priceWithIndirect(cost, budget, basis);
  };
}

/** Totals with each of the prices, in order. */
export function totalsBySet({ budget, amounts }: { budget: Budget; amounts: BudgetAmounts }): BudgetAmounts[] {
  return Array.from({ length: priceSetCount(budget) }, (_, i) => (i === 0 ? amounts : budgetAmounts(pricedAt(budget, i), amounts.basis)));
}

/** Concepts that cost something with the price of now and nothing with that one: the total would lack them. */
export function withoutPriceAt({ concepts }: Pick<Budget, 'concepts'>, index: number): number {
  return Object.values(concepts).filter((c) => !c.chapter && c.breakdown.length === 0 && (c.prices[0] ?? 0) !== 0 && priceAt(c, index) === 0).length;
}
