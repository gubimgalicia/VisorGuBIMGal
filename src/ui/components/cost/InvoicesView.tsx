import { createMemo, For, Show, type Component } from 'solid-js';
import { extraOf } from '../../../domain/cost/budgetExtras';
import { paperTotals } from '../../../domain/cost/contracts';
import { addDays, certifiedPeriods, invoiceProblems, invoiceSums, isOverdue, leftToInvoice, linkedLines, newIssued, newReceived, NO_INVOICE } from '../../../domain/cost/invoices';
import { priceRevision, revisionToInvoice, type Revision } from '../../../domain/cost/priceRevision';
import { INVOICE_STATUSES, type Invoice, type InvoiceStatus } from '../../../domain/cost/purchaseData';
import { nextKey, nextNumber, papersOf, supplierName } from '../../../domain/cost/purchases';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { CheckedLines, ContractField, PaperChecks } from './CheckedLines';
import { formatMoney } from './costFormat';
import { numberText } from './editText';
import { createPapers, Field, Figure, focusSoon, NoteField, NumberField, PaperList, PercentField, SupplierField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const LIST = '70px 90px 85px minmax(100px, 1fr) 80px 110px 75px';
type Periods = ReadonlyMap<number, number>;
/** Its lines as they are in the paper. What each one is for is said somewhere else. */
const written = ({ lines }: Invoice): string => JSON.stringify(lines.map(({ to: _, ...line }) => line));

/** What can be invoiced of that contract, or an empty one. */
export function openReceived(on: Purchases, contract: string | null): void {
  const { budget } = on.read();
  const next = nextKey(budget, 'invoices');
  if (!on.put('invoices', next, newReceived(budget, todayIsoUtc(), contract))) return;
  on.open('invoices', next);
  focusSoon('invoice-number');
}

export const InvoicesView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys, key } = createPapers(props.on, 'invoices');
  const read = () => props.on.read();
  const budget = () => read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const today = todayIsoUtc();
  const periods = createMemo<Periods>(() => certifiedPeriods(budget(), read().amounts, props.on.tools.certifications()));
  const revision = createMemo(() => priceRevision(read(), props.on.tools.certifications()));
  const received = createMemo(() => invoiceSums(budget(), 'received', today));
  const issued = createMemo(() => invoiceSums(budget(), 'issued', today));
  const createIssued = () => {
    const before = papersOf(budget(), 'invoices').flatMap(([, i]) => (i.kind === 'issued' ? [i] : []));
    const next = nextKey(budget(), 'invoices');
    const { customer = '', taxId = '' } = before.at(-1) ?? {};
    if (!props.on.put('invoices', next, { ...newIssued(budget(), today), number: nextNumber(before.map((i) => i.number)), customer, taxId })) return;
    props.on.open('invoices', next);
    focusSoon('invoice-certification');
  };
  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="invoice-new-received" onClick={() => openReceived(props.on, null)}>
          <Plus size={12} />
          <span>{t('cost.invoices.createReceived')}</span>
        </button>
        <button type="button" class="btn btn-primary btn-xs" data-testid="invoice-new-issued" onClick={createIssued}>
          <Plus size={12} />
          <span>{t('cost.invoices.createIssued')}</span>
        </button>
        <dl class={orders.totals}>
          <Figure label={t('cost.invoices.toPay')} title={t('cost.invoices.toPayTitle')} value={money(received().unpaid)} testid="invoices-to-pay" />
          <Show when={received().overdue !== 0}>
            <Figure bad label={t('cost.invoices.late')} title={t('cost.invoices.lateTitle')} value={money(received().overdue)} testid="invoices-late" />
          </Show>
          <Figure label={t('cost.invoices.toCollect')} title={t('cost.invoices.toCollectTitle')} value={money(issued().unpaid)} testid="invoices-to-collect" />
          <Show when={issued().overdue !== 0}>
            <Figure bad label={t('cost.invoices.lateCollect')} title={t('cost.invoices.lateTitle')} value={money(issued().overdue)} />
          </Show>
        </dl>
      </div>
      <PaperList label={t('cost.invoices.title')} empty={t('cost.invoices.none')} keys={keys()} current={key()} columns={LIST} testid="invoice" onChoose={(at) => props.on.open('invoices', at)}>
        {(at) => {
          const one = createMemo(() => papers().get(at) ?? NO_INVOICE);
          const count = createMemo(() => invoiceProblems(budget(), at, one(), periods()).count);
          return (
            <>
              <span>{t(`cost.invoices.kind.${one().kind}`)}</span>
              <span>{one().number || t('cost.checks.noNumber')}</span>
              <span>{one().date}</span>
              <span>{one().supplier === null ? one().customer : supplierName(budget(), one().supplier)}</span>
              <span classList={{ [styles.bad]: isOverdue(one(), today) }}>{t(`cost.invoices.status.${one().status}`)}</span>
              <span class={orders.num}>{money(paperTotals(budget(), one()).total)}</span>
              <span class={styles.bad}>
                <Show when={count() > 0}>{t('cost.checks.count', { count: count() })}</Show>
              </span>
            </>
          );
        }}
      </PaperList>
      <Show when={key()} keyed>
        {(at) => <Show when={papers().get(at)}>{(one) => <InvoiceForm on={props.on} at={at} invoice={one()} periods={periods()} revision={revision()} />}</Show>}
      </Show>
    </>
  );
};

const InvoiceForm: Component<{ on: Purchases; at: string; invoice: Invoice; periods: Periods; revision: Revision | null }> = (props) => {
  const budget = () => props.on.read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const received = () => props.invoice.kind === 'received';
  const locked = () => props.invoice.status === 'approved' || props.invoice.status === 'paid';
  const change = (fields: Partial<Invoice>) => props.on.put('invoices', props.at, { ...props.invoice, ...fields });
  const contract = () => extraOf(budget(), 'contracts', props.invoice.contract ?? '');
  const found = createMemo(() => invoiceProblems(budget(), props.at, props.invoice, props.periods));
  const sums = createMemo(() => paperTotals(budget(), props.invoice));

  const certified = (number: number | null): Invoice => {
    const closed = props.on.tools.certifications().find((c) => c.number === number)?.closed;
    const revision = { amount: number === null ? 0 : revisionToInvoice(budget(), props.revision, number, props.at), summary: t('cost.revision.line') };
    return newIssued(budget(), props.invoice.date, number, number === null ? 0 : leftToInvoice(budget(), props.periods, number, props.at), t('cost.invoices.certificationLine', { number: number ?? 0 }), closed?.rates.vat, revision);
  };
  const filled = (from: Pick<Invoice, 'contract' | 'deliveries' | 'certification'>): Invoice =>
    received() ? newReceived(budget(), props.invoice.date, from.contract, from.deliveries, props.at) : certified(from.certification);
  /** Nobody has written in its lines: they are those that came by themselves. */
  const untouched = () => props.invoice.lines.length === 0 || written(props.invoice) === written(filled(props.invoice));

  const setContract = (key: string | null) => {
    const next = filled({ ...props.invoice, contract: key, deliveries: [] });
    const terms = key === null ? {} : { supplier: next.supplier, vat: next.vat, retention: next.retention, due: next.due };
    change({ contract: key, deliveries: [], ...terms, lines: untouched() ? next.lines : linkedLines(extraOf(budget(), 'contracts', key ?? ''), props.invoice.lines) });
  };
  const setCertification = (certification: number | null) => {
    const next = filled({ ...props.invoice, certification });
    change({ certification, ...(untouched() ? { lines: next.lines, vat: next.vat } : {}) });
  };
  const setNote = (key: string, is: boolean) => {
    const deliveries = is ? [...props.invoice.deliveries, key] : props.invoice.deliveries.filter((d) => d !== key);
    change({ deliveries, ...(untouched() ? { lines: filled({ ...props.invoice, deliveries }).lines } : {}) });
  };
  const setDate = (date: string) => {
    const days = contract()?.days ?? 0;
    const follows = days > 0 && (props.invoice.due === '' || props.invoice.due === addDays(props.invoice.date, days));
    change({ date, ...(follows ? { due: addDays(date, days) } : {}) });
  };
  const setStatus = (status: InvoiceStatus) => change({ status, paid: status === 'paid' ? props.invoice.paid || todayIsoUtc() : '' });
  /** The delivery notes that it can charge, and those that it has. */
  const notes = createMemo(() =>
    papersOf(budget(), 'deliveries').filter(([key, d]) => props.invoice.deliveries.includes(key) || (props.invoice.contract !== null ? d.contract === props.invoice.contract : d.contract === null && d.supplier !== null && d.supplier === props.invoice.supplier))
  );
  const noteText = (key: string): string => {
    const note = extraOf(budget(), 'deliveries', key);
    return [note?.number || t('cost.checks.noNumber'), note?.date].filter(Boolean).join(' · ');
  };
  const numbers = () => {
    const all = new Set(props.on.tools.certifications().map((c) => c.number));
    if (props.invoice.certification !== null) all.add(props.invoice.certification);
    return [...all].sort((a, b) => a - b);
  };
  return (
    <section class={orders.form} data-lazy-scroll aria-label={t(`cost.invoices.one.${props.invoice.kind}`, { number: props.invoice.number })} data-testid="invoice-form">
      <div class={styles.fields}>
        <Field label={t('cost.purchases.number')} testid="invoice-number" disabled={locked()} value={props.invoice.number} onWrite={(number) => change({ number })} />
        <Field label={t('cost.purchases.date')} type="date" testid="invoice-date" disabled={locked()} value={props.invoice.date} onWrite={setDate} />
        <Show
          when={received()}
          fallback={
            <>
              <Field wide label={t('cost.invoices.customer')} testid="invoice-customer" disabled={locked()} value={props.invoice.customer} onWrite={(customer) => change({ customer })} />
              <Field label={t('cost.suppliers.taxId')} disabled={locked()} value={props.invoice.taxId} onWrite={(taxId) => change({ taxId })} />
              <label>
                <span>{t('cost.invoices.certification')}</span>
                <select class="select" disabled={locked()} data-testid="invoice-certification" value={props.invoice.certification ?? ''} onChange={(event) => setCertification(Number(event.currentTarget.value) || null)}>
                  <option value="">{t('cost.invoices.noCertification')}</option>
                  <For each={numbers()}>
                    {(number) => (
                      <option value={number} selected={number === props.invoice.certification}>
                        {t('cost.invoices.certificationOption', { number, amount: money(props.periods.get(number) ?? 0) })}
                      </option>
                    )}
                  </For>
                </select>
              </label>
            </>
          }
        >
          <SupplierField on={props.on} testid="invoice-supplier" disabled={locked()} value={props.invoice.supplier} onChange={(supplier) => change({ supplier })} />
          <ContractField on={props.on} testid="invoice-contract" disabled={locked()} supplier={props.invoice.supplier} value={props.invoice.contract} onChange={setContract} />
        </Show>
        <Field label={t('cost.invoices.due')} type="date" testid="invoice-due" disabled={locked()} value={props.invoice.due} onWrite={(due) => change({ due })} />
        <label>
          <span>{t('cost.contracts.state')}</span>
          <select class="select" data-testid="invoice-status" value={props.invoice.status} onChange={(event) => setStatus(event.currentTarget.value as InvoiceStatus)}>
            <For each={INVOICE_STATUSES}>{(status) => <option value={status}>{t(`cost.invoices.status.${status}`)}</option>}</For>
          </select>
        </label>
        <Show when={props.invoice.status === 'paid'}>
          <Field label={t('cost.invoices.paidOn')} type="date" value={props.invoice.paid} onWrite={(paid) => change({ paid })} />
        </Show>
        <PercentField on={props.on} field="vat" label={t('cost.contracts.vat')} disabled={locked()} value={props.invoice.vat} onWrite={(vat) => change({ vat })} />
        <PercentField on={props.on} field="retention" label={t('cost.contracts.retention')} title={t('cost.invoices.retentionTitle')} disabled={locked()} value={props.invoice.retention} onWrite={(retention) => change({ retention })} />
        <Show when={sums().retention !== 0}>
          <Field label={t('cost.invoices.release')} type="date" testid="invoice-release" value={props.invoice.release ?? ''} onWrite={(release) => change({ release: release || undefined })} />
          <Field label={t('cost.invoices.released')} type="date" testid="invoice-released" value={props.invoice.released ?? ''} onWrite={(released) => change({ released: released || undefined })} />
        </Show>
        <Show when={received()}>
          <label title={t('cost.invoices.statedTitle')}>
            <span>{t('cost.invoices.stated')}</span>
            <NumberField on={props.on} field="stated" label={t('cost.invoices.stated')} title={t('cost.invoices.statedTitle')} disabled={locked()} value={props.invoice.stated} empty={null} onWrite={(stated) => change({ stated })} />
          </label>
        </Show>
        <NoteField value={props.invoice.note} onWrite={(note) => change({ note })} />
      </div>
      <Show when={received() && notes().length > 0}>
        <fieldset class={styles.notes} disabled={locked()}>
          <legend>{t('cost.invoices.notes')}</legend>
          <For each={notes().map(([key]) => key)}>
            {(key) => (
              <label>
                <input type="checkbox" data-testid="invoice-note" data-key={key} checked={props.invoice.deliveries.includes(key)} onChange={(event) => setNote(key, event.currentTarget.checked)} />
                {noteText(key)}
              </label>
            )}
          </For>
        </fieldset>
      </Show>
      <PaperChecks on={props.on} found={found()} />
      <CheckedLines on={props.on} priced locked={locked()} label={t('cost.invoices.lines')} empty={t('cost.invoices.noLines')} lines={props.invoice.lines} contract={contract()} found={found()} onChange={(lines) => change({ lines })} />
      <Show when={locked()}>
        <p class={edit.hint}>{t('cost.invoices.locked')}</p>
      </Show>
      <div class={orders.bar}>
        <dl class={orders.totals}>
          <Figure label={t('cost.contracts.base')} value={money(sums().base)} testid="invoice-base" />
          <Figure label={t('cost.contracts.vatAmount', { percent: numberText(props.invoice.vat) })} value={money(sums().vat)} />
          <Figure label={t('cost.contracts.total')} value={money(sums().total)} testid="invoice-total" />
          <Show when={sums().retention !== 0}>
            <Figure label={t('cost.contracts.kept')} value={money(-sums().retention)} />
            <Figure label={t('cost.invoices.dueAmount')} value={money(sums().due)} testid="invoice-due-amount" />
          </Show>
        </dl>
      </div>
      <div class={orders.bar}>
        <Show when={!locked() && !untouched() && (props.invoice.contract !== null || props.invoice.deliveries.length > 0 || props.invoice.certification !== null)}>
          <button type="button" class="btn btn-secondary btn-xs" title={t('cost.invoices.refillTitle')} data-testid="invoice-refill" onClick={() => change({ lines: filled(props.invoice).lines })}>
            {t('cost.invoices.refill')}
          </button>
        </Show>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="invoice-remove" disabled={locked()} onClick={() => props.on.put('invoices', props.at, null)}>
          <Trash2 size={12} />
          <span>{t('cost.invoices.remove')}</span>
        </button>
      </div>
    </section>
  );
};
