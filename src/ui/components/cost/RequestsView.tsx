import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { contractsOfRequest, linesToContract } from '../../../domain/cost/contracts';
import type { PriceRequest, PurchaseLine, Quote } from '../../../domain/cost/purchaseData';
import { choosingAll, choosingLowest, compareQuotes, costsOfRequest, lineIdsNamed, namedBy, newQuote, nextKey, nextNumber, papersOf, requestSheet, supplierName, withLines, withQuote, type QuoteTotal } from '../../../domain/cost/purchases';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { t } from '../../i18n';
import { Check, FileSpreadsheet, Plus, Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { createPapers, Field, Figure, focusSoon, LineAdder, LineCells, LineRows, NoteField, NumberField, PaperList, priceText, signedMoney, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const EMPTY: PriceRequest = { number: '', title: '', date: '', due: '', note: '', lines: [], quotes: [], chosen: {} };
const NO_LINE: PurchaseLine = { id: '', kind: 'other', ref: null, code: '', unit: '', summary: '', quantity: 0 };
const QUOTE_COLUMNS = 'minmax(130px, 1fr) 110px 70px 120px 130px 130px 200px';

/** What is asked to several suppliers, what each one answers and whose price is taken. */
export const RequestsView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys, key } = createPapers(props.on, 'requests');
  const budget = () => props.on.read().budget;
  const create = () => {
    const next = nextKey(budget(), 'requests');
    const number = nextNumber(papersOf(budget(), 'requests').map(([, r]) => r.number));
    if (!props.on.put('requests', next, { ...EMPTY, number, date: todayIsoUtc() })) return;
    props.on.open('requests', next);
    focusSoon('request-title');
  };
  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="request-new" onClick={create}>
          <Plus size={12} />
          <span>{t('cost.requests.create')}</span>
        </button>
      </div>
      <PaperList label={t('cost.requests.title')} empty={t('cost.requests.none')} keys={keys()} current={key()} columns="50px minmax(120px, 1fr) 90px 90px 100px" testid="request" onChoose={(at) => props.on.open('requests', at)}>
        {(at) => {
          const one = () => papers().get(at) ?? EMPTY;
          return (
            <>
              <span>{one().number}</span>
              <span title={one().title}>{one().title || t('cost.purchases.untitled')}</span>
              <span>{one().date}</span>
              <span>{t('cost.requests.lineCount', { count: one().lines.length })}</span>
              <span>{t('cost.requests.answers', { given: one().quotes.filter((q) => Object.keys(q.prices).length > 0).length, asked: one().quotes.length })}</span>
            </>
          );
        }}
      </PaperList>
      <Show when={key()} keyed>
        {(at) => <Show when={papers().get(at)}>{(one) => <RequestForm on={props.on} at={at} request={one()} />}</Show>}
      </Show>
    </>
  );
};

const RequestForm: Component<{ on: Purchases; at: string; request: PriceRequest }> = (props) => {
  const read = () => props.on.read();
  const budget = () => read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const [asked, setAsked] = createSignal('');
  const [said, setSaid] = createSignal<string | null>(null);
  const comparison = createMemo(() => compareQuotes(read(), props.request, todayIsoUtc()));
  const put = (request: PriceRequest) => (setSaid(null), props.on.put('requests', props.at, request));
  const change = (fields: Partial<PriceRequest>) => put({ ...props.request, ...fields });
  const suppliers = createMemo(() => papersOf(budget(), 'suppliers'));
  const free = () => suppliers().filter(([key]) => !props.request.quotes.some((q) => q.supplier === key));
  const nameOf = (key: string) => supplierName(budget(), key) || t('cost.suppliers.unnamed');
  const lineAt = (i: number) => props.request.lines[i] ?? NO_LINE;
  const setLine = (i: number, fields: Partial<PurchaseLine>) => change({ lines: props.request.lines.map((l, n) => (n === i ? { ...l, ...fields } : l)) });
  const columns = () => `90px minmax(140px, 1fr) 50px 90px 90px ${props.request.quotes.map(() => '120px').join(' ')} 30px`;
  const width = () => `${560 + props.request.quotes.length * 128}px`;
  const ask = () => {
    if (asked() !== '' && change({ quotes: [...props.request.quotes, newQuote(asked())] })) setAsked('');
  };
  const setPrices = (quote: Quote, prices: Record<string, number>) => put(withQuote(props.request, quote.supplier, { ...quote, prices, date: quote.date || todayIsoUtc() }));
  const setPrice = (quote: Quote, id: string, price: number | null) => {
    const { [id]: _, ...rest } = quote.prices;
    setPrices(quote, price === null ? rest : { ...rest, [id]: price });
  };
  const pasteFrom = (quote: Quote, at: number, values: Array<number | null>) => {
    const { lines } = props.request;
    if (at + values.length > lines.length) return props.on.say(t('cost.requests.tooMany', { count: values.length, left: lines.length - at }));
    const pasted = values.flatMap((value, i) => (value === null ? [] : [[lines[at + i].id, value] as const]));
    setPrices(quote, { ...quote.prices, ...Object.fromEntries(pasted) });
  };
  const choose = (id: string, supplier: string) => {
    const { [id]: now, ...rest } = props.request.chosen;
    change({ chosen: now === supplier ? rest : { ...rest, [id]: supplier } });
  };
  const costs = createMemo(() => costsOfRequest(read(), props.request));
  const writeCosts = () => {
    const found = costs();
    if (!found || !props.on.run(found.change)) return;
    setSaid([t('cost.requests.costsWritten', { count: found.count }), ...(found.left > 0 ? [t('cost.requests.costsLeft', { count: found.left })] : []), ...(found.twice > 0 ? [t('cost.requests.costsTwice', { count: found.twice })] : [])].join(' '));
  };
  const toContract = createMemo(() => linesToContract(budget(), props.at, props.request));
  const makeContracts = () => {
    const made = contractsOfRequest(budget(), props.at, props.request, todayIsoUtc());
    if (made.length > 0 && props.on.run({ do: 'extras', rows: made.map(([key, contract]): ExtraRow => ['contracts', key, contract]) })) props.on.open('contracts', made[0][0]);
  };
  const used = () => namedBy(budget(), 'requests', props.at);
  const save = async () => {
    const { number, title } = props.request;
    try {
      const content = await requestSheet(budget(), props.request, {
        sheet: t('cost.requests.sheet'), code: t('cost.colCode'), summary: t('cost.colSummary'), text: t('cost.requests.text'), unit: t('cost.colUnit'),
        quantity: t('cost.colQuantity'), price: t('cost.colPrice'), amount: t('cost.colAmount'), total: t('cost.requests.sheetTotal')
      });
      await props.on.tools.saveFile?.({
        defaultName: `${[t('cost.requests.sheet'), number, title].filter(Boolean).join(' ').replace(/[\\/:*?"<>|]+/g, '-')}.xlsx`,
        content,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.reports.xlsxFilterName'),
        extensions: ['xlsx']
      });
    } catch (err) {
      console.error('Price request:', err);
      props.on.say(t('cost.purchases.notSaved'));
    }
  };

  return (
    <section class={orders.form} data-lazy-scroll aria-label={t('cost.requests.one', { number: props.request.number })} data-testid="request-form">
      <div class={styles.fields}>
        <Field label={t('cost.purchases.number')} testid="request-number" value={props.request.number} onWrite={(number) => change({ number })} />
        <Field wide label={t('cost.purchases.name')} testid="request-title" value={props.request.title} onWrite={(title) => change({ title })} />
        <Field label={t('cost.purchases.date')} type="date" value={props.request.date} onWrite={(date) => change({ date })} />
        <Field label={t('cost.requests.due')} type="date" value={props.request.due} onWrite={(due) => change({ due })} />
        <NoteField value={props.request.note} onWrite={(note) => change({ note })} />
      </div>

      <div class={orders.bar}>
        <select class="select" aria-label={t('cost.requests.supplier')} data-testid="request-supplier" value={asked()} onChange={(event) => setAsked(event.currentTarget.value)}>
          <option value="">{t('cost.requests.supplier')}</option>
          <For each={free()}>{([key]) => <option value={key}>{nameOf(key)}</option>}</For>
        </select>
        <button type="button" class="btn btn-secondary btn-xs" disabled={asked() === ''} data-testid="request-ask" onClick={ask}>
          <Plus size={12} />
          <span>{t('cost.requests.ask')}</span>
        </button>
        <Show when={suppliers().length === 0}>
          <button type="button" class="btn btn-ghost btn-xs" onClick={() => props.on.open('suppliers', null)}>
            {t('cost.requests.noSuppliers')}
          </button>
        </Show>
        <button type="button" class="btn btn-secondary btn-xs" title={t('cost.requests.saveTitle')} disabled={props.request.lines.length === 0} data-testid="request-save" onClick={() => void save()}>
          <FileSpreadsheet size={12} />
          <span>{t('cost.requests.save')}</span>
        </button>
      </div>

      <Show when={props.request.quotes.length > 0}>
        <div class={styles.table} role="list" aria-label={t('cost.requests.compared')} data-testid="request-quotes">
          <div class={`${styles.grid} ${styles.head}`} style={{ 'grid-template-columns': QUOTE_COLUMNS, 'min-width': '920px' }} aria-hidden="true">
            <span>{t('cost.suppliers.one')}</span>
            <span class={orders.num}>{t('cost.colAmount')}</span>
            <span class={orders.num}>{t('cost.requests.rank')}</span>
            <span class={orders.num} title={t('cost.requests.differenceTitle')}>{t('cost.requests.difference')}</span>
            <span>{t('cost.purchases.date')}</span>
            <span>{t('cost.requests.until')}</span>
            <span />
          </div>
          <For each={props.request.quotes.map((q) => q.supplier)}>
            {(supplier, i) => {
              const quote = () => props.request.quotes.find((q) => q.supplier === supplier) ?? newQuote(supplier);
              const total = (): QuoteTotal | undefined => comparison().quotes[i()];
              const set = (fields: Partial<Quote>) => put(withQuote(props.request, supplier, { ...quote(), ...fields }));
              return (
                <div role="listitem" data-testid="request-quote" data-supplier={supplier}>
                  <div class={styles.grid} style={{ 'grid-template-columns': QUOTE_COLUMNS, 'min-width': '920px' }}>
                    <span title={nameOf(supplier)}>{nameOf(supplier)}</span>
                    <span class={orders.num} data-testid="request-quote-total">{money(total()?.total ?? 0)}</span>
                    <span class={orders.num} data-testid="request-quote-rank">{total()?.rank ?? '–'}</span>
                    <span class={orders.num}>{total()?.difference == null ? '–' : signedMoney(total()!.difference!, read())}</span>
                    <input type="date" class="input" aria-label={t('cost.requests.dateOf', { name: nameOf(supplier) })} value={quote().date} onChange={(event) => set({ date: event.currentTarget.value })} />
                    <input type="date" class="input" aria-label={t('cost.requests.untilOf', { name: nameOf(supplier) })} value={quote().until} onChange={(event) => set({ until: event.currentTarget.value })} />
                    <div class={styles.offer}>
                      <button type="button" class="btn btn-secondary btn-xs" disabled={Object.keys(quote().prices).length === 0} data-testid="request-choose-all" onClick={() => put(choosingAll(props.request, supplier))}>
                        {t('cost.requests.chooseAll')}
                      </button>
                      <button type="button" class="btn btn-ghost btn-xs" title={t('cost.requests.removeQuote', { name: nameOf(supplier) })} aria-label={t('cost.requests.removeQuote', { name: nameOf(supplier) })} onClick={() => put(withQuote(props.request, supplier, null))}>
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <Show when={total() && Object.keys(quote().prices).length > 0 && (total()!.missing > 0 || total()!.zeros > 0 || total()!.expired)}>
                    <p class={edit.problem} data-testid="request-quote-problem">
                      {[
                        ...(total()!.missing > 0 ? [t('cost.requests.missing', { count: total()!.missing })] : []),
                        ...(total()!.zeros > 0 ? [t('cost.requests.zeros', { count: total()!.zeros })] : []),
                        ...(total()!.expired ? [t('cost.requests.expired')] : [])
                      ].join(' ')}
                    </p>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={props.request.lines.length > 0} fallback={<p class={edit.hint}>{t('cost.requests.noLines')}</p>}>
        <div class={styles.table} role="group" aria-label={t('cost.requests.lines')} data-testid="request-lines">
          <div class={`${styles.grid} ${styles.head}`} style={{ 'grid-template-columns': columns(), 'min-width': width() }} aria-hidden="true">
            <span>{t('cost.colCode')}</span>
            <span>{t('cost.colSummary')}</span>
            <span>{t('cost.colUnit')}</span>
            <span class={orders.num}>{t('cost.colQuantity')}</span>
            <span class={orders.num} title={t('cost.requests.expectedTitle')}>{t('cost.requests.expected')}</span>
            <For each={props.request.quotes}>{(q) => <span title={nameOf(q.supplier)}>{nameOf(q.supplier)}</span>}</For>
            <span />
          </div>
          <LineRows count={props.request.lines.length}>
            {(i) => {
              const line = () => lineAt(i);
              const expected = () => comparison().expected.get(line().id);
              return (
                <div role="listitem" data-testid="request-line" data-line={i}>
                  <div class={styles.grid} style={{ 'grid-template-columns': columns(), 'min-width': width() }}>
                    <LineCells line={line()} locked={false} on={props.on} onChange={(fields) => setLine(i, fields)} />
                    <span class={orders.num} title={expected() ? t(`cost.requests.from.${expected()!.from}`) : undefined}>
                      {expected() ? `${priceText(expected()!.price)}${expected()!.from === 'budget' ? ' *' : ''}` : '–'}
                    </span>
                    <For each={props.request.quotes.map((q) => q.supplier)}>
                      {(supplier) => {
                        const quote = () => props.request.quotes.find((q) => q.supplier === supplier) ?? newQuote(supplier);
                        const price = () => (Object.hasOwn(quote().prices, line().id) ? quote().prices[line().id] : null);
                        const label = () => ({ code: line().code || line().summary, name: nameOf(supplier) });
                        return (
                          <div class={`${styles.offer} ${comparison().lowest.get(line().id)?.includes(supplier) ? styles.low : ''}`} data-supplier={supplier}>
                            <NumberField on={props.on} field="price" label={t('cost.requests.priceOf', label())} value={price()} empty={null} onWrite={(value) => setPrice(quote(), line().id, value)} onPasteColumn={(values) => pasteFrom(quote(), i, values)} />
                            <button type="button" class="btn btn-ghost btn-xs" disabled={price() === null} aria-pressed={props.request.chosen[line().id] === supplier} title={t('cost.requests.choose', label())} aria-label={t('cost.requests.choose', label())} data-testid="request-choose" onClick={() => choose(line().id, supplier)}>
                              <Check size={12} />
                            </button>
                          </div>
                        );
                      }}
                    </For>
                    <button type="button" class="btn btn-ghost btn-xs" title={t('cost.purchases.removeLine')} aria-label={t('cost.purchases.removeLine')} onClick={() => put(withLines(props.request, props.request.lines.filter((_, n) => n !== i)))}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <Show when={line().kind !== 'other' && line().ref === null}>
                    <p class={edit.problem}>{t('cost.purchases.gone')}</p>
                  </Show>
                </div>
              );
            }}
          </LineRows>
        </div>
        <p class={edit.hint}>{t('cost.requests.star')}</p>
      </Show>
      <LineAdder on={props.on} lines={props.request.lines} named={lineIdsNamed(budget(), 'requests', props.at)} onAdd={(lines) => change({ lines: [...props.request.lines, ...lines] })} />

      <Show when={props.request.quotes.length > 0 && props.request.lines.length > 0}>
        <div class={orders.bar}>
          <dl class={orders.totals}>
            <Figure label={t('cost.requests.best')} title={t('cost.requests.bestTitle')} value={money(comparison().best.total)} testid="request-best" />
            <Figure label={t('cost.requests.chosen')} value={money(comparison().chosen.total)} testid="request-chosen" />
          </dl>
          <Show when={comparison().chosen.left > 0}>
            <span class={edit.hint}>{t('cost.requests.left', { count: comparison().chosen.left })}</span>
          </Show>
          <button type="button" class="btn btn-secondary btn-xs" data-testid="request-choose-lowest" onClick={() => put(choosingLowest(props.request, comparison()))}>
            {t('cost.requests.chooseLowest')}
          </button>
          <button type="button" class="btn btn-secondary btn-xs" disabled={costs() === null} title={t('cost.requests.toCostsTitle')} data-testid="request-costs" onClick={writeCosts}>
            {t('cost.requests.toCosts')}
          </button>
          <button type="button" class="btn btn-primary btn-xs" disabled={toContract() === 0} title={t('cost.requests.toContractsTitle')} data-testid="request-contracts" onClick={makeContracts}>
            {t('cost.requests.toContracts')}
          </button>
        </div>
      </Show>
      <p role="status" class={edit.said} data-testid="request-said">
        {said()}
      </p>
      <div class={orders.bar}>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="request-remove" disabled={used() > 0} onClick={() => props.on.put('requests', props.at, null)}>
          <Trash2 size={12} />
          <span>{t('cost.requests.remove')}</span>
        </button>
        <Show when={used() > 0}>
          <span class={edit.hint}>{t('cost.purchases.inUse', { count: used() })}</span>
        </Show>
      </div>
    </section>
  );
};
