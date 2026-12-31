import { amountsOfQuantities, breakdownAmounts, totalsOf } from './amounts';
import { extraOf } from './budgetExtras';
import { evaluateCertification, type Certification } from './certification';
import { isAgreed, roundQuantity } from './contracts';
import { leavesOf } from './costLinks';
import { certifiedNet, contractProgress, counts, leftOf } from './invoices';
import { costOf, costPrices } from './itemCosts';
import { roundTo } from './measurement';
import type { Contract, PurchaseLine } from './purchaseData';
import { isSameUnit, lineAmount, papersOf, sumOf, workOf } from './purchases';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';

type Read = Pick<ReadBudget, 'budget' | 'amounts'>;

/**
 * What each item is costing against what it was going to cost, and what it will have cost in the end. Everything is
 * before VAT. What is spent is what suppliers charge, what they have delivered and not charged yet, and what is spent
 * without an invoice. Nothing is lost: what belongs to no item is in `unassigned`.
 */
export interface WorkResult {
  /** What it was going to cost. Null when nobody has written its cost. */
  planned: number | null;
  spent: number;
  /** Of what is spent, the materials that wait for the work that is not done yet. */
  stock: number;
  /** What the work that is certified was going to cost. Null without a cost, or without a certification. */
  done: number | null;
  /** What it will have cost. Null when there is no way to know what is left. */
  final: number | null;
  /** More, or less, than it was going to cost: of what is certified and what has been used in it, and in the end. */
  overNow: number | null;
  overEnd: number | null;
  /** Somebody has written `final`. */
  written: boolean;
  /** What it is sold for in the end, as in the budget: without overhead and profit. */
  sale: number;
  /** Of that, what is certified. */
  sold: number;
  /** Items below it, or itself, without a `final`. Their `sale` is not in what is compared with the costs. */
  missing: number;
  /** `sale` of those that have a `final`. */
  knownSale: number;
}

/** Where some money comes from. */
export interface CostSource {
  paper: 'invoices' | 'contracts' | 'expenses';
  /** Of its row in that table, and of the line in it. */
  key: string;
  line: string;
  amount: number;
  /** It has come and is not charged yet. */
  delivered: boolean;
}
/** A cost of an item. `shared`: it is a part of something that several of them need. */
export interface ItemCost extends CostSource {
  shared: boolean;
}
/** A line that is not a work of the budget, so somebody has to say what it is for. */
export interface LooseCost extends CostSource {
  /** What somebody has said. */
  to: string | null;
  /** Items that it is shared among, by what their breakdowns need. None when nobody knows whose it is. */
  among: number;
}

export interface WorkResults {
  /** By `BudgetItem.id`, chapters and root included. The root has what is not assigned too. */
  items: ReadonlyMap<string, WorkResult>;
  costs: ReadonlyMap<string, readonly ItemCost[]>;
  loose: readonly LooseCost[];
  /** Of no item: what is spent, and what is agreed and still to come. */
  unassigned: { spent: number; left: number };
  /** Of what the items will have cost, what nobody has agreed yet. */
  open: number;
  /** By contract or order, before VAT: what has come and is not charged, and what is still to come. */
  ahead: ReadonlyMap<string, { delivered: number; left: number }>;
  /** Lines that have been delivered and have no agreed price: what they cost is not here yet. */
  unpriced: number;
  /** Items that are certified, in part or whole, and on which nothing has been spent: something has not been written. */
  silent: readonly string[];
  /** What is charged, with overhead and profit and less the discount: up to now, and in the end of what has a `final`. */
  charged: { now: number; end: number };
  /** The certification that says what is done. */
  certification: number | null;
}

interface Money {
  spent: number[];
  /** Agreed for this very item, or for this chapter, and not charged yet. */
  left: number[];
  /** Agreed for something that the item needs, and not charged yet. */
  within: number[];
  /** How much of the item is agreed with somebody. */
  covered: number;
  /** By material: how much there is, and what it cost. */
  materials: Map<string, { quantity: number; amount: number }>;
}

/** Of one unit of each concept, what its breakdown takes, down to what has no breakdown of its own. */
function unitNeeds(budget: Budget): (concept: string) => ReadonlyMap<string, number> {
  const known = new Map<string, Map<string, number>>();
  let isCut = false;
  const of = (key: string, above: ReadonlySet<string>): Map<string, number> => {
    const before = known.get(key);
    if (before) return before;
    if (above.size === 0) isCut = false;
    const found = new Map<string, number>();
    const path = new Set(above).add(key);
    for (const { line, percent, quantity } of breakdownAmounts(budget, key).lines) {
      if (percent) continue;
      const concept = conceptOf(budget, line.code);
      const isBroken = Boolean(concept && concept.breakdown.length > 0);
      isCut ||= isBroken && path.has(line.code);
      const inside = isBroken && !path.has(line.code) ? of(line.code, path) : null;
      if (!inside) found.set(line.code, (found.get(line.code) ?? 0) + quantity);
      else for (const [code, each] of inside) found.set(code, (found.get(code) ?? 0) + each * quantity);
    }
    // What is inside itself depends on where one starts: it is not kept.
    if (above.size === 0 || !isCut) known.set(key, found);
    return found;
  };
  return (concept) => of(concept, new Set());
}

type Users = ReadonlyMap<string, ReadonlyArray<{ id: string; quantity: number }>>;
const usersKnown = new WeakMap<BudgetItem, { of: Budget['concepts']; amounts: Read['amounts']; needs: ReturnType<typeof unitNeeds>; users: Users }>();
/** The items that need each material, with how much. Once for each budget: it does not change with what is spent. */
function materialUsers({ budget, amounts }: Read): { needs: ReturnType<typeof unitNeeds>; users: Users } {
  const { root, concepts } = budget;
  const known = usersKnown.get(root);
  if (known?.of === concepts && known.amounts === amounts) return known;
  const needs = unitNeeds(budget);
  const users = new Map<string, Array<{ id: string; quantity: number }>>();
  for (const item of leavesOf(root)) {
    if (amounts.percentItems.has(item.id) || !(item.quantity > 0)) continue;
    for (const [code, each] of needs(item.concept)) {
      if (!(each > 0)) continue;
      const list = users.get(code);
      const use = { id: item.id, quantity: each * item.quantity };
      if (list) list.push(use);
      else users.set(code, [use]);
    }
  }
  usersKnown.set(root, { of: concepts, amounts, needs, users });
  return { needs, users };
}

/** The item or chapter that somebody writes: its code, when only one has it, or its whole path. */
export function findPayer(root: BudgetItem, text: string): string | { refused: 'none' | 'several' } {
  const wanted = text.trim();
  const found: string[] = [];
  let exact: string | null = null;
  const visit = (item: BudgetItem) => {
    if (item !== root) {
      if (item.id === wanted) exact = item.id;
      if (item.code === wanted) found.push(item.id);
    }
    item.children.forEach(visit);
  };
  if (wanted !== '') visit(root);
  if (found.length === 1) return found[0];
  return exact ?? { refused: found.length > 1 ? 'several' : 'none' };
}

/** Parts of an amount that add up to it, whatever they are rounded to. */
export function shareOut(amount: number, weights: readonly number[], decimals: number): number[] {
  const whole = weights.reduce((a, b) => a + b, 0);
  let [sum, given] = [0, 0];
  return weights.map((weight, i) => {
    sum += weight;
    const upTo = i === weights.length - 1 ? amount : roundTo((amount * sum) / whole, decimals);
    const part = roundTo(upTo - given, decimals);
    given = upTo;
    return part;
  });
}

/** What of each line of a contract has come without being charged, and what is still to come. */
export function contractAhead(budget: Budget, key: string, contract: Contract): Map<string, { accrued: number; left: number; come: number }> {
  const { delivered, invoiced, byDelivery } = contractProgress(budget, key, contract);
  return new Map(
    contract.lines.map((line) => {
      const [come, charged] = [delivered.get(line.id) ?? 0, invoiced.get(line.id) ?? 0];
      const accrued = byDelivery && come !== 0 ? leftOf(come, charged) : 0;
      return [line.id, { accrued, come: roundQuantity(charged + accrued), left: isAgreed(contract.status) ? leftOf(line.quantity, roundQuantity(charged + accrued)) : 0 }];
    })
  );
}

/** `certifications`: what is done is what the last one says. */
export function workResults(read: Read, certifications: readonly Certification[]): WorkResults {
  const { budget, amounts } = read;
  const { amount: decimals } = budget.decimals;
  const leaves = leavesOf(budget.root);
  const known = new Set<string>();
  const learn = (item: BudgetItem) => {
    known.add(item.id);
    item.children.forEach(learn);
  };
  learn(budget.root);

  // --- Who pays for each line -------------------------------------------------------
  const money = new Map<string, Money>();
  const of = (id: string): Money => {
    let found = money.get(id);
    if (!found) money.set(id, (found = { spent: [], left: [], within: [], covered: 0, materials: new Map() }));
    return found;
  };
  const costs = new Map<string, ItemCost[]>();
  const loose: LooseCost[] = [];
  const lost: { spent: number[]; left: number[] } = { spent: [], left: [] };
  const spend = (id: string, amount: number, source: CostSource, shared = false) => {
    of(id).spent.push(amount);
    const list = costs.get(id);
    const cost = { ...source, amount, shared };
    if (list) list.push(cost);
    else costs.set(id, [cost]);
  };

  const { needs, users } = materialUsers(read);
  const usersOf = (material: string) => users.get(material) ?? [];

  /** Null when nobody knows. `agreed`: what the contract that it comes from says. */
  const payerOf = (line: PurchaseLine, agreed?: PurchaseLine): string | null => {
    if (line.kind === 'work' && line.ref !== null && known.has(line.ref)) return line.ref;
    return [line.to, agreed?.to].find((to) => to !== undefined && known.has(to)) ?? null;
  };
  const addSpent = (line: PurchaseLine, source: CostSource, agreed?: PurchaseLine) => {
    const payer = payerOf(line, agreed);
    const isWork = line.kind === 'work' && line.ref !== null && payer === line.ref;
    if (isWork) return spend(payer, source.amount, source);
    const among = payer === null && line.kind === 'material' && line.ref !== null ? usersOf(line.ref) : [];
    loose.push({ ...source, to: payer, among: among.length });
    if (payer !== null) return spend(payer, source.amount, source);
    if (among.length === 0) return void lost.spent.push(source.amount);
    const weights = among.map((u) => u.quantity);
    const whole = weights.reduce((a, b) => a + b, 0);
    const sameUnit = isSameUnit(conceptOf(budget, line.ref!)?.unit ?? '', line.unit);
    shareOut(source.amount, weights, decimals).forEach((amount, i) => {
      const { id, quantity } = among[i];
      spend(id, amount, source, among.length > 1);
      if (!sameUnit) return;
      const { materials } = of(id);
      const have = materials.get(line.ref!) ?? { quantity: 0, amount: 0 };
      materials.set(line.ref!, { quantity: have.quantity + (line.quantity * quantity) / whole, amount: have.amount + amount });
    });
  };
  const isMeasuredAsItem = (line: PurchaseLine) => isSameUnit(conceptOf(budget, workOf(budget, line.ref!)?.concept ?? '')?.unit ?? '', line.unit);
  const cover = (line: PurchaseLine, quantity: number) => {
    if (line.kind !== 'work' || line.ref === null || !known.has(line.ref)) return;
    of(line.ref).covered += quantity;
  };

  const contracts = new Map(papersOf(budget, 'contracts'));
  /** Charged for a contract without saying for which of its lines. */
  const unlinked = new Map<string, number[]>();
  const charged = new Set<string>();
  for (const [key, invoice] of papersOf(budget, 'invoices')) {
    if (invoice.kind !== 'received' || !counts(invoice)) continue;
    invoice.deliveries.forEach((d) => charged.add(d));
    const contract = invoice.contract === null ? undefined : contracts.get(invoice.contract);
    const agreedLines = new Map(contract?.lines.map((l) => [l.id, l]));
    for (const line of invoice.lines) {
      const amount = lineAmount(budget, line.quantity, line.price);
      const agreed = line.of === undefined ? undefined : agreedLines.get(line.of);
      addSpent(line, { paper: 'invoices', key, line: line.id, amount, delivered: false }, agreed);
      const isLinked = agreed !== undefined && isSameUnit(agreed.unit, line.unit);
      if (contract && isAgreed(contract.status) && !isLinked) unlinked.set(invoice.contract!, [...(unlinked.get(invoice.contract!) ?? []), amount]);
      // What is agreed is counted with its contract.
      if (!(contract && isAgreed(contract.status) && isLinked) && line.kind === 'work' && line.ref !== null && isMeasuredAsItem(line)) cover(line, line.quantity);
    }
  }
  const aheadOf = new Map<string, { delivered: number; left: number }>();
  for (const [key, contract] of contracts) {
    const ahead = contractAhead(budget, key, contract);
    const come: number[] = [];
    const toCome: number[] = [];
    const lefts = contract.lines.map((line) => {
      const { accrued, left, come: arrived } = ahead.get(line.id)!;
      if (accrued !== 0) {
        const amount = lineAmount(budget, accrued, line.price);
        come.push(amount);
        addSpent(line, { paper: 'contracts', key, line: line.id, amount, delivered: true });
      }
      // In another unit there is no telling how much of the item it is: it is taken for the whole of it.
      if (isAgreed(contract.status) && line.kind === 'work' && line.ref !== null) cover(line, isMeasuredAsItem(line) ? Math.max(line.quantity, arrived) : Infinity);
      return lineAmount(budget, left, line.price);
    });
    const whole = sumOf(budget, lefts);
    const already = sumOf(budget, unlinked.get(key) ?? []);
    const still = whole > 0 && already > 0 ? shareOut(roundTo(Math.max(0, whole - already), decimals), lefts, decimals) : lefts;
    contract.lines.forEach((line, i) => {
      const left = still[i];
      if (left === 0) return;
      toCome.push(left);
      const payer = payerOf(line);
      const isWork = line.kind === 'work' && payer !== null && payer === line.ref;
      if (payer === null) {
        const among = line.kind === 'material' && line.ref !== null ? usersOf(line.ref) : [];
        if (among.length === 0) lost.left.push(left);
        else shareOut(left, among.map((u) => u.quantity), decimals).forEach((part, n) => of(among[n].id).within.push(part));
      } else if (isWork || !workOf(budget, payer)) of(payer).left.push(left);
      else of(payer).within.push(left);
    });
    if (come.length > 0 || toCome.length > 0) aheadOf.set(key, { delivered: sumOf(budget, come), left: sumOf(budget, toCome) });
  }
  let unpriced = 0;
  for (const [key, note] of papersOf(budget, 'deliveries')) {
    if (charged.has(key)) continue;
    const agreed = new Map((note.contract === null ? undefined : contracts.get(note.contract))?.lines.map((l) => [l.id, l.unit]));
    unpriced += note.lines.filter((l) => l.quantity !== 0 && !(l.of !== undefined && agreed.has(l.of) && isSameUnit(agreed.get(l.of)!, l.unit))).length;
  }
  for (const [key, { quantity, price, to }] of papersOf(budget, 'expenses')) {
    const amount = lineAmount(budget, quantity, price);
    if (to !== null && known.has(to)) spend(to, amount, { paper: 'expenses', key, line: '', amount, delivered: false });
    else lost.spent.push(amount);
  }

  // --- What it was going to cost, and what is left --------------------------------------
  const last = [...certifications].sort((a, b) => a.number - b.number).at(-1) ?? null;
  const certified = last && evaluateCertification(budget, amounts, last);
  const doneOf = new Map(certified?.rows.map((r) => [r.itemId, r]));
  const doneQuantity = (item: BudgetItem) => doneOf.get(item.id)?.cumulativeQuantity ?? 0;
  /** More than the budget says when more is certified. */
  const finalQuantity = (item: BudgetItem) => {
    const done = doneQuantity(item);
    return item.quantity === 0 || (done * item.quantity > 0 && Math.abs(done) > Math.abs(item.quantity)) ? done || item.quantity : item.quantity;
  };
  const prices = costPrices(read);
  const plannedCost = amountsOfQuantities(budget, prices, (i) => i.quantity);
  const finalCost = amountsOfQuantities(budget, prices, finalQuantity);
  const doneCost = amountsOfQuantities(budget, prices, doneQuantity);
  const finalSale = amountsOfQuantities(budget, amounts, finalQuantity);
  const doneSale = amountsOfQuantities(budget, amounts, doneQuantity);
  const at = (from: ReadonlyMap<string, { amount: number }>, id: string) => from.get(id)?.amount ?? 0;

  const open: number[] = [];
  const resultOf = (item: BudgetItem): WorkResult => {
    const { id } = item;
    const own = money.get(id);
    const spent = sumOf(budget, own?.spent ?? []);
    const [quantity, done] = [finalQuantity(item), doneQuantity(item)];
    const isPercent = amounts.percentItems.has(id);
    const hasCost = isPercent || costOf(budget, item) !== undefined;
    const planned = hasCost ? at(plannedCost, id) : item.quantity === 0 ? 0 : null;
    // What is bought and not used yet does not have to be bought again.
    let [stock, stockPlanned] = [0, 0];
    if (own && own.materials.size > 0) {
      const each = needs(item.concept);
      for (const [code, have] of own.materials) {
        const spare = have.quantity - (each.get(code) ?? 0) * done;
        if (!(spare > 0) || !(have.quantity > 0)) continue;
        stock += (have.amount * spare) / have.quantity;
        const useful = Math.min(spare, Math.max(0, (each.get(code) ?? 0) * (quantity - done)));
        stockPlanned += useful * (conceptOf(budget, code)?.prices[0] ?? 0);
      }
    }
    // What is ordered for it is in what it was going to cost, until there is more of it.
    const within = sumOf(budget, own?.within ?? []);
    const written = extraOf(budget, 'finals', id);
    let final: number | null;
    if (written !== undefined) final = Math.max(written, spent);
    else if (own && own.covered > 0) {
      const uncovered = quantity > 0 ? Math.max(0, roundQuantity(quantity - own.covered)) : 0;
      const cost = costOf(budget, item);
      final = uncovered > 0 && cost === undefined ? null : sumOf(budget, [spent, ...own.left, Math.max(within, uncovered > 0 ? lineAmount(budget, uncovered, cost!) : 0)]);
    } else {
      const agreed = own?.left ?? [];
      if (!hasCost) final = quantity === 0 || (quantity === done && spent !== 0) ? sumOf(budget, [spent, ...agreed, within]) : null;
      else {
        const whole = at(finalCost, id);
        // Without both what is done and what it has cost, one says nothing of the other: it costs what it was going to, or more.
        const left = done === 0 || spent === 0 ? (whole > 0 ? Math.max(0, whole - spent) : Math.min(0, whole - spent)) : whole - at(doneCost, id);
        const rest = left > 0 && done !== 0 && spent !== 0 ? Math.max(0, left - stockPlanned) : left;
        final = sumOf(budget, [spent, ...agreed, within > 0 ? Math.max(within, rest) : rest]);
      }
    }
    if (final !== null) {
      const rest = sumOf(budget, [final, -spent, ...(own?.left ?? []).map((n) => -n), -within]);
      open.push(final < 0 ? Math.min(0, rest) : Math.max(0, rest));
    }
    const sold = doneOf.get(id)?.cumulativeAmount ?? 0;
    // What was closed keeps its price: only the rest is sold at that of now.
    const sale = sumOf(budget, [sold, at(finalSale, id), -at(doneSale, id)]);
    stock = roundTo(Math.min(stock, Math.max(0, spent)), decimals);
    const cost = certified && hasCost ? at(doneCost, id) : null;
    return {
      planned, spent, stock, done: cost, final, written: written !== undefined,
      overNow: cost === null ? null : sumOf(budget, [spent, -stock, -cost]), overEnd: final === null || planned === null ? null : sumOf(budget, [final, -planned]),
      sale, sold, missing: final === null ? 1 : 0, knownSale: final === null ? 0 : sale
    };
  };

  const items = new Map<string, WorkResult>();
  const silent = leaves.filter((i) => doneQuantity(i) > 0 && !amounts.percentItems.has(i.id) && !money.get(i.id)?.spent.length).map((i) => i.id);
  const unassigned = { spent: sumOf(budget, lost.spent), left: sumOf(budget, lost.left) };
  // What was certified and closed of items that are no longer there was sold too.
  const goneSale = sumOf(budget, certified?.rows.flatMap((r) => (r.gone ? [r.cumulativeAmount] : [])) ?? []);
  const visit = (item: BudgetItem): WorkResult => {
    let result: WorkResult;
    if (!item.chapter) result = resultOf(item);
    else {
      const inside = item.children.map(visit);
      const own = money.get(item.id);
      const isRoot = item === budget.root;
      const gone = isRoot ? goneSale : 0;
      const sum = (pick: (r: WorkResult) => number, more: readonly number[] = []) => sumOf(budget, [...inside.map(pick), ...more]);
      const extra = [...(own?.spent ?? []), ...(isRoot ? lost.spent : [])];
      const allNull = (pick: (r: WorkResult) => number | null) => inside.length > 0 && inside.every((r) => pick(r) === null);
      const ahead = [...(own?.left ?? []), ...(isRoot ? lost.left : [])];
      result = {
        planned: allNull((r) => r.planned) ? null : sum((r) => r.planned ?? 0),
        spent: sum((r) => r.spent, extra),
        stock: sum((r) => r.stock),
        done: certified && !allNull((r) => r.done) ? sum((r) => r.done ?? 0) : null,
        // What is known of it. `missing` says that there is more.
        final: sum((r) => r.final ?? r.spent, [...extra, ...ahead]),
        // What nobody had planned for the chapter is over it.
        overNow: certified && !allNull((r) => r.overNow) ? sum((r) => r.overNow ?? 0, extra) : null,
        overEnd: allNull((r) => r.overEnd) ? null : sum((r) => r.overEnd ?? 0, [...extra, ...ahead]),
        written: false,
        sale: sum((r) => r.sale, [gone]),
        sold: sum((r) => r.sold, [gone]),
        missing: inside.reduce((n, r) => n + r.missing, 0),
        knownSale: sum((r) => r.knownSale, [gone])
      };
    }
    items.set(item.id, result);
    return result;
  };
  const whole = visit(budget.root);
  const { pec, discount } = totalsOf(budget, whole.knownSale);
  return {
    items,
    costs,
    loose,
    unassigned,
    open: sumOf(budget, open),
    ahead: aheadOf,
    unpriced,
    silent,
    charged: { now: last ? certifiedNet(budget, amounts, last) : 0, end: sumOf(budget, [pec, -discount]) },
    certification: last?.number ?? null
  };
}
