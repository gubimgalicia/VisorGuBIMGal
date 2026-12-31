import type { ExtraRow } from './budgetExtras';
import { compareBudgets } from './compareBudgets';
import type { LoadedContractorOffer } from './contractorOffers';
import { titleOf } from './budgetRows';
import { leavesOf } from './costLinks';
import { roundTo } from './measurement';
import type { Contract, ContractLine, ContractStatus, PriceRequest, Supplier } from './purchaseData';
import { chosenPrice, expectedOf, isSameUnit, lineAmount, nextKey, nextNumber, papersOf, resourcesOf, sameSupplier, sumOf, workOf } from './purchases';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';

type Read = Pick<ReadBudget, 'budget' | 'amounts'>;

/** Agreed: what they say is owed. */
export const isAgreed = (status: ContractStatus): boolean => status === 'signed' || status === 'finished';
/** What the other side has signed is not rewritten: it goes back to a draft first. */
export const isLocked = (status: ContractStatus): boolean => isAgreed(status) || status === 'cancelled';

export interface PaperTotals {
  base: number;
  vat: number;
  total: number;
  /** Kept until the end as a guarantee, out of the base. */
  retention: number;
  /** The total less what is kept. */
  due: number;
}

/** The sums of a paper: a contract, an order or an invoice. */
export function paperTotals(
  budget: Pick<Budget, 'decimals'>,
  { lines, vat, retention }: { lines: ReadonlyArray<{ quantity: number; price: number }>; vat: number; retention: number }
): PaperTotals {
  const base = sumOf(budget, lines.map((l) => lineAmount(budget, l.quantity, l.price)));
  const part = (percent: number) => roundTo((base * percent) / 100, budget.decimals.amount);
  const total = sumOf(budget, [base, part(vat)]);
  return { base, vat: part(vat), total, retention: part(retention), due: sumOf(budget, [total, -part(retention)]) };
}

/** Sums of quantities, without what is left of adding decimals in binary. */
export const roundQuantity = (quantity: number): number => roundTo(quantity, 6);

// --- From the prices that were chosen ----------------------------------------------

const contractsIn = (budget: Pick<Budget, 'extras'>) => papersOf(budget, 'contracts');
const NO_TERMS = { note: '', start: '', end: '', days: 0, retention: 0 };

/** The number that the next one of that kind has. */
export const nextContractNumber = (budget: Pick<Budget, 'extras'>, kind: Contract['kind']): string =>
  nextNumber(contractsIn(budget).flatMap(([, c]) => (c.kind === kind ? [c.number] : [])));

export const newContract = (budget: Budget, kind: Contract['kind'], date: string, fields: Partial<Contract> = {}): Contract => ({
  kind, number: nextContractNumber(budget, kind), title: '', supplier: null, date, status: 'draft', vat: budget.rates.vat, lines: [], ...NO_TERMS, ...fields
});

/** Lines of that request that are in a contract or an order that has not been cancelled. */
function linesTaken(budget: Budget, request: string): Set<string> {
  return new Set(contractsIn(budget).flatMap(([, c]) => (c.status === 'cancelled' ? [] : c.lines.flatMap((l) => (l.from?.[0] === request ? [l.from[1]] : [])))));
}

/** How many lines have a price chosen and are in no contract yet. */
export function linesToContract(budget: Budget, key: string, request: PriceRequest): number {
  const taken = linesTaken(budget, key);
  return request.lines.filter((l) => !taken.has(l.id) && chosenPrice(request, l.id)).length;
}

/**
 * One for each supplier with something chosen: an order when it is all materials, and otherwise a contract. What is in
 * another one already does not come again.
 */
export function contractsOfRequest(budget: Budget, key: string, request: PriceRequest, date: string): Array<[key: string, contract: Contract]> {
  const taken = linesTaken(budget, key);
  const bySupplier = new Map<string, ContractLine[]>();
  for (const line of request.lines) {
    const from = chosenPrice(request, line.id);
    if (!from || taken.has(line.id)) continue;
    const lines = bySupplier.get(from.supplier) ?? [];
    bySupplier.set(from.supplier, lines);
    lines.push({ ...line, id: `l${lines.length + 1}`, price: from.price, from: [key, line.id] });
  }
  const added: Array<[string, Contract]> = [];
  for (const [supplier, lines] of bySupplier) {
    const kind = lines.every((l) => l.kind === 'material') ? 'order' : 'contract';
    // Each one counts those before it.
    const so = { ...budget, extras: { ...budget.extras, contracts: { ...budget.extras?.contracts, ...Object.fromEntries(added) } } };
    added.push([nextKey(so, 'contracts'), newContract(so, kind, date, { title: request.title, supplier, lines })]);
  }
  return added;
}

export interface OfferContract {
  rows: ExtraRow[];
  key: string;
  /** Of the base, against what the offer says before VAT. Only when it rounds in another way. */
  difference: number;
}

/**
 * The whole budget that a contractor offers, as a contract with its own quantities and prices. What it adds for
 * overhead and profit, and takes off, are lines too, so that the base is what it charges.
 */
export function contractOfOffer(base: Read, { offer, read }: LoadedContractorOffer, date: string, names: Record<'overhead' | 'profit' | 'discount', string>): OfferContract | { refused: 'currency' | 'empty' } {
  const { budget } = base;
  const found = compareBudgets(base, read);
  if (found.currencyMismatch) return { refused: 'currency' };
  const ours = new Map(found.items.flatMap((d) => (d.otherId !== null && d.baseId !== null ? [[d.otherId, d.baseId] as const] : [])));
  const lines: ContractLine[] = [];
  const add = (line: Omit<ContractLine, 'id'>) => lines.push({ ...line, id: `l${lines.length + 1}` });
  for (const item of leavesOf(read.budget.root)) {
    if (item.quantity === 0) continue;
    const ref = ours.get(item.id) ?? null;
    add({
      kind: ref === null ? 'other' : 'work', ref, code: item.code, unit: conceptOf(read.budget, item.concept)?.unit ?? '',
      summary: titleOf(read.budget, item.concept), quantity: item.quantity, price: read.amounts.items.get(item.id)?.price ?? 0
    });
  }
  if (lines.length === 0) return { refused: 'empty' };
  const { overhead, profit, discount, pec } = read.amounts;
  for (const [name, price] of [[names.overhead, overhead], [names.profit, profit], [names.discount, -discount]] as const) {
    if (price !== 0) add({ kind: 'other', ref: null, code: '', unit: '', summary: name, quantity: 1, price });
  }
  const rows: ExtraRow[] = [];
  let supplier = sameSupplier(budget, { name: offer.name, taxId: '' });
  if (supplier === null) {
    supplier = nextKey(budget, 'suppliers');
    const one: Supplier = { name: offer.name, taxId: '', trade: '', contact: '', email: '', phone: '', note: '' };
    rows.push(['suppliers', supplier, one]);
  }
  const contract = newContract(budget, 'contract', date, { title: offer.name, supplier, vat: read.budget.rates.vat, lines });
  const key = nextKey(budget, 'contracts');
  rows.push(['contracts', key, contract]);
  return { rows, key, difference: sumOf(budget, [paperTotals(budget, contract).base, -pec, discount]) };
}

// --- Against the budget --------------------------------------------------------------

export type ContractProblem =
  /** It is no longer in the budget. */
  | { kind: 'gone' }
  /** Measured there in something else: nothing can be compared. */
  | { kind: 'unit'; unit: string }
  /** Among all the contracts there is more of it than in the budget. */
  | { kind: 'over'; bought: number; budget: number };

const sameThing = (line: Pick<ContractLine, 'kind' | 'ref'>): string => `${line.kind}:${line.ref}`;

/** What is bought of each thing in all that has not been cancelled, but for what is measured in another unit. */
function boughtIn(read: Read): Map<string, number> {
  const bought = new Map<string, number>();
  for (const [, contract] of contractsIn(read.budget)) {
    if (contract.status === 'cancelled') continue;
    for (const line of contract.lines) {
      const needed = neededOf(read, line);
      if (needed && isSameUnit(needed.unit, line.unit)) bought.set(sameThing(line), (bought.get(sameThing(line)) ?? 0) + line.quantity);
    }
  }
  return bought;
}

const byCode = new WeakMap<object, Map<string, { unit: string; quantity: number }>>();
function neededOf(read: Read, line: Pick<ContractLine, 'kind' | 'ref'>): { unit: string; quantity: number } | null {
  if (line.ref === null) return null;
  if (line.kind === 'work') {
    const item: BudgetItem | undefined = workOf(read.budget, line.ref);
    return item ? { unit: conceptOf(read.budget, item.concept)?.unit ?? '', quantity: item.quantity } : null;
  }
  const all = resourcesOf(read);
  let known = byCode.get(all);
  if (!known) byCode.set(all, (known = new Map(all.map((r) => [r.code, { unit: r.unit, quantity: r.totalQuantity }]))));
  return known.get(line.ref) ?? null;
}

/** What does not match the budget, by the id of the line. */
export function contractProblems(read: Read, contract: Contract): Map<string, ContractProblem> {
  const problems = new Map<string, ContractProblem>();
  const bought = boughtIn(read);
  for (const line of contract.lines) {
    if (line.kind === 'other') continue;
    // A material that nothing needs any more is still a concept of the budget.
    const needed = neededOf(read, line) ?? (line.kind === 'material' && line.ref !== null && conceptOf(read.budget, line.ref) ? { unit: line.unit, quantity: 0 } : null);
    if (!needed) problems.set(line.id, { kind: 'gone' });
    else if (!isSameUnit(needed.unit, line.unit)) problems.set(line.id, { kind: 'unit', unit: needed.unit });
    else {
      const all = roundQuantity(contract.status === 'cancelled' ? 0 : (bought.get(sameThing(line)) ?? line.quantity));
      if (all > needed.quantity + 1e-6 && line.quantity > 0) problems.set(line.id, { kind: 'over', bought: all, budget: needed.quantity });
    }
  }
  return problems;
}

export interface ExpectedTotal {
  /** What the budget says of the lines that it knows. */
  expected: number;
  /** What is agreed of those same lines. */
  agreed: number;
  /** Lines of which it says nothing. */
  unknown: number;
  /** Lines with the sale price of the budget, as nobody has written what they cost. */
  withoutCost: number;
}
export function expectedTotal(read: Read, { lines }: Pick<Contract, 'lines'>): ExpectedTotal {
  const [expected, agreed]: [number[], number[]] = [[], []];
  let withoutCost = 0;
  for (const line of lines) {
    const known = expectedOf(read, line);
    if (!known) continue;
    if (known.from === 'budget') withoutCost++;
    expected.push(lineAmount(read.budget, line.quantity, known.price));
    agreed.push(lineAmount(read.budget, line.quantity, line.price));
  }
  return { expected: sumOf(read.budget, expected), agreed: sumOf(read.budget, agreed), unknown: lines.length - expected.length, withoutCost };
}

/** Before VAT: what is agreed, and what is still being written or answered. */
export function contractsTotals(budget: Budget): { agreed: number; pending: number } {
  const of = (is: (status: ContractStatus) => boolean) => sumOf(budget, contractsIn(budget).flatMap(([, c]) => (is(c.status) ? [paperTotals(budget, c).base] : [])));
  return { agreed: of(isAgreed), pending: of((status) => status === 'draft' || status === 'sent') };
}

/** Another one of the same kind with the same number. */
export const sameContractNumber = (budget: Budget, key: string, { kind, number }: Pick<Contract, 'kind' | 'number'>): boolean =>
  number.trim() !== '' && contractsIn(budget).some(([other, c]) => other !== key && c.kind === kind && c.number.trim() === number.trim());
