import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import {
  WASTE_CATEGORIES,
  WASTE_TREATMENTS,
  WASTE_WORK_TYPES,
  type WasteCostUnit,
  type WasteManualLine,
  type WasteRatioUnit,
  type WasteRule,
  type WasteStudyConfig,
  type WasteTreatment,
  type WasteWorkType
} from '../../../domain/cost/wasteData';
import {
  computeManualLineCost,
  computeWasteSummary,
  LER_CATALOG,
  lerEntryOf,
  lerLabel,
  packagingLinesForArea,
  suggestWasteRules,
  wasteStudyOf,
  wasteStudyToExcelBytes,
  wasteStudyToHtml,
  wasteStudyToMarkdown,
  type WasteItemRow
} from '../../../domain/cost/wasteManagement';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { priceBankStore } from '../../stores/priceBankStore';
import { useStore } from '../../stores/useStore';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Box, Download, FileSpreadsheet, Plus, Printer, Search, Sparkles, Trash2, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import { formatEditable, formatMoney, formatQuantity, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './WasteManagementDialog.module.css';

const ITEM_ROW_PX = 28;

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'residuos';
}

function nextId(prefix: string, used: readonly string[]): string {
  const set = new Set(used);
  for (let i = 1; ; i++) {
    const k = `${prefix}${i}`;
    if (!set.has(k)) return k;
  }
}

/**
 * Interactive Construction & Demolition Waste Management (C2 — RD 105/2008 & European LER codes) dialog.
 * Stores per-concept waste ratios in `Budget.extras.waste` and study metadata in `Budget.extras.wasteStudy`
 * via `props.store.edit({ do: 'extras', rows })`, supporting full undo/redo and `.datos5d` export.
 */
export const WasteManagementDialog: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const bankState = useStore(priceBankStore);
  const readyBanks = createMemo(() =>
    bankState().banks.flatMap((b) => (b.status === 'ready' && b.read ? [{ name: b.name, budget: b.read.budget }] : []))
  );

  const [tab, setTab] = createSignal<'summary' | 'items' | 'study'>('summary');
  const [query, setQuery] = createSignal('');
  const [chapterFilter, setChapterFilter] = createSignal('');
  const [onlyUncovered, setOnlyUncovered] = createSignal(false);
  const [selectedItemId, setSelectedItemId] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Study form local draft synced from `extras.wasteStudy`
  const storedStudy = createMemo(() => wasteStudyOf(props.read.budget));
  const [workType, setWorkType] = createSignal<WasteWorkType>(storedStudy().workType);
  const [areaText, setAreaText] = createSignal(storedStudy().areaM2 > 0 ? formatEditable(storedStudy().areaM2) : '');
  const [containerText, setContainerText] = createSignal(formatEditable(storedStudy().containerM3));
  const [preventionNotes, setPreventionNotes] = createSignal(storedStudy().preventionNotes);
  const [separationNotes, setSeparationNotes] = createSignal(storedStudy().separationNotes);
  const [destinationNotes, setDestinationNotes] = createSignal(storedStudy().destinationNotes);

  createEffect(() => {
    const s = storedStudy();
    setWorkType(s.workType);
    setAreaText(s.areaM2 > 0 ? formatEditable(s.areaM2) : '');
    setContainerText(formatEditable(s.containerM3));
    setPreventionNotes(s.preventionNotes);
    setSeparationNotes(s.separationNotes);
    setDestinationNotes(s.destinationNotes);
  });

  onMount(() => {
    void priceBankStore.restore();
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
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

  const summary = createMemo(() =>
    computeWasteSummary(props.read, {
      locale: getIntlLocale(),
      banks: readyBanks()
    })
  );

  const topChapters = createMemo(() => props.read.budget.root.children.filter((c) => c.chapter));

  const filteredItems = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    const ch = chapterFilter();
    const uncov = onlyUncovered();
    return summary().items.filter((it) => {
      if (ch && it.chapterId !== ch) return false;
      if (uncov && it.rules.length > 0) return false;
      if (words.length === 0) return true;
      const hay = searchable(`${it.code} ${it.summary} ${it.chapterCode} ${it.rules.map((r) => r.rule.ler).join(' ')}`);
      return words.every((w) => hay.includes(w));
    });
  });

  const selectedItem = createMemo<WasteItemRow | null>(() => {
    const id = selectedItemId();
    const list = summary().items;
    if (id) {
      const hit = list.find((it) => it.itemId === id);
      if (hit) return hit;
    }
    return filteredItems()[0] ?? null;
  });

  const mandatoryCount = createMemo(() => summary().separationChecks.filter((c) => c.mandatory).length);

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
    const { rows, matchedConcepts } = suggestWasteRules(props.read, { banks: readyBanks() });
    if (rows.length === 0) {
      setNotice({ kind: 'info', text: t('costTools.waste.suggestNoneNotice') });
      return;
    }
    applyRows(rows, t('costTools.waste.suggestedNotice', { count: matchedConcepts }));
  };

  const handleClearAll = () => {
    const keys = Object.keys(props.read.budget.extras?.waste ?? {});
    if (keys.length === 0) return;
    const rows: ExtraRow[] = keys.map((k) => ['waste', k, null]);
    applyRows(rows);
  };

  const saveConceptRules = (conceptKey: string, nextRules: WasteRule[]) => {
    applyRows([['waste', conceptKey, nextRules.length > 0 ? nextRules : null]]);
  };

  const handleAddRuleForSelected = () => {
    const it = selectedItem();
    if (!it) return;
    const current = it.rules.map((r) => r.rule);
    const def = LER_CATALOG[2]; // 17 01 01 Concrete default
    const next: WasteRule = {
      id: nextId('w', current.map((r) => r.id)),
      ler: def.ler,
      category: def.category,
      hazardous: def.hazardous,
      unit: 'kg',
      ratioPerUnit: 10,
      density: def.density,
      treatment: def.treatment,
      unitCost: def.defaultUnitCost,
      costUnit: def.costUnit,
      source: 'manual'
    };
    saveConceptRules(it.conceptKey, [...current, next]);
  };

  const handleUpdateRule = (item: WasteItemRow, ruleId: string, patch: Partial<WasteRule>) => {
    const next = item.rules.map((rc) => {
      if (rc.rule.id !== ruleId) return rc.rule;
      return { ...rc.rule, ...patch, source: 'manual' as const };
    });
    saveConceptRules(item.conceptKey, next);
  };

  /** What is not a figure is said, and the field shows again what is saved. */
  const refuse = (input: HTMLInputElement, saved: number) => {
    setNotice({ kind: 'error', text: t('cost.edit.notNumber', { text: input.value }) });
    input.value = formatEditable(saved);
  };

  const handleRemoveRule = (item: WasteItemRow, ruleId: string) => {
    const next = item.rules.filter((rc) => rc.rule.id !== ruleId).map((rc) => rc.rule);
    saveConceptRules(item.conceptKey, next);
  };

  const saveStudyPatch = (patch: Partial<WasteStudyConfig>, notify = true) => {
    const next: WasteStudyConfig = { ...storedStudy(), ...patch };
    applyRows(
      [['wasteStudy', 'study', next]],
      notify ? t('costTools.waste.savedStudyNotice') : undefined
    );
  };

  const refuseText = (text: string) => setNotice({ kind: 'error', text: t('cost.edit.notNumber', { text }) });

  const handleSaveStudyForm = () => {
    const loc = getIntlLocale();
    const parsedArea = areaText().trim() === '' ? 0 : parseAmount(areaText(), loc);
    const parsedCont = parseAmount(containerText(), loc);
    if (parsedArea === null || parsedArea < 0) return refuseText(areaText());
    if (parsedCont === null || parsedCont <= 0) return refuseText(containerText());
    saveStudyPatch({
      workType: workType(),
      areaM2: parsedArea,
      containerM3: parsedCont,
      preventionNotes: preventionNotes(),
      separationNotes: separationNotes(),
      destinationNotes: destinationNotes()
    });
  };

  const handleAddPackaging = () => {
    const parsedArea = areaText().trim() === '' ? storedStudy().areaM2 : parseAmount(areaText(), getIntlLocale());
    if (parsedArea === null || parsedArea < 0) return refuseText(areaText());
    const area = parsedArea > 0 ? parsedArea : 100;
    const generated = packagingLinesForArea(area);
    const existing = storedStudy().extraLines.filter((l) => !l.id.startsWith('pkg-'));
    saveStudyPatch({ areaM2: area, extraLines: [...existing, ...generated] });
  };

  const handleAddManualLine = () => {
    const def = LER_CATALOG[15]; // 17 09 04 Mixed C&D
    const existing = storedStudy().extraLines;
    const line: WasteManualLine = {
      id: nextId('m', existing.map((l) => l.id)),
      ler: def.ler,
      name: '',
      category: def.category,
      hazardous: def.hazardous,
      volumeM3: 1,
      weightT: def.density,
      density: def.density,
      treatment: def.treatment,
      unitCost: def.defaultUnitCost,
      costUnit: def.costUnit
    };
    saveStudyPatch({ extraLines: [...existing, line] }, false);
  };

  const handleUpdateManualLine = (id: string, patch: Partial<WasteManualLine>) => {
    const next = storedStudy().extraLines.map((l) => (l.id === id ? { ...l, ...patch } : l));
    saveStudyPatch({ extraLines: next }, false);
  };

  const handleRemoveManualLine = (id: string) => {
    const next = storedStudy().extraLines.filter((l) => l.id !== id);
    saveStudyPatch({ extraLines: next }, false);
  };

  const stem = () => `${sanitizeStem(props.budgetName || props.read.budget.header.title)}-residuos`;

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.pdf`;
    try {
      const generated = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'waste',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: {
          project: props.read.budget.header.title || titleOf(props.read.budget, props.read.budget.root.concept)
        },
        wasteSummary: summary()
      });
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: generated.bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.waste.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.waste.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.waste.exportFailed', { name: fileName }) });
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
      const bytes = await wasteStudyToExcelBytes(props.read, summary(), storedStudy(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.waste.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.waste.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.waste.exportFailed', { name: fileName }) });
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
          ? wasteStudyToHtml(props.read, summary(), storedStudy(), getIntlLocale())
          : wasteStudyToMarkdown(props.read, summary(), storedStudy(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: new TextEncoder().encode(content),
        mimeType: ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8',
        filterName: t(ext === 'html' ? 'costTools.waste.htmlFilterName' : 'costTools.waste.mdFilterName'),
        extensions: [ext]
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.waste.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.waste.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const fmtQty = (n: number, dec = 3) => formatNumber(n, { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const fmtT = (n: number, dec = 3) => `${fmtQty(n, dec)} ${t('costTools.waste.units.t')}`;
  const fmtM3 = (n: number, dec = 3) => `${fmtQty(n, dec)} ${t('costTools.waste.units.m3')}`;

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
        aria-label={t('costTools.waste.dialogTitle')}
        data-testid="waste-dialog"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Box size={15} />
            <span>{t('costTools.waste.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.waste.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'summary'}
              class={`btn btn-xs ${tab() === 'summary' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="waste-tab-summary"
              onClick={() => setTab('summary')}
            >
              {t('costTools.waste.tabSummary')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'items'}
              class={`btn btn-xs ${tab() === 'items' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="waste-tab-items"
              onClick={() => setTab('items')}
            >
              {t('costTools.waste.tabItems')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'study'}
              class={`btn btn-xs ${tab() === 'study' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="waste-tab-study"
              onClick={() => setTab('study')}
            >
              {t('costTools.waste.tabStudy')}
            </button>
          </div>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              title={t('costTools.waste.suggestTitle')}
              data-testid="waste-suggest"
              onClick={handleSuggest}
            >
              <Sparkles size={12} />
              <span>{t('costTools.waste.suggestBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="waste-export-pdf"
              disabled={busy()}
              onClick={() => void handleExportPdf()}
            >
              <Printer size={12} />
              <span>{t('costTools.waste.exportPdfBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="waste-export-xlsx"
              disabled={busy()}
              onClick={() => void handleExportExcel()}
            >
              <FileSpreadsheet size={12} />
              <span>{t('costTools.waste.exportXlsxBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="waste-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status" data-testid="waste-notice">
              <span>{n().text}</span>
            </div>
          )}
        </Show>

        <div class={styles.content}>
          <Switch>
            <Match when={tab() === 'summary'}>
              <div class={styles.kpiGrid} data-testid="waste-kpis">
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiWeight')}</span>
                  <span class={styles.kpiValue} data-testid="waste-kpi-weight">{fmtT(summary().totals.weightT, 3)}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiVolume')}</span>
                  <span class={styles.kpiValue}>{fmtM3(summary().totals.volumeM3, 3)}</span>
                </div>
                <div class={`${styles.kpi} ${summary().totals.hazardousT > 0 ? styles.kpiDanger : ''}`}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiHazardous')}</span>
                  <span class={styles.kpiValue} data-testid="waste-kpi-hazardous">{fmtT(summary().totals.hazardousT, 3)}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiContainers')}</span>
                  <span class={styles.kpiValue}>{String(summary().totals.containers)}</span>
                  <span class={styles.kpiSub}>{fmtM3(storedStudy().containerM3, 1)}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiCost')}</span>
                  <span class={styles.kpiValue} data-testid="waste-kpi-cost">
                    {formatMoney(summary().totals.managementCost, props.read.budget)}
                  </span>
                  <span class={styles.kpiSub}>
                    {t('costTools.waste.pemShare', { pct: fmtQty(summary().totals.pemSharePercent, 2) })}
                  </span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.waste.kpiCoverage')}</span>
                  <span class={styles.kpiValue}>{`${summary().totals.coveredItems} / ${summary().totals.totalItems}`}</span>
                </div>
              </div>

              <Show when={summary().totals.hazardousT > 0}>
                <div class={`${styles.alertBox} ${styles.alertDanger}`} role="status" data-testid="waste-hazardous-alert">
                  <AlertTriangle size={14} />
                  <span>{t('costTools.waste.hazardousAlert', { weight: fmtQty(summary().totals.hazardousT, 3) })}</span>
                </div>
              </Show>

              <Show when={mandatoryCount() > 0}>
                <div class={styles.alertBox} role="status" data-testid="waste-mandatory-alert">
                  <AlertTriangle size={14} />
                  <span>{t('costTools.waste.mandatoryAlert', { count: mandatoryCount() })}</span>
                </div>
              </Show>

              <Show when={summary().totals.negativeItems > 0}>
                <div class={styles.alertBox} role="status">
                  <AlertTriangle size={14} />
                  <span>{t('costTools.waste.negativeWarn', { count: summary().totals.negativeItems })}</span>
                </div>
              </Show>

              <div class={styles.sectionTitle}>
                <span>{t('costTools.waste.sectionLer')}</span>
                <Show when={Object.keys(props.read.budget.extras?.waste ?? {}).length > 0}>
                  <button type="button" class="btn btn-ghost btn-xs" data-testid="waste-clear" onClick={handleClearAll}>
                    <Trash2 size={12} />
                    <span>{t('costTools.waste.clearBtn')}</span>
                  </button>
                </Show>
              </div>
              <Show
                when={summary().byLer.length > 0}
                fallback={<div class={styles.empty} data-testid="waste-empty">{t('costTools.waste.emptySummary')}</div>}
              >
                <div class={styles.tableWrap}>
                  <table class={styles.table} data-testid="waste-ler-table">
                    <thead>
                      <tr>
                        <th>{t('costTools.waste.colLer')}</th>
                        <th>{t('costTools.waste.colDescription')}</th>
                        <th>{t('costTools.waste.colCategory')}</th>
                        <th>{t('costTools.waste.colTreatment')}</th>
                        <th class={styles.num}>{t('costTools.waste.colVolume')}</th>
                        <th class={styles.num}>{t('costTools.waste.colWeight')}</th>
                        <th class={styles.num}>{t('costTools.waste.colContainers')}</th>
                        <th class={styles.num}>{t('costTools.waste.colCost')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={summary().byLer}>
                        {(row) => (
                          <tr class={row.hazardous ? styles.rowHaz : undefined} data-testid={`waste-ler-${row.ler.replace(/\s+/g, '')}`}>
                            <td>
                              <strong>{row.ler}</strong>
                            </td>
                            <td>{row.name}</td>
                            <td>{t(`costTools.waste.categories.${row.category}` as 'costTools.waste.categories.stony')}</td>
                            <td>{t(`costTools.waste.treatments.${row.treatment}` as 'costTools.waste.treatments.recycling')}</td>
                            <td class={styles.num}>{fmtQty(row.volumeM3, 3)}</td>
                            <td class={styles.num}>{fmtQty(row.weightT, 3)}</td>
                            <td class={styles.num}>{row.containers}</td>
                            <td class={styles.num}>{formatMoney(row.cost, props.read.budget)}</td>
                          </tr>
                        )}
                      </For>
                      <tr class={styles.rowTotal}>
                        <td colSpan={4}>{t('costTools.waste.totalLabel')}</td>
                        <td class={styles.num}>{fmtQty(summary().totals.volumeM3, 3)}</td>
                        <td class={styles.num}>{fmtQty(summary().totals.weightT, 3)}</td>
                        <td class={styles.num}>{summary().totals.containers}</td>
                        <td class={styles.num}>{formatMoney(summary().totals.managementCost, props.read.budget)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Show>

              <div class={styles.twoCols}>
                <div>
                  <div class={styles.sectionTitle}>
                    <span>{t('costTools.waste.sectionSeparation')}</span>
                  </div>
                  <div class={styles.tableWrap}>
                    <table class={styles.table} data-testid="waste-separation-table">
                      <thead>
                        <tr>
                          <th>{t('costTools.waste.colFraction')}</th>
                          <th class={styles.num}>{t('costTools.waste.colThreshold')}</th>
                          <th class={styles.num}>{t('costTools.waste.colEstimated')}</th>
                          <th>{t('costTools.waste.colObligation')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={summary().separationChecks}>
                          {(c) => (
                            <tr class={c.mandatory ? styles.rowMand : undefined}>
                              <td>{t(`costTools.waste.fractions.${c.fraction}` as 'costTools.waste.fractions.concrete')}</td>
                              <td class={styles.num}>{fmtT(c.thresholdT, 1)}</td>
                              <td class={styles.num}>{fmtT(c.actualT, 3)}</td>
                              <td>
                                <span class={`${styles.badge} ${c.mandatory ? styles.badgeWarn : ''}`}>
                                  {t(c.mandatory ? 'costTools.waste.separationMandatory' : 'costTools.waste.separationOptional')}
                                </span>
                              </td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                  <p class={`${styles.muted} ${styles.lawNote}`} data-testid="waste-separation-law">{t('costTools.waste.separationLaw')}</p>
                </div>

                <div>
                  <div class={styles.sectionTitle}>
                    <span>{t('costTools.waste.sectionManualLines')}</span>
                    <div class={styles.tabs}>
                      <button type="button" class="btn btn-secondary btn-xs" data-testid="waste-add-packaging" onClick={handleAddPackaging}>
                        <Plus size={12} />
                        <span>{t('costTools.waste.addPackagingBtn')}</span>
                      </button>
                      <button type="button" class="btn btn-secondary btn-xs" data-testid="waste-add-manual" onClick={handleAddManualLine}>
                        <Plus size={12} />
                        <span>{t('costTools.waste.addManualBtn')}</span>
                      </button>
                    </div>
                  </div>
                  <Show when={storedStudy().extraLines.length > 0}>
                    <div class={styles.tableWrap}>
                      <table class={styles.table}>
                        <thead>
                          <tr>
                            <th>{t('costTools.waste.colLer')}</th>
                            <th class={styles.num}>{t('costTools.waste.colWeight')}</th>
                            <th class={styles.num}>{t('costTools.waste.colCost')}</th>
                            <th />
                          </tr>
                        </thead>
                        <tbody>
                          <For each={storedStudy().extraLines}>
                            {(line) => (
                              <tr>
                                <td>
                                  <select
                                    class="select"
                                    aria-label={t('costTools.waste.colLer')}
                                    value={line.ler}
                                    onChange={(e) => {
                                      const entry = lerEntryOf(e.currentTarget.value);
                                      if (!entry) return;
                                      handleUpdateManualLine(line.id, {
                                        ler: entry.ler,
                                        category: entry.category,
                                        hazardous: entry.hazardous,
                                        density: entry.density,
                                        treatment: entry.treatment,
                                        unitCost: entry.defaultUnitCost,
                                        costUnit: entry.costUnit,
                                        volumeM3: entry.density > 0 ? Number((line.weightT / entry.density).toFixed(3)) : line.volumeM3
                                      });
                                    }}
                                  >
                                    <For each={LER_CATALOG}>
                                      {(c) => <option value={c.ler}>{`${c.ler} — ${lerLabel(c.ler, getIntlLocale())}`}</option>}
                                    </For>
                                  </select>
                                </td>
                                <td class={styles.num}>
                                  <input
                                    type="text"
                                    class="input"
                                    style={{ width: '66px', 'text-align': 'right' }}
                                    aria-label={t('costTools.waste.colWeight')}
                                    value={formatEditable(line.weightT)}
                                    onChange={(e) => {
                                      const w = parseAmount(e.currentTarget.value, getIntlLocale());
                                      if (w === null || w < 0) return refuse(e.currentTarget, line.weightT);
                                      const vol = line.density > 0 ? Number((w / line.density).toFixed(3)) : 0;
                                      handleUpdateManualLine(line.id, { weightT: w, volumeM3: vol });
                                    }}
                                  />
                                </td>
                                <td class={styles.num}>
                                  {formatMoney(computeManualLineCost(line, props.read.budget.decimals.amount), props.read.budget)}
                                </td>
                                <td>
                                  <button
                                    type="button"
                                    class="btn btn-ghost btn-xs"
                                    aria-label={t('costTools.waste.removeRuleBtn')}
                                    onClick={() => handleRemoveManualLine(line.id)}
                                  >
                                    <Trash2 size={12} />
                                  </button>
                                </td>
                              </tr>
                            )}
                          </For>
                        </tbody>
                      </table>
                    </div>
                  </Show>
                </div>
              </div>
            </Match>

            <Match when={tab() === 'items'}>
              <div class={styles.split}>
                <div class={styles.listPane}>
                  <div class={styles.filterRow}>
                    <label class={styles.searchBox}>
                      <Search size={12} />
                      <input
                        type="search"
                        class="input"
                        value={query()}
                        placeholder={t('costTools.waste.searchPlaceholder')}
                        aria-label={t('costTools.waste.searchPlaceholder')}
                        data-testid="waste-search"
                        onInput={(e) => setQuery(e.currentTarget.value)}
                      />
                    </label>
                    <select
                      class="select"
                      aria-label={t('costTools.waste.colChapter')}
                      value={chapterFilter()}
                      onChange={(e) => setChapterFilter(e.currentTarget.value)}
                    >
                      <option value="">{t('costTools.waste.allChapters')}</option>
                      <For each={topChapters()}>
                        {(ch) => <option value={ch.id}>{`${ch.code} ${titleOf(props.read.budget, ch.concept)}`}</option>}
                      </For>
                    </select>
                    <label class={styles.filterRow}>
                      <input
                        type="checkbox"
                        checked={onlyUncovered()}
                        onChange={(e) => setOnlyUncovered(e.currentTarget.checked)}
                      />
                      <span>{t('costTools.waste.onlyUncovered')}</span>
                    </label>
                  </div>

                  <div class={styles.lazyTable} data-lazy-scroll data-testid="waste-items-list">
                    <div class={`${styles.itemRow} ${styles.itemHead}`}>
                      <span>{t('costTools.waste.colCode')}</span>
                      <span>{t('costTools.waste.colSummary')}</span>
                      <span class={styles.num}>{t('costTools.waste.colQuantity')}</span>
                      <span class={styles.num}>{t('costTools.waste.colWeight')}</span>
                      <span>{t('costTools.waste.colSource')}</span>
                    </div>
                    <LazyRows items={filteredItems()} rowPx={ITEM_ROW_PX}>
                      {(it) => (
                        <div
                          class={`${styles.itemRow} ${selectedItem()?.itemId === it.itemId ? styles.itemRowSelected : ''}`}
                          data-testid={`waste-item-${it.code}`}
                          onClick={() => setSelectedItemId(it.itemId)}
                        >
                          <span class={styles.ellipsis}>{it.code}</span>
                          <span class={styles.ellipsis} title={it.summary}>{it.summary}</span>
                          <span class={styles.num}>{`${formatQuantity(it.quantity, props.read.budget)} ${it.unit}`}</span>
                          <span class={styles.num}>{it.weightT > 0 ? fmtT(it.weightT, 2) : '—'}</span>
                          <span class={styles.ellipsis}>
                            {t(`costTools.waste.sources.${it.source}` as 'costTools.waste.sources.none')}
                          </span>
                        </div>
                      )}
                    </LazyRows>
                  </div>
                </div>

                <div class={styles.detailPane} data-testid="waste-item-detail">
                  <Show
                    when={selectedItem()}
                    fallback={<p class={styles.muted}>{t('costTools.waste.selectItemHint')}</p>}
                  >
                    {(it) => (
                      <>
                        <div class={styles.sectionTitle}>
                          <span>{`${it().code} — ${it().summary}`}</span>
                          <button
                            type="button"
                            class="btn btn-primary btn-xs"
                            data-testid="waste-add-rule"
                            onClick={handleAddRuleForSelected}
                          >
                            <Plus size={12} />
                            <span>{t('costTools.waste.addRuleBtn')}</span>
                          </button>
                        </div>
                        <div class={styles.muted}>
                          {`${formatQuantity(it().quantity, props.read.budget)} ${it().unit} · ${fmtM3(it().volumeM3, 3)} · ${fmtT(it().weightT, 3)} · ${formatMoney(it().cost, props.read.budget)}`}
                        </div>
                        <For each={it().rules}>
                          {(rc) => (
                            <div class={styles.ruleCard} data-testid={`waste-rule-${rc.rule.id}`}>
                              <div class={styles.filterRow}>
                                <select
                                  class="select"
                                  style={{ flex: '1 1 180px' }}
                                  aria-label={t('costTools.waste.colLer')}
                                  value={rc.rule.ler}
                                  onChange={(e) => {
                                    const entry = lerEntryOf(e.currentTarget.value);
                                    if (!entry) return;
                                    handleUpdateRule(it(), rc.rule.id, {
                                      ler: entry.ler,
                                      category: entry.category,
                                      hazardous: entry.hazardous,
                                      density: entry.density,
                                      treatment: entry.treatment,
                                      unitCost: entry.defaultUnitCost,
                                      costUnit: entry.costUnit
                                    });
                                  }}
                                >
                                  <For each={LER_CATALOG}>
                                    {(c) => <option value={c.ler}>{`${c.ler} — ${lerLabel(c.ler, getIntlLocale())}`}</option>}
                                  </For>
                                </select>
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-xs"
                                  aria-label={t('costTools.waste.removeRuleBtn')}
                                  onClick={() => handleRemoveRule(it(), rc.rule.id)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              </div>
                              <div class={styles.formGrid}>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colRatio')}</span>
                                  <input
                                    type="text"
                                    class="input"
                                    data-testid={`waste-rule-ratio-${rc.rule.id}`}
                                    value={formatEditable(rc.rule.ratioPerUnit)}
                                    onChange={(e) => {
                                      const v = parseAmount(e.currentTarget.value, getIntlLocale());
                                      if (v !== null && v >= 0) handleUpdateRule(it(), rc.rule.id, { ratioPerUnit: v });
                                      else refuse(e.currentTarget, rc.rule.ratioPerUnit);
                                    }}
                                  />
                                </label>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colUnit')}</span>
                                  <select
                                    class="select"
                                    value={rc.rule.unit}
                                    onChange={(e) =>
                                      handleUpdateRule(it(), rc.rule.id, { unit: e.currentTarget.value as WasteRatioUnit })
                                    }
                                  >
                                    <option value="kg">{t('costTools.waste.units.kg')}</option>
                                    <option value="m3">{t('costTools.waste.units.m3')}</option>
                                    <option value="t">{t('costTools.waste.units.t')}</option>
                                  </select>
                                </label>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colDensity')}</span>
                                  <input
                                    type="text"
                                    class="input"
                                    value={formatEditable(rc.rule.density)}
                                    onChange={(e) => {
                                      const v = parseAmount(e.currentTarget.value, getIntlLocale());
                                      if (v !== null && v > 0) handleUpdateRule(it(), rc.rule.id, { density: v });
                                      else refuse(e.currentTarget, rc.rule.density);
                                    }}
                                  />
                                </label>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colUnitCost')}</span>
                                  <input
                                    type="text"
                                    class="input"
                                    value={formatEditable(rc.rule.unitCost)}
                                    onChange={(e) => {
                                      const v = parseAmount(e.currentTarget.value, getIntlLocale());
                                      if (v !== null && v >= 0) handleUpdateRule(it(), rc.rule.id, { unitCost: v });
                                      else refuse(e.currentTarget, rc.rule.unitCost);
                                    }}
                                  />
                                </label>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colTreatment')}</span>
                                  <select
                                    class="select"
                                    value={rc.rule.treatment}
                                    onChange={(e) =>
                                      handleUpdateRule(it(), rc.rule.id, { treatment: e.currentTarget.value as WasteTreatment })
                                    }
                                  >
                                    <For each={WASTE_TREATMENTS}>
                                      {(tr) => (
                                        <option value={tr}>
                                          {t(`costTools.waste.treatments.${tr}` as 'costTools.waste.treatments.recycling')}
                                        </option>
                                      )}
                                    </For>
                                  </select>
                                </label>
                                <label class={styles.field}>
                                  <span class={styles.fieldLabel}>{t('costTools.waste.colCostUnit')}</span>
                                  <select
                                    class="select"
                                    value={rc.rule.costUnit}
                                    onChange={(e) =>
                                      handleUpdateRule(it(), rc.rule.id, { costUnit: e.currentTarget.value as WasteCostUnit })
                                    }
                                  >
                                    <option value="t">{t('costTools.waste.units.t')}</option>
                                    <option value="m3">{t('costTools.waste.units.m3')}</option>
                                  </select>
                                </label>
                              </div>
                              <div class={styles.muted}>
                                {`${fmtM3(rc.volumeM3, 3)} · ${fmtT(rc.weightT, 3)} · ${formatMoney(rc.cost, props.read.budget)}`}
                              </div>
                            </div>
                          )}
                        </For>
                      </>
                    )}
                  </Show>
                </div>
              </div>
            </Match>

            <Match when={tab() === 'study'}>
              <div class={styles.formGrid}>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.waste.workTypeLabel')}</span>
                  <select
                    class="select"
                    data-testid="waste-work-type"
                    value={workType()}
                    onChange={(e) => setWorkType(e.currentTarget.value as WasteWorkType)}
                  >
                    <For each={WASTE_WORK_TYPES}>
                      {(wt) => (
                        <option value={wt}>
                          {t(`costTools.waste.workTypes.${wt}` as 'costTools.waste.workTypes.newBuild')}
                        </option>
                      )}
                    </For>
                  </select>
                </label>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.waste.areaLabel')}</span>
                  <input
                    type="text"
                    class="input"
                    data-testid="waste-area"
                    value={areaText()}
                    onInput={(e) => setAreaText(e.currentTarget.value)}
                  />
                </label>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.waste.containerLabel')}</span>
                  <input
                    type="text"
                    class="input"
                    data-testid="waste-container"
                    value={containerText()}
                    onInput={(e) => setContainerText(e.currentTarget.value)}
                  />
                </label>
              </div>

              <label class={styles.field}>
                <span class={styles.fieldLabel}>{t('costTools.waste.sectionPrevention')}</span>
                <textarea
                  class={`input ${styles.textarea}`}
                  value={preventionNotes()}
                  placeholder={t('costTools.waste.defaultPrevention')}
                  onInput={(e) => setPreventionNotes(e.currentTarget.value)}
                />
              </label>

              <label class={styles.field}>
                <span class={styles.fieldLabel}>{t('costTools.waste.sectionSeparationOps')}</span>
                <textarea
                  class={`input ${styles.textarea}`}
                  value={separationNotes()}
                  placeholder={t('costTools.waste.defaultSeparation')}
                  onInput={(e) => setSeparationNotes(e.currentTarget.value)}
                />
              </label>

              <label class={styles.field}>
                <span class={styles.fieldLabel}>{t('costTools.waste.sectionDestination')}</span>
                <textarea
                  class={`input ${styles.textarea}`}
                  value={destinationNotes()}
                  placeholder={t('costTools.waste.defaultDestination')}
                  onInput={(e) => setDestinationNotes(e.currentTarget.value)}
                />
              </label>

              <div class={styles.filterRow}>
                <button
                  type="button"
                  class="btn btn-primary btn-xs"
                  data-testid="waste-save-study"
                  onClick={handleSaveStudyForm}
                >
                  <span>{t('costTools.waste.saveStudyBtn')}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="waste-export-html"
                  disabled={busy()}
                  onClick={() => void handleExportText('html')}
                >
                  <Download size={12} />
                  <span>{t('costTools.waste.exportHtmlBtn')}</span>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="waste-export-md"
                  disabled={busy()}
                  onClick={() => void handleExportText('md')}
                >
                  <Download size={12} />
                  <span>{t('costTools.waste.exportMdBtn')}</span>
                </button>
              </div>

              <div class={styles.sectionTitle}>
                <span>{t('costTools.waste.sectionCategories')}</span>
              </div>
              <div class={styles.tableWrap}>
                <table class={styles.table}>
                  <thead>
                    <tr>
                      <th>{t('costTools.waste.colCategory')}</th>
                      <th class={styles.num}>{t('costTools.waste.colVolume')}</th>
                      <th class={styles.num}>{t('costTools.waste.colWeight')}</th>
                      <th class={styles.num}>{t('costTools.waste.colShare')}</th>
                      <th class={styles.num}>{t('costTools.waste.colCost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={WASTE_CATEGORIES}>
                      {(cat) => {
                        const agg = () => summary().byCategory.find((c) => c.category === cat)!;
                        return (
                          <tr>
                            <td>{t(`costTools.waste.categories.${cat}` as 'costTools.waste.categories.stony')}</td>
                            <td class={styles.num}>{fmtQty(agg().volumeM3, 3)}</td>
                            <td class={styles.num}>{fmtQty(agg().weightT, 3)}</td>
                            <td class={styles.num}>{`${fmtQty(agg().shareWeight, 1)} %`}</td>
                            <td class={styles.num}>{formatMoney(agg().cost, props.read.budget)}</td>
                          </tr>
                        );
                      }}
                    </For>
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
