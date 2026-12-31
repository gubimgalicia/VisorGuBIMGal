import { createMemo, createSignal, For, Index, Show, type Component } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import { findItem, titleOf } from '../../../domain/cost/budgetRows';
import {
  acopiosBalance,
  isCertificationClosed,
  type Certification,
  type MaterialOnSite
} from '../../../domain/cost/certification';
import type { QuantityComparisonResult } from '../../../domain/cost/compareQuantities';
import {
  computeFinalCostForecast,
  prepareNewPriceClip,
  type ForecastDataSource
} from '../../../domain/cost/costForecast';
import type { BudgetChange, EditRefusal } from '../../../domain/cost/editBudget';
import { roundTo } from '../../../domain/cost/measurement';
import type { Budget, BudgetItem } from '../../../domain/cost/types';
import type { EarnedValue } from '../../../domain/schedule4d/earnedValue';
import { formatFixed, getIntlLocale, t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import { formatIndex, formatMoney, formatPlain, parseAmount } from './costFormat';
import { Modal } from './EditDialogs';
import styles from './CertificationClosingTools.module.css';

const fmtQty = (v: number) => formatFixed(v, 3, { decimalStyle: 'locale' });

const SOURCE_LABEL_KEY: Record<ForecastDataSource, 'costTools.closing.sourceBudget' | 'costTools.closing.sourceCertification' | 'costTools.closing.sourceModelComparison' | 'costTools.closing.sourceNewPrice' | 'costTools.closing.sourceEarnedValue'> = {
  budget: 'costTools.closing.sourceBudget',
  certification: 'costTools.closing.sourceCertification',
  modelComparison: 'costTools.closing.sourceModelComparison',
  newPrice: 'costTools.closing.sourceNewPrice',
  earnedValue: 'costTools.closing.sourceEarnedValue'
};

const number = (text: string): number => parseAmount(text, getIntlLocale()) ?? NaN;

/** Confirmation modal for reopening the last closed certification. */
export const ReopenConfirmDialog: Component<{
  number: number;
  onConfirm: () => void;
  onCancel: () => void;
}> = (props) => (
  <Modal
    title={t('costTools.closing.reopenConfirmTitle', { number: props.number })}
    testid="reopen-confirm-dialog"
    onClose={props.onCancel}
    footer={
      <>
        <button type="button" class="btn btn-secondary btn-sm" data-autofocus onClick={() => props.onCancel()}>
          {t('costTools.closing.cancelBtn')}
        </button>
        <button type="button" class="btn btn-primary btn-sm" data-testid="reopen-confirm-btn" onClick={() => props.onConfirm()}>
          {t('costTools.closing.reopenConfirmBtn')}
        </button>
      </>
    }
  >
    <p class={styles.note}>{t('costTools.closing.reopenConfirmBody')}</p>
  </Modal>
);

/** A line of the breakdown while it is typed. */
interface ResourceDraft {
  code: string;
  unit: string;
  summary: string;
  type: '1' | '2' | '3';
  yield: string;
  price: string;
}

type ResourceField = Exclude<keyof ResourceDraft, 'type'>;
const FIELD = { code: 'code', unit: 'unit', summary: 'summary', yield: 'yield', price: 'price' } as const satisfies Record<ResourceField, ResourceField>;
const modeOf = (key: ResourceField) => (key === 'yield' || key === 'price' ? 'decimal' : undefined);

/** Modal form to insert a new contradictory price into the budget via `store.edit`. */
export const NewPriceDialog: Component<{
  budget: Budget;
  certificationNumber: number;
  certificationDate: string;
  onEdit: (change: BudgetChange) => EditRefusal | null;
  onClose: () => void;
}> = (props) => {
  const chapters = createMemo(() => {
    const found: Array<{ item: BudgetItem; level: number }> = [];
    const visit = (item: BudgetItem, level: number) => {
      for (const child of item.children) {
        if (!child.chapter) continue;
        found.push({ item: child, level });
        visit(child, level + 1);
      }
    };
    visit(props.budget.root, 0);
    return found;
  });
  const [chapterId, setChapterId] = createSignal(chapters()[0]?.item.id ?? '');
  const [code, setCode] = createSignal(`PC${String(props.certificationNumber).padStart(2, '0')}.01`);
  const [unit, setUnit] = createSignal('u');
  const [summary, setSummary] = createSignal('');
  const [price, setPrice] = createSignal('');
  const [qty, setQty] = createSignal('1');
  const [breakdown, setBreakdown] = createSignal<ResourceDraft[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const change = (at: number, part: Partial<ResourceDraft>) => setBreakdown((all) => all.map((row, i) => (i === at ? { ...row, ...part } : row)));

  const submit = (event: Event) => {
    event.preventDefault();
    const refused = (reason: EditRefusal) => setError(t(`cost.edit.no.${reason}`));
    // Without a price, it is what its breakdown adds up to.
    const typed = price().trim() === '' && breakdown().length > 0 ? null : number(price());
    const prepared = prepareNewPriceClip({
      code: code(),
      unit: unit(),
      summary: summary() || code(),
      price: typed,
      quantity: number(qty()),
      certificationNumber: props.certificationNumber,
      date: props.certificationDate,
      breakdown: breakdown().map((row) => ({ ...row, yield: number(row.yield), price: number(row.price) }))
    });
    if ('error' in prepared) return refused(prepared.error);
    const parent = findItem(props.budget.root, chapterId()) ?? props.budget.root;
    const refusal = props.onEdit({
      do: 'insert',
      parent: parent.id,
      at: parent.children.length,
      clip: prepared.clip,
      conflict: 'rename',
      ...(typed === null ? {} : { price: typed })
    });
    if (refusal) return refused(refusal);
    props.onClose();
  };
  const formId = 'new-price-form';

  return (
    <Modal
      title={t('costTools.closing.newPriceTitle', { number: props.certificationNumber })}
      testid="new-price-dialog"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onClose()}>
            {t('costTools.closing.cancelBtn')}
          </button>
          <button type="submit" form={formId} class="btn btn-primary btn-sm" data-testid="new-price-submit">
            {t('costTools.closing.newPriceInsertBtn')}
          </button>
        </>
      }
    >
      <form id={formId} class={styles.form} onSubmit={submit}>
        <div class={styles.grid}>
          <Show when={chapters().length > 0}>
            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.closing.newPriceChapter')}</span>
              <select class="select" data-testid="new-price-chapter" value={chapterId()} onChange={(e) => setChapterId(e.currentTarget.value)}>
                <For each={chapters()}>
                  {({ item, level }) => <option value={item.id} selected={item.id === chapterId()}>{'\u00a0'.repeat(level * 3)}{item.code} · {titleOf(props.budget, item.concept) || item.code}</option>}
                </For>
              </select>
            </label>
          </Show>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.closing.newPriceCode')}</span>
            <input type="text" class="input" data-testid="new-price-code" value={code()} onInput={(e) => setCode(e.currentTarget.value)} />
          </label>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.closing.newPriceUnit')}</span>
            <input type="text" class="input" data-testid="new-price-unit" value={unit()} onInput={(e) => setUnit(e.currentTarget.value)} />
          </label>
        </div>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.closing.newPriceSummary')}</span>
          <input type="text" class="input" data-autofocus data-testid="new-price-summary" value={summary()} onInput={(e) => setSummary(e.currentTarget.value)} />
        </label>
        <div class={styles.grid}>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.closing.newPricePrice')}</span>
            <input type="text" inputmode="decimal" class="input" data-testid="new-price-price" value={price()} onInput={(e) => setPrice(e.currentTarget.value)} />
          </label>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.closing.newPriceQty')}</span>
            <input type="text" inputmode="decimal" class="input" data-testid="new-price-qty" value={qty()} onInput={(e) => setQty(e.currentTarget.value)} />
          </label>
        </div>
        <p class={styles.note}>{t('costTools.closing.newPriceHint')}</p>
        <div class={styles.bar}>
          <span class={styles.label}>{t('costTools.closing.newPriceBreakdownHeading')}</span>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="new-price-add-res"
            onClick={() => setBreakdown((all) => [...all, { code: `R${all.length + 1}`, unit: 'u', summary: '', type: '3', yield: '1', price: '' }])}
          >
            <Plus size={12} />
            <span>{t('costTools.closing.newPriceAddResBtn')}</span>
          </button>
        </div>
        {/* By place: a row is another object with each letter, and the field has to go on being the same. */}
        <Index each={breakdown()}>
          {(row, at) => {
            const field = (key: ResourceField, label: string) => (
              <input
                type="text"
                inputmode={modeOf(key)}
                class="input"
                placeholder={label}
                aria-label={label}
                data-testid={`new-price-res-${key}`}
                value={row()[key]}
                onInput={(e) => change(at, { [key]: e.currentTarget.value })}
              />
            );
            return (
              <div class={styles.resource} data-testid="new-price-res">
                {field(FIELD.code, t('costTools.closing.newPriceResCode'))}
                <select class="select" aria-label={t('costTools.closing.newPriceResType')} value={row().type} onChange={(e) => change(at, { type: e.currentTarget.value as ResourceDraft['type'] })}>
                  <option value="1">{t('costTools.reports.doc.resLabour')}</option>
                  <option value="2">{t('costTools.reports.doc.resMachinery')}</option>
                  <option value="3">{t('costTools.reports.doc.resMaterials')}</option>
                </select>
                {field(FIELD.summary, t('costTools.closing.newPriceResSummary'))}
                {field(FIELD.unit, t('costTools.closing.newPriceUnit'))}
                {field(FIELD.yield, t('costTools.closing.newPriceResYield'))}
                {field(FIELD.price, t('costTools.closing.newPriceResPrice'))}
                <button
                  type="button"
                  class="btn btn-ghost btn-icon"
                  aria-label={t('costTools.closing.newPriceResRemove')}
                  onClick={() => setBreakdown((all) => all.filter((_, i) => i !== at))}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            );
          }}
        </Index>
        <Show when={error()}>
          {(msg) => <div class={styles.err} role="alert" data-testid="new-price-error">{msg()}</div>}
        </Show>
      </form>
    </Modal>
  );
};

type MaterialText = 'code' | 'description' | 'unit';
type MaterialFigure = 'deliveredQty' | 'usedQty' | 'unitPrice';
const MATERIAL = {
  code: 'code', description: 'description', unit: 'unit', delivered: 'deliveredQty', used: 'usedQty', price: 'unitPrice'
} as const satisfies Record<string, MaterialText | MaterialFigure>;

/** Materials on site ("acopios") editor for the active certification; read-only when closed. */
export const AcopiosView: Component<{
  budget: Budget;
  certification: Certification;
  previous?: Certification | null;
  onChange: (next: Certification) => void;
  /** What was not taken as it was written. Null when it was. */
  onSay?: (text: string | null) => void;
}> = (props) => {
  const closed = () => isCertificationClosed(props.certification);
  const items = () => props.certification.materialsOnSite ?? [];
  const amtDec = () => props.budget.decimals.amount;
  const money = (v: number) => formatMoney(v, props.budget);
  const cumBalance = createMemo(() => acopiosBalance(items(), amtDec()));
  const prevBalance = createMemo(() => acopiosBalance(props.previous?.materialsOnSite, amtDec()));
  const periodBalance = createMemo(() => roundTo(cumBalance() - prevBalance(), amtDec()));

  const updateList = (nextList: MaterialOnSite[]) => {
    if (closed()) return;
    props.onChange({
      ...props.certification,
      materialsOnSite: nextList.length > 0 ? nextList : undefined
    });
  };

  const addEntry = () => {
    const id = `acopio-${Date.now()}-${items().length + 1}`;
    updateList([
      ...items(),
      { id, code: `AC${String(items().length + 1).padStart(2, '0')}`, description: '', unit: 'u', deliveredQty: 0, usedQty: 0, unitPrice: 0 }
    ]);
  };

  const patch = (id: string, p: Partial<MaterialOnSite>) => {
    updateList(items().map((m) => (m.id === id ? { ...m, ...p } : m)));
  };

  return (
    <div class={styles.wrap} data-testid="acopios-view">
      <div class={styles.bar}>
        <span class={`${styles.chip} ${styles.chipAccent}`} data-testid="acopios-balance">
          {t('costTools.closing.acopiosSummary', { amount: money(cumBalance()), period: money(periodBalance()) })}
        </span>
        <Show when={!closed()}>
          <button type="button" class="btn btn-primary btn-xs" data-testid="acopios-add-btn" onClick={addEntry}>
            <Plus size={12} />
            <span>{t('costTools.closing.acopiosAddBtn')}</span>
          </button>
        </Show>
      </div>
      <div class={styles.tableWrap}>
        <Show when={items().length > 0} fallback={<div class={styles.empty}>{t('costTools.closing.acopiosEmpty')}</div>}>
          <table class={styles.table}>
            <thead>
              <tr>
                <th>{t('costTools.closing.acopiosColCode')}</th>
                <th>{t('costTools.closing.acopiosColDesc')}</th>
                <th>{t('costTools.closing.acopiosColUnit')}</th>
                <th class={styles.num}>{t('costTools.closing.acopiosColDelivered')}</th>
                <th class={styles.num}>{t('costTools.closing.acopiosColUsed')}</th>
                <th class={styles.num}>{t('costTools.closing.acopiosColRemaining')}</th>
                <th class={styles.num}>{t('costTools.closing.acopiosColPrice')}</th>
                <th class={styles.num}>{t('costTools.closing.acopiosColAmount')}</th>
                <Show when={!closed()}><th /></Show>
              </tr>
            </thead>
            <tbody>
              {/* By place: an entry is another object with each change, and the field has to go on being the same. */}
              <Index each={items()}>
                {(m) => {
                  const rem = () => Math.max(0, roundTo(m().deliveredQty - m().usedQty, 6));
                  const amt = () => roundTo(rem() * m().unitPrice, amtDec());
                  const text = (key: MaterialText, width: string, label: string) => (
                    <input
                      type="text"
                      class={`input ${width}`}
                      aria-label={label}
                      data-testid={`acopio-${key}`}
                      disabled={closed()}
                      value={m()[key]}
                      onChange={(e) => patch(m().id, { [key]: e.currentTarget.value })}
                    />
                  );
                  const figure = (key: MaterialFigure, label: string) => (
                    <input
                      type="text"
                      inputmode="decimal"
                      class={`input ${styles.numInput}`}
                      aria-label={label}
                      data-testid={`acopio-${key}`}
                      disabled={closed()}
                      value={formatPlain(m()[key])}
                      onChange={(e) => {
                        const typed = e.currentTarget.value;
                        const value = number(typed);
                        const taken = Number.isFinite(value) && (key === MATERIAL.price || value >= 0);
                        props.onSay?.(taken ? null : t('cost.edit.notNumber', { text: typed }));
                        if (taken) patch(m().id, { [key]: value });
                        e.currentTarget.value = formatPlain(m()[key]);
                      }}
                    />
                  );
                  return (
                    <tr data-testid="acopio-row">
                      <td>{text(MATERIAL.code, styles.smallInput, t('costTools.closing.acopiosColCode'))}</td>
                      <td>{text(MATERIAL.description, styles.textInput, t('costTools.closing.acopiosColDesc'))}</td>
                      <td>{text(MATERIAL.unit, styles.smallInput, t('costTools.closing.acopiosColUnit'))}</td>
                      <td class={styles.num}>{figure(MATERIAL.delivered, t('costTools.closing.acopiosColDelivered'))}</td>
                      <td class={styles.num}>{figure(MATERIAL.used, t('costTools.closing.acopiosColUsed'))}</td>
                      <td class={styles.num}>{fmtQty(rem())}</td>
                      <td class={styles.num}>{figure(MATERIAL.price, t('costTools.closing.acopiosColPrice'))}</td>
                      <td class={styles.num}>{money(amt())}</td>
                      <Show when={!closed()}>
                        <td>
                          <button
                            type="button"
                            class="btn btn-ghost btn-icon"
                            aria-label={t('costTools.closing.acopiosDelete')}
                            onClick={() => updateList(items().filter((x) => x.id !== m().id))}
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </Show>
                    </tr>
                  );
                }}
              </Index>
            </tbody>
          </table>
        </Show>
      </div>
    </div>
  );
};

/** Final cost forecast panel per item and in total, with data provenance and earned-value EAC when available. */
export const FinalForecastView: Component<{
  budget: Budget;
  amounts: BudgetAmounts;
  certification?: Certification | null;
  comparison?: QuantityComparisonResult | null;
  earnedValue?: EarnedValue | null;
  onSelectItem?: (id: string) => void;
}> = (props) => {
  const forecast = createMemo(() =>
    computeFinalCostForecast(props.budget, props.amounts, {
      certification: props.certification ?? null,
      comparison: props.comparison ?? null,
      earnedValue: props.earnedValue ?? null
    })
  );
  const money = (v: number) => formatMoney(v, props.budget);
  const sourceLabels = (list: readonly ForecastDataSource[]) =>
    list.map((s) => t(SOURCE_LABEL_KEY[s])).join(', ');

  return (
    <div class={styles.wrap} data-testid="forecast-view">
      <div class={styles.bar}>
        <span class={styles.chip}>{t('costTools.closing.forecastApproved', { amount: money(forecast().approvedBudgetPem) })}</span>
        <Show when={forecast().newPricesPem !== 0}>
          <span class={`${styles.chip} ${styles.chipWarn}`}>
            {t('costTools.closing.forecastNewPrices', { amount: money(forecast().newPricesPem) })}
          </span>
        </Show>
        <Show when={forecast().certifiedPem !== null}>
          <span class={styles.chip}>{t('costTools.closing.forecastCertified', { amount: money(forecast().certifiedPem!) })}</span>
        </Show>
        <span class={styles.chip}>{t('costTools.closing.forecastRemaining', { amount: money(forecast().remainingPem) })}</span>
        <span class={`${styles.chip} ${styles.chipAccent}`} data-testid="forecast-final-pem">
          {t('costTools.closing.forecastFinal', { amount: money(forecast().forecastPem) })}
        </span>
        <span class={`${styles.chip} ${forecast().deviationVsApproved !== 0 ? styles.chipWarn : ''}`} data-testid="forecast-deviation">
          {t('costTools.closing.forecastDeviation', { amount: money(forecast().deviationVsApproved) })}
        </span>
        <span class={styles.chip}>{t('costTools.closing.forecastWithVat', { amount: money(forecast().forecastTotal) })}</span>
      </div>

      <div class={styles.bar}>
        <Show
          when={forecast().evEac}
          fallback={<span class={styles.note} data-testid="forecast-no-eac">{t('costTools.closing.forecastEacNoData')}</span>}
        >
          {(eac) => (
            <span class={`${styles.chip} ${styles.chipAccent}`} data-testid="forecast-eac">
              {t('costTools.closing.forecastEac', {
                cpi: formatIndex(eac().cpi),
                amount: money(eac().eac)
              })}
            </span>
          )}
        </Show>
        <span class={styles.note} data-testid="forecast-sources">
          {t('costTools.closing.forecastSourcesLabel', { sources: sourceLabels(forecast().sources) })}
        </span>
      </div>

      <div class={styles.tableWrap} data-lazy-scroll>
        <div class={`${styles.forecastRow} ${styles.forecastHead}`}>
          <span>{t('costTools.closing.forecastColCode')}</span>
          <span>{t('costTools.closing.forecastColItem')}</span>
          <span class={styles.num}>{t('costTools.closing.forecastColBudget')}</span>
          <span class={styles.num}>{t('costTools.closing.forecastColCertified')}</span>
          <span class={styles.num}>{t('costTools.closing.forecastColRemaining')}</span>
          <span class={styles.num}>{t('costTools.closing.forecastColForecast')}</span>
          <span class={styles.num}>{t('costTools.closing.forecastColDeviation')}</span>
          <span>{t('costTools.closing.forecastColSources')}</span>
        </div>
        <LazyRows items={forecast().rows} rowPx={27}>
          {(r) => (
            <div role="listitem" class={styles.forecastRow} data-testid="forecast-row" onClick={() => !r.gone && props.onSelectItem?.(r.itemId)}>
              <span title={r.code}>{r.code}</span>
              <span class={styles.forecastName}>
                <button type="button" class={styles.forecastItem} title={r.summary}>
                  {r.summary}
                </button>
                <Show when={r.isOverCertified}>
                  <span class={styles.chipWarn}>{t('costTools.closing.overCertifiedTag')}</span>
                </Show>
              </span>
              <span class={styles.num}>{money(r.budgetAmount)}</span>
              <span class={styles.num}>{r.certifiedAmount !== null ? money(r.certifiedAmount) : t('costTools.closing.noData')}</span>
              <span class={styles.num}>{money(r.remainingAmount)}</span>
              <span class={styles.num}>{money(r.forecastAmount)}</span>
              <span class={styles.num}>{money(r.deviation)}</span>
              <span title={sourceLabels(r.sources)}>{sourceLabels(r.sources)}</span>
            </div>
          )}
        </LazyRows>
      </div>
    </div>
  );
};
