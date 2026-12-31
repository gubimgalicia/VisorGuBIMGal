import { createSignal, For, Match, onCleanup, Show, Switch, type Component } from 'solid-js';
import type { BudgetReportKind } from '../../../domain/cost/budgetReport';
import {
  canRemoveCertification,
  canReopenCertification,
  closeCertification,
  isCertificationClosed,
  isGoneItem,
  reopenCertification
} from '../../../domain/cost/certification';
import { parametricConceptsOf } from '../../../domain/cost/parametricPrices';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { leavesOf } from '../../../domain/cost/costLinks';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { generateBudgetExcelInWorker } from '../../viewer/budgetReportRunner';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { formatDay, getIntlLocale, t } from '../../i18n';
import { useStoreSelector } from '../../stores/useStore';
import { AlertTriangle, Box, FileSpreadsheet, FileText, Flag, FolderTree, Globe, Plus, Printer, Ruler, Settings2, ShieldCheck, Sliders, Sparkles, Trash2, Undo2, Upload, X } from '../icons';
import styles from './BudgetPanel.module.css';
import { BudgetReportDialog } from './BudgetReportDialog';
import { BudgetComparePanel } from './BudgetComparePanel';
import { CarbonFootprintDialog } from './CarbonFootprintDialog';
import { OfferComparePanel } from './OfferComparePanel';
import { ParametricPriceDialog } from './ParametricPriceDialog';
import { PlanMeasureDialog } from './PlanMeasureDialog';
import { QualityControlDialog } from './QualityControlDialog';
import { SafetyHealthDialog } from './SafetyHealthDialog';
import { MaintenanceManualDialog } from './MaintenanceManualDialog';
import { BudgetAssistantDialog } from './BudgetAssistantDialog';
import { SpecificationsDialog } from './SpecificationsDialog';
import { WasteManagementDialog } from './WasteManagementDialog';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { CertificationPanel } from './CertificationPanel';
import {
  AcopiosView,
  FinalForecastView,
  NewPriceDialog,
  ReopenConfirmDialog
} from './CertificationClosingTools';
import { PriceBanksPanel } from './PriceBanksPanel';
import { QuantityComparePanel } from './QuantityComparePanel';
import { SpreadsheetImportDialog } from './SpreadsheetImportDialog';

const fallbackFilePort = new WebFilePort();

/**
 * Toolbar buttons + modal dialog for PDF budget reports and formula-driven Excel export.
 * Ready to drop into `BudgetPanel.tsx` toolbar (documented in `docs/23_5d_completo.md` §6)
 * and also connected inside `CertificationsView` below.
 */
export const BudgetReportsButtons: Component<{
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  initialKind?: BudgetReportKind;
  /** Only the icon of the dialog, which has the Excel button too. */
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const [quickBusy, setQuickBusy] = createSignal(false);

  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);

  const handleQuickExcel = async () => {
    if (quickBusy()) return;
    setQuickBusy(true);
    try {
      const cert = props.tools.certification();
      const prev = props.tools.previous();
      const { bytes } = await generateBudgetExcelInWorker(props.read.budget, props.read.amounts, {
        locale: getIntlLocale(),
        header: { project: props.read.budget.header.title || props.budgetName },
        certification: cert ? { ...cert, quantities: { ...cert.quantities } } : null,
        previousCertification: prev ? { ...prev, quantities: { ...prev.quantities } } : null
      });
      const stem = (props.budgetName || props.read.budget.header.title || 'presupuesto')
        .trim()
        .replace(/\.bc3$/i, '')
        .replace(/[\\/:*?"<>|]+/g, '-');
      await saveFile({
        defaultName: `${stem || 'presupuesto'}.xlsx`,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: t('costTools.reports.xlsxFilterName'),
        extensions: ['xlsx']
      });
    } catch (err) {
      console.error('Excel export:', err);
    } finally {
      setQuickBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.reports.openTitle')}
        aria-label={t('costTools.reports.openTitle')}
        data-testid="budget-reports-open"
        onClick={() => setOpen(true)}
      >
        <Printer size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.reports.openBtn')}</span>
        </Show>
      </button>
      <Show when={!props.compact}>
      <button
        type="button"
        class="btn btn-secondary btn-xs"
        title={t('costTools.reports.quickExcelTitle')}
        data-testid="budget-excel-quick"
        disabled={quickBusy()}
        onClick={() => void handleQuickExcel()}
      >
        <FileSpreadsheet size={12} />
        <span>{t('costTools.reports.quickExcelBtn')}</span>
      </button>
      </Show>
      <Show when={open()}>
        <BudgetReportDialog
          budget={props.read.budget}
          amounts={props.read.amounts}
          budgetName={props.budgetName}
          certification={props.tools.certification()}
          previousCertification={props.tools.previous()}
          certifications={props.tools.certifications()}
          planMonths={props.tools.planMonths()}
          topics={props.tools.topics()}
          initialKind={props.initialKind}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </>
  );
};

/** Button + side-by-side dialog to browse, copy from, and compare read-only BC3 price banks (G4). */
export const PriceBanksButton: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.banks.openTitle')}
        aria-label={t('costTools.banks.openTitle')}
        data-testid="price-banks-open"
        onClick={() => setOpen(true)}
      >
        <FolderTree size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.banks.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <PriceBanksPanel store={props.store} read={props.read} onClose={() => setOpen(false)} />
      </Show>
    </>
  );
};

/** Button + dialog to configure parametric prices (`~P`) present in the currently open BC3 (A9). */
export const ParametricPricesButton: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const count = () => parametricConceptsOf(props.read.budget).length;
  return (
    <Show when={count() > 0}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.parametric.openTitle')}
        aria-label={t('costTools.parametric.openTitle')}
        data-testid="parametric-open"
        onClick={() => setOpen(true)}
      >
        <Sliders size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.parametric.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <ParametricPriceDialog
          store={props.store}
          targetRead={props.read}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog to measure lengths, areas and counts on 2D plans (DXF/DWG/PDF/images) into budget lines (A10). */
export const PlanMeasureButton: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  selectedItemId?: string | null;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.planMeasure.openTitle')}
        aria-label={t('costTools.planMeasure.openTitle')}
        data-testid="plan-measure-open"
        onClick={() => setOpen(true)}
      >
        <Ruler size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.planMeasure.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <PlanMeasureDialog
          store={props.store}
          read={props.read}
          selectedItemId={props.selectedItemId}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog to assemble and export Technical Specifications ("Pliego de Condiciones" — C1). */
export const SpecificationsButton: Component<{
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.specs.openTitle')}
        aria-label={t('costTools.specs.openTitle')}
        data-testid="specs-open"
        onClick={() => setOpen(true)}
      >
        <FileText size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.specs.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <SpecificationsDialog
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </>
  );
};

/** Button + dialog for Construction & Demolition Waste Management (C2 — RD 105/2008 / LER). */
export const WasteManagementButton: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.waste.openTitle')}
        aria-label={t('costTools.waste.openTitle')}
        data-testid="waste-open"
        onClick={() => setOpen(true)}
      >
        <Box size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.waste.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <WasteManagementDialog
          store={props.store}
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog for Carbon Footprint & Environmental Impacts (C3 — EN 15804). */
export const CarbonFootprintButton: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.carbon.openTitle')}
        aria-label={t('costTools.carbon.openTitle')}
        data-testid="carbon-open"
        onClick={() => setOpen(true)}
      >
        <Globe size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.carbon.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <CarbonFootprintDialog
          store={props.store}
          tools={props.tools}
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog for Quality Control Plan, Test Results & BCF Non-Conformities (C4). */
export const QualityControlButton: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.quality.openTitle')}
        aria-label={t('costTools.quality.openTitle')}
        data-testid="quality-open"
        onClick={() => setOpen(true)}
      >
        <ShieldCheck size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.quality.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <QualityControlDialog
          store={props.store}
          tools={props.tools}
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog for Safety & Health Study (C5 — RD 1627/1997). */
export const SafetyHealthButton: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.safety.openTitle')}
        aria-label={t('costTools.safety.openTitle')}
        data-testid="safety-open"
        onClick={() => setOpen(true)}
      >
        <Flag size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.safety.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <SafetyHealthDialog
          store={props.store}
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog for Building Operation & Maintenance Manual linked to BIM elements (C6). */
export const MaintenanceManualButton: Component<{
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  budgetName: string;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const saveFile = (options: SaveFileOptions) =>
    props.tools.saveFile ? props.tools.saveFile(options) : fallbackFilePort.saveFile(options);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.maintenance.openTitle')}
        aria-label={t('costTools.maintenance.openTitle')}
        data-testid="maintenance-open"
        onClick={() => setOpen(true)}
      >
        <Settings2 size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.maintenance.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <MaintenanceManualDialog
          store={props.store}
          tools={props.tools}
          read={props.read}
          budgetName={props.budgetName}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog for the Privacy-First Budget Assistant (C8). */
export const BudgetAssistantButton: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  compact?: boolean;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  return (
    <Show when={props.read.budget.kind !== 'priceBank'}>
      <button
        type="button"
        class={props.compact ? styles.iconBtn : 'btn btn-secondary btn-xs'}
        title={t('costTools.assistant.openTitle')}
        aria-label={t('costTools.assistant.openTitle')}
        data-testid="assistant-open"
        onClick={() => setOpen(true)}
      >
        <Sparkles size={props.compact ? 14 : 12} />
        <Show when={!props.compact}>
          <span>{t('costTools.assistant.openBtn')}</span>
        </Show>
      </button>
      <Show when={open()}>
        <BudgetAssistantDialog
          store={props.store}
          read={props.read}
          onClose={() => setOpen(false)}
        />
      </Show>
    </Show>
  );
};

/** Button + dialog to import a budget from `.xlsx` or `.csv` with column mapping and preview (A5). */
export const BudgetSpreadsheetImportButton: Component<{
  store: BudgetPanelStore;
  size?: 'xs' | 'sm';
  testId?: string;
}> = (props) => {
  const [open, setOpen] = createSignal(false);
  const cls = () => (props.size === 'sm' ? 'btn btn-secondary btn-sm' : 'btn btn-secondary btn-xs');
  const iconSize = () => (props.size === 'sm' ? 14 : 12);
  return (
    <>
      <button
        type="button"
        class={cls()}
        title={t('costTools.spreadsheetImport.openTitle')}
        data-testid={props.testId ?? 'budget-import-sheet'}
        onClick={() => setOpen(true)}
      >
        <FileSpreadsheet size={iconSize()} />
        <span>{t('costTools.spreadsheetImport.openBtn')}</span>
      </button>
      <Show when={open()}>
        <SpreadsheetImportDialog store={props.store} onClose={() => setOpen(false)} />
      </Show>
    </>
  );
};

/** What the budget measures against what the model has, compared with another BC3 (A1), or contractor offers (A2). */
export const CompareView: Component<{ store: BudgetPanelStore; tools: BudgetTools; read: ReadBudget; budgetName?: string }> = (props) => {
  const { tools } = props;
  const [mode, setMode] = createSignal<'model' | 'budget' | 'offers'>('model');
  const sourceName = useStoreSelector(props.store, (s) => s.source?.name ?? '');
  // What it painted goes with it.
  onCleanup(() => tools.showElements(null));
  return (
    <div class={styles.tool}>
      <div class={styles.certChoice} role="tablist" aria-label={t('cost.viewCompare')}>
        <button
          type="button"
          role="tab"
          aria-selected={mode() === 'model'}
          class={`btn btn-xs ${mode() === 'model' ? 'btn-primary' : 'btn-secondary'}`}
          data-testid="budget-compare-model-tab"
          onClick={() => setMode('model')}
        >
          {t('costTools.budgetCompare.modeModel')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode() === 'budget'}
          class={`btn btn-xs ${mode() === 'budget' ? 'btn-primary' : 'btn-secondary'}`}
          data-testid="budget-compare-budgets-tab"
          onClick={() => {
            tools.showElements(null);
            setMode('budget');
          }}
        >
          {t('costTools.budgetCompare.modeBudget')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode() === 'offers'}
          class={`btn btn-xs ${mode() === 'offers' ? 'btn-primary' : 'btn-secondary'}`}
          data-testid="budget-compare-offers-tab"
          onClick={() => {
            tools.showElements(null);
            setMode('offers');
          }}
        >
          {t('costTools.offers.modeOffers')}
        </button>
      </div>
      <Switch>
        <Match when={mode() === 'budget'}>
          <BudgetComparePanel
            read={props.read}
            budgetName={props.budgetName || sourceName() || props.read.budget.header.title}
            onSelectItem={(id) => props.store.select(id)}
            onSaveFile={props.tools.saveFile}
          />
        </Match>
        <Match when={mode() === 'offers'}>
          <OfferComparePanel
            store={props.store}
            read={props.read}
            budgetName={props.budgetName || sourceName() || props.read.budget.header.title}
            onSelectItem={(id) => props.store.select(id)}
            onSaveFile={props.tools.saveFile}
          />
        </Match>
        <Match when={mode() === 'model'}>
          <Switch
            fallback={
              <div class={styles.empty}>
                <p>{t(tools.hasModels() ? 'cost.compareIntro' : 'cost.compareNoModels')}</p>
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  disabled={!tools.hasModels()}
                  data-testid="budget-compare-run"
                  onClick={() => tools.compare()}
                >
                  {t('cost.compareRun')}
                </button>
              </div>
            }
          >
            <Match when={tools.comparison()?.status === 'failed'}>
              <div class={styles.empty} role="alert">
                <p>{t('cost.compareFailed')}</p>
                <button type="button" class="btn btn-secondary btn-sm" onClick={() => tools.compare()}>
                  {t('cost.compareRun')}
                </button>
              </div>
            </Match>
            <Match when={asRunning(tools)}>
              {(running) => (
                <div class={styles.empty} role="status">
                  <p>{t('cost.comparing', { done: running().done, total: running().total })}</p>
                  <button type="button" class="btn btn-secondary btn-sm" onClick={() => tools.stopComparing()}>
                    {t('common.cancel')}
                  </button>
                </div>
              )}
            </Match>
            <Match when={asDone(tools)}>
              {(done) => (
                <QuantityComparePanel
                  comparison={done().result}
                  currency={props.read.budget.currency}
                  decimals={props.read.budget.decimals}
                  onSelectItem={(id) => {
                    tools.setColors('item');
                    props.store.select(id);
                  }}
                  onHighlightDiffs={(guids) => tools.showElements(guids)}
                  onClose={() => tools.stopComparing()}
                />
              )}
            </Match>
          </Switch>
        </Match>
      </Switch>
    </div>
  );
};

const asRunning = (tools: BudgetTools) => {
  const now = tools.comparison();
  return now?.status === 'running' ? now : undefined;
};
const asDone = (tools: BudgetTools) => {
  const now = tools.comparison();
  return now?.status === 'done' ? now : undefined;
};

/** The certifications of the budget: which one is on screen, a new one, one from a file. */
export const CertificationsView: Component<{ store: BudgetPanelStore; tools: BudgetTools; read: ReadBudget; budgetName: string }> = (props) => {
  let fileRef!: HTMLInputElement;
  const { tools } = props;
  /** Written for another version of the budget: they count for nothing until they are looked at. */
  const strange = () => {
    const known = new Set(leavesOf(props.read.budget.root).map((item) => item.id));
    // Of what is gone, a closed one says so itself, in its list.
    return Object.keys(tools.certification()?.quantities ?? {}).filter((id) => !known.has(id) && !isGoneItem(id)).length;
  };
  /** What the certification did not take as it was written. */
  const [said, setSaid] = createSignal<string | null>(null);
  const [subView, setSubView] = createSignal<'cert' | 'acopios' | 'forecast'>('cert');
  const [reopenAsk, setReopenAsk] = createSignal(false);
  const [newPriceOpen, setNewPriceOpen] = createSignal(false);
  const canUndo = useStoreSelector(props.store, (s) => s.history.length > 0);
  const currentClosed = () => isCertificationClosed(tools.certification());
  const canReopenCurrent = () => {
    const cur = tools.certification();
    return Boolean(cur?.closed && canReopenCertification(tools.certifications(), cur.number));
  };
  const lastClosed = () => tools.certifications().filter((c) => c.closed).at(-1)?.number ?? 0;
  const earlierOpen = () => tools.certifications().some((c) => !c.closed && c.number < (tools.certification()?.number ?? 0));
  const canRemove = () => canRemoveCertification(tools.certifications(), tools.certification()?.number ?? 0);
  const handleCloseCert = () => {
    const cur = tools.certification();
    if (!cur || cur.closed) return;
    const closed = closeCertification(props.read.budget, props.read.amounts, cur);
    props.store.putCertification(closed, cur.number);
  };
  const handleReopenCert = () => {
    const cur = tools.certification();
    if (!cur) return;
    const reopened = reopenCertification(tools.certifications(), cur.number);
    if (reopened) props.store.putCertification(reopened, cur.number);
    setReopenAsk(false);
  };
  const Choice = () => (
    <div class={styles.certChoice}>
        <Show when={tools.certification()}>
          {(current) => (
            <>
              <select
                class="select"
                aria-label={t('cost.certChoose')}
                data-testid="cert-choice"
                value={current().number}
                onChange={(event) => props.store.selectCertification(Number(event.currentTarget.value))}
              >
                <For each={tools.certifications()}>
                  {(c) => (
                    <option value={c.number} selected={c.number === current().number}>
                      {t('cost.certName', { number: c.number, date: formatDay(c.date) })}
                    </option>
                  )}
                </For>
              </select>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('cost.certRemove')}
                aria-label={t('cost.certRemove')}
                disabled={!canRemove()}
                data-testid="cert-remove"
                onClick={() => props.store.removeCertification(current().number)}
              >
                <Trash2 size={14} />
              </button>
              <Show
                when={currentClosed()}
                fallback={
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="cert-close-btn"
                    disabled={earlierOpen()}
                    title={earlierOpen() ? t('costTools.closing.earlierOpen') : undefined}
                    onClick={handleCloseCert}
                  >
                    <span>{t('costTools.closing.closeBtn')}</span>
                  </button>
                }
              >
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="cert-reopen-btn"
                  disabled={!canReopenCurrent()}
                  title={t('costTools.closing.closedNotice')}
                  onClick={() => setReopenAsk(true)}
                >
                  <span>{t('costTools.closing.reopenBtn')}</span>
                </button>
              </Show>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="cert-new-price-btn"
                disabled={currentClosed()}
                onClick={() => setNewPriceOpen(true)}
              >
                <Plus size={12} />
                <span>{t('costTools.closing.newPriceBtn')}</span>
              </button>
            </>
          )}
        </Show>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('cost.certUndo')}
          aria-label={t('cost.certUndo')}
          disabled={!canUndo()}
          data-testid="cert-undo"
          onClick={() => props.store.undoCertification()}
        >
          <Undo2 size={14} />
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="cert-add" onClick={() => tools.addCertification()}>
          <Plus size={12} />
          <span>{t('cost.certAdd')}</span>
        </button>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('costTools.certification.importBtn')}
          aria-label={t('costTools.certification.importBtn')}
          data-testid="cert-import"
          onClick={() => fileRef.click()}
        >
          <Upload size={14} />
        </button>
        <Show when={tools.certification()}>
          <button
            type="button"
            class={`btn btn-xs ${subView() === 'cert' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="cert-sub-cert"
            onClick={() => setSubView('cert')}
          >
            {t('costTools.closing.tabCertify')}
          </button>
          <button
            type="button"
            class={`btn btn-xs ${subView() === 'acopios' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="cert-sub-acopios"
            onClick={() => setSubView('acopios')}
          >
            {t('costTools.closing.tabAcopios', { count: tools.certification()?.materialsOnSite?.length ?? 0 })}
          </button>
          <button
            type="button"
            class={`btn btn-xs ${subView() === 'forecast' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="cert-sub-forecast"
            onClick={() => setSubView('forecast')}
          >
            {t('costTools.closing.tabForecast')}
          </button>
        </Show>
        <BudgetReportsButtons
          compact
          tools={props.tools}
          read={props.read}
          budgetName={props.budgetName}
          initialKind={tools.certification() ? 'certification' : 'budget'}
        />
    </div>
  );
  return (
    <div class={styles.tool}>
      <input
        ref={fileRef}
        type="file"
        accept=".bc3"
        hidden
        data-testid="cert-file"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (file) tools.importCertification(file);
        }}
      />
      <Show when={strange() > 0 || tools.notice() || said()}>
        <div class={styles.plan}>
        <Show when={strange() > 0}>
          <span class={styles.serious} data-testid="cert-strange">
            {t('cost.certStrange', { count: strange() })}
          </span>
        </Show>
        <Show when={said()}>
          {(text) => (
            <span role="alert" class={styles.report} data-testid="cert-said">
              <AlertTriangle size={14} class={styles.serious} />
              <span>{text()}</span>
            </span>
          )}
        </Show>
        <span role="status" class={styles.report}>
          <Show when={tools.notice()}>
            {(notice) => (
              <>
                <Show when={notice().failed}>
                  <AlertTriangle size={14} class={styles.serious} />
                </Show>
                <span data-testid="cert-notice">{notice().text}</span>
                <button
                  type="button"
                  class={styles.iconBtn}
                  title={t('common.close')}
                  aria-label={t('common.close')}
                  onClick={() => tools.dismissNotice()}
                >
                  <X size={12} />
                </button>
              </>
            )}
          </Show>
        </span>
        </div>
      </Show>
      <Show
        when={tools.certification()}
        fallback={
          <div class={styles.empty}>
            <Choice />
            <p>{t('cost.certEmpty')}</p>
          </div>
        }
      >
        {(current) => (
          <>
            <Switch>
              <Match when={subView() === 'acopios'}>
                <>
                  <Choice />
                  <AcopiosView
                    budget={props.read.budget}
                    certification={current()}
                    previous={tools.previous()}
                    onChange={(next) => props.store.putCertification(next, current().number)}
                    onSay={setSaid}
                  />
                </>
              </Match>
              <Match when={subView() === 'forecast'}>
                <>
                  <Choice />
                  <FinalForecastView
                    budget={props.read.budget}
                    amounts={props.read.amounts}
                    certification={current()}
                    comparison={asDone(tools)?.result ?? null}
                    earnedValue={tools.earnedValue?.() ?? null}
                    onSelectItem={(id) => props.store.select(id)}
                  />
                </>
              </Match>
              <Match when={subView() === 'cert'}>
                <CertificationPanel
                  lead={<Choice />}
                  budget={props.read.budget}
                  amounts={props.read.amounts}
                  certification={current()}
                  previous={tools.previous()}
                  budgetName={props.budgetName}
                  onProposeFromProgress={tools.propose() ? () => tools.propose()?.() : undefined}
                  onChange={(next) => props.store.putCertification(next, current().number)}
                  lastClosed={lastClosed()}
                  onSay={setSaid}
                  onExport={(file) => tools.exportCertification(file)}
                  onSelectItem={(id) => props.store.select(id)}
                  picking={tools.picking()}
                  onPicking={tools.hasModels() ? tools.setPicking : undefined}
                  onColorByCertification={tools.hasModels() ? () => tools.setColors('certification') : undefined}
                />
              </Match>
            </Switch>
            <Show when={reopenAsk()}>
              <ReopenConfirmDialog
                number={current().number}
                onConfirm={handleReopenCert}
                onCancel={() => setReopenAsk(false)}
              />
            </Show>
            <Show when={newPriceOpen()}>
              <NewPriceDialog
                budget={props.read.budget}
                certificationNumber={current().number}
                certificationDate={current().date}
                onEdit={(change) => props.store.edit(change)}
                onClose={() => setNewPriceOpen(false)}
              />
            </Show>
          </>
        )}
      </Show>
    </div>
  );
};
