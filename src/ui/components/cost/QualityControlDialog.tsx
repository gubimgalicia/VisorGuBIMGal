import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { findItem, searchable, titleOf } from '../../../domain/cost/budgetRows';
import { leavesOf } from '../../../domain/cost/costLinks';
import {
  buildQualityBcfTopic,
  evaluateQualityPlan,
  nextQualityCode,
  nextQualityKey,
  nextResultId,
  qualityPlanToExcelBytes,
  qualityPlanToHtml,
  qualityPlanToMarkdown,
  suggestQualityPlan,
  type QualityCheckEvaluation
} from '../../../domain/cost/qualityControl';
import {
  QUALITY_CATEGORIES,
  QUALITY_RESULT_STATUSES,
  type QualityCategory,
  type QualityCheck,
  type QualityResult,
  type QualityResultStatus
} from '../../../domain/cost/qualityData';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { newGuid } from '../../viewer/bcf';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Download, Eye, FileSpreadsheet, MessageSquareWarning, Plus, Printer, Search, ShieldCheck, Sparkles, Trash2, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { formatEditable, formatMoney, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import { LeafPicker } from './LeafPicker';
import styles from './QualityControlDialog.module.css';

const ROW_PX = 28;

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'control-calidad';
}

/**
 * Interactive Quality Control (C4) dialog: test & inspection plan, result tracking,
 * sampling sufficiency vs budget quantities, and direct non-conformity creation/linking with the BCF issues of the viewer.
 */
export const QualityControlDialog: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const [tab, setTab] = createSignal<'plan' | 'results' | 'summary'>('plan');
  const [query, setQuery] = createSignal('');
  const [resultFilter, setResultFilter] = createSignal<'all' | 'fail' | 'pending'>('all');
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Selected check editor draft fields
  const [codeDraft, setCodeDraft] = createSignal('');
  const [titleDraft, setTitleDraft] = createSignal('');
  const [catDraft, setCatDraft] = createSignal<QualityCategory>('material');
  const [itemDraft, setItemDraft] = createSignal('');
  const [stdDraft, setStdDraft] = createSignal('');
  const [freqDraft, setFreqDraft] = createSignal('');
  const [lotSizeDraft, setLotSizeDraft] = createSignal('');
  const [plannedDraft, setPlannedDraft] = createSignal('1');
  const [unitCostDraft, setUnitCostDraft] = createSignal('0');
  const [notesDraft, setNotesDraft] = createSignal('');

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => {
      props.tools.showElements(null);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    });
    dialogRef?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const summary = createMemo(() => evaluateQualityPlan(props.read, props.tools.topics()));
  const budgetLeaves = createMemo(() =>
    leavesOf(props.read.budget.root).filter((it) => !props.read.amounts.percentItems.has(it.id))
  );

  const filteredChecks = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    if (words.length === 0) return summary().checks;
    return summary().checks.filter((c) => {
      const hay = searchable(`${c.check.code} ${c.check.title} ${c.check.itemCode} ${c.check.standard}`);
      return words.every((w) => hay.includes(w));
    });
  });

  const selectedCheck = createMemo<QualityCheckEvaluation | null>(() => {
    const k = selectedKey();
    if (k) {
      const hit = summary().checks.find((c) => c.key === k);
      if (hit) return hit;
    }
    return filteredChecks()[0] ?? null;
  });

  createEffect(() => {
    const sel = selectedCheck();
    if (!sel) return;
    const c = sel.check;
    setCodeDraft(c.code);
    setTitleDraft(c.title);
    setCatDraft(c.category);
    setItemDraft(c.itemId ?? '');
    setStdDraft(c.standard);
    setFreqDraft(c.frequency);
    setLotSizeDraft(c.lotSize !== null ? formatEditable(c.lotSize) : '');
    setPlannedDraft(formatEditable(c.plannedCount));
    setUnitCostDraft(formatEditable(c.unitCost));
    setNotesDraft(c.notes);
  });

  const applyRows = (rows: ExtraRow[], successText?: string) => {
    if (rows.length === 0) return;
    const refusal = props.store.edit({ do: 'extras', rows });
    if (refusal) {
      setNotice({ kind: 'error', text: t(`cost.edit.no.${refusal}` as 'cost.edit.no.notFound') });
    } else if (successText) {
      setNotice({ kind: 'info', text: successText });
    }
  };

  const handleSuggest = () => {
    const { rows, created } = suggestQualityPlan(props.read, getIntlLocale());
    if (created === 0) {
      setNotice({ kind: 'info', text: t('costTools.quality.suggestNoneNotice') });
      return;
    }
    applyRows(rows, t('costTools.quality.suggestedNotice', { count: created }));
  };

  const handleAddCheck = () => {
    const key = nextQualityKey(props.read.budget);
    const code = nextQualityCode(props.read.budget);
    const check: QualityCheck = {
      code,
      title: t('costTools.quality.addCheckBtn'),
      category: 'execution',
      itemId: null,
      itemCode: '',
      itemSummary: '',
      standard: '',
      frequency: '',
      lotSize: null,
      plannedCount: 1,
      unitCost: 0,
      guids: [],
      results: [],
      notes: ''
    };
    applyRows([['quality', key, check]]);
    setSelectedKey(key);
  };

  const handleSaveCheck = () => {
    const sel = selectedCheck();
    if (!sel) return;
    const loc = getIntlLocale();
    const planned = parseAmount(plannedDraft(), loc);
    const lotSize = lotSizeDraft().trim() === '' ? null : parseAmount(lotSizeDraft(), loc);
    const unitCost = unitCostDraft().trim() === '' ? 0 : parseAmount(unitCostDraft(), loc);
    const refuse = (text: string) => setNotice({ kind: 'error', text: t('cost.edit.notNumber', { text }) });
    if (planned === null || planned < 1) return refuse(plannedDraft());
    if (lotSizeDraft().trim() !== '' && (lotSize === null || lotSize <= 0)) return refuse(lotSizeDraft());
    if (unitCost === null || unitCost < 0) return refuse(unitCostDraft());
    const plannedCount = Math.round(planned);

    const chosenItemId = itemDraft().trim() || null;
    const linked = chosenItemId ? findItem(props.read.budget.root, chosenItemId) : null;
    const guids = linked
      ? [...new Set([...sel.check.guids, ...linked.lines.flatMap((l) => l.guids)])]
      : [...sel.check.guids];

    const updated: QualityCheck = {
      ...sel.check,
      code: codeDraft().trim() || sel.check.code,
      title: titleDraft().trim() || sel.check.title,
      category: catDraft(),
      itemId: chosenItemId,
      itemCode: linked ? linked.code : chosenItemId ? sel.check.itemCode : '',
      itemSummary: linked ? titleOf(props.read.budget, linked.concept) : chosenItemId ? sel.check.itemSummary : '',
      standard: stdDraft().trim(),
      frequency: freqDraft().trim(),
      lotSize,
      plannedCount,
      unitCost,
      guids,
      notes: notesDraft()
    };
    applyRows([['quality', sel.key, updated]]);
  };

  const handleRemoveCheck = (key: string) => {
    applyRows([['quality', key, null]]);
    if (selectedKey() === key) setSelectedKey(null);
  };

  const handleAddResult = (evCheck: QualityCheckEvaluation) => {
    const nextRes: QualityResult = {
      id: nextResultId(evCheck.check.results),
      lot: `L${evCheck.check.results.length + 1}`,
      date: todayIsoUtc(),
      lab: '',
      measuredValue: '',
      requiredValue: '',
      status: 'pending',
      note: ''
    };
    const updated: QualityCheck = { ...evCheck.check, results: [...evCheck.check.results, nextRes] };
    applyRows([['quality', evCheck.key, updated]]);
  };

  const handleUpdateResult = (
    evCheck: QualityCheckEvaluation,
    resultId: string,
    patch: Partial<QualityResult>
  ) => {
    const nextResults = evCheck.check.results.map((r) => {
      if (r.id !== resultId) return r;
      const merged = { ...r, ...patch };
      if (!merged.bcfTopicGuid) delete merged.bcfTopicGuid;
      return merged;
    });
    applyRows([['quality', evCheck.key, { ...evCheck.check, results: nextResults }]]);
  };

  const handleRemoveResult = (evCheck: QualityCheckEvaluation, resultId: string) => {
    const nextResults = evCheck.check.results.filter((r) => r.id !== resultId);
    applyRows([['quality', evCheck.key, { ...evCheck.check, results: nextResults }]]);
  };

  const handleCreateBcf = (evCheck: QualityCheckEvaluation, res: QualityResult) => {
    const linked = evCheck.check.itemId ? findItem(props.read.budget.root, evCheck.check.itemId) : null;
    const itemGuids = linked ? linked.lines.flatMap((l) => l.guids) : [];
    const guid = newGuid();
    const topic = buildQualityBcfTopic(evCheck.check, res, {
      guid,
      nowIso: new Date().toISOString(),
      locale: getIntlLocale(),
      itemGuids
    });
    props.tools.addTopic(topic);
    handleUpdateResult(evCheck, res.id, { bcfTopicGuid: topic.guid });
    setNotice({ kind: 'info', text: t('costTools.quality.bcfCreatedNotice') });
  };

  const allResultRows = createMemo(() => {
    const filter = resultFilter();
    return summary().checks.flatMap((evCheck) =>
      evCheck.results
        .filter((r) => {
          if (filter === 'fail') return r.result.status === 'fail' || r.result.status === 'conditional';
          if (filter === 'pending') return r.result.status === 'pending';
          return true;
        })
        .map((r) => ({ evCheck, r }))
    );
  });

  const stem = () => `${sanitizeStem(props.budgetName || props.read.budget.header.title)}-calidad`;

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.pdf`;
    try {
      const generated = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'quality',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: {
          project: props.read.budget.header.title || titleOf(props.read.budget, props.read.budget.root.concept)
        },
        qualitySummary: summary()
      });
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: generated.bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.quality.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.quality.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.quality.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportExcel = async () => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.xlsx`;
    try {
      const bytes = await qualityPlanToExcelBytes(props.read, summary(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.quality.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.quality.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.quality.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportText = async (ext: 'html' | 'md') => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.${ext}`;
    try {
      const content =
        ext === 'html'
          ? qualityPlanToHtml(props.read, summary(), getIntlLocale())
          : qualityPlanToMarkdown(props.read, summary(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: new TextEncoder().encode(content),
        mimeType: ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8',
        filterName: t(ext === 'html' ? 'costTools.quality.htmlFilterName' : 'costTools.quality.mdFilterName'),
        extensions: [ext]
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.quality.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.quality.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const fmt = (n: number, dec = 1) => formatNumber(n, { minimumFractionDigits: dec, maximumFractionDigits: dec });

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.quality.dialogTitle')}
        data-testid="quality-dialog"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <ShieldCheck size={15} />
            <span>{t('costTools.quality.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.quality.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'plan'}
              class={`btn btn-xs ${tab() === 'plan' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="quality-tab-plan"
              onClick={() => setTab('plan')}
            >
              {t('costTools.quality.tabPlan')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'results'}
              class={`btn btn-xs ${tab() === 'results' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="quality-tab-results"
              onClick={() => setTab('results')}
            >
              {t('costTools.quality.tabResults')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'summary'}
              class={`btn btn-xs ${tab() === 'summary' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="quality-tab-summary"
              onClick={() => setTab('summary')}
            >
              {t('costTools.quality.tabSummary')}
            </button>
          </div>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              title={t('costTools.quality.suggestTitle')}
              data-testid="quality-suggest"
              onClick={handleSuggest}
            >
              <Sparkles size={12} />
              <span>{t('costTools.quality.suggestBtn')}</span>
            </button>
            <button type="button" class="btn btn-secondary btn-xs" data-testid="quality-add" onClick={handleAddCheck}>
              <Plus size={12} />
              <span>{t('costTools.quality.addCheckBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="quality-export-pdf"
              disabled={busy()}
              onClick={() => void handleExportPdf()}
            >
              <Printer size={12} />
              <span>{t('costTools.quality.exportPdfBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="quality-export-xlsx"
              disabled={busy()}
              onClick={() => void handleExportExcel()}
            >
              <FileSpreadsheet size={12} />
              <span>{t('costTools.quality.exportXlsxBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="quality-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status" data-testid="quality-notice">
              <span>{n().text}</span>
            </div>
          )}
        </Show>

        <div class={styles.content}>
          <div class={styles.kpiGrid}>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiChecks')}</span>
              <span class={styles.kpiValue} data-testid="quality-kpi-checks">{String(summary().totals.totalChecks)}</span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiExecuted')}</span>
              <span class={styles.kpiValue}>{`${summary().totals.totalExecuted} / ${summary().totals.totalPlanned}`}</span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiCompliance')}</span>
              <span class={styles.kpiValue}>{`${fmt(summary().totals.compliancePct, 1)} %`}</span>
            </div>
            <div class={`${styles.kpi} ${summary().totals.failedCount > 0 ? styles.kpiDanger : ''}`}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiFailed')}</span>
              <span class={styles.kpiValue} data-testid="quality-kpi-failed">{String(summary().totals.failedCount)}</span>
            </div>
            <div class={`${styles.kpi} ${summary().totals.openBcfCount > 0 ? styles.kpiDanger : ''}`}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiOpenBcf')}</span>
              <span class={styles.kpiValue} data-testid="quality-kpi-bcf">{String(summary().totals.openBcfCount)}</span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.quality.kpiBudget')}</span>
              <span class={styles.kpiValue}>{formatMoney(summary().totals.estimatedCost, props.read.budget)}</span>
              <span class={styles.kpiSub}>
                {t('costTools.quality.pemShare', { pct: fmt(summary().totals.pemSharePercent, 2) })}
              </span>
            </div>
          </div>

          <Show when={summary().totals.failWithoutBcfCount > 0}>
            <div class={`${styles.alertBox} ${styles.alertDanger}`} role="status" data-testid="quality-fail-nobcf-alert">
              <AlertTriangle size={14} />
              <span>{t('costTools.quality.failWithoutBcfAlert', { count: summary().totals.failWithoutBcfCount })}</span>
            </div>
          </Show>
          <Show when={summary().totals.underSampledCount > 0}>
            <div class={styles.alertBox} role="status">
              <AlertTriangle size={14} />
              <span>{t('costTools.quality.underSampledAlert', { count: summary().totals.underSampledCount })}</span>
            </div>
          </Show>
          <Show when={summary().totals.goneItemsCount > 0}>
            <div class={styles.alertBox} role="status">
              <AlertTriangle size={14} />
              <span>{t('costTools.quality.goneItemsAlert', { count: summary().totals.goneItemsCount })}</span>
            </div>
          </Show>

          <Switch>
            <Match when={tab() === 'plan'}>
              <Show
                when={summary().checks.length > 0}
                fallback={<div class={styles.empty} data-testid="quality-empty">{t('costTools.quality.emptyPlan')}</div>}
              >
                <div class={styles.split}>
                  <div class={styles.listPane}>
                    <div class={styles.filterRow}>
                      <label class={styles.searchBox}>
                        <Search size={12} />
                        <input
                          type="search"
                          class="input"
                          value={query()}
                          placeholder={t('costTools.quality.searchPlaceholder')}
                          aria-label={t('costTools.quality.searchPlaceholder')}
                          onInput={(e) => setQuery(e.currentTarget.value)}
                        />
                      </label>
                    </div>
                    <div class={styles.lazyTable} data-lazy-scroll data-testid="quality-checks-list">
                      <div class={`${styles.checkRow} ${styles.rowHead}`}>
                        <span>{t('costTools.quality.colCode')}</span>
                        <span>{t('costTools.quality.colTitle')}</span>
                        <span class={styles.num}>{t('costTools.quality.colExecuted')}</span>
                        <span>{t('costTools.quality.colStatus')}</span>
                      </div>
                      <LazyRows items={filteredChecks()} rowPx={ROW_PX}>
                        {(row) => (
                          <div
                            class={`${styles.checkRow} ${selectedCheck()?.key === row.key ? styles.checkRowSelected : ''}`}
                            data-testid={`quality-check-${row.key}`}
                            onClick={() => setSelectedKey(row.key)}
                          >
                            <span class={styles.ellipsis}>{row.check.code}</span>
                            <span class={styles.ellipsis} title={row.check.title}>{row.check.title}</span>
                            <span class={styles.num}>{`${row.executedCount}/${row.check.plannedCount}`}</span>
                            <span class={styles.ellipsis}>
                              {t(`costTools.quality.statuses.${row.status}` as 'costTools.quality.statuses.planned')}
                            </span>
                          </div>
                        )}
                      </LazyRows>
                    </div>
                  </div>

                  <div class={styles.detailPane} data-testid="quality-check-detail">
                    <Show
                      when={selectedCheck()}
                      fallback={<p class={styles.muted}>{t('costTools.quality.selectCheckHint')}</p>}
                    >
                      {(sel) => (
                        <>
                          <div class={styles.sectionTitle}>
                            <span>{`${sel().check.code} — ${sel().check.title}`}</span>
                            <div class={styles.tabs}>
                              <button
                                type="button"
                                class="btn btn-primary btn-xs"
                                data-testid="quality-log-result"
                                onClick={() => {
                                  handleAddResult(sel());
                                  setTab('results');
                                }}
                              >
                                <Plus size={12} />
                                <span>{t('costTools.quality.addResultBtn')}</span>
                              </button>
                              <button
                                type="button"
                                class="btn btn-ghost btn-xs"
                                aria-label={t('costTools.quality.removeCheckBtn')}
                                onClick={() => handleRemoveCheck(sel().key)}
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                          </div>
                          <div class={styles.formGrid}>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colCode')}</span>
                              <input type="text" class="input" value={codeDraft()} onInput={(e) => setCodeDraft(e.currentTarget.value)} />
                            </label>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colCategory')}</span>
                              <select class="select" value={catDraft()} onChange={(e) => setCatDraft(e.currentTarget.value as QualityCategory)}>
                                <For each={QUALITY_CATEGORIES}>
                                  {(cat) => (
                                    <option value={cat}>
                                      {t(`costTools.quality.categories.${cat}` as 'costTools.quality.categories.material')}
                                    </option>
                                  )}
                                </For>
                              </select>
                            </label>
                          </div>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.quality.colTitle')}</span>
                            <input type="text" class="input" value={titleDraft()} onInput={(e) => setTitleDraft(e.currentTarget.value)} />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.quality.colItem')}</span>
                            <LeafPicker
                              budget={props.read.budget}
                              items={budgetLeaves()}
                              value={itemDraft()}
                              none={t('costTools.quality.generalItemOption')}
                              testid="quality-item"
                              onPick={setItemDraft}
                              onRefuse={(text) => setNotice({ kind: 'error', text })}
                            />
                          </label>
                          <div class={styles.formGrid}>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colStandard')}</span>
                              <input type="text" class="input" value={stdDraft()} onInput={(e) => setStdDraft(e.currentTarget.value)} />
                            </label>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colFrequency')}</span>
                              <input type="text" class="input" value={freqDraft()} onInput={(e) => setFreqDraft(e.currentTarget.value)} />
                            </label>
                          </div>
                          <div class={styles.formGrid}>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colPlanned')}</span>
                              <input type="text" class="input" data-testid="quality-planned" value={plannedDraft()} onInput={(e) => setPlannedDraft(e.currentTarget.value)} />
                            </label>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colLotSize')}</span>
                              <input type="text" class="input" data-testid="quality-lot-size" value={lotSizeDraft()} onInput={(e) => setLotSizeDraft(e.currentTarget.value)} />
                            </label>
                            <label class={styles.field}>
                              <span class={styles.fieldLabel}>{t('costTools.quality.colUnitCost')}</span>
                              <input type="text" class="input" value={unitCostDraft()} onInput={(e) => setUnitCostDraft(e.currentTarget.value)} />
                            </label>
                          </div>
                          <Show when={sel().recommendedLots !== null}>
                            <div class={styles.muted}>
                              {t('costTools.quality.recommendedLotsHint', { lots: sel().recommendedLots! })}
                            </div>
                          </Show>
                          <div class={styles.filterRow}>
                            <button type="button" class="btn btn-primary btn-xs" data-testid="quality-save-check" onClick={handleSaveCheck}>
                              <span>{t('costTools.quality.saveCheckBtn')}</span>
                            </button>
                            <Show when={sel().check.guids.length > 0 && props.tools.hasModels()}>
                              <button
                                type="button"
                                class="btn btn-secondary btn-xs"
                                onClick={() => props.tools.showElements(sel().check.guids)}
                              >
                                <Eye size={12} />
                                <span>{t('costTools.quality.showIn3dBtn')}</span>
                              </button>
                            </Show>
                          </div>
                        </>
                      )}
                    </Show>
                  </div>
                </div>
              </Show>
            </Match>

            <Match when={tab() === 'results'}>
              <div class={styles.filterRow}>
                <button
                  type="button"
                  class={`btn btn-xs ${resultFilter() === 'all' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setResultFilter('all')}
                >
                  {t('costTools.quality.filterAll')}
                </button>
                <button
                  type="button"
                  class={`btn btn-xs ${resultFilter() === 'fail' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setResultFilter('fail')}
                >
                  {t('costTools.quality.filterFail')}
                </button>
                <button
                  type="button"
                  class={`btn btn-xs ${resultFilter() === 'pending' ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => setResultFilter('pending')}
                >
                  {t('costTools.quality.filterPending')}
                </button>
              </div>
              <Show
                when={allResultRows().length > 0}
                fallback={<div class={styles.empty}>{t('costTools.quality.emptyResults')}</div>}
              >
                <For each={allResultRows()}>
                  {({ evCheck, r }) => (
                    <div
                      class={`${styles.resultCard} ${r.result.status === 'fail' ? styles.resultFail : ''}`}
                      data-testid={`quality-result-${evCheck.key}-${r.result.id}`}
                    >
                      <div class={styles.sectionTitle}>
                        <span>{`${evCheck.check.code} — ${evCheck.check.title}`}</span>
                        <div class={styles.tabs}>
                          <Show when={r.result.bcfTopicGuid}>
                            <span class={`${styles.badge} ${r.bcfMissing ? styles.badgeDanger : styles.badgeWarn}`} data-testid={`quality-bcf-badge-${r.result.id}`}>
                              {r.bcfMissing ? t('costTools.quality.bcfMissing') : `${t('costTools.quality.colBcf')}: ${r.bcfStatus}`}
                            </span>
                          </Show>
                          <Show when={!r.result.bcfTopicGuid && (r.result.status === 'fail' || r.result.status === 'conditional')}>
                            <button
                              type="button"
                              class="btn btn-primary btn-xs"
                              data-testid={`quality-create-bcf-${r.result.id}`}
                              onClick={() => handleCreateBcf(evCheck, r.result)}
                            >
                              <MessageSquareWarning size={12} />
                              <span>{t('costTools.quality.createBcfBtn')}</span>
                            </button>
                          </Show>
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            aria-label={t('costTools.quality.removeResultBtn')}
                            onClick={() => handleRemoveResult(evCheck, r.result.id)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <div class={styles.formGrid}>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colLot')}</span>
                          <input
                            type="text"
                            class="input"
                            value={r.result.lot}
                            onChange={(e) => handleUpdateResult(evCheck, r.result.id, { lot: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colDate')}</span>
                          <input
                            type="date"
                            class="input"
                            value={r.result.date}
                            onChange={(e) => handleUpdateResult(evCheck, r.result.id, { date: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colLab')}</span>
                          <input
                            type="text"
                            class="input"
                            value={r.result.lab}
                            onChange={(e) => handleUpdateResult(evCheck, r.result.id, { lab: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colMeasured')}</span>
                          <input
                            type="text"
                            class="input"
                            value={r.result.measuredValue}
                            onChange={(e) => handleUpdateResult(evCheck, r.result.id, { measuredValue: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colRequired')}</span>
                          <input
                            type="text"
                            class="input"
                            value={r.result.requiredValue}
                            onChange={(e) => handleUpdateResult(evCheck, r.result.id, { requiredValue: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.colStatus')}</span>
                          <select
                            class="select"
                            data-testid={`quality-result-status-${r.result.id}`}
                            value={r.result.status}
                            onChange={(e) =>
                              handleUpdateResult(evCheck, r.result.id, { status: e.currentTarget.value as QualityResultStatus })
                            }
                          >
                            <For each={QUALITY_RESULT_STATUSES}>
                              {(st) => (
                                <option value={st}>
                                  {t(`costTools.quality.resultStatuses.${st}` as 'costTools.quality.resultStatuses.pending')}
                                </option>
                              )}
                            </For>
                          </select>
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.quality.linkBcfLabel')}</span>
                          <select
                            class="select"
                            value={r.result.bcfTopicGuid ?? ''}
                            onChange={(e) =>
                              handleUpdateResult(evCheck, r.result.id, { bcfTopicGuid: e.currentTarget.value || undefined })
                            }
                          >
                            <option value="">{t('costTools.quality.bcfNoneOption')}</option>
                            <For each={props.tools.topics()}>
                              {(tp) => <option value={tp.guid}>{`${tp.title} (${tp.topicStatus})`}</option>}
                            </For>
                          </select>
                        </label>
                      </div>
                    </div>
                  )}
                </For>
              </Show>
            </Match>

            <Match when={tab() === 'summary'}>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.quality.colCategory')}</th>
                      <th class={styles.num}>{t('costTools.quality.kpiChecks')}</th>
                      <th class={styles.num}>{t('costTools.quality.colPlanned')}</th>
                      <th class={styles.num}>{t('costTools.quality.colExecuted')}</th>
                      <th class={styles.num}>{t('costTools.quality.colPassed')}</th>
                      <th class={styles.num}>{t('costTools.quality.colFailed')}</th>
                      <th class={styles.num}>{t('costTools.quality.colCost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={summary().byCategory}>
                      {(c) => (
                        <tr>
                          <td>{t(`costTools.quality.categories.${c.category}` as 'costTools.quality.categories.material')}</td>
                          <td class={styles.num}>{c.checks}</td>
                          <td class={styles.num}>{c.planned}</td>
                          <td class={styles.num}>{c.executed}</td>
                          <td class={styles.num}>{c.passed}</td>
                          <td class={styles.num}>{c.failed}</td>
                          <td class={styles.num}>{formatMoney(c.estimatedCost, props.read.budget)}</td>
                        </tr>
                      )}
                    </For>
                    <tr class={styles.rowTotal}>
                      <td>{t('costTools.quality.totalLabel')}</td>
                      <td class={styles.num}>{summary().totals.totalChecks}</td>
                      <td class={styles.num}>{summary().totals.totalPlanned}</td>
                      <td class={styles.num}>{summary().totals.totalExecuted}</td>
                      <td class={styles.num}>{summary().totals.passedCount}</td>
                      <td class={styles.num}>{summary().totals.failedCount}</td>
                      <td class={styles.num}>{formatMoney(summary().totals.estimatedCost, props.read.budget)}</td>
                    </tr>
                  </tbody>
                </table>
              </div>
              <div class={styles.filterRow}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="quality-export-html"
                  disabled={busy()}
                  onClick={() => void handleExportText('html')}
                >
                  <Download size={12} />
                  <span>{t('costTools.quality.exportHtmlBtn')}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="quality-export-md"
                  disabled={busy()}
                  onClick={() => void handleExportText('md')}
                >
                  <Download size={12} />
                  <span>{t('costTools.quality.exportMdBtn')}</span>
                </button>
              </div>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
};
