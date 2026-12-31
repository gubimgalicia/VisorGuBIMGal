import { createMemo, createSignal, onCleanup, Show, type Component, type JSX } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import type { Bc3WriteWarning } from '../../../domain/cost/bc3Write';
import {
  evaluateCertification,
  exportCertificationBc3,
  isCertificationClosed,
  type Bc3CertificationLimit,
  type Certification
} from '../../../domain/cost/certification';
import { hasLines } from '../../../domain/cost/certifiedLines';
import { splitApprovedAndNewPrices } from '../../../domain/cost/costForecast';
import type { Bc3Charset } from '../../../domain/cost/charset';
import { leavesOf } from '../../../domain/cost/costLinks';
import { conceptOf, type Budget } from '../../../domain/cost/types';
import { formatFixed, getIntlLocale, t } from '../../i18n';
import { CertifiedLinesView, PickedElementsBar } from './CertifiedLinesView';
import { formatMoney, formatPlain, parseAmount } from './costFormat';
import { Box, ChevronDown, ChevronRight, Download, Palette, Play, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './CertificationPanel.module.css';

export interface CertificationPanelProps {
  budget: Budget;
  amounts: BudgetAmounts;
  certification: Certification;
  previous?: Certification | null;
  budgetName?: string;
  onProposeFromProgress?: () => void;
  /** False when the number is already in use. */
  onChange?: (next: Certification) => boolean | void;
  /** What was not taken as it was written. Null when it was. */
  onSay?: (text: string | null) => void;
  /** Number of the last closed certification: none goes before it. */
  lastClosed?: number;
  onImportFile?: (file: File) => void;
  onExport?: (payload: { bytes: Uint8Array; filename: string; warnings: readonly Bc3WriteWarning[]; bc3Limitations?: readonly Bc3CertificationLimit[] }) => void;
  onSelectItem?: (itemId: string) => void;
  /** Elements being chosen in the 3D view, or null. Without `onPicking` there is no model to choose from. */
  picking?: readonly string[] | null;
  onPicking?: (guids: readonly string[] | null) => void;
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
  return `${formatFixed(Math.abs(fraction) < 0.0005 ? 0 : fraction * 100, 1, { decimalStyle: 'locale' })} %`;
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
  const split = createMemo(() => splitApprovedAndNewPrices(props.budget, props.amounts));
  const isClosed = () => isCertificationClosed(props.certification);
  const canEdit = () => Boolean(props.onChange) && !isClosed();

  const currency = () => (props.budget.currency ?? '').trim();
  const qtyDec = () => props.budget.decimals.quantity;
  const amtDec = () => props.budget.decimals.amount;

  const say = (text: string | null) => props.onSay?.(text);
  const updateNumber = (input: HTMLInputElement) => {
    if (isClosed()) {
      input.value = String(props.certification.number);
      return;
    }
    const number = Math.max(1, Math.trunc(Number(input.value) || 1));
    if (number !== props.certification.number) {
      const taken = props.onChange?.({ ...props.certification, number }) === false;
      say(taken ? t(number < (props.lastClosed ?? 0) ? 'costTools.closing.beforeClosed' : 'cost.certTaken', { number }) : null);
    }
    input.value = String(props.certification.number);
  };

  const updateDate = (iso: string) => {
    if (isClosed() || !iso || iso === props.certification.date) return;
    props.onChange?.({ ...props.certification, date: iso });
  };

  // The rows are the items and not their figures: otherwise every change would draw the table again, and
  // the field that the keyboard is going to would be gone.
  const itemIds = createMemo(() => leavesOf(props.budget.root).map((item) => item.id));
  const itemById = createMemo(() => new Map(leavesOf(props.budget.root).map((item) => [item.id, item])));
  const hasLinesOf = (id: string): boolean => {
    const item = itemById().get(id);
    return item !== undefined && !props.amounts.percentItems.has(id) && (hasLines(item, props.budget) || Object.hasOwn(props.certification.lines ?? {}, id));
  };
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => setOpen((last) => new Set(last.has(id) ? [...last].filter((o) => o !== id) : [...last, id]));
  // What is chosen there is for the certification of now.
  onCleanup(() => props.picking && props.onPicking?.(null));
  const rowById = createMemo(() => new Map(summary().rows.map((row) => [row.itemId, row])));

  const updateItemQty = (itemId: string, input: HTMLInputElement) => {
    const now = rowById().get(itemId)?.cumulativeQuantity ?? 0;
    if (isClosed()) {
      input.value = formatPlain(now);
      return;
    }
    const typed = input.value.trim();
    const nextQty = typed === '' ? 0 : parseAmount(typed, getIntlLocale());
    const code = rowById().get(itemId)?.code ?? '';
    // What is not a number changes nothing, nor does the same one written in another way.
    if (nextQty === null || nextQty === now || typed === formatPlain(now)) {
      input.value = formatPlain(now);
      say(nextQty === null ? t('cost.certNotNumber', { code, text: typed }) : null);
      return;
    }
    const nextMap = { ...props.certification.quantities };
    if (nextQty === 0) delete nextMap[itemId];
    else nextMap[itemId] = nextQty;
    const hadLines = Object.hasOwn(props.certification.lines ?? {}, itemId);
    props.onChange?.({ ...props.certification, quantities: nextMap });
    const row = rowById().get(itemId);
    const saved = row?.cumulativeQuantity ?? 0;
    input.value = formatPlain(saved);
    if (row && row.fraction > 1 + 1e-9) say(t('cost.certOver', { code, percent: fmtPct(row.fraction) }));
    else if (hadLines) say(t('cost.certLines.left', { code }));
    else say(saved === nextQty ? null : t('cost.certRounded', { code, value: formatPlain(saved) }));
  };
  const over = createMemo(() => summary().rows.filter((row) => row.fraction > 1 + 1e-9).length);

  const handleExport = () => {
    const write = (charset: Bc3Charset) =>
      exportCertificationBc3(props.budget, props.amounts, props.certification, { budgetName: props.budgetName, charset });
    const ansi = write('ANSI');
    // Letters that the usual set does not have would come out as `?`.
    const exported = ansi.warnings.some((w) => w.kind === 'charset') ? write('UTF-8') : ansi;
    props.onExport?.({
      bytes: exported.bytes,
      filename: exported.filename,
      warnings: exported.warnings,
      bc3Limitations: exported.bc3Limitations
    });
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
            disabled={!canEdit()}
            value={props.certification.number}
            onChange={(e) => updateNumber(e.currentTarget)}
          />
        </label>
        <label class={styles.field}>
          <span>{t('costTools.certification.dateLabel')}</span>
          <input
            type="date"
            class={`input ${styles.dateInput}`}
            data-testid="cert-date-input"
            disabled={!canEdit()}
            value={props.certification.date}
            onChange={(e) => updateDate(e.currentTarget.value)}
          />
        </label>
        <Show when={isClosed()}>
          <span class={`${styles.chip} ${styles.chipWarn}`} data-testid="cert-closed-badge">
            {t('costTools.closing.closedBadge')}
          </span>
        </Show>
      </div>

        <div class={styles.actions}>
          <Show when={props.onProposeFromProgress && !isClosed()}>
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
          <Show when={props.onPicking && !isClosed()}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              aria-pressed={Boolean(props.picking)}
              title={t('cost.certLines.pickTitle')}
              data-testid="cert-pick"
              onClick={() => props.onPicking?.(props.picking ? null : [])}
            >
              <Box size={12} />
              <span>{t('cost.certLines.pick')}</span>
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
              class="btn btn-ghost btn-icon"
              title={t('costTools.certification.exportBtn')}
              aria-label={t('costTools.certification.exportBtn')}
              data-testid="cert-export-btn"
              onClick={handleExport}
            >
              <Download size={14} />
            </button>
          </Show>
          <Show when={props.onColorByCertification}>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              title={t('costTools.certification.color3dBtn')}
              aria-label={t('costTools.certification.color3dBtn')}
              data-testid="cert-color-btn"
              onClick={() => props.onColorByCertification?.(summary().fractionByItemId)}
            >
              <Palette size={14} />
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
        <Show when={split().newPricesPem !== 0}>
          <span class={styles.chip} data-testid="cert-approved-split">
            {t('costTools.closing.approvedSummary', { amount: fmtMoney(split().approvedPem, currency(), amtDec()) })}
          </span>
          <span class={`${styles.chip} ${styles.chipWarn}`} data-testid="cert-new-prices-split">
            {t('costTools.closing.newPricesSummary', { amount: fmtMoney(split().newPricesPem, currency(), amtDec()) })}
          </span>
        </Show>
        <Show when={summary().acopiosCumulative !== 0 || summary().acopiosPeriod !== 0}>
          <span class={styles.chip} data-testid="cert-acopios-chip">
            {t('costTools.closing.acopiosSummary', {
              amount: fmtMoney(summary().acopiosCumulative, currency(), amtDec()),
              period: fmtMoney(summary().acopiosPeriod, currency(), amtDec())
            })}
          </span>
        </Show>
        <Show when={over() > 0}>
          <span class={`${styles.chip} ${styles.chipWarn}`} data-testid="cert-over">
            {t('cost.certOverCount', { count: over() })}
          </span>
        </Show>
      </div>

      <Show when={!isClosed() && props.picking}>
        {(picked) => (
          <PickedElementsBar
            budget={props.budget}
            amounts={props.amounts}
            certification={props.certification}
            picked={picked()}
            onPicked={(guids) => props.onPicking?.(guids)}
            onChange={(next) => props.onChange?.(next)}
          />
        )}
      </Show>

      <div class={styles.tableWrap} data-lazy-scroll>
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
            <LazyRows items={itemIds()} rowPx={29}>
              {(id) => {
                const row = () => rowById().get(id)!;
                return (
                <div role="listitem">
                <div
                  class={styles.tableRow}
                  onClick={() => !row().gone && props.onSelectItem?.(row().itemId)}
                >
                  <span class={styles.codeCell} title={row().code}>
                    <Show when={hasLinesOf(id)}>
                      <button
                        type="button"
                        class={styles.expand}
                        aria-expanded={open().has(id)}
                        aria-label={t('cost.certLines.of', { code: row().code })}
                        title={t('cost.certLines.of', { code: row().code })}
                        data-testid="cert-expand"
                        data-item-id={id}
                        onClick={(event) => (event.stopPropagation(), toggle(id))}
                      >
                        <Show when={open().has(id)} fallback={<ChevronRight size={12} />}>
                          <ChevronDown size={12} />
                        </Show>
                      </button>
                    </Show>
                    {row().code}
                  </span>
                  <div class={styles.summaryCell}>
                    <button type="button" class={styles.summaryMain} title={row().summary}>
                      {row().summary}
                    </button>
                    <span class={styles.summarySub} title={row().chapterName}>
                      {row().gone ? t('costTools.closing.goneItem') : row().chapterName}
                      <Show when={conceptOf(props.budget, row().concept)?.contradictory}>
                        {(contra) => ` · ${t('costTools.closing.newPriceBadge', { number: contra().certificationNumber })}`}
                      </Show>
                    </span>
                  </div>
                  <span>{row().unit}</span>
                  <span class={styles.numCell}>{fmtQty(row().budgetQuantity, qtyDec())}</span>
                  <span class={styles.numCell}>{fmtQty(row().previousQuantity, qtyDec())}</span>
                  <span class={styles.numCell} onClick={(e) => e.stopPropagation()}>
                    <Show
                      when={canEdit()}
                      fallback={<span data-testid="cert-quantity-locked">{fmtQty(row().cumulativeQuantity, qtyDec())}</span>}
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
                <Show when={open().has(id) && hasLinesOf(id)}>
                  <CertifiedLinesView
                    budget={props.budget}
                    item={itemById().get(id)!}
                    certification={props.certification}
                    previous={props.previous}
                    canEdit={canEdit()}
                    onChange={(next) => props.onChange?.(next)}
                    onSay={say}
                  />
                </Show>
                </div>
                );
              }}
            </LazyRows>
        </Show>
      </div>
    </section>
  );
};
