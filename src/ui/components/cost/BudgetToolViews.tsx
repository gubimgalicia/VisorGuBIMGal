import { createSignal, For, Match, onCleanup, Show, Switch, type Component } from 'solid-js';
import type { BudgetReportKind } from '../../../domain/cost/budgetReport';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { leavesOf } from '../../../domain/cost/costLinks';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { generateBudgetExcelInWorker } from '../../viewer/budgetReportRunner';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { formatDay, getIntlLocale, t } from '../../i18n';
import { useStoreSelector } from '../../stores/useStore';
import { AlertTriangle, FileSpreadsheet, Plus, Printer, Trash2, Undo2, Upload, X } from '../icons';
import styles from './BudgetPanel.module.css';
import { BudgetReportDialog } from './BudgetReportDialog';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import { CertificationPanel } from './CertificationPanel';
import { QuantityComparePanel } from './QuantityComparePanel';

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
          initialKind={props.initialKind}
          onSaveFile={saveFile}
          onClose={() => setOpen(false)}
        />
      </Show>
    </>
  );
};

/** What the budget measures against what the model has. Measuring takes time, so it waits to be asked. */
export const CompareView: Component<{ store: BudgetPanelStore; tools: BudgetTools; read: ReadBudget }> = (props) => {
  const { tools } = props;
  // What it painted goes with it.
  onCleanup(() => tools.showElements(null));
  return (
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
    return Object.keys(tools.certification()?.quantities ?? {}).filter((id) => !known.has(id)).length;
  };
  /** What the certification did not take as it was written. */
  const [said, setSaid] = createSignal<string | null>(null);
  const canUndo = useStoreSelector(props.store, (s) => s.history.length > 0);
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
                data-testid="cert-remove"
                onClick={() => props.store.removeCertification(current().number)}
              >
                <Trash2 size={14} />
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
        <button type="button" class="btn btn-secondary btn-xs" data-testid="cert-import" onClick={() => fileRef.click()}>
          <Upload size={12} />
          <span>{t('costTools.certification.importBtn')}</span>
        </button>
        <BudgetReportsButtons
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
          <CertificationPanel
            lead={<Choice />}
            budget={props.read.budget}
            amounts={props.read.amounts}
            certification={current()}
            previous={tools.previous()}
            budgetName={props.budgetName}
            onProposeFromProgress={tools.propose() ? () => tools.propose()?.() : undefined}
            onChange={(next) => props.store.putCertification(next, current().number)}
            onSay={setSaid}
            onExport={(file) => tools.exportCertification(file)}
            onSelectItem={(id) => props.store.select(id)}
            onColorByCertification={tools.hasModels() ? () => tools.setColors('certification') : undefined}
          />
        )}
      </Show>
    </div>
  );
};
