import { totalsOf } from './amounts';
import { extraOf } from './budgetExtras';
import type { Certification } from './certification';
import { isAgreed, paperTotals } from './contracts';
import { leavesOf } from './costLinks';
import { addDays, counts, workBase } from './invoices';
import { roundTo } from './measurement';
import { priceRevision } from './priceRevision';
import { CASH, type CashTerms } from './purchaseData';
import { lineAmount, papersOf, sumOf } from './purchases';
import type { ReadBudget } from './readBudget';
import type { Budget } from './types';
import { shareOut, workResults, type WorkResults } from './workResults';

/**
 * When the money of the work comes in and goes out, with VAT: what has been paid, what is owed and, when it is asked
 * for, what is still to be invoiced. The VAT that is settled with the tax office is not here.
 */
export interface CashMovement {
  /** Empty when nobody knows when. */
  date: string;
  /** What comes in is positive. */
  amount: number;
  kind:
    | 'invoice'
    /** What was kept of an invoice as a guarantee. */
    | 'retention'
    | 'expense'
    /** What has come from a supplier, and what is still to come of what is agreed. */
    | 'delivered'
    | 'contract'
    /** What nobody is contracted to do. */
    | 'cost'
    /** What is certified and not invoiced, and what is still to be certified. */
    | 'certified'
    | 'sale'
    /** What the prices of what is certified have changed, and is not invoiced. */
    | 'revision';
  /** `late`: it should have been paid already, so it is counted today. */
  state: 'done' | 'owed' | 'late' | 'forecast';
  /** Of the row that it comes from. */
  key?: string;
}

export interface CashMonth {
  /** `YYYY-MM`. */
  month: string;
  in: number;
  /** Negative. */
  out: number;
  /** At its end. */
  balance: number;
  /** Something in it is a forecast. */
  forecast: boolean;
  movements: readonly CashMovement[];
}

export interface CashFlow {
  /** Every one from the first to the last, also those without movements. */
  months: readonly CashMonth[];
  /** In no month, as nobody has said when. */
  undated: readonly CashMovement[];
  opening: number;
  /** With what has been paid until today. */
  now: number;
  end: number;
  /** The worst moment from today on, and its day. */
  lowest: { date: string; balance: number };
  late: { in: number; out: number };
}

/** What the plan does in each month (`YYYY-MM`), in money. */
export interface PlanMonth {
  month: string;
  amount: number;
}

export const cashTerms = (budget: Budget): CashTerms =>
  extraOf(budget, 'cash', CASH) ?? { opening: 0, clientDays: 30, supplierDays: 30, clientRetention: 0, costVat: budget.rates.vat, guarantee: 12, end: '' };

const FAR = 50;
const monthOf = (date: string) => date.slice(0, 7);
const nextMonth = (month: string) => monthOf(addDays(`${month}-28`, 4));
const lastDay = (month: string) => addDays(`${nextMonth(month)}-01`, -1);
function monthsBetween(from: string, to: string): string[] {
  const all: string[] = [];
  for (let month = from; month <= to; month = nextMonth(month)) all.push(month);
  return all;
}
/** The same day of another month, or the last one that it has. */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split('-').map(Number);
  if (!y || !m || !d) return '';
  const month = new Date(Date.UTC(y, m - 1 + months, 1)).toISOString().slice(0, 7);
  const last = lastDay(month);
  const same = `${month}-${String(d).padStart(2, '0')}`;
  return same < last ? same : last;
}

/** `plan`: null when there is none, or it is not linked to the budget. */
export function cashFlow(
  read: Pick<ReadBudget, 'budget' | 'amounts'>,
  certifications: readonly Certification[],
  { today, plan, forecast, results = workResults(read, certifications) }: { today: string; plan: readonly PlanMonth[] | null; forecast: boolean; results?: WorkResults }
): CashFlow {
  const { budget } = read;
  const { amount: decimals } = budget.decimals;
  const terms = cashTerms(budget);
  const movements: CashMovement[] = [];
  const year = Number(today.slice(0, 4));
  const add = (move: CashMovement) => {
    if (move.amount === 0) return;
    // A year written wrong would make thousands of months.
    const isFar = Math.abs(Number(move.date.slice(0, 4)) - year) > FAR;
    movements.push(isFar ? { ...move, date: '' } : move);
  };
  /** What is not paid cannot be in the past. */
  const pending = (date: string): Pick<CashMovement, 'date' | 'state'> => (date !== '' && date < today ? { date: today, state: 'late' } : { date, state: 'owed' });
  const soon = (date: string) => (date !== '' && date < today ? today : date);

  // --- When the rest of the work is done ------------------------------------------------
  const thisMonth = monthOf(today);
  const ahead = (plan ?? []).filter((p) => p.month >= thisMonth && p.amount > 0 && Number(p.month.slice(0, 4)) - year <= FAR);
  const evenly = (from: string, to: string) => monthsBetween(monthOf(from), monthOf(to)).map((month) => ({ month, amount: 1 }));
  const isAhead = (date: string) => date >= today && Number(date.slice(0, 4)) - year <= FAR;
  const rest: readonly PlanMonth[] = terms.end !== '' ? (isAhead(terms.end) ? evenly(today, terms.end) : []) : ahead;
  const end = terms.end || (plan?.length ? lastDay(plan.reduce((last, p) => (p.month > last ? p.month : last), '')) : '');
  const releaseOf = (from: string) => (from === '' ? '' : addMonths(from, terms.guarantee));

  // --- What there is on paper --------------------------------------------------------------
  let issued = 0;
  for (const [key, invoice] of papersOf(budget, 'invoices')) {
    if (!counts(invoice)) continue;
    const { due, retention } = paperTotals(budget, invoice);
    const isIssued = invoice.kind === 'issued';
    const sign = isIssued ? 1 : -1;
    if (isIssued) issued += workBase(budget, invoice);
    const days = isIssued ? terms.clientDays : terms.supplierDays;
    const expected = invoice.due || addDays(invoice.date, days);
    const when = invoice.status === 'paid' ? { date: invoice.paid || expected, state: 'done' as const } : pending(expected);
    add({ ...when, amount: sign * due, kind: 'invoice', key });
    const contract = invoice.contract === null ? undefined : extraOf(budget, 'contracts', invoice.contract);
    const back = invoice.released ? { date: invoice.released, state: 'done' as const } : pending(invoice.release || releaseOf(contract?.end || end));
    add({ ...back, amount: sign * retention, kind: 'retention', key });
  }
  for (const [key, { date, quantity, price }] of papersOf(budget, 'expenses')) {
    add({ date, state: date !== '' && date <= today ? 'done' : 'owed', amount: -lineAmount(budget, quantity, price), kind: 'expense', key });
  }

  // --- What is still to be invoiced ------------------------------------------------------------
  if (forecast) {
    const part = (of: number, percent: number) => roundTo((of * percent) / 100, decimals);
    /** `base`: before VAT, with its sign. What is kept of it comes later. */
    const expect = (kind: CashMovement['kind'], base: number, date: string, vat: number, kept: number, release: string, key?: string) => {
      const own = key === undefined ? {} : { key };
      add({ date, amount: sumOf(budget, [base, part(base, vat), -part(base, kept)]), kind, state: 'forecast', ...own });
      add({ date: soon(release), amount: part(base, kept), kind: 'retention', state: 'forecast', ...own });
    };
    /** In each month what is done in it, paid that long after its end. */
    const spread = (months: readonly PlanMonth[], base: number, days: number, each: (base: number, date: string) => void) => {
      if (base === 0) return;
      if (months.length === 0) return each(base, '');
      shareOut(base, months.map((m) => m.amount), decimals).forEach((amount, i) => each(amount, addDays(lastDay(months[i].month), days)));
    };

    for (const [key, { delivered, left }] of results.ahead) {
      const contract = extraOf(budget, 'contracts', key);
      if (!contract) continue;
      const { vat, retention, start } = contract;
      const days = contract.days || terms.supplierDays;
      const release = releaseOf(contract.end || end);
      expect('delivered', -delivered, addDays(today, days), vat, retention, release, key);
      if (!isAgreed(contract.status)) continue;
      const months = isAhead(contract.end) ? evenly(start > today && start <= contract.end ? start : today, contract.end) : rest;
      spread(months, -left, days, (base, date) => expect('contract', base, date, vat, retention, release, key));
    }
    const whole = results.items.get(budget.root.id)!;
    spread(rest, -Math.max(0, results.open), terms.supplierDays, (base, date) => expect('cost', base, date, terms.costVat, 0, ''));

    const { vat } = budget.rates;
    const net = (pem: number) => {
      const { pec, discount } = totalsOf(budget, pem);
      return sumOf(budget, [pec, -discount]);
    };
    // Of an item whose cost is not known, only what is certified: the rest would be a sale without its cost.
    const inside = leavesOf(budget.root).map((item) => results.items.get(item.id)!);
    const gone = sumOf(budget, [whole.sold, ...inside.map((r) => -r.sold)]);
    const all = net(sumOf(budget, [gone, ...inside.map((r) => (r.missing > 0 ? r.sold : r.sale))]));
    const { now } = results.charged;
    const certified = Math.max(0, sumOf(budget, [now, -issued]));
    // An advance is taken off what is still to come.
    const toCertify = Math.max(0, sumOf(budget, [all, -Math.max(now, issued)]));
    const lastDate = [...certifications].sort((a, b) => a.number - b.number).at(-1)?.date ?? '';
    const release = releaseOf(end);
    const whenCertified = soon(addDays(lastDate, terms.clientDays) || addDays(today, terms.clientDays));
    expect('certified', certified, whenCertified, vat, terms.clientRetention, release);
    expect('revision', priceRevision(read, certifications)?.pending ?? 0, whenCertified, vat, terms.clientRetention, release);
    spread(rest, toCertify, terms.clientDays, (base, date) => expect('sale', base, date, vat, terms.clientRetention, release));
  }

  // --- By months ---------------------------------------------------------------------------------
  const dated = movements.filter((m) => m.date !== '').sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const total = (list: readonly CashMovement[]) => sumOf(budget, list.map((m) => m.amount));
  const opening = roundTo(terms.opening, decimals);
  const now = sumOf(budget, [opening, total(dated.filter((m) => m.state === 'done' && m.date <= today))]);

  const byMonth = new Map<string, CashMovement[]>();
  for (const move of dated) {
    const list = byMonth.get(monthOf(move.date));
    if (list) list.push(move);
    else byMonth.set(monthOf(move.date), [move]);
  }
  const months: CashMonth[] = [];
  let balance = opening;
  if (dated.length > 0) {
    for (const month of monthsBetween(monthOf(dated[0].date), monthOf(dated.at(-1)!.date))) {
      const list = byMonth.get(month) ?? [];
      balance = sumOf(budget, [balance, total(list)]);
      months.push({ month, in: total(list.filter((m) => m.amount > 0)), out: total(list.filter((m) => m.amount < 0)), balance, forecast: list.some((m) => m.state === 'forecast'), movements: list });
    }
  }

  // Of one day, what goes out counts first: nobody knows which comes before.
  let lowest = { date: today, balance: now };
  let running = now;
  const later = dated.filter((m) => !(m.state === 'done' && m.date <= today));
  for (let i = 0; i < later.length; ) {
    const { date } = later[i];
    let [ins, outs] = [0, 0];
    for (; i < later.length && later[i].date === date; i++) {
      if (later[i].amount > 0) ins += later[i].amount;
      else outs += later[i].amount;
    }
    const worst = roundTo(running + outs, decimals);
    if (worst < lowest.balance) lowest = { date, balance: worst };
    running = roundTo(running + outs + ins, decimals);
  }
  const late = movements.filter((m) => m.state === 'late');
  return {
    months,
    undated: movements.filter((m) => m.date === ''),
    opening,
    now,
    end: balance,
    lowest,
    late: { in: total(late.filter((m) => m.amount > 0)), out: total(late.filter((m) => m.amount < 0)) }
  };
}

/** What a month is called in the reports. One that has not come yet is not actual, though its papers are here. */
export const cashMonthKind = ({ month, forecast }: Pick<CashMonth, 'month' | 'forecast'>, today: string): 'forecast' | 'due' | 'actual' =>
  forecast ? 'forecast' : month > today.slice(0, 7) ? 'due' : 'actual';

export const CASH_LABEL = { forecast: 'cashForecast', due: 'cashDue', actual: 'cashActual' } as const;
