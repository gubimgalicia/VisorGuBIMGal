import { createMemo, createSignal, Show, type Component } from 'solid-js';
import type {
  CompareStatus,
  ItemQuantityComparison,
  QuantityComparisonResult
} from '../../../domain/cost/compareQuantities';
import { formatFixed, t } from '../../i18n';
import { AlertTriangle, Focus, X } from '../icons';
import { LazyRows } from '../LazyRows';
import { formatMoney } from './costFormat';
import styles from './QuantityComparePanel.module.css';

export interface QuantityComparePanelProps {
  comparison: QuantityComparisonResult;
  currency?: string;
  onSelectItem?: (itemId: string, guids: readonly string[]) => void;
  onHighlightDiffs?: (guids: readonly string[]) => void;
  onClose?: () => void;
}

type CompareFilter = 'all' | 'differs' | 'issues' | 'match' | 'unlinked';

function formatQty(val: number): string {
  return formatFixed(val, 3, { decimalStyle: 'locale' });
}

function formatSignedQty(val: number): string {
  const prefix = val > 0 ? '+' : '';
  return `${prefix}${formatFixed(val, 3, { decimalStyle: 'locale' })}`;
}

function formatSignedMoney(val: number, currency: string): string {
  const prefix = val > 0 ? '+' : '';
  return `${prefix}${formatMoney(val, { currency, decimals: { amount: 2 } })}`;
}

function statusLabel(status: CompareStatus): string {
  switch (status) {
    case 'match':
      return t('costTools.compare.statusMatch');
    case 'differs':
      return t('costTools.compare.statusDiffers');
    case 'both-faces':
      return t('costTools.compare.statusBothFaces');
    case 'unlinked':
      return t('costTools.compare.statusUnlinked');
    case 'missing-in-model':
      return t('costTools.compare.statusMissing');
    case 'unmeasured':
      return t('costTools.compare.statusUnmeasured');
    case 'unsupported-unit':
      return t('costTools.compare.statusUnsupported');
  }
}

function statusClass(status: CompareStatus): string {
  switch (status) {
    case 'match':
      return styles.badgeMatch;
    case 'differs':
      return styles.badgeDiffers;
    case 'both-faces':
      return styles.badgeMuted;
    case 'missing-in-model':
      return styles.badgeMissing;
    case 'unmeasured':
      return styles.badgeDiffers;
    case 'unlinked':
    case 'unsupported-unit':
      return styles.badgeMuted;
  }
}

function matchesFilter(row: ItemQuantityComparison, filter: CompareFilter): boolean {
  switch (filter) {
    case 'all':
      return true;
    case 'differs':
      return row.status === 'differs';
    case 'issues':
      return (
        row.status === 'differs' ||
        row.status === 'both-faces' ||
        row.status === 'missing-in-model' ||
        row.status === 'unmeasured'
      );
    case 'match':
      return row.status === 'match';
    case 'unlinked':
      return row.status === 'unlinked';
  }
}

/** Read-only panel comparing BC3 budget quantities against linked IFC model quantities. */
export const QuantityComparePanel: Component<QuantityComparePanelProps> = (props) => {
  const [filter, setFilter] = createSignal<CompareFilter>('all');

  const currency = () => (props.currency ?? '').trim();
  const filteredRows = createMemo(() =>
    props.comparison.rows.filter((r) => matchesFilter(r, filter()))
  );

  const diffGuids = createMemo(() => {
    const out = new Set<string>();
    for (const row of props.comparison.rows) {
      if (row.status === 'differs') {
        for (const g of row.guids) out.add(g);
      }
    }
    return [...out];
  });

  const issueCount = createMemo(() => {
    const s = props.comparison.summary;
    return s.differsCount + s.bothFacesCount + s.missingInModelCount + s.unmeasuredCount;
  });

  return (
    <section class={styles.panel} aria-label={t('costTools.compare.title')} data-testid="quantity-compare-panel">
      <div class={styles.bars}>
      <div class={styles.summaryBar} data-testid="quantity-compare-summary">
        <span class={`${styles.chip} ${styles.chipOk}`}>
          {t('costTools.compare.summaryMatch', { count: props.comparison.summary.matchCount })}
        </span>
        <Show when={props.comparison.summary.differsCount > 0}>
          <span class={`${styles.chip} ${styles.chipWarn}`}>
            <AlertTriangle size={11} />
            <span>
              {t('costTools.compare.summaryDiffers', {
                count: props.comparison.summary.differsCount
              })}
            </span>
          </span>
        </Show>
        <Show when={props.comparison.summary.bothFacesCount > 0}>
          <span class={styles.chip} title={t('costTools.compare.bothFacesNote')}>
            {t('costTools.compare.summaryBothFaces', {
              count: props.comparison.summary.bothFacesCount
            })}
          </span>
        </Show>
        <Show when={props.comparison.summary.missingInModelCount > 0}>
          <span class={`${styles.chip} ${styles.chipDanger}`}>
            {t('costTools.compare.summaryMissing', {
              count: props.comparison.summary.missingInModelCount
            })}
          </span>
        </Show>
        <Show when={props.comparison.summary.unmeasuredCount > 0}>
          <span class={`${styles.chip} ${styles.chipWarn}`}>
            {t('costTools.compare.summaryUnmeasured', {
              count: props.comparison.summary.unmeasuredCount
            })}
          </span>
        </Show>
        <Show when={props.comparison.summary.unlinkedCount > 0}>
          <span class={styles.chip}>
            {t('costTools.compare.summaryUnlinked', {
              count: props.comparison.summary.unlinkedCount
            })}
          </span>
        </Show>
        <Show when={props.comparison.summary.netAmountDelta !== 0}>
          <span class={`${styles.chip} ${styles.chipWarn}`}>
            {t('costTools.compare.summaryNetDelta', {
              amount: formatSignedMoney(props.comparison.summary.netAmountDelta, currency())
            })}
          </span>
        </Show>
      </div>

      <div class={styles.filters} role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={filter() === 'all'}
          class={`${styles.filterBtn} ${filter() === 'all' ? styles.filterBtnActive : ''}`}
          onClick={() => setFilter('all')}
        >
          {t('costTools.compare.filterAll', { count: props.comparison.summary.totalItems })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter() === 'differs'}
          class={`${styles.filterBtn} ${filter() === 'differs' ? styles.filterBtnActive : ''}`}
          onClick={() => setFilter('differs')}
        >
          {t('costTools.compare.filterDiffers', { count: props.comparison.summary.differsCount })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter() === 'issues'}
          class={`${styles.filterBtn} ${filter() === 'issues' ? styles.filterBtnActive : ''}`}
          onClick={() => setFilter('issues')}
        >
          {t('costTools.compare.filterIssues', { count: issueCount() })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter() === 'match'}
          class={`${styles.filterBtn} ${filter() === 'match' ? styles.filterBtnActive : ''}`}
          onClick={() => setFilter('match')}
        >
          {t('costTools.compare.filterMatch', { count: props.comparison.summary.matchCount })}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter() === 'unlinked'}
          class={`${styles.filterBtn} ${filter() === 'unlinked' ? styles.filterBtnActive : ''}`}
          onClick={() => setFilter('unlinked')}
        >
          {t('costTools.compare.filterUnlinked', {
            count: props.comparison.summary.unlinkedCount
          })}
        </button>
      </div>
        <div class={styles.headerActions}>
          <Show when={props.onHighlightDiffs && diffGuids().length > 0}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="quantity-compare-highlight-diffs"
              onClick={() => props.onHighlightDiffs?.(diffGuids())}
            >
              <Focus size={12} />
              <span>{t('costTools.compare.highlightDiffsBtn')}</span>
            </button>
          </Show>
          <Show when={props.onClose}>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              aria-label={t('costTools.compare.closeLabel')}
              onClick={() => props.onClose?.()}
            >
              <X size={14} />
            </button>
          </Show>
        </div>
      </div>

      <div class={styles.tableWrap}>
        <div class={styles.tableHead}>
          <span>{t('costTools.compare.colCode')}</span>
          <span>{t('costTools.compare.colItem')}</span>
          <span>{t('costTools.compare.colUnit')}</span>
          <span class={styles.numCell}>{t('costTools.compare.colBudget')}</span>
          <span class={styles.numCell}>{t('costTools.compare.colModel')}</span>
          <span class={styles.numCell}>{t('costTools.compare.colDelta')}</span>
          <span>{t('costTools.compare.colStatus')}</span>
        </div>

        <Show
          when={filteredRows().length > 0}
          fallback={<div class={styles.empty}>{t('costTools.compare.empty')}</div>}
        >
          <div class={styles.scrollArea} data-lazy-scroll>
            <LazyRows items={filteredRows()} rowPx={27}>
              {(row) => (
                <div
                  class={styles.tableRow}
                  role="listitem"
                  onClick={() => props.onSelectItem?.(row.itemId, row.guids)}
                >
                  <span class={styles.codeCell} title={row.code}>
                    {row.code}
                  </span>
                  <div class={styles.summaryCell}>
                    <span class={styles.summaryMain} title={row.summary}>
                      {row.summary}
                    </span>
                    <span class={styles.summarySub} title={row.chapterName}>
                      {row.chapterName}
                    </span>
                  </div>
                  <span>{row.unit}</span>
                  <span class={styles.numCell}>{formatQty(row.budgetQuantity)}</span>
                  <span class={styles.numCell}>
                    {row.modelQuantity !== null
                      ? formatQty(row.modelQuantity)
                      : t('costTools.compare.noValue')}
                  </span>
                  <span
                    class={`${styles.numCell} ${
                      row.delta !== null && row.delta > 0
                        ? styles.deltaPos
                        : row.delta !== null && row.delta < 0
                          ? styles.deltaNeg
                          : ''
                    }`}
                    title={
                      row.amountDelta !== null
                        ? formatSignedMoney(row.amountDelta, currency())
                        : undefined
                    }
                  >
                    {row.delta !== null
                      ? formatSignedQty(row.delta)
                      : t('costTools.compare.noValue')}
                  </span>
                  <span>
                    <span
                      class={`${styles.badge} ${statusClass(row.status)}`}
                      title={row.status === 'both-faces' ? t('costTools.compare.bothFacesNote') : undefined}
                    >
                      {statusLabel(row.status)}
                    </span>
                  </span>
                </div>
              )}
            </LazyRows>
          </div>
        </Show>
      </div>
    </section>
  );
};
