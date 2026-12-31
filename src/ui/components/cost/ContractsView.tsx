import { createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import { contractOfOffer, contractProblems, contractsTotals, expectedTotal, isAgreed, isLocked, newContract, paperTotals, sameContractNumber, type ContractProblem } from '../../../domain/cost/contracts';
import { offersOf } from '../../../domain/cost/contractorOffers';
import { contractProgress } from '../../../domain/cost/invoices';
import { CONTRACT_STATUSES, type Contract, type ContractLine, type ContractStatus } from '../../../domain/cost/purchaseData';
import { lineAmount, lineIdsNamed, namedBy, nextKey, supplierName } from '../../../domain/cost/purchases';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { openDelivery } from './DeliveriesView';
import { numberText } from './editText';
import { openReceived } from './InvoicesView';
import { createPapers, Field, Figure, focusSoon, LineAdder, LineCells, LineRows, NoteField, NumberField, PaperList, PercentField, priceText, signedMoney, SupplierField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const NO_LINE: ContractLine = { id: '', kind: 'other', ref: null, code: '', unit: '', summary: '', quantity: 0, price: 0 };
const NO_CONTRACT: Contract = { kind: 'contract', number: '', title: '', supplier: null, date: '', start: '', end: '', status: 'draft', vat: 0, retention: 0, days: 0, note: '', lines: [] };
const COLUMNS = '90px minmax(150px, 1fr) 50px 90px 100px 110px 30px';
const LIST = '50px 70px minmax(120px, 1fr) minmax(100px, 1fr) 90px 80px 110px';

/** What is agreed with each supplier: contracts for work, and orders for things that are delivered. */
export const ContractsView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys, key } = createPapers(props.on, 'contracts');
  const [reading, setReading] = createSignal(false);
  const read = () => props.on.read();
  const budget = () => read().budget;
  const totals = createMemo(() => contractsTotals(budget()));
  const chosenOffer = createMemo(() => offersOf(budget()).find(({ offer }) => offer.selected) ?? null);
  const stop = new AbortController();
  onCleanup(() => stop.abort());

  const create = (kind: Contract['kind']) => {
    const next = nextKey(budget(), 'contracts');
    if (!props.on.put('contracts', next, newContract(budget(), kind, todayIsoUtc()))) return;
    props.on.open('contracts', next);
    focusSoon('contract-title');
  };
  const fromOffer = async () => {
    const found = chosenOffer();
    if (!found) return;
    props.on.say(null);
    setReading(true);
    try {
      const { offer, id } = found;
      const result = await readBudgetInWorker(new Uint8Array(await offer.bc3.arrayBuffer()), offer.charset, stop.signal);
      if (stop.signal.aborted) return;
      if (!result.ok) return props.on.say(t('cost.contracts.offerUnread', { name: offer.name }));
      const made = contractOfOffer(read(), { id, offer, read: result.value }, todayIsoUtc(), { overhead: t('cost.contracts.overhead'), profit: t('cost.contracts.profit'), discount: t('cost.contracts.discount') });
      if ('refused' in made) return props.on.say(t(`cost.contracts.offerNo.${made.refused}`));
      if (!props.on.run({ do: 'extras', rows: made.rows })) return;
      props.on.open('contracts', made.key);
      if (made.difference !== 0) props.on.say(t('cost.contracts.offerDiffers', { amount: signedMoney(made.difference, read()) }));
    } catch (err) {
      console.error('Contract of an offer:', err);
      props.on.say(t('cost.contracts.offerUnread', { name: found.offer.name }));
    } finally {
      setReading(false);
    }
  };

  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="contract-new" onClick={() => create('contract')}>
          <Plus size={12} />
          <span>{t('cost.contracts.createContract')}</span>
        </button>
        <button type="button" class="btn btn-primary btn-xs" data-testid="contract-new-order" onClick={() => create('order')}>
          <Plus size={12} />
          <span>{t('cost.contracts.createOrder')}</span>
        </button>
        <Show when={chosenOffer()}>
          {(found) => (
            <button type="button" class="btn btn-secondary btn-xs" disabled={reading()} title={t('cost.contracts.fromOfferTitle')} data-testid="contract-from-offer" onClick={() => void fromOffer()}>
              {t('cost.contracts.fromOffer', { name: found().offer.name })}
            </button>
          )}
        </Show>
        <dl class={orders.totals}>
          <Figure label={t('cost.contracts.agreed')} title={t('cost.contracts.agreedTitle')} value={formatMoney(totals().agreed, budget())} testid="contracts-agreed" />
          <Figure label={t('cost.contracts.pending')} title={t('cost.contracts.pendingTitle')} value={formatMoney(totals().pending, budget())} testid="contracts-pending" />
        </dl>
      </div>
      <PaperList label={t('cost.contracts.title')} empty={t('cost.contracts.none')} keys={keys()} current={key()} columns={LIST} testid="contract" onChoose={(at) => props.on.open('contracts', at)}>
        {(at) => {
          const one = createMemo(() => papers().get(at) ?? NO_CONTRACT);
          return (
            <>
              <span>{one().number}</span>
              <span>{t(`cost.contracts.kind.${one().kind}`)}</span>
              <span title={one().title}>{one().title || t('cost.purchases.untitled')}</span>
              <span>{supplierName(budget(), one().supplier)}</span>
              <span>{one().date}</span>
              <span class={orders[isLocked(one().status) && one().status !== 'cancelled' ? 'approved' : 'draft']}>{t(`cost.contracts.status.${one().status}`)}</span>
              <span class={orders.num}>{formatMoney(paperTotals(budget(), one()).base, budget())}</span>
            </>
          );
        }}
      </PaperList>
      <Show when={key()} keyed>
        {(at) => <Show when={papers().get(at)}>{(one) => <ContractForm on={props.on} at={at} contract={one()} />}</Show>}
      </Show>
    </>
  );
};

const ContractForm: Component<{ on: Purchases; at: string; contract: Contract }> = (props) => {
  const read = () => props.on.read();
  const budget = () => read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const locked = () => isLocked(props.contract.status);
  const change = (fields: Partial<Contract>) => props.on.put('contracts', props.at, { ...props.contract, ...fields });
  const setLine = (i: number, fields: Partial<ContractLine>) => change({ lines: props.contract.lines.map((l, n) => (n === i ? { ...l, ...fields } : l)) });
  const lineAt = (i: number) => props.contract.lines[i] ?? NO_LINE;
  const sums = createMemo(() => paperTotals(budget(), props.contract));
  const problems = createMemo(() => contractProblems(read(), props.contract));
  const expected = createMemo(() => expectedTotal(read(), props.contract));
  const used = () => namedBy(budget(), 'contracts', props.at);
  const progress = createMemo(() => contractProgress(budget(), props.at, props.contract));
  const has = (which: 'delivered' | 'invoiced') => progress()[which].size > 0;
  const isStarted = () => has('delivered') || has('invoiced');
  const doneText = (id: string) =>
    [
      ...(has('delivered') ? [t('cost.contracts.delivered', { quantity: numberText(progress().delivered.get(id) ?? 0) })] : []),
      ...(has('invoiced') ? [t('cost.contracts.invoicedQuantity', { quantity: numberText(progress().invoiced.get(id) ?? 0) })] : [])
    ].join(' · ');
  /** Nobody signs a paper with nothing in it, or with nobody on the other side. */
  const canSign = () => props.contract.supplier !== null && props.contract.lines.length > 0;
  const problemText = (problem: ContractProblem): string => {
    if (problem.kind === 'gone') return t('cost.purchases.gone');
    if (problem.kind === 'unit') return t('cost.contracts.otherUnit', { unit: problem.unit });
    return t('cost.contracts.over', { bought: numberText(problem.bought), budget: numberText(problem.budget) });
  };
  return (
    <section class={orders.form} data-lazy-scroll aria-label={t(`cost.contracts.one.${props.contract.kind}`, { number: props.contract.number })} data-testid="contract-form">
      <div class={styles.fields}>
        <Field label={t('cost.purchases.number')} testid="contract-number" disabled={locked()} value={props.contract.number} onWrite={(number) => change({ number })} />
        <Field wide label={t('cost.purchases.name')} testid="contract-title" disabled={locked()} value={props.contract.title} onWrite={(title) => change({ title })} />
        <SupplierField on={props.on} testid="contract-supplier" disabled={locked()} value={props.contract.supplier} onChange={(supplier) => change({ supplier })} />
        <label>
          <span>{t('cost.contracts.state')}</span>
          <select class="select" data-testid="contract-status" value={props.contract.status} onChange={(event) => change({ status: event.currentTarget.value as ContractStatus })}>
            <For each={CONTRACT_STATUSES}>
              {(status) => (
                <option value={status} disabled={(status === 'signed' || status === 'finished') && !canSign()}>
                  {t(`cost.contracts.status.${status}`)}
                </option>
              )}
            </For>
          </select>
        </label>
        <Field label={t('cost.purchases.date')} type="date" disabled={locked()} value={props.contract.date} onWrite={(date) => change({ date })} />
        <Field label={t(props.contract.kind === 'order' ? 'cost.contracts.deliver' : 'cost.contracts.start')} type="date" disabled={locked()} value={props.contract.start} onWrite={(start) => change({ start })} />
        <Show when={props.contract.kind === 'contract'}>
          <Field label={t('cost.contracts.end')} type="date" disabled={locked()} value={props.contract.end} onWrite={(end) => change({ end })} />
        </Show>
        <PercentField on={props.on} field="vat" label={t('cost.contracts.vat')} disabled={locked()} value={props.contract.vat} onWrite={(vat) => change({ vat })} />
        <PercentField on={props.on} field="retention" label={t('cost.contracts.retention')} title={t('cost.contracts.retentionTitle')} disabled={locked()} value={props.contract.retention} onWrite={(retention) => change({ retention })} />
        <label>
          <span>{t('cost.contracts.days')}</span>
          <NumberField on={props.on} field="days" label={t('cost.contracts.days')} disabled={locked()} value={props.contract.days} empty={0} onWrite={(days) => change({ days: days! })} />
        </label>
        <NoteField value={props.contract.note} onWrite={(note) => change({ note })} />
      </div>
      <Show when={sameContractNumber(budget(), props.at, props.contract)}>
        <p class={edit.problem} data-testid="contract-same-number">
          {t('cost.contracts.sameNumber')}
        </p>
      </Show>
      <Show when={props.contract.start !== '' && props.contract.end !== '' && props.contract.end < props.contract.start}>
        <p class={edit.problem}>{t('cost.contracts.endsBefore')}</p>
      </Show>

      <Show when={props.contract.lines.length > 0} fallback={<p class={edit.hint}>{t('cost.contracts.noLines')}</p>}>
        <div class={styles.table} role="group" aria-label={t('cost.contracts.lines')} data-testid="contract-lines">
          <div class={`${styles.grid} ${styles.head}`} style={{ 'grid-template-columns': COLUMNS, 'min-width': '690px' }} aria-hidden="true">
            <span>{t('cost.colCode')}</span>
            <span>{t('cost.colSummary')}</span>
            <span>{t('cost.colUnit')}</span>
            <span class={orders.num}>{t('cost.colQuantity')}</span>
            <span class={orders.num}>{t('cost.colPrice')}</span>
            <span class={orders.num}>{t('cost.colAmount')}</span>
            <span />
          </div>
          <LineRows count={props.contract.lines.length}>
            {(i) => {
              const line = () => lineAt(i);
              return (
                <div role="listitem" data-testid="contract-line" data-line={i}>
                  <div class={styles.grid} style={{ 'grid-template-columns': COLUMNS, 'min-width': '690px' }}>
                    <LineCells line={line()} locked={locked()} on={props.on} onChange={(fields) => setLine(i, fields)} />
                    <Show when={!locked()} fallback={<span class={orders.num}>{priceText(line().price)}</span>}>
                      <NumberField on={props.on} field="price" label={t('cost.contracts.priceOf', { code: line().code || line().summary })} value={line().price} empty={0} onWrite={(price) => setLine(i, { price: price! })} />
                    </Show>
                    <span class={orders.num}>{money(lineAmount(budget(), line().quantity, line().price))}</span>
                    <button type="button" class="btn btn-ghost btn-xs" disabled={locked()} title={t('cost.purchases.removeLine')} aria-label={t('cost.purchases.removeLine')} onClick={() => change({ lines: props.contract.lines.filter((_, n) => n !== i) })}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <Show when={isStarted()}>
                    <p class={edit.hint} data-testid="contract-line-done">
                      {doneText(line().id)}
                    </p>
                  </Show>
                  <Show when={problems().get(line().id)}>
                    {(problem) => (
                      <p class={edit.problem} data-testid="contract-line-problem">
                        {problemText(problem())}
                      </p>
                    )}
                  </Show>
                </div>
              );
            }}
          </LineRows>
        </div>
      </Show>
      <Show when={!locked()} fallback={<p class={edit.hint}>{t('cost.contracts.locked')}</p>}>
        <LineAdder on={props.on} lines={props.contract.lines} named={lineIdsNamed(budget(), 'contracts', props.at)} onAdd={(lines) => change({ lines: [...props.contract.lines, ...lines.map((l) => ({ ...l, price: 0 }))] })} />
      </Show>

      <div class={orders.bar}>
        <dl class={orders.totals}>
          <Figure label={t('cost.contracts.base')} value={money(sums().base)} testid="contract-base" />
          <Figure label={t('cost.contracts.vatAmount', { percent: priceText(props.contract.vat) })} value={money(sums().vat)} />
          <Figure label={t('cost.contracts.total')} value={money(sums().total)} testid="contract-total" />
          <Show when={sums().retention !== 0}>
            <Figure label={t('cost.contracts.kept')} value={money(sums().retention)} />
          </Show>
          <Show when={used() > 0}>
            <Figure label={t('cost.contracts.invoiced')} title={t('cost.contracts.invoicedTitle')} value={money(progress().base.invoiced)} testid="contract-invoiced" />
            <Figure label={t('cost.contracts.paid')} value={money(progress().base.paid)} testid="contract-paid" />
            <Figure label={t('cost.contracts.left')} value={money(progress().base.left)} bad={progress().base.left < 0} testid="contract-left" />
          </Show>
          <Show when={expected().unknown < props.contract.lines.length}>
            <Figure
              label={t('cost.contracts.expected')}
              title={[t('cost.contracts.expectedTitle', { expected: money(expected().expected), agreed: money(expected().agreed) }), ...(expected().unknown > 0 ? [t('cost.contracts.unknown', { count: expected().unknown })] : []), ...(expected().withoutCost > 0 ? [t('cost.contracts.withoutCost', { count: expected().withoutCost })] : [])].join(' ')}
              value={`${signedMoney(expected().agreed - expected().expected, read())}${expected().withoutCost > 0 ? ' *' : ''}`}
              bad={expected().agreed > expected().expected}
              testid="contract-expected"
            />
          </Show>
        </dl>
      </div>
      <Show when={expected().withoutCost > 0}>
        <p class={edit.hint}>{t('cost.contracts.star')}</p>
      </Show>
      <div class={orders.bar}>
        <Show when={isAgreed(props.contract.status)}>
          <button type="button" class="btn btn-secondary btn-xs" title={t('cost.deliveries.fromContractTitle')} data-testid="contract-deliver" onClick={() => openDelivery(props.on, props.at)}>
            {t('cost.deliveries.create')}
          </button>
          <button type="button" class="btn btn-secondary btn-xs" title={t('cost.invoices.fromContractTitle')} data-testid="contract-invoice" onClick={() => openReceived(props.on, props.at)}>
            {t('cost.invoices.createReceived')}
          </button>
        </Show>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="contract-remove" disabled={used() > 0 || (locked() && props.contract.status !== 'cancelled')} onClick={() => props.on.put('contracts', props.at, null)}>
          <Trash2 size={12} />
          <span>{t(`cost.contracts.remove.${props.contract.kind}`)}</span>
        </button>
        <Show when={used() > 0}>
          <span class={edit.hint}>{t('cost.purchases.inUse', { count: used() })}</span>
        </Show>
      </div>
    </section>
  );
};
