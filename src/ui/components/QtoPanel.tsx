import { createEffect, createMemo, createSignal, For, on, Show, type Component } from 'solid-js';
import {
  AlertTriangle,
  Box,
  ChevronDown,
  ChevronRight,
  Download,
  EyeOff,
  FileSpreadsheet,
  Focus,
  Palette,
  Play,
  X
} from './icons';
import type { FilePort, SaveFileOptions } from '../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  evaluateSelectionSet,
  type SelectionSet,
  type SelectionSetMatches
} from '../../domain/selection/selectionSets';
import { writeXlsxWorkbook } from '../../domain/spreadsheet/xlsxWriter';
import type { ColorSchemeResult } from '../viewer/colorByProperty';
import type { DisplayTarget } from '../viewer/displayRule';
import { DEFAULT_QA_TOLERANCE_PCT } from '../viewer/elementQuantities';
import {
  aggregateQto,
  buildQtoQaColorScheme,
  buildQtoSummaryCsv,
  buildQtoWorkbookSheets,
  collectQtoRows,
  isQtoQaIssue,
  qaStatusLabel,
  type QtoElementRow,
  type QtoGroupBy,
  type QtoGroupRow
} from '../viewer/qtoEngine';
import { alignmentStore, budgetStore, selectionSetsStore, useStore } from '../stores';
import { formatFixed, t } from '../i18n';
import type { Bc3WriteWarning } from '../../domain/cost/bc3Write';
import { Bc3ExportDialog } from './cost/Bc3ExportDialog';
import { BudgetRulesDialog } from './cost/BudgetRulesDialog';
import { writtenText } from './cost/budgetTools';

interface QtoPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh'>;
  filePort?: Pick<FilePort, 'saveFile'>;
  selectedRef: ElementRef | null;
  onSelectAndFrame: (ref: ElementRef) => void;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
  onApplyColorScheme?: (scheme: ColorSchemeResult) => void;
  onClearColorScheme?: () => void;
  colorOverrideActive?: boolean;
}

const PK_BIN_OPTIONS: readonly number[] = [20, 50, 100, 200];
const MAX_GROUP_ELEMENTS = 100;

async function saveOutputWithFallback(
  filePort: Pick<FilePort, 'saveFile'> | undefined,
  options: SaveFileOptions
): Promise<boolean> {
  // False when the user cancels it: nothing was saved, and nothing is said.
  if (filePort) return Boolean(await filePort.saveFile(options));
  const blobPart =
    typeof options.content === 'string'
      ? options.content
      : (options.content as Uint8Array<ArrayBuffer>);
  const blob = new Blob([blobPart], { type: options.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.defaultName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}

function formatVol(val: number): string {
  const decimals = val >= 1 ? 2 : val >= 0.01 ? 3 : 4;
  return formatFixed(val, decimals, { decimalStyle: 'locale' });
}

function formatDiffPct(pct: number): string {
  const sign = pct > 0 ? '+' : '';
  return `${sign}${formatFixed(pct, 1, { decimalStyle: 'locale' })} %`;
}

export const QtoPanel: Component<QtoPanelProps> = (props) => {
  const readyModels = createMemo(() => props.models.filter((m) => m.status === 'ready'));
  const modelSig = createMemo(() =>
    readyModels()
      .map((m) => `${m.id}:${m.visible ? 1 : 0}:${m.meshCount}`)
      .join('|')
  );

  const alignmentState = useStore(alignmentStore);
  const setsState = useStore(selectionSetsStore);
  const openBudget = useStore(budgetStore);

  const activeAlignmentEntry = createMemo(() => {
    const st = alignmentState();
    return st.entries.find((e) => e.id === st.activeId) ?? st.entries[0] ?? null;
  });
  const activeAlignment = createMemo(() => activeAlignmentEntry()?.alignment ?? null);
  const savedSets = () => setsState().sets;

  const [scopeSetId, setScopeSetId] = createSignal<string>('');
  const [groupBy, setGroupBy] = createSignal<QtoGroupBy>('class');
  const [pkBinSizeM, setPkBinSizeM] = createSignal<number>(100);
  const [toleranceText, setToleranceText] = createSignal<string>(String(DEFAULT_QA_TOLERANCE_PCT));
  const [onlyQaIssues, setOnlyQaIssues] = createSignal(false);

  const [rows, setRows] = createSignal<QtoElementRow[] | null>(null);
  const [evaluatedSets, setEvaluatedSets] = createSignal<
    { set: SelectionSet; result: SelectionSetMatches }[]
  >([]);
  const [expandedKeys, setExpandedKeys] = createSignal<Set<string>>(new Set());
  const [busy, setBusy] = createSignal(false);
  const [progress, setProgress] = createSignal<{ done: number; total: number } | null>(null);
  const [statusMessage, setStatusMessage] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [bc3Open, setBc3Open] = createSignal(false);
  const [rulesOpen, setRulesOpen] = createSignal(false);
  const [bc3AllModelRows, setBc3AllModelRows] = createSignal<QtoElementRow[] | null>(null);
  const [bc3LoadingHidden, setBc3LoadingHidden] = createSignal(false);
  let abortController: AbortController | null = null;

  const qaTolerancePct = createMemo(() => {
    const parsed = Number(toleranceText().replace(',', '.'));
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_QA_TOLERANCE_PCT;
  });

  // Clear scope if referenced F6 set was removed.
  createEffect(() => {
    const id = scopeSetId();
    if (id && !savedSets().some((s) => s.id === id)) {
      setScopeSetId('');
    }
  });

  // Invalidate cached QTO rows when models or active alignment change.
  createEffect(
    on(
      [modelSig, () => activeAlignmentEntry()?.id ?? ''],
      () => {
        abortController?.abort();
        abortController = null;
        setRows(null);
        setBc3AllModelRows(null);
        setBc3Open(false);
        setEvaluatedSets([]);
        setExpandedKeys(new Set<string>());
        setStatusMessage(null);
      },
      { defer: true }
    )
  );

  const evalSelectionSetsList = async (
    sets: readonly SelectionSet[]
  ): Promise<{ set: SelectionSet; result: SelectionSetMatches }[]> => {
    const out: { set: SelectionSet; result: SelectionSetMatches }[] = [];
    const evalCtx = {
      models: readyModels(),
      spatialTrees: props.spatialTrees,
      kernel: props.kernel,
      alignments: alignmentState().entries.map((e) => e.alignment),
      activeAlignmentName: activeAlignment()?.name
    };
    for (const set of sets) {
      let cached = selectionSetsStore.getCachedMatches(set.id);
      if (!cached) {
        cached = await evaluateSelectionSet(set, evalCtx);
        selectionSetsStore.setCachedMatches(set.id, cached);
      }
      out.push({ set, result: cached });
    }
    return out;
  };

  const handleCalculate = async () => {
    if (readyModels().length === 0) return;
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    setBusy(true);
    setError(null);
    setStatusMessage(null);
    setProgress({ done: 0, total: 0 });
    try {
      let allowedByModel: Record<ModelId, number[]> | null = null;
      const scopeId = scopeSetId();
      if (scopeId) {
        const scopeSet = savedSets().find((s) => s.id === scopeId);
        if (scopeSet) {
          const [evaluated] = await evalSelectionSetsList([scopeSet]);
          allowedByModel = evaluated.result.matches;
        }
      }

      const collected = await collectQtoRows({
        models: readyModels(),
        spatialTrees: props.spatialTrees,
        kernel: props.kernel,
        allowedByModel,
        alignment: activeAlignment(),
        qaTolerancePct: qaTolerancePct(),
        onProgress: (done, total) => setProgress({ done, total }),
        signal: controller.signal
      });

      if (controller.signal.aborted) return;

      const allSets = savedSets();
      const evalSets = allSets.length > 0 ? await evalSelectionSetsList(allSets) : [];
      if (controller.signal.aborted) return;

      setEvaluatedSets(evalSets);
      setRows(collected);
      setBc3AllModelRows(null);
      setExpandedKeys(new Set<string>());
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        return;
      }
      setError(err instanceof Error ? err.message : t('qto.errorFallback'));
    } finally {
      if (abortController === controller) abortController = null;
      setBusy(false);
      setProgress(null);
    }
  };

  const handleCancel = () => {
    abortController?.abort();
  };

  const aggregation = createMemo(() => {
    const current = rows();
    if (!current) return null;
    return aggregateQto(current, groupBy(), {
      qaTolerancePct: qaTolerancePct(),
      pkBinSizeM: pkBinSizeM(),
      selectionSets: evaluatedSets(),
      onlyQaIssues: onlyQaIssues()
    });
  });

  // Unfiltered QA counts so the QA summary badge always reflects the calculated takeoff.
  const fullQaSummary = createMemo(() => {
    const current = rows();
    if (!current) return null;
    return aggregateQto(current, 'class', {
      qaTolerancePct: qaTolerancePct(),
      onlyQaIssues: false
    });
  });

  const toggleGroupExpanded = (key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleRowClick = (group: QtoGroupRow) => {
    toggleGroupExpanded(group.key);
    props.onIsolate({ by: 'search', label: group.label, matches: group.matches });
  };

  const handleIsolateQa = () => {
    const full = fullQaSummary();
    if (!full || full.totals.qaIssueCount === 0) return;
    props.onIsolate({
      by: 'search',
      label: t('qto.sheetQa'),
      matches: full.qaIssueMatches
    });
  };

  const handleColorQa = () => {
    const current = rows();
    if (!current || !props.onApplyColorScheme) return;
    const scheme = buildQtoQaColorScheme(current, qaTolerancePct());
    props.onApplyColorScheme(scheme);
  };

  // An export that fails says so in the panel instead of leaving an unhandled rejection.
  const reportExportFailure = (err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[QTO] export failed:', err);
    setStatusMessage(t('qto.exportFailedStatus', { message }));
  };

  const handleExportCsv = async () => {
    const agg = aggregation();
    if (!agg) return;
    try {
      const csv = buildQtoSummaryCsv(agg.groups, agg.totals, groupBy());
      const filename = t('qto.csvFilename');
      const saved = await saveOutputWithFallback(props.filePort, {
        defaultName: filename,
        content: csv,
        mimeType: 'text/csv;charset=utf-8',
        filterName: 'CSV',
        extensions: ['csv']
      });
      if (saved) setStatusMessage(t('qto.exportedStatus', { filename }));
    } catch (err) {
      reportExportFailure(err);
    }
  };

  const handleExportXlsx = async () => {
    const agg = aggregation();
    if (!agg) return;
    try {
      const sheets = buildQtoWorkbookSheets(agg.groups, agg.totals, agg.visibleRows, groupBy());
      const bytes = await writeXlsxWorkbook(sheets);
      const filename = t('qto.xlsxFilename');
      const saved = await saveOutputWithFallback(props.filePort, {
        defaultName: filename,
        content: bytes,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        filterName: 'Excel',
        extensions: ['xlsx']
      });
      if (saved) setStatusMessage(t('qto.exportedStatus', { filename }));
    } catch (err) {
      reportExportFailure(err);
    }
  };

  const hiddenReadyModelsCount = createMemo(() => {
    const ready = readyModels();
    const visible = ready.filter((m) => m.visible);
    return visible.length > 0 ? ready.length - visible.length : 0;
  });

  const handleIncludeHiddenForBc3 = async () => {
    if (bc3LoadingHidden() || readyModels().length === 0) return;
    setBc3LoadingHidden(true);
    try {
      let allowedByModel: Record<ModelId, number[]> | null = null;
      const scopeId = scopeSetId();
      if (scopeId) {
        const scopeSet = savedSets().find((s) => s.id === scopeId);
        if (scopeSet) {
          const [evaluated] = await evalSelectionSetsList([scopeSet]);
          allowedByModel = evaluated.result.matches;
        }
      }
      const collected = await collectQtoRows({
        models: readyModels(),
        spatialTrees: props.spatialTrees,
        kernel: props.kernel,
        allowedByModel,
        alignment: activeAlignment(),
        includeHiddenModels: true,
        qaTolerancePct: qaTolerancePct()
      });
      setBc3AllModelRows(collected);
    } catch (err) {
      reportExportFailure(err);
    } finally {
      setBc3LoadingHidden(false);
    }
  };

  const handleExportBc3 = async (payload: { bytes: Uint8Array; filename: string; warnings: readonly Bc3WriteWarning[] }) => {
    try {
      const saved = await saveOutputWithFallback(props.filePort, {
        defaultName: payload.filename,
        content: payload.bytes,
        mimeType: 'application/octet-stream',
        filterName: t('costTools.bc3Export.filterName'),
        extensions: ['bc3']
      });
      const changed = writtenText(payload.warnings);
      const done = t('qto.exportedStatus', { filename: payload.filename });
      if (saved) setStatusMessage(changed ? `${done} ${changed}` : done);
    } catch (err) {
      reportExportFailure(err);
    }
  };

  return (
    <Show
      when={readyModels().length > 0}
      fallback={<div class="qto-empty">{t('qto.needModel')}</div>}
    >
      <div class="qto-panel" data-testid="qto-panel">
        <div class="qto-controls">
          <Show when={savedSets().length > 0}>
            <label class="qto-field">
              <span class="qto-label">{t('qto.scopeLabel')}</span>
              <select
                class="select"
                data-testid="qto-scope-select"
                value={scopeSetId()}
                onChange={(e) => {
                  setScopeSetId(e.currentTarget.value);
                  setRows(null);
                }}
              >
                <option value="">{t('qto.scopeAllModels')}</option>
                <For each={savedSets()}>
                  {(s) => (
                    <option value={s.id}>{t('qto.scopeSetPrefix', { name: s.name })}</option>
                  )}
                </For>
              </select>
            </label>
          </Show>

          <label class="qto-field">
            <span class="qto-label">{t('qto.groupByLabel')}</span>
            <select
              class="select"
              data-testid="qto-groupby-select"
              value={groupBy()}
              onChange={(e) => setGroupBy(e.currentTarget.value as QtoGroupBy)}
            >
              <option value="class">{t('qto.groupClass')}</option>
              <option value="material">{t('qto.groupMaterial')}</option>
              <option value="storey">{t('qto.groupStorey')}</option>
              <option value="pkBin">{t('qto.groupPkBin')}</option>
              <option value="selectionSet">{t('qto.groupSelectionSet')}</option>
            </select>
          </label>

          <Show when={groupBy() === 'pkBin'}>
            <Show
              when={activeAlignment()}
              fallback={<div class="qto-hint">{t('qto.noAlignmentHint')}</div>}
            >
              <label class="qto-inline-field">
                <span>{t('qto.pkBinStepLabel')}</span>
                <select
                  class="select"
                  data-testid="qto-pkbin-select"
                  value={pkBinSizeM()}
                  onChange={(e) => setPkBinSizeM(Number(e.currentTarget.value))}
                >
                  <For each={PK_BIN_OPTIONS}>
                    {(step) => (
                      <option value={step}>{t('qto.pkBinOption', { step })}</option>
                    )}
                  </For>
                </select>
              </label>
            </Show>
          </Show>

          <Show when={groupBy() === 'selectionSet' && savedSets().length === 0}>
            <div class="qto-hint">{t('qto.noSetsHint')}</div>
          </Show>

          <label class="qto-inline-field" title={t('qto.toleranceTitle')}>
            <span>{t('qto.toleranceLabel')}</span>
            <input
              type="number"
              min={0}
              max={100}
              step={0.5}
              class="input qto-tol-input"
              data-testid="qto-tolerance-input"
              value={toleranceText()}
              onInput={(e) => setToleranceText(e.currentTarget.value)}
              onChange={(e) => setToleranceText(e.currentTarget.value)}
            />
          </label>

          <div class="qto-action-row">
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="qto-calculate-btn"
              disabled={busy()}
              onClick={() => void handleCalculate()}
            >
              <Play size={12} />
              <span>{rows() ? t('qto.recalculateBtn') : t('qto.calculateBtn')}</span>
            </button>
            <Show when={busy()}>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                onClick={handleCancel}
              >
                <X size={12} />
                <span>{t('qto.cancelBtn')}</span>
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="qto-rules-btn"
              onClick={() => setRulesOpen(true)}
              title={t('costTools.rules.openTitle')}
            >
              <span>{t('costTools.rules.openBtn')}</span>
            </button>
          </div>
        </div>

        <Show when={busy() && progress()}>
          {(p) => (
            <div class="search-busy">
              {t('qto.calculatingProgress', { done: p().done, total: p().total })}
            </div>
          )}
        </Show>

        <Show when={error()}>
          <div class="search-error">{error()}</div>
        </Show>

        <Show when={statusMessage()}>
          <div class="qto-status">{statusMessage()}</div>
        </Show>

        <Show
          when={aggregation() && fullQaSummary()}
          fallback={
            <Show when={!busy()}>
              <div class="qto-empty">{t('qto.promptCalculate')}</div>
            </Show>
          }
        >
          {(_) => {
            const agg = () => aggregation()!;
            const full = () => fullQaSummary()!;
            return (
              <>
                <div class="qto-qa-bar">
                  <div class="qto-qa-badges">
                    <span class="meta-chip tabular-nums">
                      {t('qto.qaSummaryTotal', { count: full().totals.count })}
                    </span>
                    <span
                      class={`qto-qa-pill ${full().totals.qaIssueCount > 0 ? 'has-issues' : 'is-clean'}`}
                      data-testid="qto-qa-summary"
                    >
                      <Show when={full().totals.qaIssueCount > 0}>
                        <AlertTriangle size={11} />
                      </Show>
                      <span>
                        {full().totals.qaIssueCount > 0
                          ? t('qto.qaSummaryIssues', { count: full().totals.qaIssueCount })
                          : t('qto.qaSummaryClean')}
                      </span>
                    </span>
                  </div>

                  <div class="qto-qa-actions">
                    <label class="qto-checkbox">
                      <input
                        type="checkbox"
                        checked={onlyQaIssues()}
                        onChange={(e) => setOnlyQaIssues(e.currentTarget.checked)}
                      />
                      <span>{t('qto.onlyQaLabel')}</span>
                    </label>
                    <Show when={full().totals.qaIssueCount > 0}>
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid="qto-isolate-qa-btn"
                        onClick={handleIsolateQa}
                        title={t('qto.isolateQaTitle')}
                      >
                        <Focus size={11} />
                        <span>{t('qto.isolateQaBtn')}</span>
                      </button>
                    </Show>
                    <Show when={props.onApplyColorScheme}>
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid="qto-color-qa-btn"
                        onClick={handleColorQa}
                        title={t('qto.colorQaTitle')}
                      >
                        <Palette size={11} />
                        <span>{t('qto.colorQaBtn')}</span>
                      </button>
                    </Show>
                    <Show when={props.colorOverrideActive && props.onClearColorScheme}>
                      <button
                        type="button"
                        class="btn btn-ghost btn-xs"
                        onClick={() => props.onClearColorScheme?.()}
                        title={t('qto.clearColorTitle')}
                      >
                        <X size={11} />
                        <span>{t('qto.clearColorBtn')}</span>
                      </button>
                    </Show>
                  </div>
                </div>

                <div class="qto-export-bar">
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="qto-export-xlsx-btn"
                    onClick={() => void handleExportXlsx()}
                    title={t('qto.exportXlsxTitle')}
                  >
                    <FileSpreadsheet size={12} />
                    <span>{t('qto.exportXlsxBtn')}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="qto-export-csv-btn"
                    onClick={() => void handleExportCsv()}
                    title={t('qto.exportCsvTitle')}
                  >
                    <Download size={12} />
                    <span>{t('qto.exportCsvBtn')}</span>
                  </button>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="qto-export-bc3-btn"
                    onClick={() => setBc3Open(true)}
                    title={t('costTools.bc3Export.openTitle')}
                  >
                    <Download size={12} />
                    <span>{t('costTools.bc3Export.openBtn')}</span>
                  </button>
                </div>

                <Show
                  when={agg().groups.length > 0}
                  fallback={<div class="qto-empty">{t('qto.emptyResult')}</div>}
                >
                  <div class="qto-table-wrap">
                    <div class="qto-table-head">
                      <span>{t('qto.groupByLabel')}</span>
                      <span class="qto-num">{t('qto.colVolShort')}</span>
                      <span class="qto-num">{t('qto.colAreaShort')}</span>
                    </div>

                    <div class="qto-group-list">
                      <For each={agg().groups}>
                        {(group) => {
                          const isExpanded = () => expandedKeys().has(group.key);
                          const visibleElems = () => group.rows.slice(0, MAX_GROUP_ELEMENTS);
                          return (
                            <div class="qto-group-item" data-qto-group={group.key}>
                              <div
                                class={`qto-group-row ${group.qaIssueCount > 0 ? 'has-qa' : ''}`}
                                onClick={() => handleRowClick(group)}
                                title={t('qto.isolateGroupTitle', { name: group.label })}
                              >
                                <div class="qto-group-main">
                                  <span class="qto-chevron">
                                    <Show when={isExpanded()} fallback={<ChevronRight size={12} />}>
                                      <ChevronDown size={12} />
                                    </Show>
                                  </span>
                                  <span class="qto-group-label" title={group.label}>
                                    {group.label}
                                  </span>
                                  <span class="qto-group-count tabular-nums">({group.count})</span>
                                  <Show when={group.qaIssueCount > 0}>
                                    <span
                                      class="qto-mini-qa tabular-nums"
                                      title={t('qto.qaSummaryIssues', { count: group.qaIssueCount })}
                                    >
                                      <AlertTriangle size={10} />
                                      {group.qaIssueCount}
                                    </span>
                                  </Show>
                                </div>

                                <span class="qto-num tabular-nums">{formatVol(group.volume)}</span>
                                <span class="qto-num tabular-nums">{formatVol(group.area)}</span>

                                <div
                                  class="qto-group-actions"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    class="btn btn-ghost btn-icon"
                                    onClick={() =>
                                      props.onIsolate({
                                        by: 'search',
                                        label: group.label,
                                        matches: group.matches
                                      })
                                    }
                                    title={t('qto.isolateGroupTitle', { name: group.label })}
                                  >
                                    <Focus size={11} />
                                  </button>
                                  <button
                                    type="button"
                                    class="btn btn-ghost btn-icon"
                                    onClick={() =>
                                      props.onHide({
                                        by: 'search',
                                        label: group.label,
                                        matches: group.matches
                                      })
                                    }
                                    title={t('qto.hideGroupTitle', { name: group.label })}
                                  >
                                    <EyeOff size={11} />
                                  </button>
                                </div>
                              </div>

                              <Show when={isExpanded()}>
                                <div class="qto-elem-list">
                                  <For each={visibleElems()}>
                                    {(row) => {
                                      const selected = () =>
                                        props.selectedRef?.modelId === row.modelId &&
                                        props.selectedRef.expressId === row.expressId;
                                      const hasIssue = () => isQtoQaIssue(row.qaStatus);
                                      return (
                                        <div
                                          class={`qto-elem-row ${selected() ? 'selected' : ''} ${hasIssue() ? 'has-qa' : ''}`}
                                          onClick={() =>
                                            props.onSelectAndFrame({
                                              modelId: row.modelId,
                                              expressId: row.expressId,
                                              globalId: row.globalId || undefined
                                            })
                                          }
                                          title={t('qto.elementSelectTitle')}
                                        >
                                          <Box size={10} />
                                          <div class="qto-elem-info">
                                            <div class="qto-elem-name">
                                              {row.name || `#${row.expressId}`}
                                            </div>
                                            <div class="qto-elem-sub tabular-nums">
                                              {t('qto.elementDetailMeta', {
                                                ifcClass: row.ifcClass,
                                                vol: formatVol(row.volume)
                                              })}
                                            </div>
                                          </div>
                                          <Show when={hasIssue()}>
                                            <span
                                              class={`qto-status-tag ${row.qaStatus}`}
                                              title={qaStatusLabel(row.qaStatus)}
                                            >
                                              {row.volumeDiffPct !== null
                                                ? t('qto.elementDetailDiff', {
                                                    diff: formatDiffPct(row.volumeDiffPct)
                                                  })
                                                : qaStatusLabel(row.qaStatus)}
                                            </span>
                                          </Show>
                                        </div>
                                      );
                                    }}
                                  </For>
                                  <Show when={group.rows.length > visibleElems().length}>
                                    <div class="search-more">
                                      {t('qto.moreElements', {
                                        count: group.rows.length - visibleElems().length
                                      })}
                                    </div>
                                  </Show>
                                </div>
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>

                    <div class="qto-total-row">
                      <span>
                        {t('csv.totalRow')} ({agg().totals.count})
                      </span>
                      <span class="qto-num tabular-nums">{formatVol(agg().totals.volume)}</span>
                      <span class="qto-num tabular-nums">{formatVol(agg().totals.area)}</span>
                    </div>
                  </div>
                </Show>

                <Show when={bc3Open()}>
                  <Bc3ExportDialog
                    rows={bc3AllModelRows() ?? rows() ?? []}
                    defaultGroupBy={groupBy()}
                    defaultTitle={readyModels()[0]?.fileName.replace(/\.ifc$/i, '')}
                    pkBinSizeM={pkBinSizeM()}
                    selectionSets={evaluatedSets()}
                    hiddenModelsOmitted={bc3AllModelRows() ? 0 : hiddenReadyModelsCount()}
                    onIncludeHiddenModels={() => void handleIncludeHiddenForBc3()}
                    loadingHidden={bc3LoadingHidden()}
                    onExport={handleExportBc3}
                    onClose={() => setBc3Open(false)}
                  />
                </Show>
              </>
            );
          }}
        </Show>
        <Show when={rulesOpen()}>
          <BudgetRulesDialog
            models={readyModels()}
            spatialTrees={props.spatialTrees}
            kernel={props.kernel}
            openBudget={openBudget().read?.budget ?? null}
            openAmounts={openBudget().read?.amounts ?? null}
            defaultTitle={readyModels()[0]?.fileName.replace(/\.ifc$/i, '')}
            onSelectAndFrame={props.onSelectAndFrame}
            onIsolate={props.onIsolate}
            onSaveFile={(opts) => saveOutputWithFallback(props.filePort, opts)}
            onOpenBudgetBytes={(bytes, filename) => {
              const file = new File([bytes as Uint8Array<ArrayBuffer>], filename, { type: 'application/octet-stream' });
              void budgetStore.open(file);
            }}
            onEdit={(change) => budgetStore.edit(change)}
            onClose={() => setRulesOpen(false)}
          />
        </Show>
      </div>
    </Show>
  );
};
