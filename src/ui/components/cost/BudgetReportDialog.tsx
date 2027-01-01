import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import {
  BUDGET_REPORT_KINDS,
  budgetReportToSvgPages,
  type BudgetReportKind,
  type ReportOrientation,
  type ReportPaper
} from '../../../domain/cost/budgetReport';
import { titleOf } from '../../../domain/cost/budgetRows';
import type { Certification } from '../../../domain/cost/certification';
import { ordersOf } from '../../../domain/cost/changeOrders';
import {
  createDefaultReportTemplate,
  DEFAULT_TEMPLATE_ID,
  parseReportTemplateJson,
  serializeReportTemplate,
  type ReportTemplate
} from '../../../domain/cost/reportTemplates';
import {
  prepareReportAttachments,
  type ReportConceptAttachments
} from '../../../domain/cost/itemAttachments';
import { budgetMargins } from '../../../domain/cost/itemCosts';
import { buildSpecifications } from '../../../domain/cost/specifications';
import { computeWasteSummary } from '../../../domain/cost/wasteManagement';
import { computeCarbonSummary } from '../../../domain/cost/carbonFootprint';
import { papersOf } from '../../../domain/cost/purchases';
import { evaluateQualityPlan, qualityChecksOf } from '../../../domain/cost/qualityControl';
import { safetyMeasuresOf } from '../../../domain/cost/safetyHealth';
import { maintenanceTasksOf } from '../../../domain/cost/maintenanceManual';
import type { PlanMonth } from '../../../domain/cost/cashFlow';
import type { Budget } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import type { TopicName } from './budgetTools';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import {
  changeReportTemplates,
  loadReportTemplates,
  saveReportTemplates,
  type TemplateSaveFailureReason
} from '../../../infrastructure/cost/reportTemplateStorage';
import {
  generateBudgetExcelInWorker,
  generateBudgetPdfInWorker
} from '../../viewer/budgetReportRunner';
import { getIntlLocale, t } from '../../i18n';
import { priceBankStore } from '../../stores/priceBankStore';
import { useStore } from '../../stores/useStore';
import { findUnencodablePdfChars } from '../../viewer/budgetPdf';
import { AlertTriangle, ChevronLeft, ChevronRight, FileSpreadsheet, Printer, X } from '../icons';
import { keepFocusInside } from './keepFocusInside';
import { ReportTemplateEditor } from './ReportTemplateEditor';
import styles from './BudgetReportDialog.module.css';

export interface BudgetReportDialogProps {
  budget: Budget;
  amounts: BudgetAmounts;
  budgetName?: string;
  certification?: Certification | null;
  previousCertification?: Certification | null;
  certifications?: readonly Certification[];
  planMonths?: readonly PlanMonth[] | null;
  topics?: readonly TopicName[];
  initialKind?: BudgetReportKind;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}

const PREVIEW_MAX_PAGES = 20;
const REPORT_PAPERS: readonly ReportPaper[] = ['A4', 'A3'];

const KIND_LABEL_KEY: Record<BudgetReportKind, `costTools.reports.${string}`> = {
  measurements: 'costTools.reports.reportMeasurements',
  budget: 'costTools.reports.reportBudget',
  summary: 'costTools.reports.reportSummary',
  priceTable1: 'costTools.reports.reportPriceTable1',
  priceTable2: 'costTools.reports.reportPriceTable2',
  priceJustification: 'costTools.reports.reportPriceJustification',
  resources: 'costTools.reports.reportResources',
  certification: 'costTools.reports.reportCertification',
  costs: 'costTools.reports.reportCosts',
  changeOrders: 'costTools.reports.reportChangeOrders',
  specifications: 'costTools.reports.reportSpecifications',
  waste: 'costTools.reports.reportWaste',
  carbon: 'costTools.reports.reportCarbon',
  quality: 'costTools.reports.reportQuality',
  safety: 'costTools.reports.reportSafety',
  maintenance: 'costTools.reports.reportMaintenance',
  purchases: 'costTools.reports.reportPurchases',
  invoices: 'costTools.reports.reportInvoices',
  results: 'costTools.reports.reportResults',
  cashFlow: 'costTools.reports.reportCashFlow',
  accounting: 'costTools.reports.reportAccounting'
};

/** Transcodes PNG/WebP or oversized JPEG Blobs into a compact JPEG data URL (≤800px) for PDF `/DCTDecode`. */
async function transcodeImageBlobToJpeg(
  blob: Blob
): Promise<{ dataUrl: string; widthPx: number; heightPx: number } | null> {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return null;
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('image decode failed'));
      el.src = url;
    });
    const maxDim = 800;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const widthPx = Math.max(1, Math.round(img.naturalWidth * scale));
    const heightPx = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, widthPx, heightPx);
    ctx.drawImage(img, 0, 0, widthPx, heightPx);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    if (!dataUrl.startsWith('data:image/jpeg;base64,')) return null;
    return { dataUrl, widthPx, heightPx };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'presupuesto';
}

/**
 * Modal dialog to configure, preview, and export PDF budget reports and formula-driven Excel workbooks.
 * Heavy exports run in a dedicated Web Worker so 60,000-item budgets keep the UI responsive.
 */
export const BudgetReportDialog: Component<BudgetReportDialogProps> = (props) => {
  const defaultKind: BudgetReportKind =
    props.initialKind === 'certification' && !props.certification
      ? 'budget'
      : (props.initialKind ?? 'budget');

  const [kind, setKind] = createSignal<BudgetReportKind>(defaultKind);
  const [paper, setPaper] = createSignal<ReportPaper>('A4');
  const [orientation, setOrientation] = createSignal<ReportOrientation>(
    defaultKind === 'certification' ? 'landscape' : 'portrait'
  );
  const [project, setProject] = createSignal(
    props.budget.header.title ||
      titleOf(props.budget, props.budget.root.concept) ||
      sanitizeStem(props.budgetName ?? '')
  );
  const [author, setAuthor] = createSignal(props.budget.header.owner || '');
  const [date, setDate] = createSignal(todayIsoUtc());
  const [includeLongText, setIncludeLongText] = createSignal(true);
  const [includeLines, setIncludeLines] = createSignal(true);
  const [includeAttachments, setIncludeAttachments] = createSignal(true);
  const [reportAttachments, setReportAttachments] = createSignal<Record<string, ReportConceptAttachments>>({});
  /** A file is not made without them: the images may take longer than whoever clicks. */
  let preparing: Promise<Record<string, ReportConceptAttachments>> = Promise.resolve({});
  const hasCosts = createMemo(() => budgetMargins({ budget: props.budget, amounts: props.amounts }) !== null);
  const hasOrders = createMemo(() => ordersOf(props.budget).length > 0);
  const bankState = useStore(priceBankStore);
  const readyBanks = createMemo(() =>
    bankState().banks.flatMap((b) => (b.status === 'ready' && b.read ? [{ name: b.name, budget: b.read.budget }] : []))
  );
  const hasWaste = createMemo(
    () => computeWasteSummary({ budget: props.budget, amounts: props.amounts }, { banks: readyBanks() }).byLer.length > 0
  );
  const hasCarbon = createMemo(
    () => computeCarbonSummary({ budget: props.budget, amounts: props.amounts }, { banks: readyBanks() }).totals.coveredItems > 0
  );
  const hasQuality = createMemo(() => qualityChecksOf(props.budget).length > 0);
  const hasSafety = createMemo(() => safetyMeasuresOf(props.budget).length > 0);
  const hasMaintenance = createMemo(() => maintenanceTasksOf(props.budget).length > 0);
  const hasPurchases = createMemo(
    () => papersOf(props.budget, 'requests').length > 0 || papersOf(props.budget, 'contracts').length > 0
  );
  const hasInvoices = createMemo(
    () => papersOf(props.budget, 'deliveries').length > 0 || papersOf(props.budget, 'invoices').length > 0
  );
  const hasResults = createMemo(
    () =>
      hasCosts() ||
      hasPurchases() ||
      hasInvoices() ||
      papersOf(props.budget, 'expenses').length > 0 ||
      (props.certifications?.length ?? 0) > 0
  );
  const hasAccounting = createMemo(() => papersOf(props.budget, 'invoices').length > 0);

  // Prepare item attachment images & BC3 refs asynchronously for preview and PDF Worker export (A7)
  createEffect(() => {
    const budget = props.budget;
    let cancelled = false;
    preparing = prepareReportAttachments(budget, transcodeImageBlobToJpeg).catch(() => ({}));
    void preparing.then((prepared) => {
      if (!cancelled) setReportAttachments(prepared);
    });
    onCleanup(() => {
      cancelled = true;
    });
  });

  // Saved & editable report templates (A6)
  const initialStored = loadReportTemplates();
  const initialActive =
    initialStored.templates.find((tpl) => tpl.id === initialStored.activeId) ??
    createDefaultReportTemplate();
  if (initialActive.paper) setPaper(initialActive.paper);
  if (initialActive.orientation) setOrientation(initialActive.orientation);
  const [sidebarTab, setSidebarTab] = createSignal<'report' | 'template'>('report');
  const [savedTemplates, setSavedTemplates] = createSignal<ReportTemplate[]>(initialStored.templates);
  const [activeTemplateId, setActiveTemplateId] = createSignal<string>(initialActive.id);
  const [draftTemplate, setDraftTemplate] = createSignal<ReportTemplate>(initialActive);
  const [templateNotSaved, setTemplateNotSaved] = createSignal<TemplateSaveFailureReason | null>(null);

  /** What was not saved is only here: it goes on from that, and not from what is stored. */
  const persistTemplates = (change: (list: ReportTemplate[]) => ReportTemplate[], activeId: string | null) => {
    const { templates, result } = templateNotSaved()
      ? (() => {
          const templates = change(savedTemplates());
          return { templates, result: saveReportTemplates(templates, activeId) };
        })()
      : changeReportTemplates(change, activeId, savedTemplates());
    setSavedTemplates(templates);
    setTemplateNotSaved(result.ok ? null : result.reason);
    return result.ok;
  };

  const selectTemplateById = (id: string) => {
    if (id === DEFAULT_TEMPLATE_ID) {
      const def = createDefaultReportTemplate();
      setActiveTemplateId(DEFAULT_TEMPLATE_ID);
      setDraftTemplate(def);
      persistTemplates((list) => list, null);
      setPageIdx(0);
      return;
    }
    const found = savedTemplates().find((tpl) => tpl.id === id);
    if (!found) return;
    setActiveTemplateId(found.id);
    setDraftTemplate({
      ...found,
      header: { ...found.header },
      footer: { ...found.footer },
      columns: { ...found.columns },
      columnLabels: { ...found.columnLabels },
      texts: { ...found.texts }
    });
    if (found.paper) setPaper(found.paper);
    if (found.orientation) setOrientation(found.orientation);
    persistTemplates((list) => list, found.id);
    setPageIdx(0);
  };

  const handleSaveTemplate = (asNew: boolean) => {
    const cur = draftTemplate();
    const isNew = asNew || cur.id === DEFAULT_TEMPLATE_ID;
    const id = isNew ? `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}` : cur.id;
    const name = cur.name.trim() || t('costTools.reportTemplates.namePlaceholder');
    const saved: ReportTemplate = {
      ...cur,
      id,
      name,
      paper: paper(),
      orientation: orientation(),
      updatedAt: todayIsoUtc()
    };
    const ok = persistTemplates((list) => (list.some((x) => x.id === id) ? list.map((x) => (x.id === id ? saved : x)) : [...list, saved]), id);
    setActiveTemplateId(id);
    setDraftTemplate(saved);
    if (ok) setFeedback({ text: t('costTools.reportTemplates.savedNotice', { name }), failed: false });
  };

  const handleDeleteTemplate = () => {
    const id = activeTemplateId();
    if (id === DEFAULT_TEMPLATE_ID) return;
    setActiveTemplateId(DEFAULT_TEMPLATE_ID);
    setDraftTemplate(createDefaultReportTemplate());
    persistTemplates((list) => list.filter((x) => x.id !== id), null);
    setFeedback({ text: t('costTools.reportTemplates.deletedNotice'), failed: false });
    setPageIdx(0);
  };

  const handleResetTemplate = () => {
    setActiveTemplateId(DEFAULT_TEMPLATE_ID);
    setDraftTemplate(createDefaultReportTemplate());
    setPageIdx(0);
  };

  const handleExportTemplateJson = async () => {
    const tpl = { ...draftTemplate(), paper: paper(), orientation: orientation() };
    const stem = sanitizeStem(tpl.name || 'plantilla-informe');
    const filename = `${stem}.json`;
    const bytes = new TextEncoder().encode(serializeReportTemplate(tpl));
    const saved = await props.onSaveFile({
      defaultName: filename,
      content: bytes,
      mimeType: 'application/json',
      filterName: t('costTools.reportTemplates.jsonFilterName'),
      extensions: ['json']
    });
    if (saved) setFeedback({ text: t('costTools.reportTemplates.exportedNotice', { name: filename }), failed: false });
  };

  const handleImportTemplateJson = (jsonText: string) => {
    const parsed = parseReportTemplateJson(jsonText);
    if (!parsed) {
      setFeedback({ text: t('costTools.reportTemplates.importError'), failed: true });
      return;
    }
    const id =
      parsed.id === DEFAULT_TEMPLATE_ID || savedTemplates().some((x) => x.id === parsed.id)
        ? `tpl-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
        : parsed.id;
    const imported: ReportTemplate = {
      ...parsed,
      id,
      name: parsed.name || t('costTools.reportTemplates.namePlaceholder'),
      updatedAt: todayIsoUtc()
    };
    persistTemplates((list) => [...list, imported], imported.id);
    setActiveTemplateId(imported.id);
    setDraftTemplate(imported);
    if (imported.paper) setPaper(imported.paper);
    if (imported.orientation) setOrientation(imported.orientation);
    setFeedback({ text: t('costTools.reportTemplates.importedNotice', { name: imported.name }), failed: false });
    setPageIdx(0);
  };

  const topChapters = createMemo(() => props.budget.root.children);
  const [selectedChapters, setSelectedChapters] = createSignal<ReadonlySet<string>>(
    new Set(props.budget.root.children.map((c) => c.id))
  );
  const [pageIdx, setPageIdx] = createSignal(0);

  const [busy, setBusy] = createSignal<'pdf' | 'excel' | null>(null);
  const [feedback, setFeedback] = createSignal<{ text: string; failed: boolean } | null>(null);
  let abortCtrl: AbortController | null = null;
  let dialogRef: HTMLDivElement | undefined;

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    const onWindowKeyDown = (e: KeyboardEvent) => handleKeyDown(e);
    window.addEventListener('keydown', onWindowKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onWindowKeyDown, true));
  });
  onCleanup(() => abortCtrl?.abort());

  // Reset selected chapters when a different budget is opened while dialog is mounted.
  createEffect(
    on(
      () => props.budget,
      (b) => {
        setSelectedChapters(new Set(b.root.children.map((c) => c.id)));
        setPageIdx(0);
      },
      { defer: true }
    )
  );

  const handleKindChange = (next: BudgetReportKind) => {
    const prev = kind();
    setKind(next);
    const wide = (k: BudgetReportKind) => k === 'certification' || k === 'costs';
    if (wide(next)) setOrientation('landscape');
    else if (wide(prev)) setOrientation('portrait');
    setPageIdx(0);
    setFeedback(null);
  };

  const toggleChapter = (id: string) => {
    setSelectedChapters((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
    setPageIdx(0);
  };

  const chosenChapterIds = createMemo(() =>
    topChapters()
      .filter((c) => selectedChapters().has(c.id))
      .map((c) => c.id)
  );

  const canRender = createMemo(() => {
    if (topChapters().length > 0 && chosenChapterIds().length === 0) return false;
    if (kind() === 'certification' && !props.certification) return false;
    if (kind() === 'costs' && !hasCosts()) return false;
    if (kind() === 'changeOrders' && !hasOrders()) return false;
    if (kind() === 'waste' && !hasWaste()) return false;
    if (kind() === 'carbon' && !hasCarbon()) return false;
    if (kind() === 'quality' && !hasQuality()) return false;
    if (kind() === 'safety' && !hasSafety()) return false;
    if (kind() === 'maintenance' && !hasMaintenance()) return false;
    if (kind() === 'purchases' && !hasPurchases()) return false;
    if (kind() === 'invoices' && !hasInvoices()) return false;
    if ((kind() === 'results' || kind() === 'cashFlow') && !hasResults()) return false;
    if (kind() === 'accounting' && !hasAccounting()) return false;
    return true;
  });

  const qualitySummaryForReport = createMemo(() =>
    kind() === 'quality'
      ? evaluateQualityPlan({ budget: props.budget, amounts: props.amounts }, props.topics)
      : null
  );

  const carbonSummaryForReport = createMemo(() =>
    kind() === 'carbon'
      ? computeCarbonSummary(
          { budget: props.budget, amounts: props.amounts },
          { banks: readyBanks(), chapterIds: chosenChapterIds() }
        )
      : null
  );

  const wasteSummaryForReport = createMemo(() =>
    kind() === 'waste'
      ? computeWasteSummary(
          { budget: props.budget, amounts: props.amounts },
          { locale: getIntlLocale(), banks: readyBanks(), chapterIds: chosenChapterIds() }
        )
      : null
  );

  const specDocForReport = createMemo(() =>
    kind() === 'specifications'
      ? buildSpecifications(props.budget, {
          chapterIds: chosenChapterIds(),
          includeLongTexts: includeLongText(),
          banks: readyBanks(),
          locale: getIntlLocale()
        })
      : null
  );

  const preview = createMemo(() => {
    if (!canRender()) return null;
    return budgetReportToSvgPages(props.budget, props.amounts, {
      kind: kind(),
      paper: paper(),
      orientation: orientation(),
      locale: getIntlLocale(),
      header: {
        project: project().trim(),
        author: author().trim(),
        date: date().trim()
      },
      chapterIds: chosenChapterIds(),
      includeLongText: includeLongText(),
      includeMeasurementLines: includeLines(),
      includeAttachments: includeAttachments(),
      reportAttachments: reportAttachments(),
      certification: props.certification ?? null,
      previousCertification: props.previousCertification ?? null,
      maxPages: PREVIEW_MAX_PAGES,
      template: draftTemplate(),
      specificationsDoc: specDocForReport(),
      wasteSummary: wasteSummaryForReport(),
      carbonSummary: carbonSummaryForReport(),
      qualitySummary: qualitySummaryForReport(),
      certifications: props.certifications,
      planMonths: props.planMonths ?? null
    });
  });

  const safePageIdx = createMemo(() => {
    const p = preview();
    if (!p || p.pages.length === 0) return 0;
    return Math.max(0, Math.min(pageIdx(), p.pages.length - 1));
  });

  const currentSvg = createMemo(() => preview()?.pages[safePageIdx()] ?? '');
  const nonAnsiChars = createMemo(() => {
    const p = preview();
    return p ? findUnencodablePdfChars(p.pages) : [];
  });

  const cancelBusy = () => {
    abortCtrl?.abort();
    abortCtrl = null;
    setBusy(null);
  };

  const handleExportPdf = async () => {
    if (!canRender() || busy()) return;
    setFeedback(null);
    setBusy('pdf');
    abortCtrl = new AbortController();
    try {
      const attached = await preparing;
      const generated = await generateBudgetPdfInWorker(
        props.budget,
        props.amounts,
        {
          kind: kind(),
          paper: paper(),
          orientation: orientation(),
          locale: getIntlLocale(),
          header: {
            project: project().trim(),
            author: author().trim(),
            date: date().trim()
          },
          chapterIds: [...chosenChapterIds()],
          includeLongText: includeLongText(),
          includeMeasurementLines: includeLines(),
          includeAttachments: includeAttachments(),
          reportAttachments: attached,
          certification: props.certification ? { ...props.certification, quantities: { ...props.certification.quantities } } : null,
          previousCertification: props.previousCertification
            ? { ...props.previousCertification, quantities: { ...props.previousCertification.quantities } }
            : null,
          template: draftTemplate(),
          specificationsDoc: specDocForReport(),
          wasteSummary: wasteSummaryForReport(),
          carbonSummary: carbonSummaryForReport(),
          qualitySummary: qualitySummaryForReport(),
          planMonths: props.planMonths ?? null,
          certifications: props.certifications
        },
        abortCtrl.signal
      );
      const filename = `${sanitizeStem(project() || props.budgetName || 'presupuesto')}-${kind()}.pdf`;
      const saved = await props.onSaveFile({
        defaultName: filename,
        content: generated.bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.reports.pdfFilterName'),
        extensions: ['pdf']
      });
      if (saved) setFeedback({ text: t('costTools.reports.exportedNotice', { filename }), failed: false });
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        const message = err instanceof Error ? err.message : String(err);
        setFeedback({ text: t('costTools.reports.exportError', { message }), failed: true });
      }
    } finally {
      abortCtrl = null;
      setBusy(null);
    }
  };

  const handleExportExcel = async () => {
    if ((topChapters().length > 0 && chosenChapterIds().length === 0) || busy()) return;
    setFeedback(null);
    setBusy('excel');
    abortCtrl = new AbortController();
    try {
      const generated = await generateBudgetExcelInWorker(
        props.budget,
        props.amounts,
        {
          locale: getIntlLocale(),
          header: {
            project: project().trim(),
            author: author().trim(),
            date: date().trim()
          },
          chapterIds: [...chosenChapterIds()],
          includeMeasurements: includeLines(),
          includeCosts: kind() === 'costs',
          includePurchases: kind() === 'purchases' || kind() === 'invoices',
          includeResults: kind() === 'results' || kind() === 'cashFlow' || kind() === 'accounting',
          planMonths: props.planMonths ?? null,
          certifications: props.certifications,
          certification: props.certification ? { ...props.certification, quantities: { ...props.certification.quantities } } : null,
          previousCertification: props.previousCertification
            ? { ...props.previousCertification, quantities: { ...props.previousCertification.quantities } }
            : null
        },
        abortCtrl.signal
      );
      const filename = `${sanitizeStem(project() || props.budgetName || 'presupuesto')}.xlsx`;
      const saved = await props.onSaveFile({
        defaultName: filename,
        content: generated.bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.reports.xlsxFilterName'),
        extensions: ['xlsx']
      });
      if (saved) setFeedback({ text: t('costTools.reports.exportedNotice', { filename }), failed: false });
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        const message = err instanceof Error ? err.message : String(err);
        setFeedback({ text: t('costTools.reports.exportError', { message }), failed: true });
      }
    } finally {
      abortCtrl = null;
      setBusy(null);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Tab' && dialogRef) {
      keepFocusInside(e, dialogRef);
      return;
    }
    if (e.key === 'Escape') {
      if (busy()) cancelBusy();
      else props.onClose();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) return;
    if (e.key === 'ArrowLeft' && safePageIdx() > 0) {
      setPageIdx(safePageIdx() - 1);
    } else if (e.key === 'ArrowRight' && preview() && safePageIdx() < preview()!.pages.length - 1) {
      setPageIdx(safePageIdx() + 1);
    }
  };

  const showLongTextToggle = () =>
    kind() === 'measurements' || kind() === 'budget' || kind() === 'priceTable1';
  const showLinesToggle = () => kind() === 'budget' || kind() === 'certification';
  const showAttachmentsToggle = () =>
    kind() === 'measurements' ||
    kind() === 'budget' ||
    kind() === 'priceTable1' ||
    kind() === 'priceJustification';

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy()) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.reports.dialogTitle')}
        data-testid="budget-report-dialog"
        tabIndex={-1}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>{t('costTools.reports.dialogTitle')}</h2>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            aria-label={t('costTools.reports.closeLabel')}
            data-testid="report-close"
            onClick={() => (busy() ? cancelBusy() : props.onClose())}
          >
            <X size={16} />
          </button>
        </div>

        <div class={styles.body}>
          <div class={styles.sidebar}>
            <div class={styles.sidebarTabs} role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab() === 'report'}
                class={`btn btn-xs ${sidebarTab() === 'report' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="report-tab-report"
                onClick={() => setSidebarTab('report')}
              >
                {t('costTools.reportTemplates.tabReport')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab() === 'template'}
                class={`btn btn-xs ${sidebarTab() === 'template' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="report-tab-template"
                onClick={() => setSidebarTab('template')}
              >
                {t('costTools.reportTemplates.tabTemplate')}
              </button>
            </div>

            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.reportTemplates.templateLabel')}</span>
              <select
                class="select"
                data-testid="report-template-select"
                value={activeTemplateId()}
                disabled={busy() !== null}
                onChange={(e) => selectTemplateById(e.currentTarget.value)}
              >
                <option value={DEFAULT_TEMPLATE_ID}>{t('costTools.reportTemplates.defaultName')}</option>
                <For each={savedTemplates()}>
                  {(tpl) => <option value={tpl.id}>{tpl.name}</option>}
                </For>
              </select>
            </label>

            <Show
              when={sidebarTab() === 'report'}
              fallback={
                <ReportTemplateEditor
                  template={draftTemplate()}
                  isSaved={savedTemplates().some((x) => x.id === activeTemplateId())}
                  disabled={busy() !== null}
                  onChange={(next) => {
                    setDraftTemplate(next);
                    setPageIdx(0);
                  }}
                  onSave={() => handleSaveTemplate(false)}
                  onSaveAsNew={() => handleSaveTemplate(true)}
                  onDelete={handleDeleteTemplate}
                  onReset={handleResetTemplate}
                  onExportJson={() => void handleExportTemplateJson()}
                  onImportJson={handleImportTemplateJson}
                  onLogoError={() =>
                    setFeedback({ text: t('costTools.reportTemplates.logoError'), failed: true })
                  }
                />
              }
            >
            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.reports.reportLabel')}</span>
              <select
                class="select"
                data-testid="report-kind"
                value={kind()}
                disabled={busy() !== null}
                onChange={(e) => handleKindChange(e.currentTarget.value as BudgetReportKind)}
              >
                <For each={BUDGET_REPORT_KINDS}>
                  {(k) => (
                    <option
                      value={k}
                      disabled={
                        (k === 'certification' && !props.certification) ||
                        (k === 'costs' && !hasCosts()) ||
                        (k === 'changeOrders' && !hasOrders()) ||
                        (k === 'waste' && !hasWaste()) ||
                        (k === 'carbon' && !hasCarbon()) ||
                        (k === 'quality' && !hasQuality()) ||
                        (k === 'safety' && !hasSafety()) ||
                        (k === 'maintenance' && !hasMaintenance()) ||
                        (k === 'purchases' && !hasPurchases()) ||
                        (k === 'invoices' && !hasInvoices()) ||
                        (k === 'results' && !hasResults()) ||
                        (k === 'cashFlow' && !hasResults()) ||
                        (k === 'accounting' && !hasAccounting())
                      }
                    >
                      {t(KIND_LABEL_KEY[k] as 'costTools.reports.reportBudget')}
                    </option>
                  )}
                </For>
              </select>
            </label>

            <div class={styles.row2}>
              <label class={styles.field}>
                <span class={styles.label}>{t('costTools.reports.paperLabel')}</span>
                <select
                  class="select"
                  data-testid="report-paper"
                  value={paper()}
                  disabled={busy() !== null}
                  onChange={(e) => {
                    setPaper(e.currentTarget.value as ReportPaper);
                    setPageIdx(0);
                  }}
                >
                  <For each={REPORT_PAPERS}>{(p) => <option value={p}>{p}</option>}</For>
                </select>
              </label>

              <label class={styles.field}>
                <span class={styles.label}>{t('costTools.reports.orientationLabel')}</span>
                <select
                  class="select"
                  data-testid="report-orientation"
                  value={orientation()}
                  disabled={busy() !== null}
                  onChange={(e) => {
                    setOrientation(e.currentTarget.value as ReportOrientation);
                    setPageIdx(0);
                  }}
                >
                  <option value="portrait">{t('costTools.reports.portrait')}</option>
                  <option value="landscape">{t('costTools.reports.landscape')}</option>
                </select>
              </label>
            </div>

            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.reports.projectLabel')}</span>
              <input
                type="text"
                class="input"
                data-testid="report-project"
                value={project()}
                disabled={busy() !== null}
                onInput={(e) => setProject(e.currentTarget.value)}
              />
            </label>

            <div class={styles.row2}>
              <label class={styles.field}>
                <span class={styles.label}>{t('costTools.reports.authorLabel')}</span>
                <input
                  type="text"
                  class="input"
                  data-testid="report-author"
                  placeholder={t('costTools.reports.authorPlaceholder')}
                  value={author()}
                  disabled={busy() !== null}
                  onInput={(e) => setAuthor(e.currentTarget.value)}
                />
              </label>

              <label class={styles.field}>
                <span class={styles.label}>{t('costTools.reports.dateLabel')}</span>
                <input
                  type="date"
                  class="input"
                  data-testid="report-date"
                  value={date()}
                  disabled={busy() !== null}
                  onChange={(e) => setDate(e.currentTarget.value)}
                />
              </label>
            </div>

            <Show when={showLongTextToggle()}>
              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={includeLongText()}
                  disabled={busy() !== null}
                  onChange={(e) => {
                    setIncludeLongText(e.currentTarget.checked);
                    setPageIdx(0);
                  }}
                />
                <span>{t('costTools.reports.includeLongText')}</span>
              </label>
            </Show>

            <Show when={showLinesToggle()}>
              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  checked={includeLines()}
                  disabled={busy() !== null}
                  onChange={(e) => {
                    setIncludeLines(e.currentTarget.checked);
                    setPageIdx(0);
                  }}
                />
                <span>{t('costTools.reports.includeMeasurementLines')}</span>
              </label>
            </Show>

            <Show when={showAttachmentsToggle()}>
              <label class={styles.checkRow}>
                <input
                  type="checkbox"
                  data-testid="report-include-attachments"
                  checked={includeAttachments()}
                  disabled={busy() !== null}
                  onChange={(e) => {
                    setIncludeAttachments(e.currentTarget.checked);
                    setPageIdx(0);
                  }}
                />
                <span>{t('costTools.reports.includeAttachments')}</span>
              </label>
            </Show>

            <Show when={topChapters().length > 0}>
              <div class={styles.chaptersBox}>
                <div class={styles.chaptersHead}>
                  <span class={styles.label}>
                    {t('costTools.reports.chaptersLabel')} (
                    {t('costTools.reports.chaptersSelected', {
                      selected: chosenChapterIds().length,
                      total: topChapters().length
                    })}
                    )
                  </span>
                  <div class={styles.chapterActions}>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      data-testid="report-chapters-all"
                      disabled={busy() !== null}
                      onClick={() => {
                        setSelectedChapters(new Set(topChapters().map((c) => c.id)));
                        setPageIdx(0);
                      }}
                    >
                      {t('costTools.reports.chaptersAll')}
                    </button>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      data-testid="report-chapters-none"
                      disabled={busy() !== null}
                      onClick={() => {
                        setSelectedChapters(new Set<string>());
                        setPageIdx(0);
                      }}
                    >
                      {t('costTools.reports.chaptersNone')}
                    </button>
                  </div>
                </div>
                <div class={styles.chapterList} data-testid="report-chapters">
                  <For each={topChapters()}>
                    {(ch) => (
                      <label class={styles.chapterItem}>
                        <input
                          type="checkbox"
                          checked={selectedChapters().has(ch.id)}
                          disabled={busy() !== null}
                          onChange={() => toggleChapter(ch.id)}
                        />
                        <span class={styles.chapterCode}>{ch.code}</span>
                        <span class={styles.chapterName} title={titleOf(props.budget, ch.concept)}>
                          {titleOf(props.budget, ch.concept) || ch.code}
                        </span>
                      </label>
                    )}
                  </For>
                </div>
              </div>
            </Show>
            </Show>
          </div>

          <div class={styles.previewPane}>
            <div class={styles.previewBar}>
              <span class={styles.previewHeading}>{t('costTools.reports.previewHeading')}</span>
              <Show when={preview()}>
                {(p) => (
                  <div class={styles.pager}>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      aria-label={t('costTools.reports.previewPrev')}
                      data-testid="report-prev-page"
                      disabled={safePageIdx() <= 0}
                      onClick={() => setPageIdx(safePageIdx() - 1)}
                    >
                      <ChevronLeft size={14} />
                    </button>
                    <span data-testid="report-page-indicator">
                      {t('costTools.reports.previewPageOf', {
                        page: safePageIdx() + 1,
                        total: p().truncated ? `${p().pageCount}+` : String(p().pageCount)
                      })}
                    </span>
                    <button
                      type="button"
                      class="btn btn-ghost btn-xs"
                      aria-label={t('costTools.reports.previewNext')}
                      data-testid="report-next-page"
                      disabled={safePageIdx() >= p().pages.length - 1}
                      onClick={() => setPageIdx(safePageIdx() + 1)}
                    >
                      <ChevronRight size={14} />
                    </button>
                  </div>
                )}
              </Show>
            </div>

            <Show when={preview()?.truncated}>
              <div class={styles.banner} role="status" data-testid="report-truncated">
                <AlertTriangle size={14} />
                <span>
                  {t('costTools.reports.previewTruncated', {
                    shown: preview()!.pageCount,
                    items: preview()!.itemCount
                  })}
                </span>
              </div>
            </Show>

            <Show when={nonAnsiChars().length > 0}>
              <div class={styles.banner} role="alert" data-testid="report-non-ansi">
                <AlertTriangle size={14} />
                <span>
                  {t('costTools.reports.nonAnsiWarning', {
                    chars: nonAnsiChars().slice(0, 12).join(' ')
                  })}
                </span>
              </div>
            </Show>

            <Show when={templateNotSaved()}>
              {(reason) => (
                <div class={styles.banner} role="alert" data-testid="report-template-not-saved">
                  <AlertTriangle size={14} />
                  <span>
                    {t(
                      reason() === 'quota'
                        ? 'costTools.reportTemplates.notSavedQuota'
                        : 'costTools.reportTemplates.notSavedUnavailable'
                    )}
                  </span>
                </div>
              )}
            </Show>

            <Show when={feedback()}>
              {(fb) => (
                <div
                  class={`${styles.banner} ${fb().failed ? styles.bannerErr : styles.bannerOk}`}
                  role="status"
                  data-testid="report-feedback"
                >
                  <span>{fb().text}</span>
                </div>
              )}
            </Show>

            <div class={styles.sheetStage} data-testid="report-preview-stage">
              <Show
                when={canRender() && currentSvg()}
                fallback={
                  <span class={styles.statusText}>
                    {t(
                      kind() === 'certification' && !props.certification
                        ? 'costTools.reports.noCertification'
                        : 'costTools.reports.noChaptersSelected'
                    )}
                  </span>
                }
              >
                <div
                  class={`${styles.sheetFrame} ${orientation() === 'landscape' ? styles.sheetFrameLandscape : ''}`}
                  innerHTML={currentSvg()}
                />
              </Show>
            </div>
          </div>
        </div>

        <div class={styles.footer}>
          <span class={styles.statusText} role="status">
            <Show when={busy() === 'pdf'}>{t('costTools.reports.exportingPdf')}</Show>
            <Show when={busy() === 'excel'}>{t('costTools.reports.exportingExcel')}</Show>
          </span>
          <div class={styles.footerActions}>
            <Show when={busy() !== null}>
              <button type="button" class="btn btn-secondary btn-sm" onClick={cancelBusy}>
                {t('costTools.reports.cancelExportBtn')}
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-secondary btn-sm"
              data-testid="report-export-excel"
              disabled={busy() !== null || (topChapters().length > 0 && chosenChapterIds().length === 0)}
              onClick={() => void handleExportExcel()}
            >
              <FileSpreadsheet size={14} />
              <span>{t('costTools.reports.exportExcelBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="report-export-pdf"
              disabled={busy() !== null || !canRender()}
              onClick={() => void handleExportPdf()}
            >
              <Printer size={14} />
              <span>{t('costTools.reports.exportPdfBtn')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
