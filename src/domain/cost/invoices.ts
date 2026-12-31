import type { BudgetAmounts } from './amounts';
import { certifiedPem, type Certification } from './certification';
import { isAgreed, paperTotals, roundQuantity } from './contracts';
import { roundTo } from './measurement';
import type { Contract, ContractLine, Delivery, DeliveryLine, Invoice, InvoiceLine, PurchaseLine } from './purchaseData';
import { isSameUnit, lineAmount, papersOf, sumOf } from './purchases';
import { extraOf } from './budgetExtras';
import type { Budget } from './types';

type WithExtras = Pick<Budget, 'extras'>;
type Quantities = ReadonlyMap<string, number>;

const EPSILON = 1e-6;
/** Rejected ones ask for nothing. */
export const counts = (invoice: Invoice): boolean => invoice.status !== 'rejected';
const invoicesOf = (budget: WithExtras, contract: string) => papersOf(budget, 'invoices').filter(([, i]) => i.kind === 'received' && i.contract === contract && counts(i));
const deliveriesOf = (budget: WithExtras, contract: string) => papersOf(budget, 'deliveries').filter(([, d]) => d.contract === contract);

/** More than that, or less when it is something that is taken off. */
const isPast = (whole: number, done: number): boolean => (whole < 0 ? done < whole - EPSILON : done > whole + EPSILON);
/** What is left of it, and nothing when it is past. */
export const leftOf = (whole: number, done: number): number => (isPast(whole, done) ? 0 : roundQuantity(whole - done));

/** By line of the contract, those measured as there. */
export function quantitiesOf(contract: Contract, papers: Iterable<{ lines: ReadonlyArray<PurchaseLine & { of?: string }> }>): Quantities {
  const units = new Map(contract.lines.map((l) => [l.id, l.unit]));
  const sums = new Map<string, number>();
  for (const { lines } of papers) {
    for (const { of, unit, quantity } of lines) {
      if (of !== undefined && units.has(of) && isSameUnit(units.get(of)!, unit)) sums.set(of, roundQuantity((sums.get(of) ?? 0) + quantity));
    }
  }
  return sums;
}

export interface ContractProgress {
  delivered: Quantities;
  invoiced: Quantities;
  /** Something of it has been delivered with a note, or it is an order: then what counts is what has come. */
  byDelivery: boolean;
  /** Before VAT. */
  base: { ordered: number; invoiced: number; paid: number; left: number };
}

/** `except`: an invoice that does not count, as when its lines are looked for again. */
export function contractProgress(budget: Budget, key: string, contract: Contract, except?: string): ContractProgress {
  const deliveries = deliveriesOf(budget, key);
  const invoices = invoicesOf(budget, key).filter(([own]) => own !== except);
  const baseOf = (list: typeof invoices) => sumOf(budget, list.map(([, i]) => paperTotals(budget, i).base));
  const [ordered, invoiced] = [paperTotals(budget, contract).base, baseOf(invoices)];
  return {
    delivered: quantitiesOf(contract, deliveries.map(([, d]) => d)),
    invoiced: quantitiesOf(contract, invoices.map(([, i]) => i)),
    byDelivery: contract.kind === 'order' || deliveries.length > 0,
    base: { ordered, invoiced, paid: baseOf(invoices.filter(([, i]) => i.status === 'paid')), left: sumOf(budget, [ordered, -invoiced]) }
  };
}

// --- New papers -------------------------------------------------------------------------

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  const then = new Date(Date.UTC(y, m - 1, d + days));
  return date === '' || Number.isNaN(then.getTime()) ? '' : then.toISOString().slice(0, 10);
}

const numbered = <L extends object>(lines: L[]): Array<L & { id: string }> => lines.map((line, i) => ({ ...line, id: `l${i + 1}` }));
const boughtLine = ({ kind, ref, code, unit, summary, id, to }: ContractLine) => ({ kind, ref, code, unit, summary, of: id, ...(to === undefined ? {} : { to }) });

/** What has not come yet of that contract or order. */
export function newDelivery(budget: Budget, date: string, contractKey: string | null = null): Delivery {
  const contract = contractKey === null ? undefined : extraOf(budget, 'contracts', contractKey);
  const none: Delivery = { number: '', date, supplier: null, contract: null, note: '', lines: [] };
  if (!contract || contractKey === null) return none;
  const { delivered } = contractProgress(budget, contractKey, contract);
  const lines = contract.lines.map((l) => ({ ...boughtLine(l), quantity: leftOf(l.quantity, delivered.get(l.id) ?? 0) })).filter((l) => l.quantity !== 0);
  return { ...none, supplier: contract.supplier, contract: contractKey, lines: numbered(lines) };
}

export const NO_INVOICE: Invoice = {
  kind: 'received', number: '', date: '', due: '', supplier: null, customer: '', taxId: '', contract: null, certification: null, deliveries: [],
  status: 'pending', paid: '', stated: null, vat: 0, retention: 0, note: '', lines: []
};

/**
 * What can be invoiced of a contract: what those delivery notes brought or, without them, all that has come (or that was
 * agreed, when nothing is delivered with a note) and has not been invoiced. At the agreed price.
 */
export function newReceived(budget: Budget, date: string, contractKey: string | null = null, deliveryKeys: readonly string[] = [], own?: string): Invoice {
  const none: Invoice = { ...NO_INVOICE, date, vat: budget.rates.vat };
  const contract = contractKey === null ? undefined : extraOf(budget, 'contracts', contractKey);
  const notes = deliveryKeys.flatMap((key) => extraOf(budget, 'deliveries', key) ?? []);
  if (!contract || contractKey === null) {
    // Nothing was agreed: what they brought, with the prices to be written.
    const brought = notes.flatMap(({ lines }) => lines.map(({ of: _, ...line }) => ({ ...line, price: 0 })));
    return { ...none, supplier: notes[0]?.supplier ?? null, deliveries: [...deliveryKeys], lines: numbered(brought) };
  }
  const progress = contractProgress(budget, contractKey, contract, own);
  const come = notes.length > 0 ? quantitiesOf(contract, notes) : progress.delivered;
  const lines: Array<Omit<InvoiceLine, 'id'>> = [];
  for (const line of contract.lines) {
    const done = progress.invoiced.get(line.id) ?? 0;
    const quantity = notes.length > 0 ? (come.get(line.id) ?? 0) : leftOf(progress.byDelivery ? (come.get(line.id) ?? 0) : line.quantity, done);
    if (quantity !== 0) lines.push({ ...boughtLine(line), quantity, price: line.price });
  }
  // What came without being ordered has no agreed price.
  const known = new Map(contract.lines.map((l) => [l.id, l.unit]));
  for (const { lines: brought } of notes) {
    for (const { id: _, of, ...line } of brought) if (of === undefined || !known.has(of) || !isSameUnit(known.get(of)!, line.unit)) lines.push({ ...line, ...(of === undefined ? {} : { of }), price: 0 });
  }
  return { ...none, supplier: contract.supplier, contract: contractKey, deliveries: [...deliveryKeys], vat: contract.vat, retention: contract.retention, due: contract.days > 0 ? addDays(date, contract.days) : '', lines: numbered(lines) };
}

/** Lines after their contract changes: each goes with the one that says the same, and otherwise with none. */
export function linkedLines<L extends DeliveryLine>(contract: Contract | undefined, lines: readonly L[]): L[] {
  const same = (a: PurchaseLine, b: PurchaseLine) =>
    a.kind === b.kind && (a.kind === 'other' || a.ref === null ? a.code === b.code && a.summary.trim() === b.summary.trim() && a.summary.trim() !== '' : a.ref === b.ref);
  return lines.map((line) => {
    const found = contract?.lines.find((l) => same(l, line));
    const { of: _, ...rest } = line;
    return (found ? { ...rest, of: found.id } : rest) as L;
  });
}

// --- Certifications ------------------------------------------------------------------------

/** What is charged for a certification since the start: with overhead and profit, less the discount, before VAT. */
export function certifiedNet(budget: Budget, amounts: BudgetAmounts, cert: Certification): number {
  const pem = certifiedPem(budget, amounts, cert);
  const { overhead, profit, discount } = cert.closed?.rates ?? budget.rates;
  const part = (of: number, percent: number) => roundTo((of * percent) / 100, budget.decimals.amount);
  const pec = cert.closed?.pec ?? sumOf(budget, [pem, part(pem, overhead), part(pem, profit)]);
  return sumOf(budget, [pec, -part(pec, discount)]);
}

/** What is new in each certification since the one before, by number. */
export function certifiedPeriods(budget: Budget, amounts: BudgetAmounts, certifications: readonly Certification[]): Map<number, number> {
  let before = 0;
  return new Map(
    [...certifications].sort((a, b) => a.number - b.number).map((cert) => {
      const now = certifiedNet(budget, amounts, cert);
      const period = sumOf(budget, [now, -before]);
      before = now;
      return [cert.number, period];
    })
  );
}

const issuedLine = (id: string, summary: string, price: number): InvoiceLine => ({ id, kind: 'other', ref: null, code: '', unit: '', summary, quantity: 1, price });
export const revisionLine = (id: string, summary: string, price: number): InvoiceLine => ({ ...issuedLine(id, summary, price), revision: true });

/** `revision`: what its prices have gone up or down. See `revisionToInvoice`. */
export const newIssued = (budget: Budget, date: string, certification: number | null = null, amount = 0, summary = '', vat = budget.rates.vat, revision?: { amount: number; summary: string }): Invoice => ({
  ...NO_INVOICE, kind: 'issued', date, certification, vat,
  lines: certification === null ? [] : [issuedLine('l1', summary, amount), ...(revision && revision.amount !== 0 ? [revisionLine('l2', revision.summary, revision.amount)] : [])]
});

/** What an invoice charges for the work, without the revision of its prices. Before VAT. */
export const workBase = (budget: Budget, { lines }: Pick<Invoice, 'lines'>): number => sumOf(budget, lines.flatMap((l) => (l.revision ? [] : [lineAmount(budget, l.quantity, l.price)])));
const isOnlyRevision = ({ lines }: Pick<Invoice, 'lines'>): boolean => lines.length > 0 && lines.every((l) => l.revision);

/** What is left to charge of a certification, without counting that invoice. */
export const leftToInvoice = (budget: Budget, periods: ReadonlyMap<number, number>, certification: number, own: string): number =>
  sumOf(budget, [
    periods.get(certification) ?? 0,
    ...papersOf(budget, 'invoices').flatMap(([key, i]) => (key !== own && i.kind === 'issued' && i.certification === certification && counts(i) ? [-workBase(budget, i)] : []))
  ]);

// --- Against what was ordered ---------------------------------------------------------------

export type LineProblem =
  /** It is in no line of the contract. */
  | { kind: 'notOrdered' }
  | { kind: 'unit'; unit: string }
  /** All that has come, or has been invoiced, up to this paper. */
  | { kind: 'overOrdered'; ordered: number; now: number }
  | { kind: 'overDelivered'; delivered: number; now: number }
  | { kind: 'price'; agreed: number };

export type PaperProblem =
  | { kind: 'noSupplier' | 'otherSupplier' | 'notSigned' | 'cancelled' | 'sameNumber' | 'dueBefore' }
  | { kind: 'vat' | 'retention'; agreed: number }
  /** The total of the paper is not what its lines come to. */
  | { kind: 'stated'; stated: number; total: number }
  | { kind: 'invoicedTwice' | 'otherDelivery'; number: string }
  | { kind: 'certificationGone' }
  | { kind: 'overCertified' | 'underCertified'; certified: number; invoiced: number };

export interface PaperProblems {
  paper: PaperProblem[];
  /** By the id of the line. */
  lines: ReadonlyMap<string, LineProblem[]>;
  count: number;
}

/** Its place among those of the same kind: what came first is right, and what goes past it is what has the problem. */
const isUpTo = (a: { date: string }, aKey: string, b: { date: string }, bKey: string): boolean => {
  const [x, y] = [a.date || '9999', b.date || '9999'];
  return x < y || (x === y && Number(aKey.slice(1)) <= Number(bKey.slice(1)));
};

const sameNumber = (a: string, b: string): boolean => a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();

function contractPaperProblems(contract: Contract | undefined, supplier: string | null): PaperProblem[] {
  const found: PaperProblem[] = supplier === null ? [{ kind: 'noSupplier' }] : [];
  if (!contract) return found;
  if (supplier !== null && contract.supplier !== supplier) found.push({ kind: 'otherSupplier' });
  if (contract.status === 'cancelled') found.push({ kind: 'cancelled' });
  else if (!isAgreed(contract.status)) found.push({ kind: 'notSigned' });
  return found;
}

/** `now`: what there is of each line of the contract up to this paper. */
function lineProblems<L extends DeliveryLine>(contract: Contract, lines: readonly L[], now: Quantities, more: (line: L, ordered: ContractLine) => LineProblem[]): Map<string, LineProblem[]> {
  const ordered = new Map(contract.lines.map((l) => [l.id, l]));
  const problems = new Map<string, LineProblem[]>();
  for (const line of lines) {
    const from = line.of === undefined ? undefined : ordered.get(line.of);
    let found: LineProblem[];
    if (!from) found = [{ kind: 'notOrdered' }];
    else if (!isSameUnit(from.unit, line.unit)) found = [{ kind: 'unit', unit: from.unit }];
    else {
      const all = now.get(from.id) ?? 0;
      // What gives some of it back is not what goes past.
      const past = isPast(from.quantity, all) && Math.sign(line.quantity) === Math.sign(from.quantity || 1);
      found = [...(past ? [{ kind: 'overOrdered', ordered: from.quantity, now: all } as const] : []), ...more(line, from)];
    }
    if (found.length > 0) problems.set(line.id, found);
  }
  return problems;
}

const withCount = (paper: PaperProblem[], lines: Map<string, LineProblem[]>): PaperProblems => ({ paper, lines, count: paper.length + [...lines.values()].reduce((n, l) => n + l.length, 0) });

export function deliveryProblems(budget: Budget, key: string, delivery: Delivery): PaperProblems {
  const contract = delivery.contract === null ? undefined : extraOf(budget, 'contracts', delivery.contract);
  const paper = contractPaperProblems(contract, delivery.supplier);
  if (papersOf(budget, 'deliveries').some(([other, d]) => other !== key && d.supplier === delivery.supplier && sameNumber(d.number, delivery.number))) paper.push({ kind: 'sameNumber' });
  if (!contract || delivery.contract === null) return withCount(paper, new Map());
  const before = deliveriesOf(budget, delivery.contract).filter(([other, d]) => isUpTo(d, other, delivery, key)).map(([, d]) => d);
  return withCount(paper, lineProblems(contract, delivery.lines, quantitiesOf(contract, before), () => []));
}

/** `periods`: what each certification adds. See `certifiedPeriods`. */
export function invoiceProblems(budget: Budget, key: string, invoice: Invoice, periods: ReadonlyMap<number, number>): PaperProblems {
  const others = papersOf(budget, 'invoices').filter(([other, i]) => other !== key && i.kind === invoice.kind && counts(i));
  const received = invoice.kind === 'received';
  const contract = !received || invoice.contract === null ? undefined : extraOf(budget, 'contracts', invoice.contract);
  const paper = received ? contractPaperProblems(contract, invoice.supplier) : [];
  const { total } = paperTotals(budget, invoice);
  if (counts(invoice) && others.some(([, i]) => (!received || i.supplier === invoice.supplier) && sameNumber(i.number, invoice.number))) paper.push({ kind: 'sameNumber' });
  if (invoice.due !== '' && invoice.date !== '' && invoice.due < invoice.date) paper.push({ kind: 'dueBefore' });
  if (invoice.stated !== null && roundTo(invoice.stated, budget.decimals.amount) !== total) paper.push({ kind: 'stated', stated: invoice.stated, total });

  if (!received) {
    if (invoice.certification !== null) {
      const certified = periods.get(invoice.certification);
      const same = others.filter(([, i]) => i.certification === invoice.certification).map(([, i]) => workBase(budget, i));
      const invoiced = sumOf(budget, [...same, workBase(budget, invoice)]);
      if (certified === undefined) paper.push({ kind: 'certificationGone' });
      else if (counts(invoice) && !isOnlyRevision(invoice) && invoiced !== certified) paper.push({ kind: invoiced > certified ? 'overCertified' : 'underCertified', certified, invoiced });
    }
    return withCount(paper, new Map());
  }

  const notes = invoice.deliveries.flatMap((d) => {
    const note = extraOf(budget, 'deliveries', d);
    return note ? [[d, note] as const] : [];
  });
  for (const [d, note] of notes) {
    if (counts(invoice) && others.some(([, i]) => i.deliveries.includes(d))) paper.push({ kind: 'invoicedTwice', number: note.number });
    if (note.supplier !== invoice.supplier || note.contract !== invoice.contract) paper.push({ kind: 'otherDelivery', number: note.number });
  }
  if (!contract || invoice.contract === null) return withCount(paper, new Map());
  if (invoice.vat !== contract.vat) paper.push({ kind: 'vat', agreed: contract.vat });
  if (invoice.retention !== contract.retention) paper.push({ kind: 'retention', agreed: contract.retention });
  const upTo = invoicesOf(budget, invoice.contract).filter(([other, i]) => other !== key && isUpTo(i, other, invoice, key)).map(([, i]) => i);
  const now = quantitiesOf(contract, [...upTo, invoice]);
  const { delivered, byDelivery } = contractProgress(budget, invoice.contract, contract);
  // With its notes, it is what they brought. And always, all that has come against all that has been invoiced.
  const against = [...(notes.length > 0 ? [[quantitiesOf(contract, notes.map(([, n]) => n)), quantitiesOf(contract, [invoice])]] : []), [delivered, now]];
  const lines = lineProblems(contract, invoice.lines, now, (line, from) => {
    const found = against.map(([come, asked]) => [come.get(from.id) ?? 0, asked.get(from.id) ?? 0]).find(([has, wants]) => wants > has + EPSILON);
    const past = byDelivery && from.kind !== 'other' && line.quantity > 0 && found;
    return [
      ...(past ? [{ kind: 'overDelivered', delivered: past[0], now: past[1] } as const] : []),
      ...(line.price !== from.price ? [{ kind: 'price', agreed: from.price } as const] : [])
    ];
  });
  return withCount(paper, lines);
}

// --- Totals -----------------------------------------------------------------------------------

export interface InvoiceSums {
  /** Before VAT. */
  base: number;
  /** With VAT, less what is kept, of those that are not paid. */
  unpaid: number;
  /** Of those, what should have been paid before today. */
  overdue: number;
  paid: number;
  /** Kept as a guarantee, and not given back yet. */
  kept: number;
}
export const isOverdue = (invoice: Invoice, today: string): boolean => (invoice.status === 'pending' || invoice.status === 'approved') && invoice.due !== '' && invoice.due < today;

export function invoiceSums(budget: Budget, kind: Invoice['kind'], today: string): InvoiceSums {
  const all = papersOf(budget, 'invoices').flatMap(([, i]) => (i.kind === kind && counts(i) ? [{ invoice: i, sums: paperTotals(budget, i) }] : []));
  const sum = (pick: (one: (typeof all)[number]) => number) => sumOf(budget, all.map(pick));
  return {
    base: sum(({ sums }) => sums.base),
    unpaid: sum(({ invoice, sums }) => (invoice.status === 'paid' ? 0 : sums.due)),
    overdue: sum(({ invoice, sums }) => (isOverdue(invoice, today) ? sums.due : 0)),
    paid: sum(({ invoice, sums }) => (invoice.status === 'paid' ? sums.due : 0)),
    kept: sum(({ invoice, sums }) => (invoice.released ? 0 : sums.retention))
  };
}
