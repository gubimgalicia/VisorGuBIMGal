import { createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import type { Bc3Charset } from '../../../domain/cost/charset';
import {
  budgetComparisonToXlsx,
  compareBudgets,
  type AmountDelta,
  type BudgetChapterDiff,
  type BudgetDiffStatus,
  type BudgetItemDiff
} from '../../../domain/cost/compareBudgets';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { Budget } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { formatFixed, formatNumber, t, type I18nKey } from '../../i18n';
import { AlertTriangle, FileSpreadsheet, GitCompareArrows, Search, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import { formatMoney } from './costFormat';
import styles from './BudgetComparePanel.module.css';

const ROW_PX = 28;
const CHARSETS: readonly Bc3Charset[] = ['ANSI', '850', '437', 'UTF-8'];
const fallbackFilePort = new WebFilePort();

type DiffView = 'chapters' | 'items';
type ItemFilter = 'all' | 'diffs' | 'changed' | 'added' | 'removed' | 'unchanged';

const STATUS_KEY: Record<BudgetDiffStatus, I18nKey> = {
  added: 'costTools.budgetCompare.status_added',
  removed: 'costTools.budgetCompare.status_removed',
  changed: 'costTools.budgetCompare.status_changed',
  unchanged: 'costTools.budgetCompare.status_unchanged'
};

function statusBadgeClass(status: BudgetDiffStatus): string {
  switch (status) {
    case 'added':
      return `${styles.badge} ${styles.badgeAdded}`;
    case 'removed':
      return `${styles.badge} ${styles.badgeRemoved}`;
    case 'changed':
      return `${styles.badge} ${styles.badgeChanged}`;
    case 'unchanged':
      return `${styles.badge} ${styles.badgeUnchanged}`;
  }
}

function deltaClass(value: number): string {
  if (value > 0) return styles.deltaPos;
  if (value < 0) return styles.deltaNeg;
  return styles.deltaZero;
}

function formatPct(value: number | null): string {
  if (value === null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatNumber(value, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}

function sanitizeStem(name: string): string {
  return (
    name
      .trim()
      .replace(/\.bc3$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-') || 'comparacion'
  );
}

export interface BudgetComparePanelProps {
  read: ReadBudget;
  budgetName: string;
  onSelectItem?: (itemId: string) => void;
  onSaveFile?: (options: SaveFileOptions) => Promise<boolean>;
}

/**
 * Compares the currently open budget against another BC3 file: added, removed, and changed items,
 * with measurement, unit price, and amount differences by chapter and overall (A1).
 */
export const BudgetComparePanel: Component<BudgetComparePanelProps> = (props) => {
  let fileRef!: HTMLInputElement;
  let readAbort: AbortController | null = null;
  onCleanup(() => readAbort?.abort());

  const [otherFile, setOtherFile] = createSignal<{ name: string; bytes: Uint8Array; charset: Bc3Charset | null } | null>(null);
  const [otherRead, setOtherRead] = createSignal<ReadBudget | null>(null);
  const [readingName, setReadingName] = createSignal<string | null>(null);
  const [readError, setReadError] = createSignal<string | null>(null);
  const [swapped, setSwapped] = createSignal(false);
  const [tab, setTab] = createSignal<DiffView>('chapters');
  const [filter, setFilter] = createSignal<ItemFilter>('diffs');
  const [chapterFilter, setChapterFilter] = createSignal<string>('*');
  const [query, setQuery] = createSignal('');
  const [notice, setNotice] = createSignal<{ text: string; failed: boolean } | null>(null);

  const loadOtherBytes = async (name: string, bytes: Uint8Array, charset: Bc3Charset | null) => {
    readAbort?.abort();
    const ctrl = new AbortController();
    readAbort = ctrl;
    setReadingName(name);
    setReadError(null);
    setNotice(null);
    try {
      const result = await readBudgetInWorker(bytes, charset ?? undefined, ctrl.signal);
      if (ctrl.signal.aborted) return;
      if (!result.ok) {
        setOtherRead(null);
        setReadError(t('costTools.budgetCompare.readError', { name }));
        return;
      }
      setOtherFile({ name, bytes, charset });
      setOtherRead(result.value);
      setChapterFilter('*');
    } catch {
      if (ctrl.signal.aborted) return;
      setOtherRead(null);
      setReadError(t('costTools.budgetCompare.readError', { name }));
    } finally {
      if (!ctrl.signal.aborted) setReadingName(null);
    }
  };

  const onFilePicked = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    await loadOtherBytes(file.name, bytes, null);
  };

  const openName = () => props.budgetName || props.read.budget.header.title || t('costTools.budgetCompare.openBudgetName');
  const pair = createMemo(() => {
    const other = otherRead();
    if (!other) return null;
    const otherName = otherFile()?.name ?? '';
    return swapped()
      ? { base: other, other: props.read, baseName: otherName, otherName: openName(), openIsBase: false }
      : { base: props.read, other, baseName: openName(), otherName, openIsBase: true };
  });

  const comparison = createMemo(() => {
    const p = pair();
    if (!p) return null;
    return compareBudgets(p.base, p.other);
  });

  const moneyBudget = (): Pick<Budget, 'currency' | 'decimals'> => {
    const p = pair();
    const comp = comparison();
    if (!p || !comp) return props.read.budget;
    return {
      currency: p.base.budget.currency,
      decimals: { ...p.base.budget.decimals, amount: comp.amountDecimals, itemPrice: comp.priceDecimals }
    };
  };

  const fmtMoney = (v: number) => formatMoney(v, moneyBudget());
  const fmtSignedMoney = (v: number) => `${v > 0 ? '+' : ''}${fmtMoney(v)}`;
  const fmtPrice = (v: number) => formatMoney(v, moneyBudget(), Math.abs(moneyBudget().decimals.itemPrice));
  const fmtSignedPrice = (v: number) => `${v > 0 ? '+' : ''}${fmtPrice(v)}`;
  const fmtQty = (v: number) =>
    formatFixed(v, Math.min(6, Math.abs(moneyBudget().decimals.quantity)), { decimalStyle: 'locale' });
  const fmtSignedQty = (v: number) => `${v > 0 ? '+' : ''}${fmtQty(v)}`;

  const diffCount = createMemo(() => {
    const c = comparison();
    return c ? c.counts.added + c.counts.removed + c.counts.changed : 0;
  });

  const filteredItems = createMemo(() => {
    const c = comparison();
    if (!c) return [];
    const f = filter();
    const chKey = chapterFilter();
    const needle = query().trim().toLowerCase();
    return c.items.filter((it) => {
      if (f === 'diffs' && it.status === 'unchanged') return false;
      if (f !== 'all' && f !== 'diffs' && it.status !== f) return false;
      if (chKey !== '*' && it.chapterKey !== chKey && it.otherChapterKey !== chKey) return false;
      if (needle !== '') {
        const hay = `${it.code} ${it.otherCode ?? ''} ${it.summary} ${it.otherSummary}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  });

  const itemFlagsText = (it: BudgetItemDiff): string[] => {
    const tags: string[] = [];
    if (it.status !== 'changed') return tags;
    if (it.changes.quantity) tags.push(t('costTools.budgetCompare.flagQty'));
    if (it.changes.price) tags.push(t('costTools.budgetCompare.flagPrice'));
    if (it.changes.unit) tags.push(t('costTools.budgetCompare.flagUnit', { a: it.unit || '—', b: it.otherUnit || '—' }));
    if (it.changes.summary) tags.push(t('costTools.budgetCompare.flagSummary'));
    if (it.changes.text) tags.push(t('costTools.budgetCompare.flagText'));
    if (it.changes.breakdown) tags.push(t('costTools.budgetCompare.flagBreakdown'));
    if (it.changes.moved) {
      tags.push(t('costTools.budgetCompare.flagMoved', { from: it.baseChapterPath || '—', to: it.otherChapterPath || '—' }));
    }
    return tags;
  };

  const openItemIdOf = (it: BudgetItemDiff): string | null => {
    const p = pair();
    if (!p) return null;
    return p.openIsBase ? it.baseId : it.otherId;
  };

  const handleSelectItem = (it: BudgetItemDiff) => {
    const id = openItemIdOf(it);
    if (id) props.onSelectItem?.(id);
  };

  const handleExportExcel = async () => {
    const comp = comparison();
    const p = pair();
    if (!comp || !p) return;
    setNotice(null);
    const filename = `${sanitizeStem(p.baseName)}-vs-${sanitizeStem(p.otherName)}.xlsx`;
    try {
      const bytes = await budgetComparisonToXlsx(
        comp,
        {
          sheetChapters: t('costTools.budgetCompare.sheetChapters'),
          sheetItems: t('costTools.budgetCompare.sheetItems'),
          baseLabel: p.baseName,
          otherLabel: p.otherName,
          colCode: t('costTools.budgetCompare.colCode'),
          colChapter: t('costTools.budgetCompare.colChapter'),
          colUnit: t('costTools.budgetCompare.colUnit'),
          colItem: t('costTools.budgetCompare.colItem'),
          colStatus: t('costTools.budgetCompare.colStatus'),
          colBaseQty: t('costTools.budgetCompare.colBaseQty'),
          colOtherQty: t('costTools.budgetCompare.colOtherQty'),
          colDeltaQty: t('costTools.budgetCompare.colDeltaQty'),
          colBasePrice: t('costTools.budgetCompare.colBasePrice'),
          colOtherPrice: t('costTools.budgetCompare.colOtherPrice'),
          colDeltaPrice: t('costTools.budgetCompare.colDeltaPrice'),
          colBaseAmount: t('costTools.budgetCompare.colBaseAmount'),
          colOtherAmount: t('costTools.budgetCompare.colOtherAmount'),
          colDeltaAmount: t('costTools.budgetCompare.colDeltaAmount'),
          colDeltaPct: t('costTools.budgetCompare.colDeltaPct'),
          colAdded: t('costTools.budgetCompare.colAdded'),
          colRemoved: t('costTools.budgetCompare.colRemoved'),
          colChanged: t('costTools.budgetCompare.colChanged'),
          rootDirectTitle: t('costTools.budgetCompare.rootDirectTitle'),
          rowPem: t('costTools.budgetCompare.rowPem'),
          rowOverhead: t('costTools.budgetCompare.rowOverhead'),
          rowProfit: t('costTools.budgetCompare.rowProfit'),
          rowPec: t('costTools.budgetCompare.rowPec'),
          rowDiscount: t('costTools.budgetCompare.rowDiscount'),
          rowVat: t('costTools.budgetCompare.rowVat'),
          rowTotal: t('costTools.budgetCompare.rowTotal'),
          statusLabels: {
            added: t('costTools.budgetCompare.status_added'),
            removed: t('costTools.budgetCompare.status_removed'),
            changed: t('costTools.budgetCompare.status_changed'),
            unchanged: t('costTools.budgetCompare.status_unchanged')
          }
        },
        p.base.budget.currency
      );
      const saveFile = props.onSaveFile ?? ((opts: SaveFileOptions) => fallbackFilePort.saveFile(opts));
      const ok = await saveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.budgetCompare.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ text: t('costTools.budgetCompare.exportSaved', { name: filename }), failed: false });
    } catch {
      setNotice({ text: t('costTools.budgetCompare.exportFailed', { name: filename }), failed: true });
    }
  };

  const TotalCard: Component<{ label: string; delta: AmountDelta; testId: string }> = (cProps) => (
    <div class={styles.totalCard} data-testid={cProps.testId}>
      <span class={styles.totalLabel}>{cProps.label}</span>
      <div class={styles.totalValues}>
        <span>{fmtMoney(cProps.delta.base)}</span>
        <span>→</span>
        <span>{fmtMoney(cProps.delta.other)}</span>
        <span class={`${styles.totalDelta} ${deltaClass(cProps.delta.delta)}`}>
          {fmtSignedMoney(cProps.delta.delta)} ({formatPct(cProps.delta.deltaPct)})
        </span>
      </div>
    </div>
  );

  const chapterDisplayTitle = (ch: BudgetChapterDiff) =>
    ch.isRootDirect ? t('costTools.budgetCompare.rootDirectTitle') : ch.title || ch.otherTitle || ch.code;

  return (
    <div class={styles.panel} data-testid="budget-compare-panel">
      <input
        ref={fileRef}
        type="file"
        accept=".bc3"
        hidden
        data-testid="budget-compare-file"
        onChange={(e) => void onFilePicked(e.currentTarget)}
      />

      <Show
        when={comparison() ? { comp: comparison()!, p: pair()! } : null}
        fallback={
          <div class={styles.empty}>
            <Show
              when={readingName()}
              fallback={
                <>
                  <p>{t('costTools.budgetCompare.intro')}</p>
                  <Show when={readError()}>
                    {(err) => (
                      <div class={`${styles.warnRow} ${styles.errorRow}`} role="alert" data-testid="budget-compare-error">
                        <AlertTriangle size={14} />
                        <span>{err()}</span>
                      </div>
                    )}
                  </Show>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    data-testid="budget-compare-open"
                    onClick={() => fileRef.click()}
                  >
                    <Upload size={14} />
                    <span>{t('costTools.budgetCompare.openOtherBtn')}</span>
                  </button>
                </>
              }
            >
              {(name) => <p role="status">{t('costTools.budgetCompare.reading', { name: name() })}</p>}
            </Show>
          </div>
        }
      >
        {(ready) => {
          const comp = () => ready().comp;
          const p = () => ready().p;
          return (
            <>
              <div class={styles.toolbar}>
                <div class={styles.pairTag}>
                  <span>{t('costTools.budgetCompare.baseLabel')}:</span>
                  <span class={styles.pairName} title={p().baseName} data-testid="budget-compare-base-name">
                    {p().baseName}
                  </span>
                  <span>→</span>
                  <span>{t('costTools.budgetCompare.otherLabel')}:</span>
                  <span class={styles.pairName} title={p().otherName} data-testid="budget-compare-other-name">
                    {p().otherName}
                  </span>
                </div>
                <div class={styles.toolbarRight}>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    title={t('costTools.budgetCompare.swapTitle')}
                    data-testid="budget-compare-swap"
                    onClick={() => setSwapped((s) => !s)}
                  >
                    <GitCompareArrows size={12} />
                    <span>{t('costTools.budgetCompare.swapBtn')}</span>
                  </button>
                  <Show when={otherFile()}>
                    {(file) => (
                      <label class={styles.charsetField}>
                        <span>{t('costTools.budgetCompare.charsetLabel')}</span>
                        <select
                          class="select"
                          aria-label={t('costTools.budgetCompare.charsetLabel')}
                          data-testid="budget-compare-charset"
                          value={file().charset ?? ''}
                          onChange={(e) => {
                            const next = (e.currentTarget.value || null) as Bc3Charset | null;
                            void loadOtherBytes(file().name, file().bytes, next);
                          }}
                        >
                          <option value="">
                            {t('costTools.budgetCompare.charsetAuto', { name: otherRead()?.charset ?? '' })}
                          </option>
                          <For each={CHARSETS}>{(cs) => <option value={cs}>{cs}</option>}</For>
                        </select>
                      </label>
                    )}
                  </Show>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="budget-compare-change"
                    onClick={() => fileRef.click()}
                  >
                    <Upload size={12} />
                    <span>{t('costTools.budgetCompare.changeOtherBtn')}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    title={t('costTools.budgetCompare.exportExcelTitle')}
                    data-testid="budget-compare-export"
                    onClick={() => void handleExportExcel()}
                  >
                    <FileSpreadsheet size={12} />
                    <span>{t('costTools.budgetCompare.exportExcelBtn')}</span>
                  </button>
                </div>
              </div>

              <Show
                when={
                  comp().currencyMismatch ||
                  comp().ratesDiffer.length > 0 ||
                  comp().decimalsDiffer ||
                  comp().priceBankWarning.base ||
                  comp().priceBankWarning.other ||
                  notice()
                }
              >
                <div class={styles.warnings}>
                  <Show when={comp().currencyMismatch}>
                    {(mm) => (
                      <div class={styles.warnRow} role="alert" data-testid="budget-compare-warn-currency">
                        <AlertTriangle size={14} />
                        <span>
                          {t('costTools.budgetCompare.warnCurrency', {
                            base: mm().base || t('costTools.budgetCompare.warnCurrencyUnknown'),
                            other: mm().other || t('costTools.budgetCompare.warnCurrencyUnknown')
                          })}
                        </span>
                      </div>
                    )}
                  </Show>
                  <Show when={comp().ratesDiffer.length > 0}>
                    <div class={styles.warnRow} data-testid="budget-compare-warn-rates">
                      <AlertTriangle size={14} />
                      <span>
                        {t('costTools.budgetCompare.warnRates', {
                          fields: comp()
                            .ratesDiffer.map((r) => t(`costTools.budgetCompare.rate_${r.field}` as I18nKey))
                            .join(', ')
                        })}
                      </span>
                    </div>
                  </Show>
                  <Show when={comp().decimalsDiffer}>
                    <div class={styles.warnRow} data-testid="budget-compare-warn-decimals">
                      <AlertTriangle size={14} />
                      <span>{t('costTools.budgetCompare.warnDecimals')}</span>
                    </div>
                  </Show>
                  <Show when={comp().priceBankWarning.base || comp().priceBankWarning.other}>
                    <div class={styles.warnRow} data-testid="budget-compare-warn-bank">
                      <AlertTriangle size={14} />
                      <span>{t('costTools.budgetCompare.warnPriceBank')}</span>
                    </div>
                  </Show>
                  <Show when={notice()}>
                    {(n) => (
                      <div
                        class={`${styles.warnRow} ${n().failed ? styles.errorRow : styles.noticeRow}`}
                        role="status"
                        data-testid="budget-compare-notice"
                      >
                        <span>{n().text}</span>
                        <button
                          type="button"
                          class="btn btn-ghost btn-xs"
                          aria-label={t('common.close')}
                          onClick={() => setNotice(null)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    )}
                  </Show>
                </div>
              </Show>

              <div class={styles.totalsGrid}>
                <TotalCard label={t('costTools.budgetCompare.summaryPem')} delta={comp().totals.pem} testId="budget-compare-pem" />
                <Show
                  when={
                    comp().totals.pec.base !== comp().totals.pem.base ||
                    comp().totals.pec.other !== comp().totals.pem.other
                  }
                >
                  <TotalCard label={t('costTools.budgetCompare.summaryPec')} delta={comp().totals.pec} testId="budget-compare-pec" />
                </Show>
                <TotalCard label={t('costTools.budgetCompare.summaryTotal')} delta={comp().totals.total} testId="budget-compare-total" />
              </div>

              <div class={styles.summaryBar} data-testid="budget-compare-summary">
                <span class={`${styles.chip} ${styles.chipAdded}`} data-testid="budget-compare-count-added">
                  {t('costTools.budgetCompare.summaryAdded', {
                    count: comp().counts.added,
                    amount: fmtSignedMoney(comp().totals.addedAmount)
                  })}
                </span>
                <span class={`${styles.chip} ${styles.chipRemoved}`} data-testid="budget-compare-count-removed">
                  {t('costTools.budgetCompare.summaryRemoved', {
                    count: comp().counts.removed,
                    amount: fmtSignedMoney(comp().totals.removedAmount)
                  })}
                </span>
                <span class={`${styles.chip} ${styles.chipChanged}`} data-testid="budget-compare-count-changed">
                  {t('costTools.budgetCompare.summaryChanged', {
                    count: comp().counts.changed,
                    amount: fmtSignedMoney(comp().totals.changedAmount)
                  })}
                </span>
                <span class={styles.chip} data-testid="budget-compare-count-unchanged">
                  {t('costTools.budgetCompare.summaryUnchanged', { count: comp().counts.unchanged })}
                </span>
              </div>

              <div class={styles.controlsRow}>
                <div class={styles.tabGroup} role="tablist" aria-label={t('costTools.budgetCompare.title')}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab() === 'chapters'}
                    class={`${styles.filterBtn} ${tab() === 'chapters' ? styles.filterBtnActive : ''}`}
                    data-testid="budget-compare-tab-chapters"
                    onClick={() => setTab('chapters')}
                  >
                    {t('costTools.budgetCompare.viewChapters', { count: comp().chapters.length })}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab() === 'items'}
                    class={`${styles.filterBtn} ${tab() === 'items' ? styles.filterBtnActive : ''}`}
                    data-testid="budget-compare-tab-items"
                    onClick={() => setTab('items')}
                  >
                    {t('costTools.budgetCompare.viewItems', { count: comp().items.length })}
                  </button>
                </div>

                <Show when={tab() === 'items'}>
                  <div class={styles.filters}>
                    {(
                      [
                        ['diffs', 'costTools.budgetCompare.filterDiffs', diffCount()],
                        ['all', 'costTools.budgetCompare.filterAll', comp().counts.total],
                        ['changed', 'costTools.budgetCompare.filterChanged', comp().counts.changed],
                        ['added', 'costTools.budgetCompare.filterAdded', comp().counts.added],
                        ['removed', 'costTools.budgetCompare.filterRemoved', comp().counts.removed],
                        ['unchanged', 'costTools.budgetCompare.filterUnchanged', comp().counts.unchanged]
                      ] as const
                    ).map(([id, key, count]) => (
                      <button
                        type="button"
                        class={`${styles.filterBtn} ${filter() === id ? styles.filterBtnActive : ''}`}
                        aria-pressed={filter() === id}
                        data-testid={`budget-compare-filter-${id}`}
                        onClick={() => setFilter(id)}
                      >
                        {t(key, { count })}
                      </button>
                    ))}
                    <select
                      class="select"
                      aria-label={t('costTools.budgetCompare.colChapter')}
                      data-testid="budget-compare-chapter-select"
                      value={chapterFilter()}
                      onChange={(e) => setChapterFilter(e.currentTarget.value)}
                    >
                      <option value="*">{t('costTools.budgetCompare.chapterAll')}</option>
                      <For each={comp().chapters}>
                        {(ch) => (
                          <option value={ch.key}>
                            {ch.code ? `${ch.code} · ` : ''}
                            {chapterDisplayTitle(ch)}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>
                  <label class={styles.searchWrap}>
                    <Search size={12} />
                    <input
                      type="search"
                      class="input"
                      value={query()}
                      placeholder={t('costTools.budgetCompare.searchPlaceholder')}
                      aria-label={t('costTools.budgetCompare.searchPlaceholder')}
                      data-testid="budget-compare-search"
                      onInput={(e) => setQuery(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Escape' && query()) {
                          e.stopPropagation();
                          setQuery('');
                        }
                      }}
                    />
                  </label>
                </Show>
              </div>

              <Show
                when={tab() === 'chapters'}
                fallback={
                  <div class={styles.tableWrap} data-lazy-scroll data-testid="budget-compare-items-table">
                    <div class={styles.itemHead}>
                      <span>{t('costTools.budgetCompare.colStatus')}</span>
                      <span>{t('costTools.budgetCompare.colCode')}</span>
                      <span>{t('costTools.budgetCompare.colUnit')}</span>
                      <span>{t('costTools.budgetCompare.colItem')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colBaseQty')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colOtherQty')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colDeltaQty')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colBasePrice')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colOtherPrice')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colDeltaPrice')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colBaseAmount')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colOtherAmount')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colDeltaAmount')}</span>
                      <span class={styles.num}>{t('costTools.budgetCompare.colDeltaPct')}</span>
                    </div>
                    <Show
                      when={filteredItems().length > 0}
                      fallback={
                        <div class={styles.emptyTable}>
                          {diffCount() === 0 && filter() === 'diffs'
                            ? t('costTools.budgetCompare.noDifferences')
                            : t('costTools.budgetCompare.noFilteredMatches')}
                        </div>
                      }
                    >
                      <LazyRows items={filteredItems()} rowPx={ROW_PX}>
                        {(it) => {
                          const selectable = () => openItemIdOf(it) !== null;
                          const flags = () => itemFlagsText(it);
                          return (
                            <div
                              class={`${styles.itemRow} ${selectable() ? styles.clickable : ''}`}
                              tabIndex={selectable() ? 0 : undefined}
                              data-testid="budget-compare-item-row"
                              data-status={it.status}
                              data-code={it.code}
                              onClick={() => handleSelectItem(it)}
                              onKeyDown={(e) => {
                                if (selectable() && (e.key === 'Enter' || e.key === ' ')) {
                                  e.preventDefault();
                                  handleSelectItem(it);
                                }
                              }}
                            >
                              <span>
                                <span class={statusBadgeClass(it.status)}>{t(STATUS_KEY[it.status])}</span>
                              </span>
                              <span class={styles.codeCell} title={it.otherCode ? `${it.code} → ${it.otherCode}` : it.code}>
                                {it.code}
                              </span>
                              <span>{it.unit || it.otherUnit}</span>
                              <span class={styles.nameCell} title={flags().length > 0 ? `${it.summary} · ${flags().join(', ')}` : it.summary}>
                                {it.summary || it.otherSummary}
                                <Show when={flags().length > 0}>
                                  <span class={styles.flagsCell}>{flags().join(' · ')}</span>
                                </Show>
                              </span>
                              <span class={styles.num}>{it.status === 'added' ? '—' : fmtQty(it.baseQuantity)}</span>
                              <span class={styles.num}>{it.status === 'removed' ? '—' : fmtQty(it.otherQuantity)}</span>
                              <span class={`${styles.num} ${deltaClass(it.deltaQuantity)}`}>
                                {it.deltaQuantity === 0 ? '—' : fmtSignedQty(it.deltaQuantity)}
                              </span>
                              <span class={styles.num}>{it.status === 'added' ? '—' : fmtPrice(it.basePrice)}</span>
                              <span class={styles.num}>{it.status === 'removed' ? '—' : fmtPrice(it.otherPrice)}</span>
                              <span class={`${styles.num} ${deltaClass(it.deltaPrice)}`}>
                                {it.deltaPrice === 0 ? '—' : fmtSignedPrice(it.deltaPrice)}
                              </span>
                              <span class={styles.num}>{it.status === 'added' ? '—' : fmtMoney(it.baseAmount)}</span>
                              <span class={styles.num}>{it.status === 'removed' ? '—' : fmtMoney(it.otherAmount)}</span>
                              <span class={`${styles.num} ${deltaClass(it.deltaAmount)}`}>
                                {it.deltaAmount === 0 ? '—' : fmtSignedMoney(it.deltaAmount)}
                              </span>
                              <span class={`${styles.num} ${deltaClass(it.deltaAmount)}`}>{formatPct(it.deltaAmountPct)}</span>
                            </div>
                          );
                        }}
                      </LazyRows>
                    </Show>
                  </div>
                }
              >
                <div class={styles.tableWrap} data-testid="budget-compare-chapters-table">
                  <div class={styles.chapterHead}>
                    <span>{t('costTools.budgetCompare.colStatus')}</span>
                    <span>{t('costTools.budgetCompare.colCode')}</span>
                    <span>{t('costTools.budgetCompare.colChapter')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colBaseAmount')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colOtherAmount')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colDeltaAmount')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colDeltaPct')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colChanges')}</span>
                  </div>
                  <Show
                    when={comp().chapters.length > 0}
                    fallback={<div class={styles.emptyTable}>{t('costTools.budgetCompare.noDifferences')}</div>}
                  >
                    <For each={comp().chapters}>
                      {(ch) => (
                        <div
                          class={`${styles.chapterRow} ${styles.clickable}`}
                          tabIndex={0}
                          data-testid="budget-compare-chapter-row"
                          data-status={ch.status}
                          data-code={ch.code}
                          onClick={() => {
                            setChapterFilter(ch.key);
                            setFilter(ch.counts.added + ch.counts.removed + ch.counts.changed > 0 ? 'diffs' : 'all');
                            setTab('items');
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setChapterFilter(ch.key);
                              setFilter(ch.counts.added + ch.counts.removed + ch.counts.changed > 0 ? 'diffs' : 'all');
                              setTab('items');
                            }
                          }}
                        >
                          <span>
                            <span class={statusBadgeClass(ch.status)}>{t(STATUS_KEY[ch.status])}</span>
                          </span>
                          <span class={styles.codeCell}>{ch.code || '—'}</span>
                          <span class={styles.nameCell} title={chapterDisplayTitle(ch)}>
                            {chapterDisplayTitle(ch)}
                            <Show when={ch.movedOut > 0 || ch.movedIn > 0}>
                              <span class={styles.flagsCell}>
                                {t('costTools.budgetCompare.chapterMovedNote', { out: ch.movedOut, in: ch.movedIn })}
                              </span>
                            </Show>
                          </span>
                          <span class={styles.num}>{ch.status === 'added' ? '—' : fmtMoney(ch.baseAmount)}</span>
                          <span class={styles.num}>{ch.status === 'removed' ? '—' : fmtMoney(ch.otherAmount)}</span>
                          <span class={`${styles.num} ${deltaClass(ch.deltaAmount)}`}>
                            {ch.deltaAmount === 0 ? '—' : fmtSignedMoney(ch.deltaAmount)}
                          </span>
                          <span class={`${styles.num} ${deltaClass(ch.deltaAmount)}`}>{formatPct(ch.deltaPct)}</span>
                          <span class={styles.num}>
                            +{ch.counts.added} / −{ch.counts.removed} / ~{ch.counts.changed}
                          </span>
                        </div>
                      )}
                    </For>
                  </Show>
                </div>
              </Show>
            </>
          );
        }}
      </Show>
    </div>
  );
};
