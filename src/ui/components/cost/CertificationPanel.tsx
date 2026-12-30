import { createMemo, Show, type Component, type JSX } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import {
  evaluateCertification,
  exportCertificationBc3,
  type Certification
} from '../../../domain/cost/certification';
import { leavesOf } from '../../../domain/cost/costLinks';
import type { Budget } from '../../../domain/cost/types';
import { formatFixed, getIntlLocale, t } from '../../i18n';
import { formatMoney, formatPlain, parseAmount } from './costFormat';
import { Download, Palette, Play, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './CertificationPanel.module.css';

export interface CertificationPanelProps {
  budget: Budget;
  amounts: BudgetAmounts;
  certification: Certification;
  previous?: Certification | null;
  budgetName?: string;
  onProposeFromProgress?: () => void;
  onChange?: (next: Certification) => void;
  onImportFile?: (file: File) => void;
  onExport?: (payload: { bytes: Uint8Array; filename: string }) => void;
  onSelectItem?: (itemId: string) => void;
  onColorByCertification?: (fractionByItemId: ReadonlyMap<string, number>) => void;
  onClose?: () => void;
  /** Goes first in the header: height is what is missing under the model. */
  lead?: JSX.Element;
}

function fmtQty(val: number, decimals: number): string {
  return formatFixed(val, Math.max(0, Math.min(4, Math.abs(decimals))), { decimalStyle: 'locale' });
}

function fmtMoney(val: number, currency: string, decimals: number): string {
  return formatMoney(val, { currency, decimals: { amount: decimals } });
}

function fmtPct(fraction: number): string {
  return `${formatFixed(fraction * 100, 1, { decimalStyle: 'locale' })} %`;
}

/**
 * Cumulative ("a origen") certification editor, 4D progress proposal, and FIEBDC-3 type-3
 * import/export panel. Props-only component with no store access.
 */
export const CertificationPanel: Component<CertificationPanelProps> = (props) => {
  let fileInputRef: HTMLInputElement | undefined;

  const summary = createMemo(() =>
    evaluateCertification(props.budget, props.amounts, props.certification, props.previous)
  );

  const currency = () => (props.budget.currency ?? '').trim();
  const qtyDec = () => props.budget.decimals.quantity;
  const amtDec = () => props.budget.decimals.amount;

  const updateNumber = (raw: string) => {
    const num = Math.max(1, Math.trunc(Number(raw) || 1));
    props.onChange?.({ ...props.certification, number: num });
  };

  const updateDate = (iso: string) => {
    if (!iso) return;
    props.onChange?.({ ...props.certification, date: iso });
  };

  // The rows are the items and not their figures: otherwise every change would draw the table again, and
  // the field that the keyboard is going to would be gone.
  const itemIds = createMemo(() => leavesOf(props.budget.root).map((item) => item.id));
  const rowById = createMemo(() => new Map(summary().rows.map((row) => [row.itemId, row])));

  const updateItemQty = (itemId: string, input: HTMLInputElement) => {
    const saved = formatPlain(rowById().get(itemId)?.cumulativeQuantity ?? 0);
    const typed = input.value.trim();
    const nextQty = typed === '' ? 0 : parseAmount(typed, getIntlLocale());
    // What is not a number changes nothing.
    if (nextQty === null || typed === saved) {
      input.value = saved;
      return;
    }
    const nextMap = { ...props.certification.quantities };
    if (nextQty === 0) delete nextMap[itemId];
    else nextMap[itemId] = nextQty;
    props.onChange?.({ ...props.certification, quantities: nextMap });
    input.value = formatPlain(rowById().get(itemId)?.cumulativeQuantity ?? 0);
  };

  const handleExport = () => {
    const exported = exportCertificationBc3(props.budget, props.amounts, props.certification, {
      budgetName: props.budgetName
    });
    props.onExport?.({ bytes: exported.bytes, filename: exported.filename });
  };

  const handleFileChange = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (file) props.onImportFile?.(file);
  };

  return (
    <section class={styles.panel} aria-label={t('costTools.certification.title')} data-testid="certification-panel">
      <div class={styles.header}>
      <div class={styles.metaRow}>
        {props.lead}
        <label class={styles.field}>
          <span>{t('costTools.certification.numberLabel')}</span>
          <input
            type="number"
            min={1}
            step={1}
            class={`input ${styles.numInput}`}
            data-testid="cert-number-input"
            disabled={!props.onChange}
            value={props.certification.number}
            onChange={(e) => updateNumber(e.currentTarget.value)}
          />
        </label>
        <label class={styles.field}>
          <span>{t('costTools.certification.dateLabel')}</span>
          <input
            type="date"
            class={`input ${styles.dateInput}`}
            data-testid="cert-date-input"
            disabled={!props.onChange}
            value={props.certification.date}
            onChange={(e) => updateDate(e.currentTarget.value)}
          />
        </label>
      </div>

        <div class={styles.actions}>
          <Show when={props.onProposeFromProgress}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="cert-propose-btn"
              onClick={() => props.onProposeFromProgress?.()}
            >
              <Play size={12} />
              <span>{t('costTools.certification.proposeBtn')}</span>
            </button>
          </Show>
          <Show when={props.onImportFile}>
            <input
              ref={fileInputRef}
              type="file"
              accept=".bc3,.BC3"
              class={styles.hiddenInput}
              onChange={(e) => handleFileChange(e.currentTarget)}
            />
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="cert-import-btn"
              onClick={() => fileInputRef?.click()}
            >
              <Upload size={12} />
              <span>{t('costTools.certification.importBtn')}</span>
            </button>
          </Show>
          <Show when={props.onExport}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="cert-export-btn"
              onClick={handleExport}
            >
              <Download size={12} />
              <span>{t('costTools.certification.exportBtn')}</span>
            </button>
          </Show>
          <Show when={props.onColorByCertification}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="cert-color-btn"
              onClick={() => props.onColorByCertification?.(summary().fractionByItemId)}
            >
              <Palette size={12} />
              <span>{t('costTools.certification.color3dBtn')}</span>
            </button>
          </Show>
          <Show when={props.onClose}>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              aria-label={t('costTools.certification.closeLabel')}
              onClick={() => props.onClose?.()}
            >
              <X size={14} />
            </button>
          </Show>
        </div>
      </div>

      <div class={styles.summaryBar} data-testid="certification-summary">
        <span class={styles.chip}>
          {t('costTools.certification.summaryBudget', {
            amount: fmtMoney(summary().budgetPem, currency(), amtDec())
          })}
        </span>
        <span class={styles.chip}>
          {t('costTools.certification.summaryPrevious', {
            amount: fmtMoney(summary().previousPem, currency(), amtDec())
          })}
        </span>
        <span class={`${styles.chip} ${styles.chipAccent}`}>
          {t('costTools.certification.summaryPeriod', {
            amount: fmtMoney(summary().periodPem, currency(), amtDec())
          })}
        </span>
        <span class={`${styles.chip} ${styles.chipOk}`}>
          {t('costTools.certification.summaryCumulative', {
            amount: fmtMoney(summary().cumulativePem, currency(), amtDec()),
            pct: fmtPct(summary().overallFraction)
          })}
        </span>
        <span class={styles.chip}>
          {t('costTools.certification.summaryTotalWithVat', {
            amount: fmtMoney(summary().cumulativeTotal, currency(), amtDec())
          })}
        </span>
      </div>

      <div class={styles.tableWrap}>
        <div class={styles.tableHead}>
          <span>{t('costTools.certification.colCode')}</span>
          <span>{t('costTools.certification.colItem')}</span>
          <span>{t('costTools.certification.colUnit')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colBudgetQty')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colPrevQty')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colCumQty')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colPeriodQty')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colCumAmount')}</span>
          <span class={styles.numCell}>{t('costTools.certification.colPct')}</span>
        </div>

        <Show
          when={summary().rows.length > 0}
          fallback={<div class={styles.empty}>{t('costTools.certification.empty')}</div>}
        >
          <div class={styles.scrollArea} data-lazy-scroll>
            <LazyRows items={itemIds()} rowPx={29}>
              {(id) => {
                const row = () => rowById().get(id)!;
                return (
                <div
                  class={styles.tableRow}
                  role="listitem"
                  onClick={() => props.onSelectItem?.(row().itemId)}
                >
                  <span class={styles.codeCell} title={row().code}>
                    {row().code}
                  </span>
                  <div class={styles.summaryCell}>
                    <span class={styles.summaryMain} title={row().summary}>
                      {row().summary}
                    </span>
                    <span class={styles.summarySub} title={row().chapterName}>
                      {row().chapterName}
                    </span>
                  </div>
                  <span>{row().unit}</span>
                  <span class={styles.numCell}>{fmtQty(row().budgetQuantity, qtyDec())}</span>
                  <span class={styles.numCell}>{fmtQty(row().previousQuantity, qtyDec())}</span>
                  <span class={styles.numCell} onClick={(e) => e.stopPropagation()}>
                    <Show
                      when={props.onChange}
                      fallback={fmtQty(row().cumulativeQuantity, qtyDec())}
                    >
                      <input
                        type="text"
                        inputmode="decimal"
                        class={`input ${styles.qtyEdit}`}
                        data-testid="cert-quantity"
                        data-item-id={id}
                        aria-label={t('costTools.certification.editQtyAria', { code: row().code })}
                        value={formatPlain(row().cumulativeQuantity)}
                        onChange={(e) => updateItemQty(id, e.currentTarget)}
                      />
                    </Show>
                  </span>
                  <span class={styles.numCell}>{fmtQty(row().periodQuantity, qtyDec())}</span>
                  <span class={styles.numCell}>
                    {fmtMoney(row().cumulativeAmount, currency(), amtDec())}
                  </span>
                  <span class={styles.numCell}>{fmtPct(row().fraction)}</span>
                </div>
                );
              }}
            </LazyRows>
          </div>
        </Show>
      </div>
    </section>
  );
};
