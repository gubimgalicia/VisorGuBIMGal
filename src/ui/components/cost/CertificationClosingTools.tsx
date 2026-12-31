import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import { titleOf } from '../../../domain/cost/budgetRows';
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
  type ForecastDataSource,
  type NewPriceBreakdownInput
} from '../../../domain/cost/costForecast';
import type { BudgetChange, EditRefusal } from '../../../domain/cost/editBudget';
import { roundTo } from '../../../domain/cost/measurement';
import type { Budget } from '../../../domain/cost/types';
import type { EarnedValue } from '../../../domain/schedule4d/earnedValue';
import { formatFixed, t } from '../../i18n';
import { Plus, Trash2, X } from '../icons';
import { formatIndex, formatMoney } from './costFormat';
import styles from './CertificationClosingTools.module.css';

const fmtQty = (v: number) => formatFixed(v, 3, { decimalStyle: 'locale' });

const SOURCE_LABEL_KEY: Record<ForecastDataSource, 'costTools.closing.sourceBudget' | 'costTools.closing.sourceCertification' | 'costTools.closing.sourceModelComparison' | 'costTools.closing.sourceNewPrice' | 'costTools.closing.sourceEarnedValue'> = {
  budget: 'costTools.closing.sourceBudget',
  certification: 'costTools.closing.sourceCertification',
  modelComparison: 'costTools.closing.sourceModelComparison',
  newPrice: 'costTools.closing.sourceNewPrice',
  earnedValue: 'costTools.closing.sourceEarnedValue'
};

/** Confirmation modal for reopening the last closed certification. */
export const ReopenConfirmDialog: Component<{
  number: number;
  onConfirm: () => void;
  onCancel: () => void;
}> = (props) => {
  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onCancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  return (
    <div class={styles.backdrop} onClick={(e) => e.target === e.currentTarget && props.onCancel()}>
      <div class={styles.dialog} role="dialog" aria-modal="true" aria-label={t('costTools.closing.reopenConfirmTitle', { number: props.number })} data-testid="reopen-confirm-dialog">
        <div class={styles.dialogHead}>
          <h3 class={styles.dialogTitle}>{t('costTools.closing.reopenConfirmTitle', { number: props.number })}</h3>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('costTools.closing.cancelBtn')} onClick={() => props.onCancel()}>
            <X size={14} />
          </button>
        </div>
        <div class={styles.dialogBody}>
          <p class={styles.note}>{t('costTools.closing.reopenConfirmBody')}</p>
        </div>
        <div class={styles.dialogFoot}>
          <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onCancel()}>
            {t('costTools.closing.cancelBtn')}
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-testid="reopen-confirm-btn" onClick={() => props.onConfirm()}>
            {t('costTools.closing.reopenConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  );
};

/** Modal form to insert a new contradictory price into the budget via `store.edit`. */
export const NewPriceDialog: Component<{
  budget: Budget;
  certificationNumber: number;
  certificationDate: string;
  onEdit: (change: BudgetChange) => EditRefusal | null;
  onClose: () => void;
}> = (props) => {
  const chapters = createMemo(() => props.budget.root.children.filter((c) => c.chapter));
  const [chapterId, setChapterId] = createSignal(chapters()[0]?.id ?? '');
  const [code, setCode] = createSignal(`PC${String(props.certificationNumber).padStart(2, '0')}.01`);
  const [unit, setUnit] = createSignal('u');
  const [summary, setSummary] = createSignal('');
  const [price, setPrice] = createSignal('0');
  const [qty, setQty] = createSignal('1');
  const [breakdown, setBreakdown] = createSignal<NewPriceBreakdownInput[]>([]);
  const [error, setError] = createSignal<string | null>(null);

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => window.removeEventListener('keydown', onKey, true));
  });

  const handleSubmit = (e: Event) => {
    e.preventDefault();
    setError(null);
    const numPrice = Number(price().replace(',', '.'));
    const numQty = Number(qty().replace(',', '.'));
    const prepared = prepareNewPriceClip({
      code: code(),
      unit: unit(),
      summary: summary() || code(),
      price: numPrice,
      quantity: numQty,
      certificationNumber: props.certificationNumber,
      date: props.certificationDate,
      breakdown: breakdown()
    });
    if ('error' in prepared) {
      setError(t('costTools.closing.newPriceError', { reason: prepared.error }));
      return;
    }
    const targetParent = chapterId();
    const parentNode = chapters().find((c) => c.id === targetParent) ?? props.budget.root;
    const refusal = props.onEdit({
      do: 'insert',
      parent: parentNode.id,
      at: parentNode.children.length,
      clip: prepared.clip,
      conflict: 'rename'
    });
    if (refusal) {
      setError(t('costTools.closing.newPriceError', { reason: refusal }));
      return;
    }
    props.onClose();
  };

  return (
    <div class={styles.backdrop} onClick={(e) => e.target === e.currentTarget && props.onClose()}>
      <form class={styles.dialog} role="dialog" aria-modal="true" aria-label={t('costTools.closing.newPriceTitle', { number: props.certificationNumber })} data-testid="new-price-dialog" onSubmit={handleSubmit}>
        <div class={styles.dialogHead}>
          <h3 class={styles.dialogTitle}>{t('costTools.closing.newPriceTitle', { number: props.certificationNumber })}</h3>
          <button type="button" class="btn btn-ghost btn-icon" aria-label={t('costTools.closing.cancelBtn')} onClick={() => props.onClose()}>
            <X size={14} />
          </button>
        </div>
        <div class={styles.dialogBody}>
          <div class={styles.grid}>
            <Show when={chapters().length > 0}>
              <label class={styles.field}>
                <span class={styles.label}>{t('costTools.closing.newPriceChapter')}</span>
                <select class="select" data-testid="new-price-chapter" value={chapterId()} onChange={(e) => setChapterId(e.currentTarget.value)}>
                  <For each={chapters()}>
                    {(ch) => <option value={ch.id}>{ch.code} · {titleOf(props.budget, ch.concept) || ch.code}</option>}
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
            <input type="text" class="input" data-testid="new-price-summary" value={summary()} onInput={(e) => setSummary(e.currentTarget.value)} />
          </label>
          <div class={styles.grid}>
            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.closing.newPricePrice')}</span>
              <input type="number" step="any" class="input" data-testid="new-price-price" value={price()} onInput={(e) => setPrice(e.currentTarget.value)} />
            </label>
            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.closing.newPriceQty')}</span>
              <input type="number" step="any" class="input" data-testid="new-price-qty" value={qty()} onInput={(e) => setQty(e.currentTarget.value)} />
            </label>
          </div>
          <div class={styles.bar}>
            <span class={styles.label}>{t('costTools.closing.newPriceBreakdownHeading')}</span>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="new-price-add-res"
              onClick={() =>
                setBreakdown((prev) => [
                  ...prev,
                  { code: `R${prev.length + 1}`, unit: 'u', summary: '', yield: 1, price: 0, type: '3' }
                ])
              }
            >
              <Plus size={12} />
              <span>{t('costTools.closing.newPriceAddResBtn')}</span>
            </button>
          </div>
          <For each={breakdown()}>
            {(row, idx) => (
              <div class={styles.grid}>
                <input
                  type="text"
                  class="input"
                  placeholder={t('costTools.closing.newPriceResCode')}
                  value={row.code}
                  onInput={(e) =>
                    setBreakdown((prev) => prev.map((r, i) => (i === idx() ? { ...r, code: e.currentTarget.value } : r)))
                  }
                />
                <input
                  type="text"
                  class="input"
                  placeholder={t('costTools.closing.newPriceResSummary')}
                  value={row.summary}
                  onInput={(e) =>
                    setBreakdown((prev) => prev.map((r, i) => (i === idx() ? { ...r, summary: e.currentTarget.value } : r)))
                  }
                />
                <input
                  type="number"
                  step="any"
                  class="input"
                  placeholder={t('costTools.closing.newPriceResYield')}
                  value={row.yield}
                  onInput={(e) =>
                    setBreakdown((prev) => prev.map((r, i) => (i === idx() ? { ...r, yield: Number(e.currentTarget.value) || 0 } : r)))
                  }
                />
                <input
                  type="number"
                  step="any"
                  class="input"
                  placeholder={t('costTools.closing.newPriceResPrice')}
                  value={row.price}
                  onInput={(e) =>
                    setBreakdown((prev) => prev.map((r, i) => (i === idx() ? { ...r, price: Number(e.currentTarget.value) || 0 } : r)))
                  }
                />
              </div>
            )}
          </For>
          <Show when={error()}>
            {(msg) => <div class={styles.err} role="alert">{msg()}</div>}
          </Show>
        </div>
        <div class={styles.dialogFoot}>
          <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onClose()}>
            {t('costTools.closing.cancelBtn')}
          </button>
          <button type="submit" class="btn btn-primary btn-sm" data-testid="new-price-submit">
            {t('costTools.closing.newPriceInsertBtn')}
          </button>
        </div>
      </form>
    </div>
  );
};

/** Materials on site ("acopios") editor for the active certification; read-only when closed. */
export const AcopiosView: Component<{
  budget: Budget;
  certification: Certification;
  previous?: Certification | null;
  onChange: (next: Certification) => void;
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
              <For each={items()}>
                {(m) => {
                  const rem = () => Math.max(0, m.deliveredQty - m.usedQty);
                  const amt = () => roundTo(rem() * m.unitPrice, amtDec());
                  return (
                    <tr data-testid="acopio-row">
                      <td>
                        <input type="text" class={`input ${styles.smallInput}`} disabled={closed()} value={m.code} onInput={(e) => patch(m.id, { code: e.currentTarget.value })} />
                      </td>
                      <td>
                        <input type="text" class={`input ${styles.textInput}`} disabled={closed()} value={m.description} onInput={(e) => patch(m.id, { description: e.currentTarget.value })} />
                      </td>
                      <td>
                        <input type="text" class={`input ${styles.smallInput}`} disabled={closed()} value={m.unit} onInput={(e) => patch(m.id, { unit: e.currentTarget.value })} />
                      </td>
                      <td class={styles.num}>
                        <input type="number" step="any" min="0" class={`input ${styles.numInput}`} data-testid="acopio-delivered" disabled={closed()} value={m.deliveredQty} onChange={(e) => patch(m.id, { deliveredQty: Math.max(0, Number(e.currentTarget.value) || 0) })} />
                      </td>
                      <td class={styles.num}>
                        <input type="number" step="any" min="0" class={`input ${styles.numInput}`} data-testid="acopio-used" disabled={closed()} value={m.usedQty} onChange={(e) => patch(m.id, { usedQty: Math.max(0, Number(e.currentTarget.value) || 0) })} />
                      </td>
                      <td class={styles.num}>{fmtQty(rem())}</td>
                      <td class={styles.num}>
                        <input type="number" step="any" class={`input ${styles.numInput}`} data-testid="acopio-price" disabled={closed()} value={m.unitPrice} onChange={(e) => patch(m.id, { unitPrice: Number(e.currentTarget.value) || 0 })} />
                      </td>
                      <td class={styles.num}>{money(amt())}</td>
                      <Show when={!closed()}>
                        <td>
                          <button
                            type="button"
                            class="btn btn-ghost btn-icon"
                            aria-label={t('costTools.closing.acopiosDelete')}
                            onClick={() => updateList(items().filter((x) => x.id !== m.id))}
                          >
                            <Trash2 size={13} />
                          </button>
                        </td>
                      </Show>
                    </tr>
                  );
                }}
              </For>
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

      <div class={styles.tableWrap}>
        <table class={styles.table}>
          <thead>
            <tr>
              <th>{t('costTools.closing.forecastColCode')}</th>
              <th>{t('costTools.closing.forecastColItem')}</th>
              <th class={styles.num}>{t('costTools.closing.forecastColBudget')}</th>
              <th class={styles.num}>{t('costTools.closing.forecastColCertified')}</th>
              <th class={styles.num}>{t('costTools.closing.forecastColRemaining')}</th>
              <th class={styles.num}>{t('costTools.closing.forecastColForecast')}</th>
              <th class={styles.num}>{t('costTools.closing.forecastColDeviation')}</th>
              <th>{t('costTools.closing.forecastColSources')}</th>
            </tr>
          </thead>
          <tbody>
            <For each={forecast().rows}>
              {(r) => (
                <tr onClick={() => props.onSelectItem?.(r.itemId)} style={{ cursor: 'pointer' }}>
                  <td>{r.code}</td>
                  <td>
                    {r.summary}
                    <Show when={r.isOverCertified}>
                      {' '}
                      <span class={styles.chipWarn}>{t('costTools.closing.overCertifiedTag')}</span>
                    </Show>
                  </td>
                  <td class={styles.num}>{money(r.budgetAmount)}</td>
                  <td class={styles.num}>{r.certifiedAmount !== null ? money(r.certifiedAmount) : t('costTools.closing.noData')}</td>
                  <td class={styles.num}>{money(r.remainingAmount)}</td>
                  <td class={styles.num}>{money(r.forecastAmount)}</td>
                  <td class={styles.num}>{money(r.deviation)}</td>
                  <td>{sourceLabels(r.sources)}</td>
                </tr>
              )}
            </For>
          </tbody>
        </table>
      </div>
    </div>
  );
};
