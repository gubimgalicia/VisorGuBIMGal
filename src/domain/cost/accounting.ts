import { writeXlsxWorkbook, type XlsxCellInput } from '../spreadsheet/xlsxWriter';
import { extraOf } from './budgetExtras';
import { paperTotals } from './contracts';
import { counts } from './invoices';
import { roundTo } from './measurement';
import { BOOKS, type AccountChart, type AccountUse, type Invoice, type PurchaseLine } from './purchaseData';
import { lineAmount, papersOf, spoken, sumOf, supplierName, taxIdIn } from './purchases';
import type { Budget } from './types';

/**
 * The invoices of the work for who keeps the books: the book of those received and that of those issued, and their
 * entries with those of what is paid. The own costs are not here: wages and the like have their own papers.
 */

/** As in the general chart of accounts of Spain. Whoever keeps the books has the last word. */
const CHART: AccountChart = {
  digits: 8,
  accounts: { supplier: '400', client: '430', work: '607', material: '601', other: '629', sale: '705', vatIn: '472', vatOut: '477', keptByUs: '560', keptFromUs: '565', bank: '572' },
  parties: {}
};
export const accountChart = (budget: Pick<Budget, 'extras'>): AccountChart => extraOf(budget, 'accounts', BOOKS) ?? CHART;

export interface Party {
  key: string;
  kind: 'supplier' | 'client';
  name: string;
  taxId: string;
  account: string;
  /** Somebody has written its account. */
  written: boolean;
}

/** A supplier is a row of the budget. A client is only what its invoices say: its tax number or, without one, its name. */
export function partyKey(invoice: Invoice): string | null {
  if (invoice.kind === 'received') return invoice.supplier === null ? null : `supplier:${invoice.supplier}`;
  const id = taxIdIn(invoice.taxId) || spoken(invoice.customer);
  return id === '' ? null : `client:${id}`;
}

const under = (base: string, digits: number, number: number): string => `${base}${String(number).padStart(Math.max(0, digits - base.length), '0')}`;

/** Every one with an invoice, by its key. No two of them have the same account unless somebody writes it so. */
export function partiesOf(budget: Budget): Map<string, Party> {
  const { digits, accounts, parties: writtenOnes } = accountChart(budget);
  const found = new Map<string, Party>();
  const taken = new Set(Object.values(writtenOnes));
  let clients = 0;
  for (const [, invoice] of papersOf(budget, 'invoices')) {
    const key = partyKey(invoice);
    if (key === null || !counts(invoice) || found.has(key)) continue;
    const isSupplier = invoice.kind === 'received';
    const supplier = invoice.supplier === null ? undefined : extraOf(budget, 'suppliers', invoice.supplier);
    let number = isSupplier ? Number(invoice.supplier!.slice(1)) || found.size + 1 : ++clients;
    let account = Object.hasOwn(writtenOnes, key) ? writtenOnes[key] : '';
    const written = account !== '';
    while (!written && (account === '' || taken.has(account))) account = under(accounts[isSupplier ? 'supplier' : 'client'], digits, number++);
    taken.add(account);
    found.set(key, {
      key, kind: isSupplier ? 'supplier' : 'client', account, written,
      name: isSupplier ? (supplier?.name ?? '') : invoice.customer, taxId: isSupplier ? (supplier?.taxId ?? '') : invoice.taxId
    });
  }
  return found;
}

export interface BookLine {
  key: string;
  date: string;
  number: string;
  name: string;
  taxId: string;
  account: string;
  base: number;
  vatPercent: number;
  vat: number;
  total: number;
  retention: number;
  due: number;
  dueDate: string;
  paid: string;
}
export interface EntryLine {
  account: string;
  /** One of them is zero. None is negative. */
  debit: number;
  credit: number;
}
export interface Entry {
  number: number;
  date: string;
  kind: 'received' | 'issued' | 'payment' | 'collection' | 'keptPaid' | 'keptCollected';
  /** Of its invoice. */
  key: string;
  document: string;
  name: string;
  lines: readonly EntryLine[];
}

export type BookProblem =
  /** They are left out. */
  | { kind: 'pending' | 'noDate' | 'noParty' | 'paidNoDate'; key: string; number: string }
  /** They go, and have to be looked at. */
  | { kind: 'noNumber' | 'noTaxId' | 'stated' | 'twice'; key: string; number: string };
export const LEFT_OUT: ReadonlySet<BookProblem['kind']> = new Set(['pending', 'noDate', 'noParty', 'paidNoDate']);

export interface Books {
  received: readonly BookLine[];
  issued: readonly BookLine[];
  entries: readonly Entry[];
  problems: readonly BookProblem[];
  debit: number;
  credit: number;
}

const USE_OF: Readonly<Record<PurchaseLine['kind'], AccountUse>> = { work: 'work', material: 'material', other: 'other' };

/** From one day to another, both included. Empty: without that end. Only what has been approved. */
export function booksOf(budget: Budget, from: string, to: string): Books {
  const { accounts } = accountChart(budget);
  const { amount: decimals } = budget.decimals;
  const parties = partiesOf(budget);
  const isIn = (date: string) => date !== '' && (from === '' || date >= from) && (to === '' || date <= to);
  const problems: BookProblem[] = [];
  const received: BookLine[] = [];
  const issued: BookLine[] = [];
  const entries: Array<Omit<Entry, 'number'>> = [];
  const seen = new Set<string>();

  /** `sums`: signed, what is on the left. A credit note is the same entry the other way round. */
  const enter = (entry: Omit<Entry, 'number' | 'lines'>, sums: ReadonlyArray<readonly [account: string, debit: number]>) => {
    const byAccount = new Map<string, number>();
    // Both sides of one account are two lines, not their difference.
    for (const [account, debit] of sums) {
      const key = `${debit < 0 ? '-' : '+'}${account}`;
      byAccount.set(key, roundTo((byAccount.get(key) ?? 0) + debit, decimals));
    }
    const lines = [...byAccount].flatMap(([key, debit]) => (debit === 0 ? [] : [{ account: key.slice(1), debit: Math.max(0, debit), credit: Math.max(0, -debit) }]));
    if (lines.length > 0) entries.push({ ...entry, lines });
  };

  for (const [key, invoice] of papersOf(budget, 'invoices')) {
    if (!counts(invoice)) continue;
    const { number, date } = invoice;
    const say = (kind: BookProblem['kind']) => problems.push({ kind, key, number });
    const { base, vat, total, retention, due } = paperTotals(budget, invoice);
    const isReceived = invoice.kind === 'received';
    const party = parties.get(partyKey(invoice) ?? '');
    const isPaidHere = invoice.status === 'paid' && isIn(invoice.paid);
    const isBackHere = retention !== 0 && isIn(invoice.released ?? '');
    const isHere = isIn(date);
    if (date === '') {
      say('noDate');
      continue;
    }
    if (!isHere && !isPaidHere && !isBackHere) continue;
    if (invoice.status === 'pending') {
      say('pending');
      continue;
    }
    if (!party) {
      say('noParty');
      continue;
    }
    const about = { key, document: number, name: party.name };
    // The left of one received is the right of one issued.
    const sign = isReceived ? 1 : -1;
    const kept = isReceived ? accounts.keptByUs : accounts.keptFromUs;
    if (isHere) {
      if (number.trim() === '') say('noNumber');
      else {
        // Ours have one numbering, whoever they are for.
        const same = `${isReceived ? `from/${partyKey(invoice)}` : 'own'}/${number.trim().toLowerCase()}`;
        if (seen.has(same)) say('twice');
        seen.add(same);
      }
      if (party.taxId.trim() === '') say('noTaxId');
      if (invoice.stated !== null && roundTo(invoice.stated, decimals) !== total) say('stated');
      if (invoice.status === 'paid' && invoice.paid === '') say('paidNoDate');
      (isReceived ? received : issued).push({
        key, date, number, name: party.name, taxId: party.taxId, account: party.account, base, vatPercent: invoice.vat, vat, total, retention, due, dueDate: invoice.due, paid: invoice.status === 'paid' ? invoice.paid : ''
      });
      const bases = isReceived ? invoice.lines.map((l) => [accounts[USE_OF[l.kind]], lineAmount(budget, l.quantity, l.price)] as const) : [[accounts.sale, base] as const];
      enter(
        { ...about, date, kind: invoice.kind },
        [...bases.map(([account, amount]) => [account, sign * amount] as const), [isReceived ? accounts.vatIn : accounts.vatOut, sign * vat], [party.account, -sign * due], [kept, -sign * retention]]
      );
    }
    if (isPaidHere) enter({ ...about, date: invoice.paid, kind: isReceived ? 'payment' : 'collection' }, [[party.account, sign * due], [accounts.bank, -sign * due]]);
    if (isBackHere) enter({ ...about, date: invoice.released!, kind: isReceived ? 'keptPaid' : 'keptCollected' }, [[kept, sign * retention], [accounts.bank, -sign * retention]]);
  }
  const byDate = (a: { date: string }, b: { date: string }) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const all = entries.sort(byDate).map((entry, i) => ({ ...entry, number: i + 1 }));
  const sum = (side: 'debit' | 'credit') => sumOf(budget, all.flatMap((e) => e.lines.map((l) => l[side])));
  return { received: received.sort(byDate), issued: issued.sort(byDate), entries: all, problems, debit: sum('debit'), credit: sum('credit') };
}

// --- Files ----------------------------------------------------------------------------------

export interface BookLabels {
  received: string;
  issued: string;
  entries: string;
  book: Readonly<Record<'date' | 'number' | 'name' | 'taxId' | 'account' | 'base' | 'vatPercent' | 'vat' | 'total' | 'retention' | 'due' | 'dueDate' | 'paid', string>>;
  entry: Readonly<Record<'number' | 'date' | 'account' | 'concept' | 'document' | 'debit' | 'credit', string>>;
  sum: string;
  /** What an entry says of itself. */
  concept: (entry: Entry) => string;
}

const dayText = (iso: string): string => (iso === '' ? '' : iso.split('-').reverse().join('/'));

export function booksWorkbook(books: Books, labels: BookLabels): Promise<Uint8Array> {
  const money = (value: number): XlsxCellInput => ({ value, style: 'money' });
  const total = (value: number): XlsxCellInput => ({ value, style: 'totalMoney' });
  const { book, entry } = labels;
  const sheetOf = (name: string, lines: readonly BookLine[]) => {
    const rows = lines.map((l): XlsxCellInput[] => [dayText(l.date), l.number, l.name, l.taxId, l.account, money(l.base), l.vatPercent, money(l.vat), money(l.total), money(l.retention), money(l.due), dayText(l.dueDate), dayText(l.paid)]);
    const sum = (pick: (l: BookLine) => number) => total(roundTo(lines.reduce((n, l) => n + pick(l), 0), 6));
    if (lines.length > 0) rows.push([{ value: labels.sum, style: 'total' }, '', '', '', '', sum((l) => l.base), '', sum((l) => l.vat), sum((l) => l.total), sum((l) => l.retention), sum((l) => l.due), '', '']);
    return {
      name, rows, freezeRow: 1, colWidths: [12, 16, 34, 14, 12, 14, 8, 14, 14, 14, 14, 12, 12],
      headers: [book.date, book.number, book.name, book.taxId, book.account, book.base, book.vatPercent, book.vat, book.total, book.retention, book.due, book.dueDate, book.paid]
    };
  };
  const lines = books.entries.flatMap((e) => e.lines.map((l): XlsxCellInput[] => [e.number, dayText(e.date), l.account, labels.concept(e), e.document, l.debit === 0 ? '' : money(l.debit), l.credit === 0 ? '' : money(l.credit)]));
  if (lines.length > 0) lines.push([{ value: labels.sum, style: 'total' }, '', '', '', '', total(books.debit), total(books.credit)]);
  return writeXlsxWorkbook([
    sheetOf(labels.received, books.received),
    sheetOf(labels.issued, books.issued),
    { name: labels.entries, freezeRow: 1, colWidths: [10, 12, 14, 48, 16, 14, 14], rows: lines, headers: [entry.number, entry.date, entry.account, entry.concept, entry.document, entry.debit, entry.credit] }
  ]);
}

/** A text that a spreadsheet would take for a formula, as a text. */
const cell = (text: string): string => {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[";\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The entries, one line for each account, as spreadsheets of here read them: `;`, decimal comma and `dd/mm/yyyy`. */
export function entriesCsv(books: Books, labels: BookLabels, decimals: number): string {
  const { entry } = labels;
  const amount = (value: number) => (value === 0 ? '' : value.toFixed(Math.abs(decimals)).replace('.', ','));
  const rows = [
    [entry.number, entry.date, entry.account, entry.concept, entry.document, entry.debit, entry.credit].map(cell),
    ...books.entries.flatMap((e) => e.lines.map((l) => [String(e.number), dayText(e.date), l.account, cell(labels.concept(e)), cell(e.document), amount(l.debit), amount(l.credit)]))
  ];
  return `\uFEFF${rows.map((r) => r.join(';')).join('\r\n')}\r\n`;
}
