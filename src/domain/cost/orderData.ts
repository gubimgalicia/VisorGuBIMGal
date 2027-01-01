import type { Followed } from './budgetExtras';

/**
 * Changes that somebody asks for with the work under way: what they are, where they stand and what they add to the
 * total. They are data of the budget (`extras.orders`) until they are applied, and then they are in it for good.
 */
export const ORDER_STATUSES = ['draft', 'sent', 'approved', 'rejected'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

interface OrderedWork {
  /** How it was called when it was written, for when it is no longer in the budget. */
  code: string;
  unit: string;
  summary: string;
  /** What is added. Below zero, what is taken away. */
  quantity: number;
}
export type OrderLine =
  /** More or less of an item. `item`: null when it is gone. `price`: the new one of the whole item, or null when it stays. */
  | (OrderedWork & { kind: 'item'; item: string | null; price: number | null })
  /** An item that is not in the budget. Without a code it gets the next one of its chapter. */
  | (OrderedWork & { kind: 'new'; chapter: string | null; price: number });

export interface ChangeOrder {
  number: string;
  title: string;
  /** `YYYY-MM-DD`, or nothing. */
  date: string;
  status: OrderStatus;
  note: string;
  lines: readonly OrderLine[];
  /** When it went into the budget, and the direct cost of the work before and after. It does not change any more. */
  applied?: { date: string; before: number; now: number };
}

const MAX_LINES = 2000;
export const isRecord = (raw: unknown): raw is Record<string, unknown> => typeof raw === 'object' && raw !== null && !Array.isArray(raw);
export const isNumber = (raw: unknown): raw is number => typeof raw === 'number' && Number.isFinite(raw) && Math.abs(raw) < 1e12;
export const textOf = (raw: unknown): string => (typeof raw === 'string' ? raw : '');
export const idOf = (raw: unknown): string | null => (typeof raw === 'string' ? raw : null);
export const dateOf = (raw: unknown): string => (typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '');

function cleanLine(raw: unknown): OrderLine | null {
  if (!isRecord(raw) || !isNumber(raw.quantity)) return null;
  const work = { code: textOf(raw.code), unit: textOf(raw.unit), summary: textOf(raw.summary), quantity: raw.quantity };
  if (raw.kind === 'item') return raw.price === null || isNumber(raw.price) ? { kind: 'item', item: idOf(raw.item), ...work, price: raw.price } : null;
  return raw.kind === 'new' && isNumber(raw.price) ? { kind: 'new', chapter: idOf(raw.chapter), ...work, price: raw.price } : null;
}

/** An order that comes from a file, or null when it is not one: with a line less it would be another order. */
export function cleanOrder(raw: unknown): ChangeOrder | null {
  if (!isRecord(raw) || !Array.isArray(raw.lines) || raw.lines.length > MAX_LINES) return null;
  if (!ORDER_STATUSES.includes(raw.status as OrderStatus)) return null;
  const lines = raw.lines.map(cleanLine);
  if (lines.includes(null)) return null;
  const { applied } = raw;
  if (applied !== undefined && !(isRecord(applied) && isNumber(applied.before) && isNumber(applied.now))) return null;
  return {
    number: textOf(raw.number),
    title: textOf(raw.title),
    date: dateOf(raw.date),
    status: raw.status as OrderStatus,
    note: textOf(raw.note),
    lines: lines as OrderLine[],
    ...(applied ? { applied: { date: dateOf(applied.date), before: applied.before as number, now: applied.now as number } } : {})
  };
}

/** Its lines go after the items and chapters that they name. The order stays, whatever goes away. */
export function followOrder(order: ChangeOrder, names: Followed): ChangeOrder {
  let changed = false;
  const lines = order.lines.map((line) => {
    const was = line.kind === 'item' ? line.item : line.chapter;
    const now = was === null ? null : names.item(was);
    if (now === was) return line;
    changed = true;
    return line.kind === 'item' ? { ...line, item: now } : { ...line, chapter: now };
  });
  return changed ? { ...order, lines } : order;
}
