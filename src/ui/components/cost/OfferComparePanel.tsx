import { batch, createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, untrack, type Component } from 'solid-js';
import { withRows } from '../../../domain/cost/budgetExtras';
import type { Bc3Charset } from '../../../domain/cost/charset';
import {
  addOfferRows,
  applyOfferChange,
  compareOffers,
  offerComparisonToXlsx,
  offerNameFromFile,
  offersOf,
  planApplyOffer,
  removeOfferRows,
  selectOfferRows,
  updateOfferRows,
  type ApplyOfferMode,
  type ContractorOffer,
  type LoadedContractorOffer,
  type OfferItemCell,
  type OfferMatrixChapter,
  type OfferSummary,
  type OfferWarning
} from '../../../domain/cost/contractorOffers';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { Budget } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { readBudgetInWorker } from '../../../infrastructure/cost/budgetReader';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { formatFixed, formatNumber, t, type I18nKey } from '../../i18n';
import { AlertTriangle, Check, CheckCircle2, FileSpreadsheet, Pencil, Plus, Search, Trash2, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney } from './costFormat';
import styles from './OfferComparePanel.module.css';

const ROW_PX = 28;
const CHARSETS: readonly Bc3Charset[] = ['ANSI', '850', '437', 'UTF-8'];
const fallbackFilePort = new WebFilePort();

type ViewTab = 'chapters' | 'items';
type ItemFilter = 'all' | 'alerts' | 'diffs';
type CellMetric = 'price' | 'amount';

interface DecodedEntry {
  blob: Blob;
  charset: Bc3Charset | undefined;
  read: ReadBudget | null;
  error: boolean;
}

function formatPct(value: number | null): string {
  if (value === null) return '—';
  const sign = value > 0 ? '+' : '';
  return `${sign}${formatNumber(value, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 })}`;
}

function deltaClass(value: number): string {
  if (value < 0) return styles.deltaNeg;
  if (value > 0) return styles.deltaPos;
  return styles.deltaZero;
}

function sanitizeStem(name: string): string {
  return (
    name
      .trim()
      .replace(/\.bc3$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-') || 'ofertas'
  );
}

function trapModalTab(dialogEl: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab') return;
  const focusables = dialogEl.querySelectorAll<HTMLElement>(
    'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
  );
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

export interface OfferComparePanelProps {
  store: BudgetPanelStore;
  read: ReadBudget;
  budgetName: string;
  onSelectItem?: (itemId: string) => void;
  onSaveFile?: (options: SaveFileOptions) => Promise<boolean>;
}

/**
 * Multi-contractor bid comparison against the base budget (A2):
 * item-by-item and chapter-by-chapter comparison matrix, structured warnings of
 * everything each bidder altered, offer selection/awarding, and applying winning prices.
 */
export const OfferComparePanel: Component<OfferComparePanelProps> = (props) => {
  let fileRef!: HTMLInputElement;
  const controllers = new Set<AbortController>();
  onCleanup(() => {
    for (const c of controllers) c.abort();
    controllers.clear();
  });

  // Cache decoded ReadBudget by offer id (invalidated only if blob or charset changes)
  const [decodedMap, setDecodedMap] = createSignal<Record<string, DecodedEntry>>({});
  const [readingCount, setReadingCount] = createSignal(0);
  const [notice, setNotice] = createSignal<{ text: string; kind: 'info' | 'warn' | 'error' } | null>(null);

  const [tab, setTab] = createSignal<ViewTab>('chapters');
  const [metric, setMetric] = createSignal<CellMetric>('price');
  const [filter, setFilter] = createSignal<ItemFilter>('all');
  const [chapterFilter, setChapterFilter] = createSignal<string>('*');
  const [query, setQuery] = createSignal('');
  const [warningsFor, setWarningsFor] = createSignal<string | null>(null);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [applyingId, setApplyingId] = createSignal<string | null>(null);

  const storedOffers = createMemo(() => offersOf(props.read.budget));

  // Decode any new/changed blobs from `budget.extras.offers` (works across reload, undo, tabs, detached window)
  createEffect(() => {
    const entries = storedOffers();
    const currentCache = untrack(decodedMap);
    const activeIds = new Set(entries.map((e) => e.id));

    // Prune removed entries from cache
    const staleKeys = Object.keys(currentCache).filter((k) => !activeIds.has(k));
    if (staleKeys.length > 0) {
      setDecodedMap((prev) => {
        const next = { ...prev };
        for (const k of staleKeys) delete next[k];
        return next;
      });
    }

    for (const { id, offer } of entries) {
      const cached = currentCache[id];
      if (cached && cached.blob === offer.bc3 && cached.charset === offer.charset) continue;
      // Reserve slot so re-runs don't spawn duplicate reads for the same blob+charset
      setDecodedMap((prev) => ({
        ...prev,
        [id]: { blob: offer.bc3, charset: offer.charset, read: null, error: false }
      }));
      const ctrl = new AbortController();
      controllers.add(ctrl);
      setReadingCount((n) => n + 1);
      void (async () => {
        try {
          const bytes = new Uint8Array(await offer.bc3.arrayBuffer());
          const result = await readBudgetInWorker(bytes, offer.charset, ctrl.signal);
          if (ctrl.signal.aborted) return;
          setDecodedMap((prev) => {
            const cur = prev[id];
            if (!cur || cur.blob !== offer.bc3 || cur.charset !== offer.charset) return prev;
            return {
              ...prev,
              [id]: {
                blob: offer.bc3,
                charset: offer.charset,
                read: result.ok ? result.value : null,
                error: !result.ok
              }
            };
          });
        } catch {
          if (ctrl.signal.aborted) return;
          setDecodedMap((prev) => {
            const cur = prev[id];
            if (!cur || cur.blob !== offer.bc3 || cur.charset !== offer.charset) return prev;
            return { ...prev, [id]: { blob: offer.bc3, charset: offer.charset, read: null, error: true } };
          });
        } finally {
          controllers.delete(ctrl);
          setReadingCount((n) => Math.max(0, n - 1));
        }
      })();
    }
  });

  /** Not until all have been read: the first of two is not the cheapest of them because the other one takes longer. */
  const loadedOffers = createMemo<LoadedContractorOffer[]>((before) => {
    const cache = decodedMap();
    if (storedOffers().some(({ id }) => !cache[id] || (!cache[id].read && !cache[id].error))) return before;
    const out: LoadedContractorOffer[] = [];
    for (const { id, offer } of storedOffers()) {
      const dec = cache[id];
      if (dec && dec.blob === offer.bc3 && dec.charset === offer.charset && dec.read) {
        out.push({ id, offer, read: dec.read });
      }
    }
    return out;
  }, []);

  const failedOffers = createMemo(() => {
    const cache = decodedMap();
    return storedOffers().flatMap(({ id, offer }) => (cache[id]?.blob === offer.bc3 && cache[id].error ? [{ id, name: offer.name }] : []));
  });

  const comparison = createMemo(() => {
    const list = loadedOffers();
    if (list.length === 0) return null;
    return compareOffers(props.read, list);
  });

  const moneyBudget = (): Pick<Budget, 'currency' | 'decimals'> => {
    const comp = comparison();
    if (!comp) return props.read.budget;
    return {
      currency: props.read.budget.currency,
      decimals: { ...props.read.budget.decimals, amount: comp.amountDecimals, itemPrice: comp.priceDecimals }
    };
  };

  const fmtMoney = (v: number) => formatMoney(v, moneyBudget());
  const fmtPrice = (v: number) => formatMoney(v, moneyBudget(), Math.abs(moneyBudget().decimals.itemPrice));
  const fmtQty = (v: number) =>
    formatFixed(v, Math.min(6, Math.abs(moneyBudget().decimals.quantity)), { decimalStyle: 'locale' });

  const formatWarning = (w: OfferWarning): string => {
    switch (w.kind) {
      case 'currencyMismatch':
        return t('costTools.offers.warnCurrency', {
          base: w.baseCurrency || t('costTools.budgetCompare.warnCurrencyUnknown'),
          offer: w.offerCurrency || t('costTools.budgetCompare.warnCurrencyUnknown')
        });
      case 'removedItems':
        return t('costTools.offers.warnRemoved', { count: w.count ?? 0, amount: fmtMoney(Math.abs(w.amount ?? 0)) });
      case 'addedItems':
        return t('costTools.offers.warnAdded', { count: w.count ?? 0, amount: fmtMoney(w.amount ?? 0) });
      case 'quantityChanged':
        return t('costTools.offers.warnQtyChanged', { count: w.count ?? 0 });
      case 'unitChanged':
        return t('costTools.offers.warnUnitChanged', { count: w.count ?? 0 });
      case 'zeroPricedItems':
        return t('costTools.offers.warnZeroPrice', { count: w.count ?? 0 });
      case 'ratesChanged':
        return t('costTools.offers.warnRatesChanged', {
          fields: (w.rateFields ?? [])
            .map((f) => t(`costTools.budgetCompare.rate_${f}` as I18nKey))
            .join(', ')
        });
      case 'textChanged':
        return t('costTools.offers.warnTextChanged', { count: w.count ?? 0 });
      case 'breakdownChanged':
        return t('costTools.offers.warnBreakdownChanged', { count: w.count ?? 0 });
      case 'movedItems':
        return t('costTools.offers.warnMovedItems', { count: w.count ?? 0 });
      case 'decimalsDiffer':
        return t('costTools.offers.warnDecimals');
      case 'priceBank':
        return t('costTools.offers.warnPriceBank');
    }
  };

  const cellTooltip = (offerName: string, cell: OfferItemCell): string => {
    if (cell.status === 'absent') return `${offerName}: ${t('costTools.offers.cellAbsent')}`;
    if (cell.status === 'removed') return `${offerName}: ${t('costTools.offers.cellRemoved')}`;
    const parts: string[] = [
      `${offerName}: ${fmtPrice(cell.price)} × ${fmtQty(cell.quantity)} = ${fmtMoney(cell.amount)}`
    ];
    if (cell.status === 'added') parts.push(t('costTools.offers.cellAdded'));
    if (cell.flags.quantity) parts.push(t('costTools.offers.flagQty'));
    if (cell.flags.unit) parts.push(t('costTools.offers.flagUnit', { unit: cell.otherUnit || '—' }));
    if (cell.flags.zeroPrice) parts.push(t('costTools.offers.flagZero'));
    if (cell.flags.summary || cell.flags.text) parts.push(t('costTools.offers.flagText'));
    if (cell.flags.breakdown) parts.push(t('costTools.offers.flagBreakdown'));
    if (cell.flags.moved) parts.push(t('costTools.offers.flagMoved'));
    return parts.join(' · ');
  };

  const onFilesPicked = async (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) return;
    setNotice(null);
    const picked: Array<{ offer: ContractorOffer; read: ReadBudget }> = [];
    const failed: string[] = [];

    for (const file of files) {
      const ctrl = new AbortController();
      controllers.add(ctrl);
      setReadingCount((n) => n + 1);
      try {
        const rawBytes = new Uint8Array(await file.arrayBuffer());
        // Preserve bytes in Blob BEFORE `readBudgetInWorker` transfers (detaches) the worker buffer!
        const blob = new Blob([rawBytes], { type: 'application/octet-stream' });
        const result = await readBudgetInWorker(rawBytes.slice(), undefined, ctrl.signal);
        if (ctrl.signal.aborted) return;
        if (!result.ok) {
          failed.push(file.name);
          continue;
        }
        const offer: ContractorOffer = {
          name: offerNameFromFile(file.name),
          fileName: file.name,
          date: todayIsoUtc(),
          bc3: blob
        };
        picked.push({ offer, read: result.value });
      } catch {
        failed.push(file.name);
      } finally {
        controllers.delete(ctrl);
        setReadingCount((n) => Math.max(0, n - 1));
      }
    }

    // Now, and not before: the budget may have changed while they were read.
    const rows: ReturnType<typeof addOfferRows>['rows'] = [];
    const preDecoded: Array<{ id: string; blob: Blob; read: ReadBudget }> = [];
    let extras = props.read.budget.extras;
    for (const { offer, read } of picked) {
      const added = addOfferRows({ extras }, offer);
      rows.push(...added.rows);
      extras = withRows(extras, added.rows);
      preDecoded.push({ id: added.id, blob: offer.bc3, read });
    }

    if (rows.length > 0) {
      let refusal: ReturnType<BudgetPanelStore['edit']> = null;
      batch(() => {
        setDecodedMap((prev) => {
          const next = { ...prev };
          for (const item of preDecoded) {
            next[item.id] = { blob: item.blob, charset: undefined, read: item.read, error: false };
          }
          return next;
        });
        refusal = props.store.edit({ do: 'extras', rows });
      });
      if (refusal) {
        setNotice({ text: t('costTools.offers.saveFailed'), kind: 'error' });
        return;
      }
    }
    if (failed.length > 0) {
      setNotice({ text: t('costTools.offers.readFailed', { names: failed.join(', ') }), kind: 'error' });
    } else if (rows.length > 0) {
      setNotice({ text: t('costTools.offers.addedNotice', { count: rows.length }), kind: 'info' });
    }
  };

  const handleToggleSelect = (summary: OfferSummary) => {
    const nextId = summary.selected ? null : summary.id;
    const rows = selectOfferRows(props.read.budget, nextId);
    if (rows.length > 0) {
      props.store.edit({ do: 'extras', rows });
      setNotice({
        text: nextId
          ? t('costTools.offers.selectedNotice', { name: summary.name })
          : t('costTools.offers.deselectedNotice'),
        kind: 'info'
      });
    }
  };

  const handleRemove = (summary: Pick<OfferSummary, 'id' | 'name'>) => {
    if (warningsFor() === summary.id) setWarningsFor(null);
    if (editingId() === summary.id) setEditingId(null);
    if (applyingId() === summary.id) setApplyingId(null);
    props.store.edit({ do: 'extras', rows: removeOfferRows(summary.id) });
    setNotice({ text: t('costTools.offers.removedNotice', { name: summary.name }), kind: 'info' });
  };

  const filteredItems = createMemo(() => {
    const comp = comparison();
    if (!comp) return [];
    const f = filter();
    const chKey = chapterFilter();
    const needle = query().trim().toLowerCase();
    return comp.items.filter((it) => {
      if (f === 'alerts' && !it.anyAlert) return false;
      if (f === 'diffs') {
        const anyDiff = comp.offers.some((o) => {
          const c = it.cells[o.id];
          return c && c.status !== 'unchanged' && c.status !== 'absent';
        });
        if (!anyDiff) return false;
      }
      if (chKey !== '*' && it.chapterKey !== chKey) return false;
      if (needle !== '') {
        const hay = `${it.code} ${it.summary} ${it.chapterCode} ${it.chapterTitle}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
  });

  const handleExportExcel = async () => {
    const comp = comparison();
    if (!comp) return;
    setNotice(null);
    const baseStem = sanitizeStem(props.budgetName || props.read.budget.header.title);
    const filename = `${baseStem}-ofertas.xlsx`;
    try {
      const bytes = await offerComparisonToXlsx(
        comp,
        {
          sheetSummary: t('costTools.offers.sheetSummary'),
          sheetItems: t('costTools.offers.sheetItems'),
          sheetWarnings: t('costTools.offers.sheetWarnings'),
          colCode: t('costTools.budgetCompare.colCode'),
          colChapter: t('costTools.budgetCompare.colChapter'),
          colUnit: t('costTools.budgetCompare.colUnit'),
          colItem: t('costTools.budgetCompare.colItem'),
          colBaseQty: t('costTools.budgetCompare.colBaseQty'),
          colBasePrice: t('costTools.budgetCompare.colBasePrice'),
          colBaseAmount: t('costTools.budgetCompare.colBaseAmount'),
          colOfferPrice: (name) => t('costTools.offers.colOfferPrice', { name }),
          colOfferAmount: (name) => t('costTools.offers.colOfferAmount', { name }),
          colOfferDelta: (name) => t('costTools.offers.colOfferDelta', { name }),
          colOfferDeltaPct: (name) => t('costTools.offers.colOfferDeltaPct', { name }),
          colContractor: t('costTools.offers.colContractor'),
          colSeverity: t('costTools.offers.colSeverity'),
          colWarning: t('costTools.offers.colWarning'),
          colAlerts: t('costTools.offers.colAlerts'),
          rowPem: t('costTools.budgetCompare.rowPem'),
          rowPec: t('costTools.budgetCompare.rowPec'),
          rowTotal: t('costTools.budgetCompare.rowTotal'),
          rowHomogeneousPem: t('costTools.offers.homogeneousPem'),
          rowMatchedBasePem: t('costTools.offers.matchedBasePem'),
          rowSelected: t('costTools.offers.rowSelected'),
          yes: t('costTools.offers.yes'),
          no: t('costTools.offers.no'),
          rootDirectTitle: t('costTools.budgetCompare.rootDirectTitle'),
          severityDanger: t('costTools.offers.severityDanger'),
          severityWarn: t('costTools.offers.severityWarn'),
          warningText: formatWarning
        },
        props.read.budget.currency
      );
      const saveFile = props.onSaveFile ?? ((opts: SaveFileOptions) => fallbackFilePort.saveFile(opts));
      const ok = await saveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.budgetCompare.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ text: t('costTools.offers.exportSaved', { name: filename }), kind: 'info' });
    } catch {
      setNotice({ text: t('costTools.offers.exportFailed', { name: filename }), kind: 'error' });
    }
  };

  const chapterDisplayTitle = (ch: OfferMatrixChapter) =>
    ch.isRootDirect ? t('costTools.budgetCompare.rootDirectTitle') : ch.title || ch.code;

  const chapterGridCols = () => {
    const count = comparison()?.offers.length ?? 0;
    return `68px minmax(140px, 1fr) 96px ${Array.from({ length: count }, () => '112px').join(' ')}`;
  };

  const itemGridCols = () => {
    const count = comparison()?.offers.length ?? 0;
    return `74px 36px minmax(140px, 1fr) 68px 84px ${Array.from({ length: count }, () => '108px').join(' ')}`;
  };

  const activeWarningsOffer = createMemo(() => {
    const comp = comparison();
    const id = warningsFor();
    if (!comp || !id) return null;
    return comp.offers.find((o) => o.id === id) ?? null;
  });

  const editingEntry = createMemo(() => {
    const id = editingId();
    if (!id) return null;
    return storedOffers().find((o) => o.id === id) ?? null;
  });

  const applyingEntry = createMemo(() => {
    const id = applyingId();
    if (!id) return null;
    return loadedOffers().find((o) => o.id === id) ?? null;
  });

  return (
    <div class={styles.panel} data-testid="offers-panel">
      <input
        ref={fileRef}
        type="file"
        accept=".bc3"
        multiple
        hidden
        data-testid="offers-file-input"
        onChange={(e) => void onFilesPicked(e.currentTarget)}
      />

      <Show
        when={comparison()}
        fallback={
          <div class={styles.empty}>
            <Show
              when={readingCount() > 0}
              fallback={
                <>
                  <p>{t('costTools.offers.intro')}</p>
                  <UnreadOffers offers={failedOffers()} onEdit={setEditingId} onRemove={handleRemove} />
                  <Show when={notice()}>
                    {(n) => (
                      <div
                        class={`${styles.noticeRow} ${n().kind === 'error' ? styles.noticeError : ''}`}
                        role="alert"
                        data-testid="offers-notice"
                      >
                        <AlertTriangle size={14} />
                        <span>{n().text}</span>
                      </div>
                    )}
                  </Show>
                  <button
                    type="button"
                    class="btn btn-primary btn-sm"
                    data-testid="offers-add-btn"
                    onClick={() => fileRef.click()}
                  >
                    <Plus size={14} />
                    <span>{t('costTools.offers.addBtn')}</span>
                  </button>
                </>
              }
            >
              <p role="status">{t('costTools.offers.reading')}</p>
            </Show>
          </div>
        }
      >
        {(comp) => (
          <>
            <div class={styles.toolbar}>
              <span class={styles.toolbarTitle} data-testid="offers-count">
                {t('costTools.offers.headerSummary', {
                  count: comp().offers.length,
                  basePem: fmtMoney(comp().basePem)
                })}
              </span>
              <div class={styles.toolbarRight}>
                <button
                  type="button"
                  class="btn btn-primary btn-xs"
                  data-testid="offers-add-btn"
                  onClick={() => fileRef.click()}
                >
                  <Plus size={12} />
                  <span>{t('costTools.offers.addMoreBtn')}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="offers-export"
                  onClick={() => void handleExportExcel()}
                >
                  <FileSpreadsheet size={12} />
                  <span>{t('costTools.budgetCompare.exportExcelBtn')}</span>
                </button>
              </div>
            </div>

            <Show when={notice() || failedOffers().length > 0}>
              <UnreadOffers offers={failedOffers()} onEdit={setEditingId} onRemove={handleRemove} />
              <Show when={notice()}>
                {(n) => (
                  <div
                    class={`${styles.noticeRow} ${
                      n().kind === 'error' ? styles.noticeError : n().kind === 'warn' ? styles.noticeWarn : ''
                    }`}
                    role={n().kind === 'error' ? 'alert' : 'status'}
                    data-testid="offers-notice"
                  >
                    <span>{n().text}</span>
                    <button
                      type="button"
                      class={styles.iconBtn}
                      aria-label={t('common.close')}
                      onClick={() => setNotice(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )}
              </Show>
            </Show>

            <div class={styles.cardsStrip} data-testid="offers-cards">
              <For each={comp().offers}>
                {(offer) => {
                  const hasQtyOrOmit = () =>
                    offer.warnings.some((w) => w.kind === 'quantityChanged' || w.kind === 'removedItems');
                  return (
                    <div
                      class={`${styles.card} ${offer.selected ? styles.cardSelected : ''}`}
                      data-testid={`offer-card-${offer.id}`}
                      data-selected={offer.selected ? 'true' : 'false'}
                    >
                      <div class={styles.cardHead}>
                        <Show when={offer.rankByPem !== null}>
                          <span
                            class={`${styles.rankBadge} ${offer.rankByPem === 1 ? styles.rankFirst : ''}`}
                            data-testid={`offer-rank-${offer.id}`}
                          >
                            #{offer.rankByPem}
                          </span>
                        </Show>
                        <span class={styles.cardName} title={offer.name}>
                          {offer.name}
                        </span>
                        <Show when={offer.selected}>
                          <span class={styles.selectedBadge} data-testid={`offer-selected-badge-${offer.id}`}>
                            <Check size={10} />
                            <span>{t('costTools.offers.selectedTag')}</span>
                          </span>
                        </Show>
                        <button
                          type="button"
                          class={styles.iconBtn}
                          title={t('costTools.offers.editBtn')}
                          aria-label={t('costTools.offers.editBtn')}
                          data-testid={`offer-edit-${offer.id}`}
                          onClick={() => setEditingId(offer.id)}
                        >
                          <Pencil size={12} />
                        </button>
                        <button
                          type="button"
                          class={styles.iconBtn}
                          title={t('costTools.offers.removeBtn')}
                          aria-label={t('costTools.offers.removeBtn')}
                          data-testid={`offer-remove-${offer.id}`}
                          onClick={() => handleRemove(offer)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>

                      <div class={styles.cardMetrics}>
                        <div class={styles.cardRow}>
                          <span>{t('costTools.budgetCompare.summaryPem')}</span>
                          <span class={styles.cardVal} data-testid={`offer-pem-${offer.id}`}>
                            {fmtMoney(offer.pem.other)}{' '}
                            <span class={deltaClass(offer.pem.delta)}>({formatPct(offer.pem.deltaPct)})</span>
                          </span>
                        </div>
                        <Show when={hasQtyOrOmit() && offer.comparable}>
                          <div class={styles.cardRow} title={t('costTools.offers.homogeneousHint')}>
                            <span>{t('costTools.offers.homogeneousShort')}</span>
                            <span class={styles.cardVal} data-testid={`offer-hom-pem-${offer.id}`}>
                              {fmtMoney(offer.homogeneousPem)}
                            </span>
                          </div>
                        </Show>
                        <div class={styles.cardRow}>
                          <span>{t('costTools.budgetCompare.summaryTotal')}</span>
                          <span class={styles.cardVal} data-testid={`offer-total-${offer.id}`}>
                            {fmtMoney(offer.total.other)}
                          </span>
                        </div>
                      </div>

                      <div class={styles.cardWarnings}>
                        <Show
                          when={offer.warnings.length > 0}
                          fallback={
                            <span class={`${styles.warnPill} ${styles.warnPillOk}`} data-testid={`offer-clean-${offer.id}`}>
                              <CheckCircle2 size={10} />
                              <span>{t('costTools.offers.noWarnings')}</span>
                            </span>
                          }
                        >
                          <button
                            type="button"
                            class={`${styles.warnPill} ${offer.dangerCount > 0 ? styles.warnPillDanger : ''}`}
                            aria-expanded={warningsFor() === offer.id}
                            data-testid={`offer-warnings-btn-${offer.id}`}
                            onClick={() => setWarningsFor((cur) => (cur === offer.id ? null : offer.id))}
                          >
                            <AlertTriangle size={10} />
                            <span>
                              {t('costTools.offers.warningsCount', { count: offer.warnings.length })}
                            </span>
                          </button>
                        </Show>
                      </div>

                      <div class={styles.cardActions}>
                        <button
                          type="button"
                          class={`btn btn-xs ${offer.selected ? 'btn-primary' : 'btn-secondary'}`}
                          aria-pressed={offer.selected}
                          data-testid={`offer-select-${offer.id}`}
                          onClick={() => handleToggleSelect(offer)}
                        >
                          <Check size={11} />
                          <span>
                            {offer.selected ? t('costTools.offers.chosenBtn') : t('costTools.offers.chooseBtn')}
                          </span>
                        </button>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          disabled={!offer.comparable}
                          title={
                            offer.comparable
                              ? t('costTools.offers.applyBtnTitle')
                              : t('costTools.offers.applyDisabledCurrency')
                          }
                          data-testid={`offer-apply-${offer.id}`}
                          onClick={() => setApplyingId(offer.id)}
                        >
                          {t('costTools.offers.applyBtn')}
                        </button>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>

            <Show when={activeWarningsOffer()}>
              {(offer) => (
                <div class={styles.warningsDrawer} role="region" aria-label={t('costTools.offers.warningsDrawerTitle', { name: offer().name })} data-testid="offers-warnings-drawer">
                  <div class={styles.warningsHead}>
                    <span>{t('costTools.offers.warningsDrawerTitle', { name: offer().name })}</span>
                    <button
                      type="button"
                      class={styles.iconBtn}
                      aria-label={t('common.close')}
                      onClick={() => setWarningsFor(null)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                  <For each={offer().warnings}>
                    {(w) => (
                      <div
                        class={`${styles.warningItem} ${w.severity === 'danger' ? styles.warningItemDanger : styles.warningItemWarn}`}
                        data-testid={`offer-warning-${w.kind}`}
                      >
                        <AlertTriangle size={12} />
                        <span>{formatWarning(w)}</span>
                      </div>
                    )}
                  </For>
                </div>
              )}
            </Show>

            <div class={styles.controlsRow}>
              <div class={styles.tabGroup} role="tablist" aria-label={t('costTools.offers.title')}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab() === 'chapters'}
                  class={`${styles.filterBtn} ${tab() === 'chapters' ? styles.filterBtnActive : ''}`}
                  data-testid="offers-tab-chapters"
                  onClick={() => setTab('chapters')}
                >
                  {t('costTools.budgetCompare.viewChapters', { count: comp().chapters.length })}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab() === 'items'}
                  class={`${styles.filterBtn} ${tab() === 'items' ? styles.filterBtnActive : ''}`}
                  data-testid="offers-tab-items"
                  onClick={() => setTab('items')}
                >
                  {t('costTools.budgetCompare.viewItems', { count: comp().items.length })}
                </button>
              </div>

              <Show when={tab() === 'items'}>
                <div class={styles.filters}>
                  <button
                    type="button"
                    class={`${styles.filterBtn} ${metric() === 'price' ? styles.filterBtnActive : ''}`}
                    aria-pressed={metric() === 'price'}
                    data-testid="offers-metric-price"
                    onClick={() => setMetric('price')}
                  >
                    {t('costTools.offers.metricPrice')}
                  </button>
                  <button
                    type="button"
                    class={`${styles.filterBtn} ${metric() === 'amount' ? styles.filterBtnActive : ''}`}
                    aria-pressed={metric() === 'amount'}
                    data-testid="offers-metric-amount"
                    onClick={() => setMetric('amount')}
                  >
                    {t('costTools.offers.metricAmount')}
                  </button>

                  <button
                    type="button"
                    class={`${styles.filterBtn} ${filter() === 'all' ? styles.filterBtnActive : ''}`}
                    aria-pressed={filter() === 'all'}
                    data-testid="offers-filter-all"
                    onClick={() => setFilter('all')}
                  >
                    {t('costTools.budgetCompare.filterAll', { count: comp().items.length })}
                  </button>
                  <button
                    type="button"
                    class={`${styles.filterBtn} ${filter() === 'alerts' ? styles.filterBtnActive : ''}`}
                    aria-pressed={filter() === 'alerts'}
                    data-testid="offers-filter-alerts"
                    onClick={() => setFilter('alerts')}
                  >
                    {t('costTools.offers.filterAlerts', { count: comp().alertItemCount })}
                  </button>
                  <button
                    type="button"
                    class={`${styles.filterBtn} ${filter() === 'diffs' ? styles.filterBtnActive : ''}`}
                    aria-pressed={filter() === 'diffs'}
                    data-testid="offers-filter-diffs"
                    onClick={() => setFilter('diffs')}
                  >
                    {t('costTools.offers.filterDiffs')}
                  </button>

                  <select
                    class="select"
                    aria-label={t('costTools.budgetCompare.colChapter')}
                    data-testid="offers-chapter-select"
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
                    data-testid="offers-search"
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
                <div class={styles.tableWrap} data-lazy-scroll data-testid="offers-items-table">
                  <div class={styles.gridHead} style={{ 'grid-template-columns': itemGridCols() }}>
                    <span>{t('costTools.budgetCompare.colCode')}</span>
                    <span>{t('costTools.budgetCompare.colUnit')}</span>
                    <span>{t('costTools.budgetCompare.colItem')}</span>
                    <span class={styles.num}>{t('costTools.budgetCompare.colBaseQty')}</span>
                    <span class={styles.num}>
                      {metric() === 'price'
                        ? t('costTools.budgetCompare.colBasePrice')
                        : t('costTools.budgetCompare.colBaseAmount')}
                    </span>
                    <For each={comp().offers}>
                      {(o) => (
                        <span class={styles.num} title={o.name}>
                          {o.selected ? `★ ${o.name}` : o.name}
                        </span>
                      )}
                    </For>
                  </div>

                  <Show
                    when={filteredItems().length > 0}
                    fallback={<div class={styles.emptyTable}>{t('costTools.budgetCompare.noFilteredMatches')}</div>}
                  >
                    <LazyRows items={filteredItems()} rowPx={ROW_PX}>
                      {(item) => {
                        const selectable = () => item.baseId !== null;
                        return (
                          <div
                            class={`${styles.gridRow} ${selectable() ? styles.clickable : ''}`}
                            style={{ 'grid-template-columns': itemGridCols() }}
                            tabIndex={selectable() ? 0 : undefined}
                            data-testid="offers-item-row"
                            data-code={item.code}
                            data-alert={item.anyAlert ? 'true' : 'false'}
                            onClick={() => item.baseId && props.onSelectItem?.(item.baseId)}
                            onKeyDown={(e) => {
                              if (item.baseId && (e.key === 'Enter' || e.key === ' ')) {
                                e.preventDefault();
                                props.onSelectItem?.(item.baseId);
                              }
                            }}
                          >
                            <span class={styles.codeCell} title={item.code}>
                              {item.code}
                            </span>
                            <span>{item.unit}</span>
                            <span class={styles.nameCell} title={item.summary}>
                              {item.summary}
                              <Show when={item.addedByContractor}>
                                <span class={styles.addedTag}>{t('costTools.offers.addedBadge')}</span>
                              </Show>
                            </span>
                            <span class={styles.num}>
                              {item.addedByContractor ? '—' : fmtQty(item.baseQuantity)}
                            </span>
                            <span class={styles.num}>
                              {item.addedByContractor
                                ? '—'
                                : metric() === 'price'
                                  ? fmtPrice(item.basePrice)
                                  : fmtMoney(item.baseAmount)}
                            </span>
                            <For each={comp().offers}>
                              {(o) => {
                                const cell = () => item.cells[o.id];
                                const isLowest = () =>
                                  metric() === 'price'
                                    ? item.minPriceOfferIds.includes(o.id)
                                    : item.minAmountOfferIds.includes(o.id);
                                const isHighest = () =>
                                  metric() === 'price' && item.maxPriceOfferIds.includes(o.id);
                                const cls = () => {
                                  const c = cell();
                                  const list = [styles.offerCell];
                                  if (o.selected) list.push(styles.cellSelectedCol);
                                  if (!c || c.status === 'absent') return list.join(' ');
                                  if (c.status === 'removed') {
                                    list.push(styles.cellRemoved);
                                    return list.join(' ');
                                  }
                                  if (c.hasAlert) list.push(styles.cellAlert);
                                  else if (isLowest()) list.push(styles.cellLowest);
                                  else if (isHighest()) list.push(styles.cellHighest);
                                  return list.join(' ');
                                };
                                return (
                                  <span class={cls()} title={cellTooltip(o.name, cell())}>
                                    <Show when={cell().hasAlert && cell().status !== 'removed'}>
                                      <AlertTriangle size={11} class={styles.alertDot} />
                                    </Show>
                                    <span>
                                      {cell().status === 'absent'
                                        ? '—'
                                        : cell().status === 'removed'
                                          ? t('costTools.offers.omittedShort')
                                          : metric() === 'price'
                                            ? fmtPrice(cell().price)
                                            : fmtMoney(cell().amount)}
                                    </span>
                                  </span>
                                );
                              }}
                            </For>
                          </div>
                        );
                      }}
                    </LazyRows>
                  </Show>
                </div>
              }
            >
              <div class={styles.tableWrap} data-testid="offers-chapters-table">
                <div class={styles.gridHead} style={{ 'grid-template-columns': chapterGridCols() }}>
                  <span>{t('costTools.budgetCompare.colCode')}</span>
                  <span>{t('costTools.budgetCompare.colChapter')}</span>
                  <span class={styles.num}>{t('costTools.budgetCompare.colBaseAmount')}</span>
                  <For each={comp().offers}>
                    {(o) => (
                      <span class={styles.num} title={o.name}>
                        {o.selected ? `★ ${o.name}` : o.name}
                      </span>
                    )}
                  </For>
                </div>
                <For each={comp().chapters}>
                  {(ch) => (
                    <div
                      class={`${styles.gridRow} ${styles.clickable}`}
                      style={{ 'grid-template-columns': chapterGridCols() }}
                      tabIndex={0}
                      data-testid="offers-chapter-row"
                      data-code={ch.code}
                      onClick={() => {
                        setChapterFilter(ch.key);
                        setTab('items');
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setChapterFilter(ch.key);
                          setTab('items');
                        }
                      }}
                    >
                      <span class={styles.codeCell}>{ch.code || '—'}</span>
                      <span class={styles.nameCell} title={chapterDisplayTitle(ch)}>
                        {chapterDisplayTitle(ch)}
                        <Show when={ch.addedByContractor}>
                          <span class={styles.addedTag}>{t('costTools.offers.addedBadge')}</span>
                        </Show>
                      </span>
                      <span class={styles.num}>{ch.addedByContractor ? '—' : fmtMoney(ch.baseAmount)}</span>
                      <For each={comp().offers}>
                        {(o) => {
                          const cell = () => ch.cells[o.id];
                          const isLowest = () => ch.minAmountOfferIds.includes(o.id);
                          const cls = () => {
                            const c = cell();
                            const list = [styles.offerCell];
                            if (o.selected) list.push(styles.cellSelectedCol);
                            if (c.status === 'removed') list.push(styles.cellRemoved);
                            else if (c.alertItems > 0) list.push(styles.cellAlert);
                            else if (isLowest()) list.push(styles.cellLowest);
                            return list.join(' ');
                          };
                          return (
                            <span
                              class={cls()}
                              title={
                                cell().alertItems > 0
                                  ? t('costTools.offers.chapterAlertsTooltip', {
                                      count: cell().alertItems,
                                      delta: formatPct(cell().deltaPct)
                                    })
                                  : formatPct(cell().deltaPct)
                              }
                            >
                              <Show when={cell().alertItems > 0 && cell().status !== 'removed'}>
                                <AlertTriangle size={11} class={styles.alertDot} />
                              </Show>
                              <span>
                                {cell().status === 'absent'
                                  ? '—'
                                  : cell().status === 'removed'
                                    ? t('costTools.offers.omittedShort')
                                    : fmtMoney(cell().amount)}
                              </span>
                            </span>
                          );
                        }}
                      </For>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </>
        )}
      </Show>

      <Show when={editingEntry()}>
        {(entry) => (
          <EditOfferDialog
            id={entry().id}
            offer={entry().offer}
            onSave={(patch) => {
              const rows = updateOfferRows(props.read.budget, entry().id, patch);
              if (rows.length > 0) props.store.edit({ do: 'extras', rows });
              setEditingId(null);
            }}
            onClose={() => setEditingId(null)}
          />
        )}
      </Show>

      <Show when={applyingEntry()}>
        {(entry) => (
          <ApplyOfferDialog
            base={props.read}
            loaded={entry()}
            fmtMoney={fmtMoney}
            onApply={(mode, includeZero, overwriteCosts) => {
              const plan = planApplyOffer(props.read, entry(), mode, { includeZero, overwriteCosts });
              if ('refused' in plan) {
                setNotice({
                  text: t(
                    plan.refused === 'currencyMismatch'
                      ? 'costTools.offers.applyDisabledCurrency'
                      : 'costTools.offers.applyNothing'
                  ),
                  kind: 'warn'
                });
                setApplyingId(null);
                return;
              }
              const refusal = props.store.edit(applyOfferChange(props.read.budget, entry().id, plan));
              if (refusal) {
                setNotice({ text: t('costTools.offers.saveFailed'), kind: 'error' });
                setApplyingId(null);
                return;
              }
              setNotice({
                text: t(mode === 'sale' ? 'costTools.offers.appliedSaleNotice' : 'costTools.offers.appliedCostNotice', {
                  name: entry().offer.name,
                  count: plan.changedCount
                }),
                kind: 'info'
              });
              setApplyingId(null);
            }}
            onClose={() => setApplyingId(null)}
          />
        )}
      </Show>
    </div>
  );
};

/** Those that are kept with the budget and cannot be read: with another character set they may be, or they go. */
const UnreadOffers: Component<{
  offers: ReadonlyArray<{ id: string; name: string }>;
  onEdit: (id: string) => void;
  onRemove: (offer: { id: string; name: string }) => void;
}> = (props) => (
  <For each={props.offers}>
    {(offer) => (
      <div class={`${styles.noticeRow} ${styles.noticeError}`} role="alert" data-testid="offers-corrupt-notice">
        <AlertTriangle size={14} />
        <span>{t('costTools.offers.readFailed', { names: offer.name })}</span>
        <button type="button" class={styles.iconBtn} title={t('costTools.offers.editBtn')} aria-label={t('costTools.offers.editBtn')} onClick={() => props.onEdit(offer.id)}>
          <Pencil size={12} />
        </button>
        <button type="button" class={styles.iconBtn} title={t('costTools.offers.removeBtn')} aria-label={t('costTools.offers.removeBtn')} data-testid={`offer-remove-${offer.id}`} onClick={() => props.onRemove(offer)}>
          <Trash2 size={12} />
        </button>
      </div>
    )}
  </For>
);

const EditOfferDialog: Component<{
  id: string;
  offer: ContractorOffer;
  onSave: (patch: Partial<Pick<ContractorOffer, 'name' | 'notes' | 'date' | 'charset'>>) => void;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  const [name, setName] = createSignal(props.offer.name);
  const [date, setDate] = createSignal(props.offer.date);
  const [notes, setNotes] = createSignal(props.offer.notes ?? '');
  const [charset, setCharset] = createSignal<Bc3Charset | ''>(props.offer.charset ?? '');
  onMount(() => dialogRef.querySelector<HTMLElement>('input, button')?.focus());

  return (
    <div
      class={styles.backdrop}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.offers.editTitle')}
        data-testid="offer-edit-dialog"
        onKeyDown={(e) => trapModalTab(dialogRef, e)}
      >
        <div class={styles.dialogHead}>
          <h3 class={styles.dialogTitle}>{t('costTools.offers.editTitle')}</h3>
          <button type="button" class={styles.iconBtn} aria-label={t('common.close')} onClick={() => props.onClose()}>
            <X size={14} />
          </button>
        </div>
        <div class={styles.field}>
          <label for="offer-edit-name">{t('costTools.offers.fieldName')}</label>
          <input
            id="offer-edit-name"
            type="text"
            class="input"
            data-testid="offer-edit-name"
            value={name()}
            onInput={(e) => setName(e.currentTarget.value)}
          />
        </div>
        <div class={styles.field}>
          <label for="offer-edit-date">{t('costTools.offers.fieldDate')}</label>
          <input
            id="offer-edit-date"
            type="date"
            class="input"
            data-testid="offer-edit-date"
            value={date()}
            onInput={(e) => setDate(e.currentTarget.value)}
          />
        </div>
        <div class={styles.field}>
          <label for="offer-edit-charset">{t('costTools.budgetCompare.charsetLabel')}</label>
          <select
            id="offer-edit-charset"
            class="select"
            data-testid="offer-edit-charset"
            value={charset()}
            onChange={(e) => setCharset((e.currentTarget.value || '') as Bc3Charset | '')}
          >
            <option value="">{t('costTools.offers.charsetAuto')}</option>
            <For each={CHARSETS}>{(cs) => <option value={cs}>{cs}</option>}</For>
          </select>
        </div>
        <div class={styles.field}>
          <label for="offer-edit-notes">{t('costTools.offers.fieldNotes')}</label>
          <textarea
            id="offer-edit-notes"
            class="input"
            rows={2}
            data-testid="offer-edit-notes"
            value={notes()}
            onInput={(e) => setNotes(e.currentTarget.value)}
          />
        </div>
        <div class={styles.dialogActions}>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onClose()}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            data-testid="offer-edit-save"
            disabled={name().trim() === ''}
            onClick={() =>
              props.onSave({
                name: name().trim(),
                date: date(),
                notes: notes(),
                charset: charset() === '' ? undefined : (charset() as Bc3Charset)
              })
            }
          >
            {t('costTools.offers.saveBtn')}
          </button>
        </div>
      </div>
    </div>
  );
};

const ApplyOfferDialog: Component<{
  base: ReadBudget;
  loaded: LoadedContractorOffer;
  fmtMoney: (v: number) => string;
  onApply: (mode: ApplyOfferMode, includeZero: boolean, overwriteCosts: boolean) => void;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  const [mode, setMode] = createSignal<ApplyOfferMode>('sale');
  const [includeZero, setIncludeZero] = createSignal(false);
  const [overwriteCosts, setOverwriteCosts] = createSignal(true);
  onMount(() => dialogRef.querySelector<HTMLElement>('input, button')?.focus());

  const plan = createMemo(() =>
    planApplyOffer(props.base, props.loaded, mode(), {
      includeZero: includeZero(),
      overwriteCosts: overwriteCosts()
    })
  );

  return (
    <div
      class={styles.backdrop}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onClose();
        }
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.offers.applyTitle', { name: props.loaded.offer.name })}
        data-testid="offer-apply-dialog"
        onKeyDown={(e) => trapModalTab(dialogRef, e)}
      >
        <div class={styles.dialogHead}>
          <h3 class={styles.dialogTitle}>{t('costTools.offers.applyTitle', { name: props.loaded.offer.name })}</h3>
          <button type="button" class={styles.iconBtn} aria-label={t('common.close')} onClick={() => props.onClose()}>
            <X size={14} />
          </button>
        </div>

        <div class={styles.radioGroup}>
          <label class={`${styles.radioOption} ${mode() === 'sale' ? styles.radioOptionActive : ''}`}>
            <input
              type="radio"
              name="offer-apply-mode"
              checked={mode() === 'sale'}
              data-testid="offer-apply-mode-sale"
              onChange={() => setMode('sale')}
            />
            <span>
              <strong>{t('costTools.offers.applyModeSale')}</strong>
              <br />
              {t('costTools.offers.applyModeSaleHint')}
            </span>
          </label>
          <label class={`${styles.radioOption} ${mode() === 'cost' ? styles.radioOptionActive : ''}`}>
            <input
              type="radio"
              name="offer-apply-mode"
              checked={mode() === 'cost'}
              data-testid="offer-apply-mode-cost"
              onChange={() => setMode('cost')}
            />
            <span>
              <strong>{t('costTools.offers.applyModeCost')}</strong>
              <br />
              {t('costTools.offers.applyModeCostHint')}
            </span>
          </label>
        </div>

        <label style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
          <input
            type="checkbox"
            checked={includeZero()}
            data-testid="offer-apply-include-zero"
            onChange={(e) => setIncludeZero(e.currentTarget.checked)}
          />
          <span>{t('costTools.offers.applyIncludeZero')}</span>
        </label>

        <Show when={mode() === 'cost'}>
          <label style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
            <input
              type="checkbox"
              checked={overwriteCosts()}
              data-testid="offer-apply-overwrite-costs"
              onChange={(e) => setOverwriteCosts(e.currentTarget.checked)}
            />
            <span>{t('costTools.offers.applyOverwriteCosts')}</span>
          </label>
        </Show>

        <div class={styles.previewBox} data-testid="offer-apply-preview">
          <Show
            when={!('refused' in plan()) ? plan() : null}
            fallback={
              <span>
                {t(
                  'refused' in plan() && (plan() as { refused: string }).refused === 'currencyMismatch'
                    ? 'costTools.offers.applyDisabledCurrency'
                    : 'costTools.offers.applyNothing'
                )}
              </span>
            }
          >
            {(p) => {
              const ready = () => p() as Exclude<ReturnType<typeof plan>, { refused: string }>;
              return (
                <>
                  <strong>{t('costTools.offers.applyPreviewCount', { count: ready().changedCount })}</strong>
                  <Show when={mode() === 'sale'}>
                    <span>
                      {t('costTools.offers.applyPreviewPem', {
                        before: props.fmtMoney(ready().beforePem),
                        after: props.fmtMoney(ready().afterPem)
                      })}
                    </span>
                  </Show>
                  <Show when={ready().unmatchedCount > 0}>
                    <span>{t('costTools.offers.applySkipUnmatched', { count: ready().unmatchedCount })}</span>
                  </Show>
                  <Show when={ready().unitMismatchSkipped > 0}>
                    <span>{t('costTools.offers.applySkipUnit', { count: ready().unitMismatchSkipped })}</span>
                  </Show>
                  <Show when={ready().zeroSkipped > 0}>
                    <span>{t('costTools.offers.applySkipZero', { count: ready().zeroSkipped })}</span>
                  </Show>
                  <Show when={ready().inBreakdownSkipped > 0}>
                    <span>{t('costTools.offers.applySkipBreakdown', { count: ready().inBreakdownSkipped })}</span>
                  </Show>
                  <Show when={ready().sharedConflicts > 0}>
                    <span>{t('costTools.offers.applySkipConflict', { count: ready().sharedConflicts })}</span>
                  </Show>
                </>
              );
            }}
          </Show>
        </div>

        <div class={styles.dialogActions}>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onClose()}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            data-testid="offer-apply-confirm"
            disabled={'refused' in plan()}
            onClick={() => props.onApply(mode(), includeZero(), overwriteCosts())}
          >
            {t('costTools.offers.applyConfirmBtn')}
          </button>
        </div>
      </div>
    </div>
  );
};
