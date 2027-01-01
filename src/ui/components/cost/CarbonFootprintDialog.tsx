import { createEffect, createMemo, createSignal, For, Match, onCleanup, onMount, Show, Switch, type Component } from 'solid-js';
import type { ExtraRow } from '../../../domain/cost/budgetExtras';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import type { CarbonStudyMeta, EnvironmentalFactor } from '../../../domain/cost/carbonData';
import {
  carbonStudyOf,
  carbonSummaryToExcelBytes,
  computeCarbonSummary,
  directEnvironmentalFactorOf,
  importEnvironmentalCatalog,
  serializeEnvironmentalCatalogJson,
  suggestReferenceCarbonFactors,
  type CarbonItemRow
} from '../../../domain/cost/carbonFootprint';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { priceBankStore } from '../../stores/priceBankStore';
import { useStore } from '../../stores/useStore';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Download, Eye, FileSpreadsheet, Globe, Printer, Search, Sparkles, Trash2, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { formatEditable, formatMoney, formatQuantity, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './CarbonFootprintDialog.module.css';

const ROW_PX = 28;

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'huella-carbono';
}

/**
 * Interactive Carbon Footprint & Environmental Impacts (C3 — EN 15804 / EN 15978) dialog.
 * Combines BC3 `~X` environmental indicators, imported CSV/JSON EPD catalogs, manual concept factors,
 * recursive breakdown rollups, BIM element GUID attribution + 3D highlight, and opt-in indicative reference values.
 */
export const CarbonFootprintDialog: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  let fileInputRef!: HTMLInputElement;

  const bankState = useStore(priceBankStore);
  const readyBanks = createMemo(() =>
    bankState().banks.flatMap((b) => (b.status === 'ready' && b.read ? [{ name: b.name, budget: b.read.budget }] : []))
  );

  const [tab, setTab] = createSignal<'summary' | 'items' | 'elements'>('summary');
  const [query, setQuery] = createSignal('');
  const [chapterFilter, setChapterFilter] = createSignal('');
  const [onlyUncovered, setOnlyUncovered] = createSignal(false);
  const [selectedItemId, setSelectedItemId] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Study form local draft
  const storedStudy = createMemo(() => carbonStudyOf(props.read.budget));
  const [areaText, setAreaText] = createSignal(storedStudy().areaM2 > 0 ? formatEditable(storedStudy().areaM2) : '');
  const [lifespanText, setLifespanText] = createSignal(formatEditable(storedStudy().lifespanYears));
  const [methodologyNote, setMethodologyNote] = createSignal(storedStudy().methodologyNote);

  createEffect(() => {
    const s = storedStudy();
    setAreaText(s.areaM2 > 0 ? formatEditable(s.areaM2) : '');
    setLifespanText(formatEditable(s.lifespanYears));
    setMethodologyNote(s.methodologyNote);
  });

  // Factor editor form state for the selected concept
  const [gwpText, setGwpText] = createSignal('');
  const [a1a3Text, setA1a3Text] = createSignal('');
  const [a4Text, setA4Text] = createSignal('');
  const [a5Text, setA5Text] = createSignal('');
  const [c1c4Text, setC1c4Text] = createSignal('');
  const [energyText, setEnergyText] = createSignal('');
  const [waterText, setWaterText] = createSignal('');
  const [acidText, setAcidText] = createSignal('');
  const [refText, setRefText] = createSignal('');

  onMount(() => {
    void priceBankStore.restore();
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

  const summary = createMemo(() => computeCarbonSummary(props.read, { banks: readyBanks() }));
  const topChapters = createMemo(() => props.read.budget.root.children.filter((c) => c.chapter));

  const filteredItems = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    const ch = chapterFilter();
    const uncov = onlyUncovered();
    return summary().items.filter((it) => {
      if (ch && it.chapterId !== ch) return false;
      if (uncov && it.source !== 'none') return false;
      if (words.length === 0) return true;
      const hay = searchable(`${it.code} ${it.summary} ${it.chapterCode} ${it.reference}`);
      return words.every((w) => hay.includes(w));
    });
  });

  const selectedItem = createMemo<CarbonItemRow | null>(() => {
    const id = selectedItemId();
    const list = summary().items;
    if (id) {
      const hit = list.find((it) => it.itemId === id);
      if (hit) return hit;
    }
    return filteredItems()[0] ?? null;
  });

  // Sync factor editor fields when selected item changes
  createEffect(() => {
    const it = selectedItem();
    if (!it) return;
    const direct = directEnvironmentalFactorOf(props.read.budget, it.conceptKey, readyBanks())?.factor;
    if (direct) {
      setGwpText(formatEditable(direct.gwpKgCo2e));
      setA1a3Text(direct.a1a3 !== undefined ? formatEditable(direct.a1a3) : '');
      setA4Text(direct.a4 !== undefined ? formatEditable(direct.a4) : '');
      setA5Text(direct.a5 !== undefined ? formatEditable(direct.a5) : '');
      setC1c4Text(direct.c1c4 !== undefined ? formatEditable(direct.c1c4) : '');
      setEnergyText(formatEditable(direct.energyMj));
      setWaterText(formatEditable(direct.waterM3));
      setAcidText(formatEditable(direct.acidificationKgSo2e));
      setRefText(direct.reference ?? '');
    } else {
      setGwpText(it.source === 'breakdown' ? formatEditable(it.unitGwpKgCo2e) : '');
      setA1a3Text('');
      setA4Text('');
      setA5Text('');
      setC1c4Text('');
      setEnergyText('');
      setWaterText('');
      setAcidText('');
      setRefText('');
    }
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

  const handleLoadReference = () => {
    const { rows, matchedConcepts } = suggestReferenceCarbonFactors(props.read, { banks: readyBanks() });
    if (rows.length === 0) {
      setNotice({ kind: 'info', text: t('costTools.carbon.referenceNoneNotice') });
      return;
    }
    applyRows(rows, t('costTools.carbon.referenceNotice', { count: matchedConcepts }));
  };

  const handleClearFactors = () => {
    const keys = Object.keys(props.read.budget.extras?.environmental ?? {});
    if (keys.length === 0) return;
    applyRows(keys.map((k) => ['environmental', k, null]));
  };

  const handleImportFile = async (file: File) => {
    try {
      const text = await file.text();
      const res = importEnvironmentalCatalog(props.read.budget, text, file.name);
      if (res.matched === 0) {
        setNotice({ kind: 'error', text: t('costTools.carbon.importEmptyNotice') });
        return;
      }
      const msg =
        res.unmatched.length > 0 || res.invalidRows > 0
          ? t('costTools.carbon.importPartialNotice', {
              matched: res.matched,
              unmatched: res.unmatched.length,
              invalid: res.invalidRows
            })
          : t('costTools.carbon.importNotice', { matched: res.matched });
      applyRows(res.rows, msg);
    } catch {
      setNotice({ kind: 'error', text: t('costTools.carbon.importEmptyNotice') });
    }
  };

  const handleSaveFactor = () => {
    const it = selectedItem();
    if (!it) return;
    const loc = getIntlLocale();
    const texts = [gwpText(), a1a3Text(), a4Text(), a5Text(), c1c4Text(), energyText(), waterText(), acidText()];
    const isNegative = (text: string) => (parseAmount(text, loc) ?? 0) < 0;
    // Saved as nothing, a figure that is not understood would be a zero that nobody wrote.
    const wrong = texts.find((text, i) => (i === 0 || text.trim() !== '') && (parseAmount(text, loc) === null || (i > 4 && isNegative(text))));
    if (wrong !== undefined) return void setNotice({ kind: 'error', text: t('cost.edit.notNumber', { text: wrong }) });
    const gwp = parseAmount(gwpText(), loc)!;
    const optNum = (txt: string) => (txt.trim() === '' ? undefined : parseAmount(txt, loc) ?? undefined);
    const nonNeg = (txt: string) => {
      const v = txt.trim() === '' ? 0 : parseAmount(txt, loc);
      return v !== null && v >= 0 ? v : 0;
    };
    const concept = conceptOf(props.read.budget, it.conceptKey);
    const factor: EnvironmentalFactor = {
      gwpKgCo2e: gwp,
      ...(optNum(a1a3Text()) !== undefined ? { a1a3: optNum(a1a3Text()) } : {}),
      ...(optNum(a4Text()) !== undefined ? { a4: optNum(a4Text()) } : {}),
      ...(optNum(a5Text()) !== undefined ? { a5: optNum(a5Text()) } : {}),
      ...(optNum(c1c4Text()) !== undefined ? { c1c4: optNum(c1c4Text()) } : {}),
      energyMj: nonNeg(energyText()),
      waterM3: nonNeg(waterText()),
      acidificationKgSo2e: nonNeg(acidText()),
      source: 'manual',
      ...(refText().trim() ? { reference: refText().trim() } : {}),
      ...(concept?.unit ? { unit: concept.unit } : {})
    };
    applyRows([['environmental', it.conceptKey, factor]]);
  };

  const handleRemoveFactor = () => {
    const it = selectedItem();
    if (!it) return;
    applyRows([['environmental', it.conceptKey, null]]);
  };

  const handleSaveStudy = () => {
    const loc = getIntlLocale();
    const area = areaText().trim() === '' ? 0 : parseAmount(areaText(), loc);
    const life = lifespanText().trim() === '' ? 50 : parseAmount(lifespanText(), loc);
    const refuse = (text: string) => setNotice({ kind: 'error', text: t('cost.edit.notNumber', { text }) });
    if (area === null || area < 0) return refuse(areaText());
    if (life === null || life < 0 || life > 500) return refuse(lifespanText());
    const next: CarbonStudyMeta = {
      areaM2: area,
      lifespanYears: life,
      methodologyNote: methodologyNote()
    };
    applyRows([['carbonStudy', 'study', next]], t('costTools.carbon.savedStudyNotice'));
  };

  const stem = () => `${sanitizeStem(props.budgetName || props.read.budget.header.title)}-carbono`;

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.pdf`;
    try {
      const generated = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'carbon',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: {
          project: props.read.budget.header.title || titleOf(props.read.budget, props.read.budget.root.concept)
        },
        carbonSummary: summary()
      });
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: generated.bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.carbon.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.carbon.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.carbon.exportFailed', { name: fileName }) });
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
      const bytes = await carbonSummaryToExcelBytes(props.read, summary(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.carbon.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.carbon.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.carbon.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportCatalogJson = async () => {
    const fileName = `${stem()}-catalogo.json`;
    const json = serializeEnvironmentalCatalogJson(props.read.budget);
    const ok = await props.onSaveFile({
      defaultName: fileName,
      content: new TextEncoder().encode(json),
      mimeType: 'application/json;charset=utf-8',
      filterName: t('costTools.carbon.jsonFilterName'),
      extensions: ['json']
    });
    if (ok) setNotice({ kind: 'info', text: t('costTools.carbon.exportedNotice', { name: fileName }) });
  };

  const fmt = (n: number, dec = 2) => formatNumber(n, { minimumFractionDigits: dec, maximumFractionDigits: dec });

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
        aria-label={t('costTools.carbon.dialogTitle')}
        data-testid="carbon-dialog"
        tabIndex={-1}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.tsv,.json"
          hidden
          data-testid="carbon-import-file"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            if (file) void handleImportFile(file);
          }}
        />
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Globe size={15} />
            <span>{t('costTools.carbon.dialogTitle')}</span>
          </h2>
          <div class={styles.tabs} role="tablist" aria-label={t('costTools.carbon.dialogTitle')}>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'summary'}
              class={`btn btn-xs ${tab() === 'summary' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="carbon-tab-summary"
              onClick={() => setTab('summary')}
            >
              {t('costTools.carbon.tabSummary')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'items'}
              class={`btn btn-xs ${tab() === 'items' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="carbon-tab-items"
              onClick={() => setTab('items')}
            >
              {t('costTools.carbon.tabItems')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab() === 'elements'}
              class={`btn btn-xs ${tab() === 'elements' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="carbon-tab-elements"
              onClick={() => setTab('elements')}
            >
              {t('costTools.carbon.tabElements')}
            </button>
          </div>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="carbon-import-btn"
              onClick={() => fileInputRef.click()}
            >
              <Upload size={12} />
              <span>{t('costTools.carbon.importBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              title={t('costTools.carbon.referenceTitle')}
              data-testid="carbon-reference-btn"
              onClick={handleLoadReference}
            >
              <Sparkles size={12} />
              <span>{t('costTools.carbon.referenceBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="carbon-export-pdf"
              disabled={busy()}
              onClick={() => void handleExportPdf()}
            >
              <Printer size={12} />
              <span>{t('costTools.carbon.exportPdfBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="carbon-export-xlsx"
              disabled={busy()}
              onClick={() => void handleExportExcel()}
            >
              <FileSpreadsheet size={12} />
              <span>{t('costTools.carbon.exportXlsxBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="carbon-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.notice} ${n().kind === 'error' ? styles.noticeError : ''}`} role="status" data-testid="carbon-notice">
              <span>{n().text}</span>
            </div>
          )}
        </Show>

        <div class={styles.content}>
          <Show when={summary().totals.hasIndicativeReference}>
            <div class={styles.disclaimer} role="status" data-testid="carbon-reference-disclaimer">
              <AlertTriangle size={14} />
              <span>{t('costTools.carbon.referenceDisclaimer')}</span>
            </div>
          </Show>

          <Show when={summary().totals.unitMismatchCount > 0}>
            <div class={styles.disclaimer} role="status">
              <AlertTriangle size={14} />
              <span>{t('costTools.carbon.unitMismatchWarn', { count: summary().totals.unitMismatchCount })}</span>
            </div>
          </Show>

          <Switch>
            <Match when={tab() === 'summary'}>
              <div class={styles.kpiGrid}>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiGwp')}</span>
                  <span class={styles.kpiValue} data-testid="carbon-kpi-gwp">
                    {`${fmt(summary().totals.gwpTonnesCo2e, 3)} ${t('costTools.carbon.units.tCo2e')}`}
                  </span>
                  <span class={styles.kpiSub}>{`${fmt(summary().totals.gwpKgCo2e, 1)} ${t('costTools.carbon.units.kgCo2e')}`}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiIntensity')}</span>
                  <span class={styles.kpiValue}>
                    {summary().totals.gwpPerM2 !== null
                      ? `${fmt(summary().totals.gwpPerM2!, 2)} ${t('costTools.carbon.units.kgCo2eM2')}`
                      : '—'}
                  </span>
                  <Show when={summary().totals.gwpPerM2Year !== null}>
                    <span class={styles.kpiSub}>
                      {t('costTools.carbon.perM2Year', { val: fmt(summary().totals.gwpPerM2Year!, 2) })}
                    </span>
                  </Show>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiEnergy')}</span>
                  <span class={styles.kpiValue}>{`${fmt(summary().totals.energyGj, 3)} ${t('costTools.carbon.units.gj')}`}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiWater')}</span>
                  <span class={styles.kpiValue}>{`${fmt(summary().totals.waterM3, 3)} ${t('costTools.carbon.units.m3')}`}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiAcid')}</span>
                  <span class={styles.kpiValue}>{`${fmt(summary().totals.acidificationKgSo2e, 3)} ${t('costTools.carbon.units.kgSo2e')}`}</span>
                </div>
                <div class={styles.kpi}>
                  <span class={styles.kpiLabel}>{t('costTools.carbon.kpiCoverage')}</span>
                  <span class={styles.kpiValue} data-testid="carbon-kpi-coverage">
                    {`${summary().totals.coveredItems} / ${summary().totals.totalItems}`}
                  </span>
                  <span class={styles.kpiSub}>
                    {t('costTools.carbon.coverageSub', {
                      items: fmt(summary().totals.coverageByItemsPct, 1),
                      pem: fmt(summary().totals.coverageByPemPct, 1)
                    })}
                  </span>
                </div>
              </div>

              <div class={styles.sectionTitle}>
                <span>{t('costTools.carbon.sectionStages')}</span>
              </div>
              <div class={styles.stageGrid}>
                <div class={styles.stageCard}>
                  <span>{t('costTools.carbon.stageA1A3')}</span>
                  <strong>{fmt(summary().totals.a1a3KgCo2e, 1)}</strong>
                </div>
                <div class={styles.stageCard}>
                  <span>{t('costTools.carbon.stageA4')}</span>
                  <strong>{fmt(summary().totals.a4KgCo2e, 1)}</strong>
                </div>
                <div class={styles.stageCard}>
                  <span>{t('costTools.carbon.stageA5')}</span>
                  <strong>{fmt(summary().totals.a5KgCo2e, 1)}</strong>
                </div>
                <div class={styles.stageCard}>
                  <span>{t('costTools.carbon.stageC1C4')}</span>
                  <strong>{fmt(summary().totals.c1c4KgCo2e, 1)}</strong>
                </div>
              </div>

              <div class={styles.sectionTitle}>
                <span>{t('costTools.carbon.sectionChapters')}</span>
                <div class={styles.tabs}>
                  <Show when={Object.keys(props.read.budget.extras?.environmental ?? {}).length > 0}>
                    <button
                      type="button"
                      class="btn btn-secondary btn-xs"
                      data-testid="carbon-export-catalog"
                      onClick={() => void handleExportCatalogJson()}
                    >
                      <Download size={12} />
                      <span>{t('costTools.carbon.exportCatalogBtn')}</span>
                    </button>
                    <button type="button" class="btn btn-ghost btn-xs" data-testid="carbon-clear" onClick={handleClearFactors}>
                      <Trash2 size={12} />
                      <span>{t('costTools.carbon.clearBtn')}</span>
                    </button>
                  </Show>
                </div>
              </div>
              <Show
                when={summary().totals.coveredItems > 0}
                fallback={<div class={styles.empty} data-testid="carbon-empty">{t('costTools.carbon.emptySummary')}</div>}
              >
                <div class={styles.tableWrap}>
                  <table class={styles.table} data-testid="carbon-chapters-table">
                    <thead>
                      <tr>
                        <th>{t('costTools.carbon.colChapter')}</th>
                        <th>{t('costTools.carbon.colSummary')}</th>
                        <th class={styles.num}>{t('costTools.carbon.colPem')}</th>
                        <th class={styles.num}>{t('costTools.carbon.colGwp')}</th>
                        <th class={styles.num}>{t('costTools.carbon.colShare')}</th>
                        <th class={styles.num}>{t('costTools.carbon.colEnergy')}</th>
                        <th class={styles.num}>{t('costTools.carbon.colWater')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={summary().byChapter}>
                        {(ch) => (
                          <tr>
                            <td><strong>{ch.code}</strong></td>
                            <td>{ch.title}</td>
                            <td class={styles.num}>{formatMoney(ch.pemAmount, props.read.budget)}</td>
                            <td class={styles.num}>{fmt(ch.gwpKgCo2e, 2)}</td>
                            <td class={styles.num}>{`${fmt(ch.shareGwpPct, 1)} %`}</td>
                            <td class={styles.num}>{fmt(ch.energyMj, 1)}</td>
                            <td class={styles.num}>{fmt(ch.waterM3, 3)}</td>
                          </tr>
                        )}
                      </For>
                      <tr class={styles.rowTotal}>
                        <td colSpan={2}>{t('costTools.carbon.totalLabel')}</td>
                        <td class={styles.num}>{formatMoney(summary().totals.totalPem, props.read.budget)}</td>
                        <td class={styles.num}>{fmt(summary().totals.gwpKgCo2e, 2)}</td>
                        <td class={styles.num}>{`${fmt(100, 1)} %`}</td>
                        <td class={styles.num}>{fmt(summary().totals.energyMj, 1)}</td>
                        <td class={styles.num}>{fmt(summary().totals.waterM3, 3)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>

                <Show when={summary().byResource.length > 0}>
                  <div class={styles.sectionTitle}>
                    <span>{t('costTools.carbon.sectionResources')}</span>
                  </div>
                  <div class={styles.tableWrap}>
                    <table class={styles.table}>
                      <thead>
                        <tr>
                          <th>{t('costTools.carbon.colCode')}</th>
                          <th>{t('costTools.carbon.colSummary')}</th>
                          <th class={styles.num}>{t('costTools.carbon.colQuantity')}</th>
                          <th class={styles.num}>{t('costTools.carbon.colGwp')}</th>
                          <th class={styles.num}>{t('costTools.carbon.colShare')}</th>
                          <th>{t('costTools.carbon.colSource')}</th>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={summary().byResource.slice(0, 12)}>
                          {(r) => (
                            <tr>
                              <td>{r.code}</td>
                              <td>{r.summary}</td>
                              <td class={styles.num}>{`${fmt(r.totalQuantity, 2)} ${r.unit}`}</td>
                              <td class={styles.num}>{fmt(r.gwpKgCo2e, 2)}</td>
                              <td class={styles.num}>{`${fmt(r.shareGwpPct, 1)} %`}</td>
                              <td>{t(`costTools.carbon.sources.${r.source}` as 'costTools.carbon.sources.none')}</td>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>
                </Show>
              </Show>

              <div class={styles.sectionTitle}>
                <span>{t('costTools.carbon.sectionStudy')}</span>
              </div>
              <div class={styles.formGrid}>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.carbon.areaLabel')}</span>
                  <input
                    type="text"
                    class="input"
                    data-testid="carbon-area"
                    value={areaText()}
                    onInput={(e) => setAreaText(e.currentTarget.value)}
                  />
                </label>
                <label class={styles.field}>
                  <span class={styles.fieldLabel}>{t('costTools.carbon.lifespanLabel')}</span>
                  <input
                    type="text"
                    class="input"
                    data-testid="carbon-lifespan"
                    value={lifespanText()}
                    onInput={(e) => setLifespanText(e.currentTarget.value)}
                  />
                </label>
              </div>
              <label class={styles.field}>
                <span class={styles.fieldLabel}>{t('costTools.carbon.methodologyLabel')}</span>
                <textarea
                  class={`input ${styles.textarea}`}
                  value={methodologyNote()}
                  placeholder={t('costTools.carbon.methodologyPlaceholder')}
                  onInput={(e) => setMethodologyNote(e.currentTarget.value)}
                />
              </label>
              <div class={styles.filterRow}>
                <button type="button" class="btn btn-primary btn-xs" data-testid="carbon-save-study" onClick={handleSaveStudy}>
                  <span>{t('costTools.carbon.saveStudyBtn')}</span>
                </button>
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
                        placeholder={t('costTools.carbon.searchPlaceholder')}
                        aria-label={t('costTools.carbon.searchPlaceholder')}
                        data-testid="carbon-search"
                        onInput={(e) => setQuery(e.currentTarget.value)}
                      />
                    </label>
                    <select
                      class="select"
                      aria-label={t('costTools.carbon.colChapter')}
                      value={chapterFilter()}
                      onChange={(e) => setChapterFilter(e.currentTarget.value)}
                    >
                      <option value="">{t('costTools.carbon.allChapters')}</option>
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
                      <span>{t('costTools.carbon.onlyUncovered')}</span>
                    </label>
                  </div>

                  <div class={styles.lazyTable} data-lazy-scroll data-testid="carbon-items-list">
                    <div class={`${styles.itemRow} ${styles.rowHead}`}>
                      <span>{t('costTools.carbon.colCode')}</span>
                      <span>{t('costTools.carbon.colSummary')}</span>
                      <span class={styles.num}>{t('costTools.carbon.colGwp')}</span>
                      <span>{t('costTools.carbon.colSource')}</span>
                    </div>
                    <LazyRows items={filteredItems()} rowPx={ROW_PX}>
                      {(it) => (
                        <div
                          class={`${styles.itemRow} ${selectedItem()?.itemId === it.itemId ? styles.itemRowSelected : ''}`}
                          data-testid={`carbon-item-${it.code}`}
                          onClick={() => setSelectedItemId(it.itemId)}
                        >
                          <span class={styles.ellipsis}>{it.code}</span>
                          <span class={styles.ellipsis} title={it.summary}>{it.summary}</span>
                          <span class={styles.num}>{it.source !== 'none' ? fmt(it.gwpKgCo2e, 1) : '—'}</span>
                          <span class={styles.ellipsis}>
                            {t(`costTools.carbon.sources.${it.source}` as 'costTools.carbon.sources.none')}
                          </span>
                        </div>
                      )}
                    </LazyRows>
                  </div>
                </div>

                <div class={styles.detailPane} data-testid="carbon-item-detail">
                  <Show
                    when={selectedItem()}
                    fallback={<p class={styles.muted}>{t('costTools.carbon.selectItemHint')}</p>}
                  >
                    {(it) => (
                      <>
                        <div class={styles.sectionTitle}>
                          <span>{`${it().code} — ${it().summary}`}</span>
                        </div>
                        <div class={styles.muted}>
                          {`${formatQuantity(it().quantity, props.read.budget)} ${it().unit} · ${fmt(it().gwpKgCo2e, 2)} ${t('costTools.carbon.units.kgCo2e')}`}
                        </div>
                        <div class={styles.formGrid}>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.colUnitGwp')}</span>
                            <input
                              type="text"
                              class="input"
                              data-testid="carbon-input-gwp"
                              value={gwpText()}
                              onInput={(e) => setGwpText(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.colEnergy')}</span>
                            <input
                              type="text"
                              class="input"
                              value={energyText()}
                              onInput={(e) => setEnergyText(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.colWater')}</span>
                            <input
                              type="text"
                              class="input"
                              value={waterText()}
                              onInput={(e) => setWaterText(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.colAcid')}</span>
                            <input
                              type="text"
                              class="input"
                              value={acidText()}
                              onInput={(e) => setAcidText(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.stageA1A3')}</span>
                            <input
                              type="text"
                              class="input"
                              value={a1a3Text()}
                              onInput={(e) => setA1a3Text(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.stageA4')}</span>
                            <input
                              type="text"
                              class="input"
                              value={a4Text()}
                              onInput={(e) => setA4Text(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.stageA5')}</span>
                            <input
                              type="text"
                              class="input"
                              value={a5Text()}
                              onInput={(e) => setA5Text(e.currentTarget.value)}
                            />
                          </label>
                          <label class={styles.field}>
                            <span class={styles.fieldLabel}>{t('costTools.carbon.stageC1C4')}</span>
                            <input
                              type="text"
                              class="input"
                              value={c1c4Text()}
                              onInput={(e) => setC1c4Text(e.currentTarget.value)}
                            />
                          </label>
                        </div>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.carbon.colReference')}</span>
                          <input
                            type="text"
                            class="input"
                            value={refText()}
                            onInput={(e) => setRefText(e.currentTarget.value)}
                          />
                        </label>
                        <div class={styles.filterRow}>
                          <button
                            type="button"
                            class="btn btn-primary btn-xs"
                            data-testid="carbon-save-factor"
                            onClick={handleSaveFactor}
                          >
                            <span>{t('costTools.carbon.saveFactorBtn')}</span>
                          </button>
                          <button
                            type="button"
                            class="btn btn-ghost btn-xs"
                            data-testid="carbon-remove-factor"
                            onClick={handleRemoveFactor}
                          >
                            <Trash2 size={12} />
                            <span>{t('costTools.carbon.removeFactorBtn')}</span>
                          </button>
                        </div>
                      </>
                    )}
                  </Show>
                </div>
              </div>
            </Match>

            <Match when={tab() === 'elements'}>
              <div class={styles.sectionTitle}>
                <span>{t('costTools.carbon.sectionElements')}</span>
                <Show when={summary().byElement.length > 0 && props.tools.hasModels()}>
                  <div class={styles.tabs}>
                    <button
                      type="button"
                      class="btn btn-primary btn-xs"
                      data-testid="carbon-highlight-top"
                      onClick={() => props.tools.showElements(summary().byElement.slice(0, 10).map((e) => e.guid))}
                    >
                      <Eye size={12} />
                      <span>{t('costTools.carbon.highlightTopBtn')}</span>
                    </button>
                    <button
                      type="button"
                      class="btn btn-secondary btn-xs"
                      onClick={() => props.tools.showElements(null)}
                    >
                      <span>{t('costTools.carbon.clearHighlightBtn')}</span>
                    </button>
                  </div>
                </Show>
              </div>
              <Show
                when={summary().byElement.length > 0}
                fallback={<div class={styles.empty} data-testid="carbon-elements-empty">{t('costTools.carbon.noElementsHint')}</div>}
              >
                <div class={styles.lazyTable} data-lazy-scroll data-testid="carbon-elements-list">
                  <div class={`${styles.elemRow} ${styles.rowHead}`}>
                    <span>{t('costTools.carbon.colGuid')}</span>
                    <span>{t('costTools.carbon.colItems')}</span>
                    <span class={styles.num}>{t('costTools.carbon.colGwp')}</span>
                    <span class={styles.num}>{t('costTools.carbon.colShare')}</span>
                    <span />
                  </div>
                  <LazyRows items={summary().byElement} rowPx={ROW_PX}>
                    {(el) => (
                      <div class={styles.elemRow} data-testid={`carbon-elem-${el.guid}`}>
                        <span class={styles.ellipsis} title={el.guid}>{el.guid}</span>
                        <span class={styles.ellipsis} title={el.itemCodes.join(', ')}>{el.itemCodes.join(', ')}</span>
                        <span class={styles.num}>{fmt(el.gwpKgCo2e, 2)}</span>
                        <span class={styles.num}>{`${fmt(el.shareOfModelGwpPct, 1)} %`}</span>
                        <span class={styles.num}>
                          <Show when={props.tools.hasModels()}>
                            <button
                              type="button"
                              class="btn btn-ghost btn-xs"
                              onClick={() => props.tools.showElements([el.guid])}
                            >
                              <Eye size={12} />
                              <span>{t('costTools.carbon.showIn3dBtn')}</span>
                            </button>
                          </Show>
                        </span>
                      </div>
                    )}
                  </LazyRows>
                </div>
              </Show>
            </Match>
          </Switch>
        </div>
      </div>
    </div>
  );
};
