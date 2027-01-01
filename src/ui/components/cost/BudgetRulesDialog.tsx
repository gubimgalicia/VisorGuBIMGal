import { createEffect, createMemo, createSignal, For, Index, onCleanup, onMount, Show, type Component } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import {
  evaluateBudgetRules,
  parseRuleSetJson,
  RULE_MEASURES,
  serializeRuleSet,
  UNIT_BY_RULE_MEASURE,
  type BudgetRule,
  type RuleElementInput,
  type RuleExclusionReason,
  type RuleMeasure
} from '../../../domain/cost/budgetRules';
import { pathTo, type BudgetChange, type EditRefusal } from '../../../domain/cost/editBudget';
import { conceptPriceInfo } from '../../../domain/cost/priceBank';
import { planRuleUpdate } from '../../../domain/cost/ruleUpdate';
import { titleOf } from '../../../domain/cost/budgetRows';
import { leavesOf } from '../../../domain/cost/costLinks';
import { writeBc3 } from '../../../domain/cost/bc3Write';
import { conceptOf, type Budget } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../../domain/models/ModelRecord';
import { formatFixed, getIntlLocale, t } from '../../i18n';
import type { DisplayTarget } from '../../viewer/displayRule';
import { collectRuleElements } from '../../viewer/ruleElements';
import { AlertTriangle, Download, Focus, Plus, Trash2, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import { formatMoney, formatPlain, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './BudgetRulesDialog.module.css';

const STORAGE_KEY = 'gubim.budgetRules.v1';
const MAX_DIAG_ROWS = 200;

export interface BudgetRulesDialogProps {
  models: readonly ModelRecord[];
  spatialTrees: Readonly<Record<ModelId, SpatialTree>>;
  kernel: Pick<KernelPort, 'getElementDetails' | 'elementMesh'>;
  openBudget?: Budget | null;
  openAmounts?: BudgetAmounts | null;
  defaultTitle?: string;
  onSelectAndFrame: (ref: ElementRef) => void;
  onIsolate: (target: DisplayTarget) => void;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  /** Receives the generated BC3 bytes and filename to open in `budgetStore.open`. */
  onOpenBudgetBytes: (bytes: Uint8Array, filename: string) => void;
  /** Changes the open budget, as one step to undo. The reason, when it cannot be. */
  onEdit: (change: BudgetChange) => EditRefusal | null;
  onClose: () => void;
}

type RulesTab = 'rules' | 'unmatched' | 'unmeasurable' | 'multiRule' | 'diff';

const MEASURE_LABEL_KEY: Record<RuleMeasure, 'costTools.rules.measureVolume' | 'costTools.rules.measureArea' | 'costTools.rules.measureLength' | 'costTools.rules.measureWeight' | 'costTools.rules.measureCount'> = {
  volume: 'costTools.rules.measureVolume',
  area: 'costTools.rules.measureArea',
  length: 'costTools.rules.measureLength',
  weight: 'costTools.rules.measureWeight',
  count: 'costTools.rules.measureCount'
};

const REASON_LABEL_KEY: Record<RuleExclusionReason, 'costTools.rules.reasonOpenMesh' | 'costTools.rules.reasonNoGeometry' | 'costTools.rules.reasonNoUsableArea' | 'costTools.rules.reasonNoUsableLength' | 'costTools.rules.reasonNoWeight' | 'costTools.rules.reasonNonPositive'> = {
  'open-mesh': 'costTools.rules.reasonOpenMesh',
  'no-geometry': 'costTools.rules.reasonNoGeometry',
  'no-usable-area': 'costTools.rules.reasonNoUsableArea',
  'no-usable-length': 'costTools.rules.reasonNoUsableLength',
  'no-weight': 'costTools.rules.reasonNoWeight',
  'non-positive': 'costTools.rules.reasonNonPositive'
};

const fmtQty = (v: number) => formatFixed(v, 3, { decimalStyle: 'locale' });

function loadSessionRules(): BudgetRule[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = parseRuleSetJson(raw);
    return parsed?.rules ?? [];
  } catch {
    return [];
  }
}

function saveSessionRules(name: string, rules: readonly BudgetRule[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(STORAGE_KEY, serializeRuleSet({ version: 1, name, rules: [...rules] }));
  } catch {
    // Ignore storage quota errors cleanly.
  }
}

function makeEmptyRule(index: number): BudgetRule {
  const num = String(index).padStart(2, '0');
  return {
    id: `rule-${Date.now()}-${index}`,
    enabled: true,
    filter: {},
    chapterCode: '01',
    chapterName: '01',
    itemCode: `01.${num}`,
    unit: 'm3',
    summary: '',
    price: 0,
    measure: 'volume'
  };
}

function matchesFromElements(elements: readonly RuleElementInput[]): Record<ModelId, number[]> {
  const out: Record<ModelId, number[]> = {};
  for (const el of elements) {
    const arr = out[el.modelId];
    if (arr) arr.push(el.expressId);
    else out[el.modelId] = [el.expressId];
  }
  return out;
}

/**
 * Interactive rule builder to generate or update a FIEBDC-3 budget directly from open IFC models,
 * with live diagnostics (unmatched, unmeasurable + reasons, multi-rule overlaps), 3D highlighting,
 * portable JSON import/export, session persistence, and item-by-item update diff preview.
 */
export const BudgetRulesDialog: Component<BudgetRulesDialogProps> = (props) => {
  let fileInputRef!: HTMLInputElement;
  let dialogRef: HTMLDivElement | undefined;
  let abortCtrl: AbortController | null = null;

  const [title, setTitle] = createSignal(props.defaultTitle || props.openBudget?.header.title || '');
  const [includeHidden, setIncludeHidden] = createSignal(true);
  const [rules, setRules] = createSignal<BudgetRule[]>(loadSessionRules());
  const [tab, setTab] = createSignal<RulesTab>('rules');
  const [elements, setElements] = createSignal<RuleElementInput[]>([]);
  const [hiddenStats, setHiddenStats] = createSignal({ included: 0, omitted: 0 });
  const [loading, setLoading] = createSignal(true);
  const [progress, setProgress] = createSignal<{ done: number; total: number }>({ done: 0, total: 0 });
  const [notice, setNotice] = createSignal<{ text: string; failed: boolean } | null>(null);
  const [dropMissing, setDropMissing] = createSignal(false);
  /** The rules that a file took the place of. */
  const [replacedRules, setReplacedRules] = createSignal<BudgetRule[] | null>(null);

  // Persist rule changes automatically in the browser session.
  createEffect(() => {
    saveSessionRules(title(), rules());
  });

  // Collect elements whenever includeHidden changes.
  const runCollect = async (withHidden: boolean) => {
    abortCtrl?.abort();
    const ctrl = new AbortController();
    abortCtrl = ctrl;
    setLoading(true);
    setProgress({ done: 0, total: 0 });
    try {
      const res = await collectRuleElements({
        models: props.models,
        spatialTrees: props.spatialTrees,
        kernel: props.kernel,
        includeHiddenModels: withHidden,
        onProgress: (done, total) => setProgress({ done, total }),
        signal: ctrl.signal
      });
      if (ctrl.signal.aborted) return;
      setElements(res.elements);
      setHiddenStats({ included: res.hiddenModelsIncluded, omitted: res.hiddenModelsOmitted });
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        console.error('Rule element collection:', err);
      }
    } finally {
      // Another one may have begun after this.
      if (abortCtrl === ctrl) {
        abortCtrl = null;
        setLoading(false);
      }
    }
  };

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    void runCollect(includeHidden());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') keepFocusInside(e, dialogRef!);
      else if (e.key === 'Escape') {
        e.stopPropagation();
        props.onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    onCleanup(() => {
      window.removeEventListener('keydown', onKey, true);
      abortCtrl?.abort();
    });
  });

  const bc3Items = createMemo(() => {
    const b = props.openBudget;
    if (!b) return [];
    const seen = new Set<string>();
    const amounts = props.openAmounts;
    return leavesOf(b.root).flatMap((leaf) => {
      if (seen.has(leaf.concept) || amounts?.percentItems.has(leaf.id)) return [];
      seen.add(leaf.concept);
      const chapter = pathTo(b.root, leaf.id).at(-2)!;
      return [{
        concept: leaf.concept,
        code: leaf.code,
        summary: titleOf(b, leaf.concept) || leaf.code,
        unit: conceptOf(b, leaf.concept)?.unit ?? '',
        price: amounts?.items.get(leaf.id)?.price ?? 0,
        chapterCode: chapter.code,
        chapterName: titleOf(b, chapter.concept) || chapter.code
      }];
    });
  });

  /** What the item of the open budget costs, which is what counts. Null when it is not there. */
  const priceFromBc3 = (rule: BudgetRule): number | null =>
    rule.fromBc3Concept && props.openBudget && props.openAmounts
      ? conceptPriceInfo(props.openBudget, props.openAmounts, rule.fromBc3Concept).price
      : null;

  const source = () => ({ title: title().trim(), sourceBudget: props.openBudget ?? null, sourceAmounts: props.openAmounts ?? null });
  const evaluation = createMemo(() => evaluateBudgetRules(elements(), rules(), source()));

  const summaryByRuleId = createMemo(() => new Map(evaluation().perRule.map((s) => [s.ruleId, s])));

  const updateDiff = createMemo(() => {
    const { openBudget, openAmounts } = props;
    if (!openBudget || !openAmounts || loading() || rules().length === 0) return null;
    const measured = evaluateBudgetRules(elements(), rules(), { ...source(), decimals: openBudget.decimals });
    return planRuleUpdate(openBudget, openAmounts, measured, { dropMissing: dropMissing() });
  });

  const currency = () => props.openBudget?.currency || 'EUR';
  const money = (v: number) => formatMoney(v, { currency: currency(), decimals: { amount: 2 } });

  const signed = (v: number) => `${v > 0 ? '+' : ''}${money(v)}`;
  const number = (text: string) => parseAmount(text, getIntlLocale());

  const patchRule = (id: string, patch: Partial<BudgetRule>) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  };

  const patchFilter = (id: string, patch: Partial<BudgetRule['filter']>) => {
    setRules((prev) => prev.map((r) => (r.id === id ? { ...r, filter: { ...r.filter, ...patch } } : r)));
  };

  const applyBc3Concept = (ruleId: string, conceptKey: string) => {
    if (!conceptKey) {
      patchRule(ruleId, { fromBc3Concept: undefined });
      return;
    }
    const found = bc3Items().find((it) => it.concept === conceptKey);
    if (!found) return;
    patchRule(ruleId, {
      fromBc3Concept: found.concept,
      chapterCode: found.chapterCode,
      chapterName: found.chapterName,
      itemCode: found.code,
      unit: found.unit,
      summary: found.summary,
      price: found.price
    });
  };

  const handleExportJson = async () => {
    setNotice(null);
    const filename = t('costTools.rules.defaultFilename');
    const json = serializeRuleSet({ version: 1, name: title().trim(), rules: rules() });
    const saved = await props.onSaveFile({
      defaultName: filename,
      content: json,
      mimeType: 'application/json;charset=utf-8',
      filterName: t('costTools.rules.jsonFilterName'),
      extensions: ['json']
    });
    if (saved) setNotice({ text: t('costTools.rules.savedJsonNotice', { filename }), failed: false });
  };

  const handleImportJson = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    setNotice(null);
    const parsed = parseRuleSetJson(await file.text());
    if (!parsed) {
      setNotice({ text: t('costTools.rules.invalidJsonError'), failed: true });
      return;
    }
    setReplacedRules(rules().length > 0 ? rules() : null);
    setRules(parsed.rules);
    if (replacedRules()) setNotice({ text: t('costTools.rules.importedNotice'), failed: false });
    if (parsed.name && !title().trim()) setTitle(parsed.name);
  };

  const highlightElements = (list: readonly RuleElementInput[], label: string) => {
    if (list.length === 0) return;
    if (list.length === 1) {
      const e = list[0];
      props.onSelectAndFrame({ modelId: e.modelId, expressId: e.expressId, globalId: e.globalId || undefined });
      return;
    }
    props.onIsolate({ by: 'search', label, matches: matchesFromElements(list) });
  };

  const emitAndOpen = (budget: Budget) => {
    const ansi = writeBc3(budget, { charset: 'ANSI' });
    const written = ansi.warnings.some((w) => w.kind === 'charset')
      ? writeBc3(budget, { charset: 'UTF-8' })
      : ansi;
    const stem = (title().trim() || budget.header.title || 'presupuesto-reglas').replace(/[\\/:*?"<>|]+/g, '-');
    props.onOpenBudgetBytes(written.bytes, `${stem}.bc3`);
    props.onClose();
  };

  const handleCreateBudget = () => {
    emitAndOpen(evaluation().budget);
  };

  const handleApplyUpdate = () => {
    const plan = updateDiff();
    if (!plan?.change) return;
    const { pemDelta } = plan;
    const refusal = props.onEdit(plan.change);
    setNotice(
      refusal
        ? { text: t(`cost.edit.no.${refusal}`), failed: true }
        : { text: t('costTools.rules.updatedNotice', { delta: signed(pemDelta) }), failed: false }
    );
  };

  const diffChangesCount = () => {
    const d = updateDiff();
    return d ? d.changedCount + d.addedCount + d.removedCount : 0;
  };

  return (
    <Portal>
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
        aria-label={t('costTools.rules.dialogTitle')}
        data-testid="budget-rules-dialog"
        tabIndex={-1}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          hidden
          data-testid="rules-json-input"
          onChange={(e) => void handleImportJson(e.currentTarget)}
        />

        <div class={styles.header}>
          <h2 class={styles.title}>{t('costTools.rules.dialogTitle')}</h2>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            aria-label={t('costTools.rules.closeLabel')}
            data-testid="rules-close"
            onClick={() => props.onClose()}
          >
            <X size={16} />
          </button>
        </div>

        <div class={styles.topBar}>
          <label class={styles.titleField}>
            <span>{t('costTools.rules.titleLabel')}</span>
            <input
              type="text"
              class="input"
              data-testid="rules-title"
              value={title()}
              onInput={(e) => setTitle(e.currentTarget.value)}
            />
          </label>
          <label class={styles.checkLabel}>
            <input
              type="checkbox"
              checked={includeHidden()}
              onChange={(e) => {
                const next = e.currentTarget.checked;
                setIncludeHidden(next);
                void runCollect(next);
              }}
            />
            <span>{t('costTools.rules.includeHiddenLabel')}</span>
          </label>
          <div class={styles.topActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="rules-add-btn"
              onClick={() => {
                setRules((prev) => [...prev, makeEmptyRule(prev.length + 1)]);
                setTab('rules');
              }}
            >
              <Plus size={12} />
              <span>{t('costTools.rules.addRuleBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="rules-import-json"
              onClick={() => fileInputRef.click()}
            >
              <Upload size={12} />
              <span>{t('costTools.rules.importJsonBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="rules-export-json"
              disabled={rules().length === 0}
              onClick={() => void handleExportJson()}
            >
              <Download size={12} />
              <span>{t('costTools.rules.exportJsonBtn')}</span>
            </button>
          </div>
        </div>

        <Show when={loading()}>
          <div class={styles.banner} role="status">
            <span>{t('costTools.rules.measuring', { done: progress().done, total: progress().total })}</span>
          </div>
        </Show>

        <Show when={!loading() && (hiddenStats().included > 0 || hiddenStats().omitted > 0 || evaluation().duplicateGuidCount > 0)}>
          <div class={styles.banner}>
            <AlertTriangle size={13} />
            <Show when={hiddenStats().included > 0}>
              <span>{t('costTools.rules.hiddenIncludedNote', { count: hiddenStats().included })}</span>
            </Show>
            <Show when={hiddenStats().omitted > 0}>
              <span>{t('costTools.rules.hiddenOmittedNote', { count: hiddenStats().omitted })}</span>
            </Show>
            <Show when={evaluation().duplicateGuidCount > 0}>
              <span>{t('costTools.rules.duplicateGuidNote', { count: evaluation().duplicateGuidCount })}</span>
            </Show>
          </div>
        </Show>

        <Show when={notice()}>
          {(n) => (
            <div class={`${styles.banner} ${n().failed ? '' : styles.bannerOk}`} role="status">
              <span>{n().text}</span>
              <Show when={replacedRules()}>
                {(before) => (
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="rules-undo-import"
                    onClick={() => {
                      setRules(before());
                      setReplacedRules(null);
                      setNotice(null);
                    }}
                  >
                    {t('costTools.rules.undoImport')}
                  </button>
                )}
              </Show>
            </div>
          )}
        </Show>

        <div class={styles.tabs} role="tablist">
          <button
            type="button"
            class={`btn btn-xs ${tab() === 'rules' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="rules-tab-rules"
            onClick={() => setTab('rules')}
          >
            {t('costTools.rules.tabRules', { count: rules().length })}
          </button>
          <button
            type="button"
            class={`btn btn-xs ${tab() === 'unmatched' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="rules-tab-unmatched"
            onClick={() => setTab('unmatched')}
          >
            {t('costTools.rules.tabUnmatched', { count: evaluation().unmatched.length })}
          </button>
          <button
            type="button"
            class={`btn btn-xs ${tab() === 'unmeasurable' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="rules-tab-unmeasurable"
            onClick={() => setTab('unmeasurable')}
          >
            {t('costTools.rules.tabUnmeasurable', { count: evaluation().unmeasurable.length })}
          </button>
          <button
            type="button"
            class={`btn btn-xs ${tab() === 'multiRule' ? 'btn-primary' : 'btn-secondary'}`}
            data-testid="rules-tab-multi"
            onClick={() => setTab('multiRule')}
          >
            {t('costTools.rules.tabMultiRule', { count: evaluation().multiRule.length })}
          </button>
          <Show when={updateDiff()}>
            <button
              type="button"
              class={`btn btn-xs ${tab() === 'diff' ? 'btn-primary' : 'btn-secondary'}`}
              data-testid="rules-tab-diff"
              onClick={() => setTab('diff')}
            >
              {t('costTools.rules.tabUpdateDiff', { changes: diffChangesCount() })}
            </button>
          </Show>
        </div>

        <div class={styles.body}>
          <Show when={tab() === 'rules'}>
            <Show
              when={rules().length > 0}
              fallback={<div class={styles.empty}>{t('costTools.rules.emptyRules')}</div>}
            >
              <Index each={rules()}>
                {(rule) => {
                  const stat = () => summaryByRuleId().get(rule().id);
                  return (
                    <div class={styles.ruleCard} data-testid="rule-card">
                      <div class={styles.ruleHead}>
                        <label class={styles.checkLabel}>
                          <input
                            type="checkbox"
                            checked={rule().enabled}
                            onChange={(e) => patchRule(rule().id, { enabled: e.currentTarget.checked })}
                          />
                          <span>{t('costTools.rules.colEnabled')}</span>
                        </label>
                        <Show when={bc3Items().length > 0}>
                          <label class={styles.titleField}>
                            <span>{t('costTools.rules.pickBc3Label')}</span>
                            <select
                              class="select"
                              value={rule().fromBc3Concept ?? ''}
                              onChange={(e) => applyBc3Concept(rule().id, e.currentTarget.value)}
                            >
                              <option value="">{t('costTools.rules.pickBc3New')}</option>
                              <For each={bc3Items()}>
                                {(it) => (
                                  <option value={it.concept} selected={it.concept === rule().fromBc3Concept}>
                                    {it.code} · {it.summary} ({it.unit})
                                  </option>
                                )}
                              </For>
                            </select>
                          </label>
                        </Show>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          aria-label={t('costTools.rules.deleteRuleLabel')}
                          title={t('costTools.rules.deleteRuleLabel')}
                          style={{ 'margin-left': 'auto' }}
                          onClick={() => setRules((prev) => prev.filter((r) => r.id !== rule().id))}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>

                      <div class={styles.ruleGrid}>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterClass')}</span>
                          <input
                            type="text"
                            class="input"
                            data-testid="rule-filter-class"
                            placeholder={t('costTools.rules.filterClassPlaceholder')}
                            value={rule().filter.ifcClass ?? ''}
                            onChange={(e) => patchFilter(rule().id, { ifcClass: e.currentTarget.value || undefined })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterType')}</span>
                          <input
                            type="text"
                            class="input"
                            placeholder={t('costTools.rules.filterTypePlaceholder')}
                            value={rule().filter.elementType ?? ''}
                            onChange={(e) => patchFilter(rule().id, { elementType: e.currentTarget.value || undefined })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterMaterial')}</span>
                          <input
                            type="text"
                            class="input"
                            placeholder={t('costTools.rules.filterMaterialPlaceholder')}
                            value={rule().filter.material ?? ''}
                            onChange={(e) => patchFilter(rule().id, { material: e.currentTarget.value || undefined })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterStorey')}</span>
                          <input
                            type="text"
                            class="input"
                            placeholder={t('costTools.rules.filterStoreyPlaceholder')}
                            value={rule().filter.storey ?? ''}
                            onChange={(e) => patchFilter(rule().id, { storey: e.currentTarget.value || undefined })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterProperty')}</span>
                          <input
                            type="text"
                            class="input"
                            placeholder={t('costTools.rules.filterPropertyPlaceholder')}
                            value={rule().filter.property ?? ''}
                            onChange={(e) => patchFilter(rule().id, { property: e.currentTarget.value || undefined })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.filterValue')}</span>
                          <input
                            type="text"
                            class="input"
                            placeholder={t('costTools.rules.filterValuePlaceholder')}
                            value={rule().filter.propertyValue ?? ''}
                            onChange={(e) => patchFilter(rule().id, { propertyValue: e.currentTarget.value || undefined })}
                          />
                        </label>
                      </div>

                      <div class={styles.ruleGrid}>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.chapterCodeLabel')}</span>
                          <input
                            type="text"
                            class="input"
                            value={rule().chapterCode}
                            onChange={(e) => patchRule(rule().id, { chapterCode: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.chapterNameLabel')}</span>
                          <input
                            type="text"
                            class="input"
                            value={rule().chapterName}
                            onChange={(e) => patchRule(rule().id, { chapterName: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.itemCodeLabel')}</span>
                          <input
                            type="text"
                            class="input"
                            data-testid="rule-item-code"
                            value={rule().itemCode}
                            onChange={(e) => patchRule(rule().id, { itemCode: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.summaryLabel')}</span>
                          <input
                            type="text"
                            class="input"
                            data-testid="rule-item-summary"
                            value={rule().summary}
                            onChange={(e) => patchRule(rule().id, { summary: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.measureLabel')}</span>
                          <select
                            class="select"
                            data-testid="rule-measure"
                            value={rule().measure}
                            onChange={(e) => {
                              const m = e.currentTarget.value as RuleMeasure;
                              patchRule(rule().id, { measure: m, unit: UNIT_BY_RULE_MEASURE[m] });
                            }}
                          >
                            <For each={RULE_MEASURES}>
                              {(m) => <option value={m}>{t(MEASURE_LABEL_KEY[m])}</option>}
                            </For>
                          </select>
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.unitLabel')}</span>
                          <input
                            type="text"
                            class="input"
                            value={rule().unit}
                            onChange={(e) => patchRule(rule().id, { unit: e.currentTarget.value })}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.factorLabel')}</span>
                          <input
                            type="text"
                            inputmode="decimal"
                            class="input"
                            data-testid="rule-factor"
                            value={formatPlain(rule().factor ?? 1)}
                            onChange={(e) => {
                              const v = number(e.currentTarget.value);
                              if (v !== null && v > 0) patchRule(rule().id, { factor: v !== 1 ? v : undefined });
                              e.currentTarget.value = formatPlain(rule().factor ?? 1);
                            }}
                          />
                        </label>
                        <label class={styles.field}>
                          <span class={styles.fieldLabel}>{t('costTools.rules.priceLabel')}</span>
                          <input
                            type="text"
                            inputmode="decimal"
                            class="input"
                            data-testid="rule-price"
                            disabled={priceFromBc3(rule()) !== null}
                            title={priceFromBc3(rule()) !== null ? t('costTools.rules.priceFromBc3') : undefined}
                            value={formatPlain(priceFromBc3(rule()) ?? rule().price)}
                            onChange={(e) => {
                              const v = number(e.currentTarget.value);
                              if (v !== null) patchRule(rule().id, { price: v });
                              e.currentTarget.value = formatPlain(rule().price);
                            }}
                          />
                        </label>
                      </div>

                      <Show when={stat()}>
                        {(s) => (
                          <div class={styles.ruleStats} data-testid="rule-stats">
                            <span>
                              {t('costTools.rules.colFound')}: <strong class={styles.statStrong}>{s().measuredCount}/{s().matchedCount}</strong>
                            </span>
                            <span>
                              {t('costTools.rules.colQty')}: <strong class={styles.statStrong}>{fmtQty(s().quantity)} {s().unit}</strong>
                            </span>
                            <span>
                              {t('costTools.rules.colAmount')}: <strong class={styles.statStrong}>{money(s().amount)}</strong>
                            </span>
                            <Show when={s().alreadyCounted > 0}>
                              <span>{t('costTools.rules.alreadyCounted', { count: s().alreadyCounted })}</span>
                            </Show>
                            <Show when={s().sameItem}>
                              <span class={styles.statWarn}>{t('costTools.rules.sameItem', { code: s().itemCode })}</span>
                            </Show>
                            <Show when={s().unmeasurableCount > 0}>
                              <span class={styles.statWarn}>
                                {t('costTools.rules.tabUnmeasurable', { count: s().unmeasurableCount })}
                              </span>
                            </Show>
                            <Show when={s().elements.length > 0}>
                              <button
                                type="button"
                                class="btn btn-ghost btn-xs"
                                style={{ 'margin-left': 'auto' }}
                                onClick={() => highlightElements(s().elements, s().summary || s().itemCode)}
                              >
                                <Focus size={12} />
                                <span>{t('costTools.rules.showIn3dBtn')}</span>
                              </button>
                            </Show>
                          </div>
                        )}
                      </Show>
                    </div>
                  );
                }}
              </Index>
            </Show>
          </Show>

          <Show when={tab() === 'unmatched'}>
            <Show
              when={evaluation().unmatched.length > 0}
              fallback={<div class={styles.empty}>{t('costTools.rules.emptyUnmatched')}</div>}
            >
              <div>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  onClick={() => highlightElements(evaluation().unmatched, t('costTools.rules.tabUnmatched', { count: evaluation().unmatched.length }))}
                >
                  <Focus size={12} />
                  <span>{t('costTools.rules.showIn3dBtn')}</span>
                </button>
              </div>
              <div class={styles.diagList}>
                <Show when={evaluation().unmatched.length > MAX_DIAG_ROWS}>
                  <div class={styles.diagSub}>{t('costTools.rules.firstRows', { found: MAX_DIAG_ROWS, all: evaluation().unmatched.length })}</div>
                </Show>
                <For each={evaluation().unmatched.slice(0, MAX_DIAG_ROWS)}>
                  {(el) => (
                    <div
                      class={styles.diagRow}
                      onClick={() =>
                        props.onSelectAndFrame({ modelId: el.modelId, expressId: el.expressId, globalId: el.globalId || undefined })
                      }
                    >
                      <div class={styles.diagMain}>
                        <span class={styles.diagName}>{el.name}</span>
                        <span class={styles.diagSub}>
                          {el.ifcClass} · {el.storey} {el.material ? `· ${el.material}` : ''}
                        </span>
                      </div>
                      <Focus size={12} />
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>

          <Show when={tab() === 'unmeasurable'}>
            <Show
              when={evaluation().unmeasurable.length > 0}
              fallback={<div class={styles.empty}>{t('costTools.rules.emptyUnmeasurable')}</div>}
            >
              <div>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  onClick={() =>
                    highlightElements(
                      evaluation().unmeasurable.map((u) => u.element),
                      t('costTools.rules.tabUnmeasurable', { count: evaluation().unmeasurable.length })
                    )
                  }
                >
                  <Focus size={12} />
                  <span>{t('costTools.rules.showIn3dBtn')}</span>
                </button>
              </div>
              <div class={styles.diagList}>
                <Show when={evaluation().unmeasurable.length > MAX_DIAG_ROWS}>
                  <div class={styles.diagSub}>{t('costTools.rules.firstRows', { found: MAX_DIAG_ROWS, all: evaluation().unmeasurable.length })}</div>
                </Show>
                <For each={evaluation().unmeasurable.slice(0, MAX_DIAG_ROWS)}>
                  {(entry) => (
                    <div
                      class={styles.diagRow}
                      onClick={() =>
                        props.onSelectAndFrame({
                          modelId: entry.element.modelId,
                          expressId: entry.element.expressId,
                          globalId: entry.element.globalId || undefined
                        })
                      }
                    >
                      <div class={styles.diagMain}>
                        <span class={styles.diagName}>
                          {entry.element.name} ({entry.itemCode})
                        </span>
                        <span class={styles.diagSub}>
                          {t(REASON_LABEL_KEY[entry.reason])} · {entry.element.ifcClass}
                        </span>
                      </div>
                      <Focus size={12} />
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>

          <Show when={tab() === 'multiRule'}>
            <Show
              when={evaluation().multiRule.length > 0}
              fallback={<div class={styles.empty}>{t('costTools.rules.emptyMultiRule')}</div>}
            >
              <div>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  onClick={() =>
                    highlightElements(
                      evaluation().multiRule.map((m) => m.element),
                      t('costTools.rules.tabMultiRule', { count: evaluation().multiRule.length })
                    )
                  }
                >
                  <Focus size={12} />
                  <span>{t('costTools.rules.showIn3dBtn')}</span>
                </button>
              </div>
              <div class={styles.diagList}>
                <Show when={evaluation().multiRule.length > MAX_DIAG_ROWS}>
                  <div class={styles.diagSub}>{t('costTools.rules.firstRows', { found: MAX_DIAG_ROWS, all: evaluation().multiRule.length })}</div>
                </Show>
                <For each={evaluation().multiRule.slice(0, MAX_DIAG_ROWS)}>
                  {(entry) => (
                    <div
                      class={styles.diagRow}
                      onClick={() =>
                        props.onSelectAndFrame({
                          modelId: entry.element.modelId,
                          expressId: entry.element.expressId,
                          globalId: entry.element.globalId || undefined
                        })
                      }
                    >
                      <div class={styles.diagMain}>
                        <span class={styles.diagName}>{entry.element.name}</span>
                        <span class={styles.diagSub}>
                          {t('costTools.rules.multiRuleCodes', { codes: entry.itemCodes.join(', ') })}
                        </span>
                      </div>
                      <Focus size={12} />
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </Show>

          <Show when={tab() === 'diff' && updateDiff()}>
            {(diff) => (
              <>
                <div class={styles.banner}>
                  <span>
                    {t('costTools.rules.diffSummary', {
                      changed: diff().changedCount,
                      added: diff().addedCount,
                      removed: diff().removedCount,
                      unchanged: diff().unchangedCount,
                      delta: signed(diff().pemDelta)
                    })}
                  </span>
                </div>
                <Show when={(props.openBudget?.bimFiles.length ?? 0) > 0 && diff().missingFiles.length > 0}>
                  <div class={styles.banner} data-testid="rules-missing-files">
                    <span>{t('costTools.rules.missingFiles', { files: diff().missingFiles.join(', ') })}</span>
                    <label class={styles.checkLabel}>
                      <input type="checkbox" checked={dropMissing()} onChange={(e) => setDropMissing(e.currentTarget.checked)} />
                      <span>{t('costTools.rules.dropMissing')}</span>
                    </label>
                  </div>
                </Show>
                <div class={styles.diagSub}>
                  {t('costTools.rules.diffManualNote', { count: diff().manualItemsPreserved })}
                </div>
                <div class={styles.diffTable} data-testid="rules-diff-table" data-lazy-scroll="">
                    <div class={`${styles.diffRow} ${styles.diffHead}`}>
                      <span>{t('costTools.rules.itemCodeLabel')}</span>
                      <span>{t('costTools.rules.summaryLabel')}</span>
                      <span class={styles.num}>{t('costTools.rules.colOldQty')}</span>
                      <span class={styles.num}>{t('costTools.rules.colNewQty')}</span>
                      <span class={styles.num}>{t('costTools.rules.colDelta')}</span>
                      <span class={styles.num}>{t('costTools.rules.colAmount')}</span>
                      <span>{t('costTools.rules.colStatus')}</span>
                    </div>
                    <LazyRows items={diff().rows} rowPx={26}>
                      {(r) => (
                        <div role="listitem" class={styles.diffRow}>
                          <span>{r.code}</span>
                          <span title={r.summary}>{r.summary}</span>
                          <span class={styles.num}>{fmtQty(r.oldQuantity)}</span>
                          <span class={styles.num}>{fmtQty(r.newQuantity)}</span>
                          <span class={styles.num}>{fmtQty(r.quantityDelta)}</span>
                          <span class={styles.num}>{money(r.newAmount)}</span>
                          <span
                            class={
                              r.status === 'changed'
                                ? styles.badgeChanged
                                : r.status === 'added'
                                  ? styles.badgeAdded
                                  : r.status === 'removed'
                                    ? styles.badgeRemoved
                                    : ''
                            }
                          >
                            {t(
                              r.status === 'changed'
                                ? 'costTools.rules.diffStatusChanged'
                                : r.status === 'added'
                                  ? 'costTools.rules.diffStatusAdded'
                                  : r.status === 'removed'
                                    ? 'costTools.rules.diffStatusRemoved'
                                    : 'costTools.rules.diffStatusUnchanged'
                            )}
                          </span>
                        </div>
                      )}
                    </LazyRows>
                </div>
              </>
            )}
          </Show>
        </div>

        <div class={styles.footer}>
          <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onClose()}>
            {t('costTools.rules.cancelBtn')}
          </button>
          <div class={styles.footerActions}>
            <Show when={props.openBudget && updateDiff()}>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-testid="rules-apply-update"
                disabled={!updateDiff()?.change}
                title={updateDiff()?.change ? undefined : t('costTools.rules.nothingToUpdate')}
                onClick={handleApplyUpdate}
              >
                {t('costTools.rules.updateBudgetBtn')}
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              data-testid="rules-create-budget"
              disabled={loading() || evaluation().budget.root.children.length === 0}
              onClick={handleCreateBudget}
            >
              {t('costTools.rules.createBudgetBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
    </Portal>
  );
};
