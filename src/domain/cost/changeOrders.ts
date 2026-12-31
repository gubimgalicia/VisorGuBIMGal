import { amountsAfter } from './amounts';
import { extraTable } from './budgetExtras';
import type { IdChange } from './budgetPatch';
import { findItem } from './budgetRows';
import { editBudget, EditError, hasSum, joinIds, type BudgetChange, type EditRefusal } from './editBudget';
import { roundTo } from './measurement';
import type { ChangeOrder, OrderLine, OrderStatus } from './orderData';
import type { ReadBudget } from './readBudget';
import { conceptOf, type Budget, type BudgetItem } from './types';

/** In the order in which they were made. */
export const ordersOf = (budget: Pick<Budget, 'extras'>): Array<[key: string, order: ChangeOrder]> =>
  Object.entries(extraTable(budget, 'orders')).sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)));

/** The key and the number of the next one. */
export function nextOrder(budget: Pick<Budget, 'extras'>): { key: string; number: string } {
  const orders = ordersOf(budget);
  const most = (numbers: number[]) => numbers.reduce((max, n) => (Number.isSafeInteger(n) && n > max ? n : max), 0) + 1;
  return { key: `o${most(orders.map(([key]) => Number(key.slice(1))))}`, number: String(most(orders.map(([, o]) => Number(o.number)))) };
}

/** Why a line cannot go into the budget. */
export type LineProblem = 'gone' | 'percent' | EditRefusal;
export interface LineCheck {
  problem: LineProblem | null;
  /** There would be less than nothing of the item. */
  below: boolean;
  /** In how many other places the new price would count too. */
  shared: number;
}
export interface OrderTrial {
  /** What takes the budget to have it. */
  changes: BudgetChange[];
  /** The budget with every line that can be in it. */
  after: ReadBudget;
  lines: LineCheck[];
  /** Every line can go in, and there is some. */
  fits: boolean;
}

/** `note`: what the line that each measurement gets says, such as «Change order no. 3». */
export function tryOrder(read: ReadBudget, order: Pick<ChangeOrder, 'lines'>, note = ''): OrderTrial {
  const { amounts } = read;
  let { budget } = read;
  let ids: IdChange = { moved: new Map(), added: [] };
  const changed = new Set<string>();
  const changes: BudgetChange[] = [];
  const run = (change: BudgetChange) => {
    const next = editBudget({ budget, amounts }, change);
    budget = next.budget;
    ids = joinIds(ids, next.ids);
    for (const key of next.changed) changed.add(key);
    changes.push(change);
  };
  const uses = placesByConcept(budget);
  const lines = order.lines.map((line): LineCheck => {
    const check: LineCheck = { problem: null, below: false, shared: 0 };
    const was = { budget, ids, count: changes.length };
    try {
      check.problem = line.kind === 'new' ? addNew(line) : change(line, check);
    } catch (err) {
      if (!(err instanceof EditError)) throw err;
      check.problem = err.reason;
      // Neither half of a line: its quantity could go in and its price not.
      ({ budget, ids } = was);
      changes.length = was.count;
    }
    return check;
  });

  function addNew(line: OrderLine & { kind: 'new' }): LineProblem | null {
    const chapter = line.chapter === null ? null : findItem(budget.root, line.chapter);
    if (!chapter?.chapter) return 'gone';
    // It would be added, and paid, in each of its places.
    if ((uses.get(chapter.concept) ?? 0) > 1) return 'sharedChapter';
    const { unit, summary, quantity, price } = line;
    const code = line.code.trim();
    run({ do: 'add', parent: chapter.id, at: chapter.children.length, chapter: false, unit, summary, quantity, price, ...(code ? { code } : {}) });
    return null;
  }

  function change(line: OrderLine & { kind: 'item' }, check: LineCheck): LineProblem | null {
    const item = line.item === null ? null : findItem(budget.root, line.item);
    if (!item || item.chapter) return 'gone';
    if (amounts.percentItems.has(item.id)) return 'percent';
    if (line.quantity !== 0) {
      const { factor = 1 } = item;
      if (factor === 0) return 'badNumber';
      const more = line.quantity / factor;
      if (hasSum(item.lines)) run({ do: 'lines', id: item.id, lines: [...item.lines, { kind: 'normal', comment: note, guids: [], dims: [more, null, null, null] }] });
      else run({ do: 'quantity', id: item.id, quantity: (item.measured ?? item.quantity) + more });
      check.below = item.quantity >= 0 && (findItem(budget.root, item.id)?.quantity ?? 0) < 0;
    }
    if (line.price !== null) {
      run({ do: 'price', id: item.id, price: line.price });
      check.shared = (uses.get(item.concept) ?? 1) - 1;
    }
    return null;
  }

  const after = budget === read.budget ? read : { ...read, budget, amounts: amountsAfter(read, budget, changed) };
  return { changes, after, lines, fits: lines.length > 0 && lines.every((l) => l.problem === null) };
}

function placesByConcept(budget: Budget): Map<string, number> {
  const places = new Map<string, number>();
  const visit = (item: BudgetItem) => {
    places.set(item.concept, (places.get(item.concept) ?? 0) + 1);
    item.children.forEach(visit);
  };
  visit(budget.root);
  return places;
}

/** The change that puts it in the budget and says so in the order, as one step. Null when a line cannot. */
export function applyingOrder(read: ReadBudget, key: string, order: ChangeOrder, date: string, note: string): BudgetChange | null {
  if (order.applied) return null;
  const { changes, after, fits } = tryOrder(read, order, note);
  if (!fits) return null;
  const applied = { date, before: read.amounts.pem, now: after.amounts.pem };
  return { do: 'several', changes: [...changes, { do: 'extras', rows: [['orders', key, { ...order, status: 'approved', applied }]] }] };
}

export interface OrdersTotals {
  /** What those that are in the budget added to it. */
  applied: number;
  /** Direct cost of the work: today, with those approved, and with those that nobody has answered too. */
  now: number;
  approved: number;
  pending: number;
  /** What each one that is not in the budget would add on its own, and whether all of it can go in. */
  each: ReadonlyMap<string, { pem: number; fits: boolean }>;
  /** Orders with lines that cannot go in: those lines are not in these figures. */
  unfit: number;
}

type Lines = readonly OrderLine[];
interface Tried {
  of: Pick<Budget, 'concepts' | 'rates' | 'decimals'>;
  lists: readonly Lines[];
}
/** What was found last for each budget, by its tree: writing in one order leaves the others as they were. */
const alone = new WeakMap<BudgetItem, Map<Lines, Tried & { pem: number; fits: boolean }>>();
const together = new WeakMap<BudgetItem, Tried & { after: ReadBudget }>();

const isStill = ({ of, lists }: Tried, { concepts, rates, decimals }: Budget, now: readonly Lines[]): boolean =>
  of.concepts === concepts && of.rates === rates && of.decimals === decimals && lists.length === now.length && lists.every((l, i) => l === now[i]);

/** What the orders do together: two that change the price of one item are not the sum of both. */
export function ordersTotals(read: ReadBudget): OrdersTotals {
  const orders = ordersOf(read.budget);
  const { root } = read.budget;
  const listsOf = (...statuses: OrderStatus[]) => orders.flatMap(([, o]) => (!o.applied && statuses.includes(o.status) ? [o.lines] : []));
  const known = alone.get(root);
  const kept: NonNullable<typeof known> = new Map();
  const each = new Map<string, { pem: number; fits: boolean }>();
  let [applied, unfit] = [0, 0];
  for (const [key, order] of orders) {
    if (order.applied) applied += order.applied.now - order.applied.before;
    else {
      const { lines } = order;
      let found = known?.get(lines);
      if (!found || !isStill(found, read.budget, [lines])) {
        const { after, fits } = tryOrder(read, order);
        found = { of: read.budget, lists: [lines], pem: after.amounts.pem - read.amounts.pem, fits };
      }
      kept.set(lines, found);
      const { pem, fits } = found;
      each.set(key, { pem, fits });
      if (!fits && order.lines.length > 0 && order.status !== 'rejected') unfit++;
    }
  }
  applied = roundTo(applied, read.budget.decimals.amount);
  alone.set(root, kept);
  const lists = listsOf('approved');
  const last = together.get(root);
  const approved = last && isStill(last, read.budget, lists) ? last.after : tryOrder(read, { lines: lists.flat() }).after;
  together.set(root, { of: read.budget, lists, after: approved });
  const pending = tryOrder(approved, { lines: listsOf('draft', 'sent').flat() }).after;
  return { applied, now: read.amounts.pem, approved: approved.amounts.pem, pending: pending.amounts.pem, each, unfit };
}

/** A line for more of that item, with nothing decided yet. */
export function lineOf(budget: Budget, item: BudgetItem): OrderLine & { kind: 'item' } {
  const concept = conceptOf(budget, item.concept);
  return { kind: 'item', item: item.id, code: item.code, unit: concept?.unit ?? '', summary: concept?.summary ?? '', quantity: 0, price: null };
}
