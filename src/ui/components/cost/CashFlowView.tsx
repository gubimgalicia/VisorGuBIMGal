import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { extraOf } from '../../../domain/cost/budgetExtras';
import { cashFlow, cashTerms, type CashMovement } from '../../../domain/cost/cashFlow';
import { CASH, type CashTerms } from '../../../domain/cost/purchaseData';
import { supplierName } from '../../../domain/cost/purchases';
import type { Budget } from '../../../domain/cost/types';
import type { WorkResults } from '../../../domain/cost/workResults';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { formatDay, formatMonth, t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import { CashFlowChart } from './CashFlowChart';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { sourceText } from './costSources';
import { Field, Figure, NumberField, PercentField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const MONTHS = { 'grid-template-columns': 'minmax(130px, 1fr) repeat(4, 120px)', 'min-width': '640px' };
const MOVES = { 'grid-template-columns': '90px minmax(200px, 1fr) 100px 120px', 'min-width': '560px' };
/** In the place of a month: what nobody knows when it will be paid. */
const UNDATED = '';

/** What a movement is, as the user knows it. */
function moveText(budget: Budget, { kind, key }: CashMovement): string {
  const invoice = key === undefined ? undefined : extraOf(budget, 'invoices', key);
  if ((kind === 'invoice' || kind === 'retention') && invoice) {
    const name = [t(`cost.invoices.one.${invoice.kind}`, { number: invoice.number || t('cost.checks.noNumber') }), invoice.kind === 'issued' ? invoice.customer : supplierName(budget, invoice.supplier)].filter(Boolean).join(' · ');
    return kind === 'invoice' ? name : t('cost.cash.keptOf', { name });
  }
  if (kind === 'expense' && key !== undefined) {
    const { from, what } = sourceText(budget, { paper: 'expenses', key, line: '', amount: 0, delivered: false });
    return [from, what].filter(Boolean).join(' · ');
  }
  const contract = key === undefined ? undefined : extraOf(budget, 'contracts', key);
  const name = contract && [t(`cost.contracts.one.${contract.kind}`, { number: contract.number }), supplierName(budget, contract.supplier)].filter(Boolean).join(' · ');
  return [t(`cost.cash.kind.${kind}`), name].filter(Boolean).join(' · ');
}

/** What comes in and what goes out in each month, and what there is left. */
export const CashFlowView: Component<{ on: Purchases; results: WorkResults }> = (props) => {
  const budget = () => props.on.read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const today = todayIsoUtc();
  const [forecast, setForecast] = createSignal(true);
  const [showTerms, setShowTerms] = createSignal(false);
  const [chosen, setChosen] = createSignal<string | null>(null);
  const terms = () => cashTerms(budget());
  const flow = createMemo(() => cashFlow(props.on.read(), props.on.tools.certifications(), { today, plan: props.on.tools.planMonths(), forecast: forecast(), results: props.results }));
  const change = (fields: Partial<CashTerms>) => props.on.run({ do: 'extras', rows: [['cash', CASH, { ...terms(), ...fields }]] });
  const whole = (field: 'clientDays' | 'supplierDays' | 'guarantee', most: number) => (value: number | null) =>
    Number.isInteger(value) && value! >= 0 && value! <= most ? change({ [field]: value! }) : props.on.say(t('cost.cash.badCount', { most }));
  const undatedSum = (sign: 1 | -1) => flow().undated.reduce((sum, m) => (m.amount * sign > 0 ? sum + m.amount : sum), 0);
  const months = createMemo(() => new Map(flow().months.map((m) => [m.month, m])));
  const keys = createMemo(() => [...(flow().undated.length > 0 ? [UNDATED] : []), ...months().keys()], [], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const open = createMemo(() => {
    const at = chosen();
    if (at === null) return null;
    if (at === UNDATED) return flow().undated.length > 0 ? { at, movements: flow().undated } : null;
    const month = months().get(at);
    return month ? { at, movements: month.movements } : null;
  });
  const nameOf = (at: string) => (at === UNDATED ? t('cost.cash.undated') : formatMonth(`${at}-01`));
  const toggle = (at: string) => setChosen((now) => (now === at ? null : at));
  /** Without the plan and without an end, the rest of the work is in no month. */
  const isUnplaced = () => forecast() && flow().undated.some((m) => m.kind === 'cost' || m.kind === 'sale' || m.kind === 'contract');

  return (
    <>
      <div class={orders.bar}>
        <dl class={orders.totals}>
          <Figure label={t('cost.cash.now')} title={t('cost.cash.nowTitle')} value={money(flow().now)} bad={flow().now < 0} testid="cash-now" />
          <Figure label={t('cost.cash.lowest')} title={t('cost.cash.lowestTitle')} value={`${money(flow().lowest.balance)} · ${formatDay(flow().lowest.date)}`} bad={flow().lowest.balance < 0} testid="cash-lowest" />
          <Figure label={t('cost.cash.end')} title={t('cost.cash.endTitle')} value={money(flow().end)} bad={flow().end < 0} testid="cash-end" />
          <Show when={flow().late.out !== 0}>
            <Figure bad label={t('cost.cash.lateOut')} title={t('cost.cash.lateTitle')} value={money(-flow().late.out)} testid="cash-late-out" />
          </Show>
          <Show when={flow().late.in !== 0}>
            <Figure bad label={t('cost.cash.lateIn')} title={t('cost.cash.lateTitle')} value={money(flow().late.in)} testid="cash-late-in" />
          </Show>
        </dl>
      </div>
      <div class={orders.bar}>
        <label class={edit.check} title={t('cost.cash.forecastTitle')}>
          <input type="checkbox" checked={forecast()} data-testid="cash-forecast" onChange={(event) => setForecast(event.currentTarget.checked)} />
          <span>{t('cost.cash.forecast')}</span>
        </label>
        <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-expanded={showTerms()} data-testid="cash-terms" onClick={() => setShowTerms(!showTerms())}>
          {t('cost.cash.terms')}
        </button>
      </div>
      <div class={orders.form} data-lazy-scroll data-testid="cash-view">
        <Show when={showTerms()}>
          <div class={styles.fields} data-testid="cash-terms-form">
            <label title={t('cost.cash.openingTitle')}>
              <span>{t('cost.cash.opening')}</span>
              <NumberField on={props.on} field="opening" label={t('cost.cash.opening')} value={terms().opening} empty={0} onWrite={(opening) => change({ opening: opening! })} />
            </label>
            <Field label={t('cost.cash.endDate')} title={t('cost.cash.endDateTitle')} type="date" testid="cash-end-date" value={terms().end} onWrite={(end) => change({ end })} />
            <label title={t('cost.cash.clientDaysTitle')}>
              <span>{t('cost.cash.clientDays')}</span>
              <NumberField on={props.on} field="clientDays" label={t('cost.cash.clientDays')} value={terms().clientDays} empty={0} onWrite={whole('clientDays', 3650)} />
            </label>
            <label title={t('cost.cash.supplierDaysTitle')}>
              <span>{t('cost.cash.supplierDays')}</span>
              <NumberField on={props.on} field="supplierDays" label={t('cost.cash.supplierDays')} value={terms().supplierDays} empty={0} onWrite={whole('supplierDays', 3650)} />
            </label>
            <PercentField on={props.on} field="clientRetention" label={t('cost.cash.clientRetention')} value={terms().clientRetention} onWrite={(clientRetention) => change({ clientRetention })} />
            <label title={t('cost.cash.guaranteeTitle')}>
              <span>{t('cost.cash.guarantee')}</span>
              <NumberField on={props.on} field="guarantee" label={t('cost.cash.guarantee')} value={terms().guarantee} empty={0} onWrite={whole('guarantee', 600)} />
            </label>
            <PercentField on={props.on} field="costVat" label={t('cost.cash.costVat')} title={t('cost.cash.costVatTitle')} value={terms().costVat} onWrite={(costVat) => change({ costVat })} />
          </div>
        </Show>
        <Show when={isUnplaced()}>
          <p class={edit.problem} data-testid="cash-unplaced">
            {t(terms().end !== '' && terms().end < today ? 'cost.cash.endPast' : 'cost.cash.unplaced')}
          </p>
        </Show>
        <p class={edit.hint}>{[t('cost.cash.hint'), ...(forecast() && (props.results.items.get('')?.missing ?? 0) > 0 ? [t('cost.cash.missing', { count: props.results.items.get('')!.missing })] : [])].join(' ')}</p>
        <Show when={flow().months.length > 0}>
          <CashFlowChart months={flow().months} opening={flow().opening} today={today} budget={budget()} chosen={chosen()} onChoose={toggle} />
        </Show>
        <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.cash.byMonths')} data-testid="cash-table">
          <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={MONTHS} aria-hidden="true">
            <span>{t('cost.cash.month')}</span>
            <span class={orders.num}>{t('cost.cash.in')}</span>
            <span class={orders.num}>{t('cost.cash.out')}</span>
            <span class={orders.num}>{t('cost.cash.difference')}</span>
            <span class={orders.num}>{t('cost.cash.balance')}</span>
          </div>
          <Show when={keys().length > 0} fallback={<p class={edit.hint}>{t('cost.cash.none')}</p>}>
            <LazyRows items={keys()} rowPx={28}>
              {(at) => {
                const month = () => months().get(at);
                const sums = () => (at === UNDATED ? [undatedSum(1), undatedSum(-1)] : [month()?.in ?? 0, month()?.out ?? 0]);
                return (
                  <div role="listitem" class={`${styles.grid} ${styles.result}`} classList={{ [styles.chosen]: chosen() === at }} style={MONTHS} data-testid="cash-month" data-month={at}>
                    <button type="button" class={styles.choose} aria-pressed={chosen() === at} title={at === UNDATED ? t('cost.cash.undatedTitle') : undefined} onClick={() => toggle(at)}>
                      {nameOf(at)}
                      <Show when={month()?.forecast}>
                        <em class={styles.tag}>{t('cost.cash.isForecast')}</em>
                      </Show>
                    </button>
                    <span class={orders.num} data-column="in">{money(sums()[0])}</span>
                    <span class={orders.num} data-column="out">{money(sums()[1])}</span>
                    <span class={orders.num} data-column="difference">{money(sums()[0] + sums()[1])}</span>
                    <span class={orders.num} classList={{ [styles.bad]: (month()?.balance ?? 0) < 0 }} data-column="balance">
                      {month() ? money(month()!.balance) : '–'}
                    </span>
                  </div>
                );
              }}
            </LazyRows>
          </Show>
        </div>
        <Show when={open()}>
          {(month) => (
            <section class={styles.moves} data-lazy-scroll aria-label={nameOf(month().at)} data-testid="cash-moves">
              <strong>{nameOf(month().at)}</strong>
              <Show when={month().movements.length > 0} fallback={<p class={edit.hint}>{t('cost.cash.noMoves')}</p>}>
                <LazyRows items={month().movements} rowPx={28}>
                  {(move) => (
                    <div role="listitem" class={styles.grid} style={MOVES} data-testid="cash-move">
                      <span>{move.date === '' ? '–' : formatDay(move.date)}</span>
                      <span title={moveText(budget(), move)}>{moveText(budget(), move)}</span>
                      <span classList={{ [styles.bad]: move.state === 'late' }}>{t(`cost.cash.state.${move.state}`)}</span>
                      <span class={orders.num}>{money(move.amount)}</span>
                    </div>
                  )}
                </LazyRows>
              </Show>
            </section>
          )}
        </Show>
      </div>
    </>
  );
};
