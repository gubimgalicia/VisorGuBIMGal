import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { searchable } from '../../../domain/cost/budgetRows';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import {
  SAFETY_CATEGORIES,
  SAFETY_RISKS,
  SAFETY_STUDY_KEY,
  type SafetyCategory,
  type SafetyMeasure,
  type SafetyRiskCode,
  type SafetyStudyMeta,
  type SafetyStudyType
} from '../../../domain/cost/safetyData';
import {
  buildSafetyChapterClip,
  evaluateSafetyStudy,
  nextSafetyCode,
  nextSafetyKey,
  previewSafetyChapterInsert,
  safetyStudyToExcelBytes,
  safetyStudyToHtml,
  safetyStudyToMarkdown,
  suggestSafetyStudy,
  type SafetyMeasureRow
} from '../../../domain/cost/safetyHealth';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Download, FileSpreadsheet, Flag, Plus, Printer, Search, Sparkles, Trash2, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import { formatEditable, formatMoney, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './SafetyHealthDialog.module.css';

const ROW_PX = 28;

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'seguridad-salud';
}

/**
 * Interactive Safety & Health Study (C5 — RD 1627/1997) dialog:
 * ESS/EBSS legal threshold evaluation, S&S budget with 1-step insertion into the main budget,
 * occupational risk matrix, preventive specifications and PDF/Excel/HTML/Markdown export.
 */
export const SafetyHealthDialog: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const [tab, setTab] = createSignal<'budget' | 'risks' | 'docs'>('budget');
  const [query, setQuery] = createSignal('');
  const [catFilter, setCatFilter] = createSignal<'all' | SafetyCategory>('all');
  const [selectedKey, setSelectedKey] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Measure editor draft
  const [codeDraft, setCodeDraft] = createSignal('');
  const [titleDraft, setTitleDraft] = createSignal('');
  const [catDraft, setCatDraft] = createSignal<SafetyCategory>('collective');
  const [unitDraft, setUnitDraft] = createSignal('ud');
  const [qtyDraft, setQtyDraft] = createSignal('1');
  const [priceDraft, setPriceDraft] = createSignal('0');
  const [stdDraft, setStdDraft] = createSignal('');
  const [notesDraft, setNotesDraft] = createSignal('');
  const [risksDraft, setRisksDraft] = createSignal<readonly SafetyRiskCode[]>([]);

  // Study metadata draft
  const [studyTypeDraft, setStudyTypeDraft] = createSignal<SafetyStudyType>('ebss');
  const [promoterDraft, setPromoterDraft] = createSignal('');
  const [authorDraft, setAuthorDraft] = createSignal('');
  const [coordDraft, setCoordDraft] = createSignal('');
  const [locDraft, setLocDraft] = createSignal('');
  const [descDraft, setDescDraft] = createSignal('');
  const [monthsDraft, setMonthsDraft] = createSignal('6');
  const [maxWorkersDraft, setMaxWorkersDraft] = createSignal('12');
  const [avgWorkersDraft, setAvgWorkersDraft] = createSignal('6');
  const [workDaysDraft, setWorkDaysDraft] = createSignal('');
  const [specialDraft, setSpecialDraft] = createSignal(false);
  const [emCenterDraft, setEmCenterDraft] = createSignal('');
  const [emPhoneDraft, setEmPhoneDraft] = createSignal('112');
  const [specsDraft, setSpecsDraft] = createSignal('');

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => {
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

  const summary = createMemo(() => evaluateSafetyStudy(props.read));

  const filteredMeasures = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    const cf = catFilter();
    return summary().measures.filter((row) => {
      if (cf !== 'all' && row.measure.category !== cf) return false;
      if (words.length === 0) return true;
      const hay = searchable(`${row.measure.code} ${row.measure.title} ${row.measure.standard}`);
      return words.every((w) => hay.includes(w));
    });
  });

  const selectedMeasure = createMemo<SafetyMeasureRow | null>(() => {
    const k = selectedKey();
    if (k) {
      const hit = summary().measures.find((m) => m.key === k);
      if (hit) return hit;
    }
    return filteredMeasures()[0] ?? null;
  });

  const insertPreview = createMemo(() => previewSafetyChapterInsert(props.read, getIntlLocale()));

  // Only when they change: any other edit would take away what is being written.
  const same = { equals: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b) };
  const savedMeta = createMemo(() => summary().meta, undefined, same);
  const savedMeasure = createMemo(() => ({ key: selectedMeasure()?.key, measure: selectedMeasure()?.measure }), undefined, same);

  createEffect(() => {
    const m = savedMeasure().measure;
    if (!m) return;
    setCodeDraft(m.code);
    setTitleDraft(m.title);
    setCatDraft(m.category);
    setUnitDraft(m.unit);
    setQtyDraft(formatEditable(m.quantity));
    setPriceDraft(formatEditable(m.unitPrice));
    setStdDraft(m.standard);
    setNotesDraft(m.preventiveNotes);
    setRisksDraft(m.risks);
  });

  createEffect(() => {
    const meta = savedMeta();
    setStudyTypeDraft(meta.studyType);
    setPromoterDraft(meta.promoter);
    setAuthorDraft(meta.author);
    setCoordDraft(meta.coordinator);
    setLocDraft(meta.location);
    setDescDraft(meta.siteDescription);
    setMonthsDraft(formatEditable(meta.durationMonths));
    setMaxWorkersDraft(formatEditable(meta.maxWorkers));
    setAvgWorkersDraft(formatEditable(meta.avgWorkers));
    setWorkDaysDraft(meta.workDaysOverride !== null ? formatEditable(meta.workDaysOverride) : '');
    setSpecialDraft(meta.undergroundOrSpecial);
    setEmCenterDraft(meta.emergencyCenter);
    setEmPhoneDraft(meta.emergencyPhone);
    setSpecsDraft(meta.generalConditions);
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
    const { rows, created } = suggestSafetyStudy(props.read, getIntlLocale());
    if (rows.length === 0) {
      setNotice({ kind: 'info', text: t('costTools.safety.suggestNothing') });
      return;
    }
    applyRows(rows, t('costTools.safety.suggestDone', { count: created }));
  };

  const handleAddMeasure = () => {
    const key = nextSafetyKey(props.read.budget);
    const code = nextSafetyCode(props.read.budget);
    const measure: SafetyMeasure = {
      code,
      title: t('costTools.safety.newMeasureTitle'),
      category: 'collective',
      unit: 'ud',
      quantity: 1,
      unitPrice: 0,
      risks: ['fallSame'],
      preventiveNotes: '',
      standard: 'RD 1627/1997',
      itemIds: []
    };
    applyRows([['safety', key, measure]]);
    setSelectedKey(key);
  };

  const handleSaveMeasure = () => {
    const sel = selectedMeasure();
    if (!sel) return;
    const title = titleDraft().trim();
    if (!title) {
      setNotice({ kind: 'error', text: t('costTools.safety.titleRequired') });
      return;
    }
    const locale = getIntlLocale();
    const qty = parseAmount(qtyDraft(), locale);
    const price = parseAmount(priceDraft(), locale);
    if (qty === null || qty < 0 || price === null || price < 0) {
      setNotice({ kind: 'error', text: t('costTools.safety.invalidNumber') });
      return;
    }
    const updated: SafetyMeasure = {
      code: codeDraft().trim() || sel.measure.code,
      title,
      category: catDraft(),
      unit: unitDraft().trim() || 'ud',
      quantity: qty,
      unitPrice: price,
      risks: [...risksDraft()],
      preventiveNotes: notesDraft(),
      standard: stdDraft().trim(),
      itemIds: sel.measure.itemIds
    };
    applyRows([['safety', sel.key, updated]], t('costTools.safety.savedNotice'));
  };

  const handleDeleteMeasure = (key: string) => {
    applyRows([['safety', key, null]]);
    if (selectedKey() === key) setSelectedKey(null);
  };

  const handleSaveMeta = () => {
    const locale = getIntlLocale();
    const months = parseAmount(monthsDraft(), locale);
    const maxW = parseAmount(maxWorkersDraft(), locale);
    const avgW = parseAmount(avgWorkersDraft(), locale);
    const rawDays = workDaysDraft().trim();
    const overrideDays = rawDays === '' ? null : parseAmount(rawDays, locale);
    if (
      months === null ||
      months <= 0 ||
      months > 600 ||
      maxW === null ||
      maxW < 1 ||
      avgW === null ||
      avgW < 1 ||
      (rawDays !== '' && (overrideDays === null || overrideDays < 0))
    ) {
      setNotice({ kind: 'error', text: t('costTools.safety.invalidNumber') });
      return;
    }
    const next: SafetyStudyMeta = {
      studyType: studyTypeDraft(),
      promoter: promoterDraft().trim(),
      author: authorDraft().trim(),
      coordinator: coordDraft().trim(),
      location: locDraft().trim(),
      siteDescription: descDraft().trim(),
      durationMonths: months,
      maxWorkers: Math.round(maxW),
      avgWorkers: Math.round(avgW),
      workDaysOverride: overrideDays === null ? null : Math.round(overrideDays),
      undergroundOrSpecial: specialDraft(),
      emergencyCenter: emCenterDraft().trim(),
      emergencyPhone: emPhoneDraft().trim(),
      generalConditions: specsDraft()
    };
    applyRows([['safetyStudy', SAFETY_STUDY_KEY, next]], t('costTools.safety.metaSaved'));
  };

  const handleInsertChapter = () => {
    const built = buildSafetyChapterClip(props.read.budget, props.read.amounts.basis, getIntlLocale());
    if (!built) return;
    const refusal = props.store.edit({
      do: 'insert',
      parent: props.read.budget.root.id,
      at: props.read.budget.root.children.length,
      clip: built.clip,
      conflict: 'rename'
    });
    if (refusal) {
      setNotice({ kind: 'error', text: t(`cost.edit.no.${refusal}` as 'cost.edit.no.notFound') });
    } else {
      setNotice({ kind: 'info', text: t('costTools.safety.insertedChapterNotice', { count: built.clip.items[0].children.length }) });
    }
  };

  const toggleRisk = (code: SafetyRiskCode) => {
    setRisksDraft((cur) => (cur.includes(code) ? cur.filter((r) => r !== code) : [...cur, code]));
  };

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const { bytes } = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'safety',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: { project: props.read.budget.header.title || props.budgetName },
        safetySummary: summary()
      });
      const filename = `${sanitizeStem(props.budgetName)}-seguridad-salud.pdf`;
      const ok = await props.onSaveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.reports.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.safety.exportedNotice', { filename }) });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportExcel = async () => {
    if (busy()) return;
    setBusy(true);
    try {
      const bytes = await safetyStudyToExcelBytes(props.read, getIntlLocale(), props.budgetName);
      const filename = `${sanitizeStem(props.budgetName)}-seguridad-salud.xlsx`;
      const ok = await props.onSaveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.reports.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.safety.exportedNotice', { filename }) });
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportHtml = async () => {
    const html = safetyStudyToHtml(props.read, getIntlLocale(), props.budgetName);
    const filename = `${sanitizeStem(props.budgetName)}-seguridad-salud.html`;
    const ok = await props.onSaveFile({
      defaultName: filename,
      content: new TextEncoder().encode(html),
      mimeType: 'text/html;charset=utf-8',
      filterName: t('costTools.specs.htmlFilterName'),
      extensions: ['html']
    });
    if (ok) setNotice({ kind: 'info', text: t('costTools.safety.exportedNotice', { filename }) });
  };

  const handleExportMd = async () => {
    const md = safetyStudyToMarkdown(props.read, getIntlLocale(), props.budgetName);
    const filename = `${sanitizeStem(props.budgetName)}-seguridad-salud.md`;
    const ok = await props.onSaveFile({
      defaultName: filename,
      content: new TextEncoder().encode(md),
      mimeType: 'text/markdown;charset=utf-8',
      filterName: t('costTools.specs.mdFilterName'),
      extensions: ['md']
    });
    if (ok) setNotice({ kind: 'info', text: t('costTools.safety.exportedNotice', { filename }) });
  };

  const money = (v: number) => formatMoney(v, props.read.budget);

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
        aria-label={t('costTools.safety.dialogTitle')}
        data-testid="safety-dialog"
        tabIndex={-1}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Flag size={15} />
            <span>{t('costTools.safety.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.safety.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'budget'}
              class={`btn btn-xs ${tab() === 'budget' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="safety-tab-budget"
              onClick={() => setTab('budget')}
            >
              {t('costTools.safety.tabBudget')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'risks'}
              class={`btn btn-xs ${tab() === 'risks' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="safety-tab-risks"
              onClick={() => setTab('risks')}
            >
              {t('costTools.safety.tabRisks')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'docs'}
              class={`btn btn-xs ${tab() === 'docs' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="safety-tab-docs"
              onClick={() => setTab('docs')}
            >
              {t('costTools.safety.tabDocs')}
            </button>
          </div>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="safety-suggest"
              onClick={handleSuggest}
            >
              <Sparkles size={12} />
              <span>{t('costTools.safety.suggestBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="safety-add"
              onClick={handleAddMeasure}
            >
              <Plus size={12} />
              <span>{t('costTools.safety.addBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status">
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

        <div class={styles.content}>
          <div class={styles.kpiGrid}>
            <div class={`${styles.kpi} ${summary().requirement.mismatch ? styles.kpiWarn : ''}`}>
              <span class={styles.kpiLabel}>{t('costTools.safety.kpiType')}</span>
              <span class={styles.kpiValue} data-testid="safety-kpi-type">
                {t(`costTools.safety.type_${summary().meta.studyType}` as 'costTools.safety.type_ess')}
              </span>
              <span class={styles.kpiSub}>
                {t('costTools.safety.kpiRequiredSub', {
                  type: t(`costTools.safety.type_${summary().requirement.requiredType}` as 'costTools.safety.type_ess')
                })}
              </span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.safety.kpiPem')}</span>
              <span class={styles.kpiValue} data-testid="safety-kpi-pem">{money(summary().safetyPem)}</span>
              <span class={styles.kpiSub}>
                {t('costTools.safety.kpiShareSub', { pct: formatNumber(summary().shareOfPemPct, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) })}
              </span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.safety.kpiMeasures')}</span>
              <span class={styles.kpiValue}>{summary().measures.length}</span>
              <span class={styles.kpiSub}>
                {t('costTools.safety.kpiRisksSub', { count: summary().riskMatrix.length })}
              </span>
            </div>
            <div class={styles.kpi}>
              <span class={styles.kpiLabel}>{t('costTools.safety.kpiVolume')}</span>
              <span class={styles.kpiValue}>{summary().requirement.estimatedManDays}</span>
              <span class={styles.kpiSub}>
                {t('costTools.safety.kpiWorkersSub', {
                  max: summary().meta.maxWorkers,
                  months: formatNumber(summary().meta.durationMonths, { maximumFractionDigits: 1 })
                })}
              </span>
            </div>
          </div>

          <Show when={summary().requirement.mismatch}>
            <div class={`${styles.alertBox} ${styles.alertDanger}`} role="alert" data-testid="safety-ess-mismatch">
              <AlertTriangle size={14} />
              <span>{t('costTools.safety.warnEssRequired')}</span>
            </div>
          </Show>
          <Show when={summary().hasEstimated}>
            <div class={styles.alertBox}>
              <AlertTriangle size={14} />
              <span>{t('costTools.safety.warnEstimated')}</span>
            </div>
          </Show>

          <Switch>
            <Match when={tab() === 'budget'}>
              <div class={styles.split}>
                <div class={styles.listPane}>
                  <div class={styles.filterRow}>
                    <label class={styles.searchBox}>
                      <Search size={12} />
                      <input
                        type="search"
                        class="input"
                        value={query()}
                        placeholder={t('costTools.safety.searchPlaceholder')}
                        aria-label={t('costTools.safety.searchPlaceholder')}
                        onInput={(e) => setQuery(e.currentTarget.value)}
                      />
                    </label>
                    <select
                      class="select"
                      aria-label={t('costTools.safety.filterCategory')}
                      value={catFilter()}
                      onChange={(e) => setCatFilter(e.currentTarget.value as 'all' | SafetyCategory)}
                    >
                      <option value="all">{t('costTools.safety.allCategories')}</option>
                      <For each={SAFETY_CATEGORIES}>
                        {(cat) => (
                          <option value={cat}>
                            {t(`costTools.safety.categories.${cat}` as 'costTools.safety.categories.collective')}
                          </option>
                        )}
                      </For>
                    </select>
                  </div>

                  <div class={styles.lazyTable} data-lazy-scroll>
                    <div class={`${styles.measureRow} ${styles.rowHead}`}>
                      <span>{t('costTools.safety.colCode')}</span>
                      <span>{t('costTools.safety.colTitle')}</span>
                      <span class={styles.num}>{t('costTools.safety.colQty')}</span>
                      <span class={styles.num}>{t('costTools.safety.colAmount')}</span>
                    </div>
                    <Show
                      when={filteredMeasures().length > 0}
                      fallback={<div class={styles.empty}>{t('costTools.safety.emptyMeasures')}</div>}
                    >
                      <LazyRows items={filteredMeasures()} rowPx={ROW_PX}>
                        {(row) => (
                          <div
                            class={`${styles.measureRow} ${selectedMeasure()?.key === row.key ? styles.measureRowSelected : ''}`}
                            data-testid={`safety-measure-${row.key}`}
                            onClick={() => setSelectedKey(row.key)}
                          >
                            <span class={styles.ellipsis}>{row.measure.code}</span>
                            <span class={styles.ellipsis} title={row.measure.title}>{row.measure.title}</span>
                            <span class={styles.num}>{formatNumber(row.measure.quantity, { maximumFractionDigits: Math.abs(props.read.budget.decimals.quantity) })}</span>
                            <span class={styles.num}>{money(row.amount)}</span>
                          </div>
                        )}
                      </LazyRows>
                    </Show>
                  </div>

                  <Show when={insertPreview()}>
                    {(prev) => (
                      <div class={styles.docBox}>
                        <div class={styles.actionsRow}>
                          <span>
                            {t('costTools.safety.insertPreviewText', {
                              count: prev().itemCount,
                              delta: money(prev().deltaPem),
                              after: money(prev().afterPem)
                            })}
                          </span>
                          <button
                            type="button"
                            class={`btn ${summary().existingChapter ? 'btn-secondary' : 'btn-primary'} btn-xs`}
                            data-testid="safety-insert-chapter"
                            onClick={handleInsertChapter}
                          >
                            <Plus size={12} />
                            <span>{t(summary().existingChapter ? 'costTools.safety.insertAnotherBtn' : 'costTools.safety.insertChapterBtn')}</span>
                          </button>
                        </div>
                        <Show when={summary().existingChapter}>
                          {(ch) => (
                            <div class={styles.alertBox} data-testid="safety-insert-again">
                              <AlertTriangle size={14} />
                              <span>{t('costTools.safety.insertAgainWarning', { code: ch().code, chapterPem: money(ch().pem) })}</span>
                            </div>
                          )}
                        </Show>
                      </div>
                    )}
                  </Show>
                </div>

                <div class={styles.detailPane}>
                  <Show
                    when={selectedMeasure()}
                    fallback={<div class={styles.empty}>{t('costTools.safety.selectMeasureHint')}</div>}
                  >
                    {(sel) => (
                      <>
                        <div class={styles.sectionTitle}>
                          <span>{t('costTools.safety.editMeasureHeading')}</span>
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            title={t('costTools.safety.deleteBtn')}
                            aria-label={t('costTools.safety.deleteBtn')}
                            onClick={() => handleDeleteMeasure(sel().key)}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colCode')}</span>
                            <input
                              type="text"
                              class="input"
                              value={codeDraft()}
                              onInput={(e) => setCodeDraft(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colCategory')}</span>
                            <select
                              class="select"
                              value={catDraft()}
                              onChange={(e) => setCatDraft(e.currentTarget.value as SafetyCategory)}
                            >
                              <For each={SAFETY_CATEGORIES}>
                                {(cat) => (
                                  <option value={cat}>
                                    {t(`costTools.safety.categories.${cat}` as 'costTools.safety.categories.collective')}
                                  </option>
                                )}
                              </For>
                            </select>
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colUnit')}</span>
                            <input
                              type="text"
                              class="input"
                              value={unitDraft()}
                              onInput={(e) => setUnitDraft(e.currentTarget.value)}
                            />
                          </label>
                        </div>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.safety.colTitle')}</span>
                          <input
                            type="text"
                            class="input"
                            value={titleDraft()}
                            onInput={(e) => setTitleDraft(e.currentTarget.value)}
                          />
                        </label>
                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colQty')}</span>
                            <input
                              type="text"
                              class="input"
                              data-testid="safety-qty-input"
                              value={qtyDraft()}
                              onInput={(e) => setQtyDraft(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colPrice')}</span>
                            <input
                              type="text"
                              class="input"
                              data-testid="safety-price-input"
                              value={priceDraft()}
                              onInput={(e) => setPriceDraft(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.safety.colStandard')}</span>
                            <input
                              type="text"
                              class="input"
                              value={stdDraft()}
                              onInput={(e) => setStdDraft(e.currentTarget.value)}
                            />
                          </label>
                        </div>
                        <div class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.safety.risksLabel')}</span>
                          <div class={styles.riskChecks}>
                            <For each={SAFETY_RISKS}>
                              {(risk) => (
                                <button
                                  type="button"
                                  class={`${styles.riskChip} ${risksDraft().includes(risk) ? styles.riskChipOn : ''}`}
                                  aria-pressed={risksDraft().includes(risk)}
                                  onClick={() => toggleRisk(risk)}
                                >
                                  {t(`costTools.safety.risks.${risk}` as 'costTools.safety.risks.fallHeight')}
                                </button>
                              )}
                            </For>
                          </div>
                        </div>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.safety.colNotes')}</span>
                          <textarea
                            class="input"
                            rows={3}
                            value={notesDraft()}
                            onInput={(e) => setNotesDraft(e.currentTarget.value)}
                          />
                        </label>
                        <div class={styles.actionsRow}>
                          <button
                            type="button"
                            class="btn btn-primary btn-xs"
                            data-testid="safety-save-measure"
                            onClick={handleSaveMeasure}
                          >
                            {t('costTools.safety.saveMeasureBtn')}
                          </button>
                        </div>
                      </>
                    )}
                  </Show>
                </div>
              </div>
            </Match>

            <Match when={tab() === 'risks'}>
              <div class={styles.docBox}>
                <div class={styles.sectionTitle}>{t('costTools.safety.metaHeading')}</div>
                <div class={styles.formGrid}>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.studyTypeLabel')}</span>
                    <select
                      class="select"
                      data-testid="safety-type-select"
                      value={studyTypeDraft()}
                      onChange={(e) => setStudyTypeDraft(e.currentTarget.value as SafetyStudyType)}
                    >
                      <option value="ebss">{t('costTools.safety.type_ebss')}</option>
                      <option value="ess">{t('costTools.safety.type_ess')}</option>
                    </select>
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.promoterLabel')}</span>
                    <input type="text" class="input" value={promoterDraft()} onInput={(e) => setPromoterDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.authorLabel')}</span>
                    <input type="text" class="input" value={authorDraft()} onInput={(e) => setAuthorDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.coordinatorLabel')}</span>
                    <input type="text" class="input" value={coordDraft()} onInput={(e) => setCoordDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.locationLabel')}</span>
                    <input type="text" class="input" value={locDraft()} onInput={(e) => setLocDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.durationLabel')}</span>
                    <input type="text" class="input" value={monthsDraft()} onInput={(e) => setMonthsDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.maxWorkersLabel')}</span>
                    <input type="text" class="input" value={maxWorkersDraft()} onInput={(e) => setMaxWorkersDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.avgWorkersLabel')}</span>
                    <input type="text" class="input" value={avgWorkersDraft()} onInput={(e) => setAvgWorkersDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.workDaysOverrideLabel')}</span>
                    <input
                      type="text"
                      class="input"
                      placeholder={t('costTools.safety.autoPlaceholder')}
                      value={workDaysDraft()}
                      onInput={(e) => setWorkDaysDraft(e.currentTarget.value)}
                    />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.emergencyCenterLabel')}</span>
                    <input type="text" class="input" value={emCenterDraft()} onInput={(e) => setEmCenterDraft(e.currentTarget.value)} />
                  </label>
                  <label class={styles.field}>
                    <span class={styles.fieldLabel}>{t('costTools.safety.emergencyPhoneLabel')}</span>
                    <input type="text" class="input" value={emPhoneDraft()} onInput={(e) => setEmPhoneDraft(e.currentTarget.value)} />
                  </label>
                </div>
                <label class={styles.actionsRow}>
                  <input
                    type="checkbox"
                    checked={specialDraft()}
                    onChange={(e) => setSpecialDraft(e.currentTarget.checked)}
                  />
                  <span>{t('costTools.safety.specialWorksLabel')}</span>
                </label>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.safety.siteDescLabel')}</span>
                  <textarea class="input" rows={2} value={descDraft()} onInput={(e) => setDescDraft(e.currentTarget.value)} />
                </label>
                <div class={styles.actionsRow}>
                  <button type="button" class="btn btn-primary btn-xs" data-testid="safety-save-meta" onClick={handleSaveMeta}>
                    {t('costTools.safety.saveMetaBtn')}
                  </button>
                </div>
              </div>

              <div class={styles.sectionTitle}>{t('costTools.safety.riskMatrixHeading')}</div>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.safety.colRisk')}</th>
                      <th>{t('costTools.safety.colMeasures')}</th>
                      <th>{t('costTools.safety.colStandard')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <Show
                      when={summary().riskMatrix.length > 0}
                      fallback={
                        <tr>
                          <td colSpan={3} class={styles.empty}>{t('costTools.safety.emptyRisks')}</td>
                        </tr>
                      }
                    >
                      <For each={summary().riskMatrix}>
                        {(row) => (
                          <tr>
                            <td>{t(`costTools.safety.risks.${row.risk}` as 'costTools.safety.risks.fallHeight')}</td>
                            <td>{row.measureCodes.join(', ')}</td>
                            <td class={styles.muted}>{row.standards.join(' · ') || '-'}</td>
                          </tr>
                        )}
                      </For>
                    </Show>
                  </tbody>
                </table>
              </div>
            </Match>

            <Match when={tab() === 'docs'}>
              <div class={styles.docBox}>
                <div class={styles.sectionTitle}>{t('costTools.safety.exportHeading')}</div>
                <div class={styles.actionsRow}>
                  <button type="button" class="btn btn-primary btn-xs" disabled={busy()} data-testid="safety-export-pdf" onClick={() => void handleExportPdf()}>
                    <Printer size={12} />
                    <span>{t('costTools.safety.exportPdfBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" disabled={busy()} data-testid="safety-export-xlsx" onClick={() => void handleExportExcel()}>
                    <FileSpreadsheet size={12} />
                    <span>{t('costTools.safety.exportXlsxBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" data-testid="safety-export-html" onClick={() => void handleExportHtml()}>
                    <Download size={12} />
                    <span>{t('costTools.safety.exportHtmlBtn')}</span>
                  </button>
                  <button type="button" class="btn btn-secondary btn-xs" data-testid="safety-export-md" onClick={() => void handleExportMd()}>
                    <Download size={12} />
                    <span>{t('costTools.safety.exportMdBtn')}</span>
                  </button>
                </div>

                <Show when={summary().existingChapter}>
                  {(ch) => (
                    <div class={styles.alertBox}>
                      <AlertTriangle size={14} />
                      <span>
                        {t('costTools.safety.existingChapterInfo', {
                          code: ch().code,
                          chapterPem: money(ch().pem),
                          diff: money(ch().difference)
                        })}
                      </span>
                    </div>
                  )}
                </Show>

                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.safety.generalConditionsLabel')}</span>
                  <textarea
                    class="input"
                    rows={5}
                    value={specsDraft()}
                    placeholder={t('costTools.safety.generalConditionsPlaceholder')}
                    onInput={(e) => setSpecsDraft(e.currentTarget.value)}
                  />
                </label>
                <div class={styles.actionsRow}>
                  <button type="button" class="btn btn-secondary btn-xs" onClick={handleSaveMeta}>
                    {t('costTools.safety.saveMetaBtn')}
                  </button>
                </div>
              </div>

              <div class={styles.sectionTitle}>{t('costTools.safety.summaryByCatHeading')}</div>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.safety.colCategory')}</th>
                      <th class={styles.num}>{t('costTools.safety.colMeasures')}</th>
                      <th class={styles.num}>{t('costTools.safety.colAmount')}</th>
                      <th class={styles.num}>%</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={summary().byCategory.filter((c) => c.count > 0)}>
                      {(cat) => (
                        <tr>
                          <td>{t(`costTools.safety.categories.${cat.category}` as 'costTools.safety.categories.collective')}</td>
                          <td class={styles.num}>{cat.count}</td>
                          <td class={styles.num}>{money(cat.amount)}</td>
                          <td class={styles.num}>{formatNumber(cat.sharePct, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%</td>
                        </tr>
                      )}
                    </For>
                    <tr class={styles.rowTotal}>
                      <td>{t('costTools.safety.totalLabel')}</td>
                      <td class={styles.num}>{summary().measures.length}</td>
                      <td class={styles.num}>{money(summary().safetyPem)}</td>
                      <td class={styles.num}>{formatNumber(summary().shareOfPemPct, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
};
