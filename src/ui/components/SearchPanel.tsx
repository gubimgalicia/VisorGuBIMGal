import { createEffect, createMemo, createSignal, For, Index, on, Show, type Component } from 'solid-js';
import {
  AlertTriangle,
  Search,
  Box,
  Focus,
  EyeOff,
  Plus,
  Play,
  Palette,
  Sliders,
  Trash2,
  X
} from './icons';
import type { ElementQuery, KernelPort, SpatialNode, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  buildSelectionSetColorScheme,
  evaluateSelectionSet,
  formatCriterionChip,
  isActiveCriterion,
  SELECTION_SET_COLORS,
  type SelectionCriterion,
  type SelectionLogic,
  type SelectionPropertyOperator,
  type SelectionSet,
  type SelectionSetMatches
} from '../../domain/selection/selectionSets';
import type { ColorSchemeResult } from '../viewer/colorByProperty';
import type { DisplayTarget } from '../viewer/displayRule';
import {
  getSearchFields,
  describeQuery,
  elementLabels,
  isSearchable,
  searchModels
} from '../viewer/search';
import { alignmentStore, selectionSetsStore, useStore } from '../stores';
import { t } from '../i18n';

interface SearchPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh'>;
  selectedRef: ElementRef | null;
  onSelectElement: (ref: ElementRef) => void;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
  onApplyColorScheme?: (scheme: ColorSchemeResult) => void;
  onClearColorScheme?: () => void;
  colorOverrideActive?: boolean;
}

/** Rows listed; the count and the isolate and hide actions cover every match. */
const MAX_ROWS = 200;

type PropertyCriterion = Extract<SelectionCriterion, { kind: 'property' }>;
type PkRangeCriterion = Extract<SelectionCriterion, { kind: 'pkRange' }>;

interface Results {
  query: ElementQuery;
  matches: Record<ModelId, number[]>;
  failed: ModelId[];
}

function defaultCriterionForKind(kind: SelectionCriterion['kind']): SelectionCriterion {
  switch (kind) {
    case 'class':
      return { kind: 'class', value: '' };
    case 'name':
      return { kind: 'name', value: '' };
    case 'storey':
      return { kind: 'storey', value: '' };
    case 'material':
      return { kind: 'material', value: '' };
    case 'property':
      return { kind: 'property', propertyName: '', operator: 'contains', value: '' };
    case 'pkRange':
      return { kind: 'pkRange', minPkM: 0, maxPkM: 100 };
  }
}

function collectSuggestions(trees: Record<ModelId, SpatialTree>): { classes: string[]; storeys: string[] } {
  const classSet = new Set<string>();
  const storeySet = new Set<string>();
  const visit = (node: SpatialNode) => {
    if (node.type === 'IfcBuildingStorey' && node.name?.trim()) {
      storeySet.add(node.name.trim());
    }
    if (node.elements) {
      for (const el of node.elements) {
        if (el.type) classSet.add(el.type);
      }
    }
    if (node.children) {
      for (const child of node.children) visit(child);
    }
  };
  for (const tree of Object.values(trees)) {
    if (tree?.root) visit(tree.root);
    if (tree?.unassigned) {
      for (const el of tree.unassigned) {
        if (el.type) classSet.add(el.type);
      }
    }
  }
  return {
    classes: [...classSet].sort((a, b) => a.localeCompare(b)),
    storeys: [...storeySet].sort((a, b) => a.localeCompare(b))
  };
}

export const SearchPanel: Component<SearchPanelProps> = (props) => {
  const [panelMode, setPanelMode] = createSignal<'search' | 'sets'>('search');

  // --- Quick Search state ---
  const [field, setField] = createSignal<ElementQuery['field']>('any');
  const [text, setText] = createSignal('');
  const [propertyName, setPropertyName] = createSignal('');
  const [results, setResults] = createSignal<Results | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let latest = 0;

  // --- F6 Smart Selection Sets state ---
  const setsState = useStore(selectionSetsStore);
  const alignmentState = useStore(alignmentStore);
  const [cacheRev, setCacheRev] = createSignal(0);
  const [selSetBusy, setSelSetBusy] = createSignal(false);
  const [selSetError, setSelSetError] = createSignal<string | null>(null);
  const [formOpen, setFormOpen] = createSignal(false);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [draftName, setDraftName] = createSignal('');
  const [draftColor, setDraftColor] = createSignal(SELECTION_SET_COLORS[0]);
  const [draftLogic, setDraftLogic] = createSignal<SelectionLogic>('all');
  const [draftCriteria, setDraftCriteria] = createSignal<SelectionCriterion[]>([
    defaultCriterionForKind('class')
  ]);

  const readyModels = createMemo(() => props.models.filter((m) => m.status === 'ready'));
  const modelIds = createMemo(() => props.models.map((model) => model.id));
  const modelKey = createMemo(() => modelIds().join('|'));
  // Selection sets also depend on the LandXML alignments (PK ranges) and on each model's tree,
  // which an in-place F5 round trip replaces: any change there makes cached matches stale.
  const treeIds = new WeakMap<object, number>();
  let nextTreeId = 1;
  const treeIdentity = (tree: object | undefined): number => {
    if (!tree) return 0;
    let id = treeIds.get(tree);
    if (id === undefined) {
      id = nextTreeId++;
      treeIds.set(tree, id);
    }
    return id;
  };
  const matchInputsKey = createMemo(() => {
    const st = alignmentState();
    const trees = modelIds()
      .map((id) => `${id}:${treeIdentity(props.spatialTrees[id])}`)
      .join('|');
    const aligns = st.entries.map((e) => e.id).join('|');
    return `${trees}#${aligns}#${st.activeId ?? ''}`;
  });
  const suggestions = createMemo(() => collectSuggestions(props.spatialTrees));
  const alignmentEntries = () => alignmentState().entries;
  const activeAlignmentName = createMemo(() => {
    const st = alignmentState();
    return (st.entries.find((e) => e.id === st.activeId) ?? st.entries[0])?.alignment.name;
  });

  const draft = (): ElementQuery =>
    field() === 'property' && propertyName().trim()
      ? { field: field(), text: text(), propertyName: propertyName() }
      : { field: field(), text: text() };

  const run = (query: ElementQuery) => {
    const ticket = ++latest;
    setBusy(true);
    setError(null);
    searchModels(props.kernel, modelIds(), query)
      .then(({ matches, failed }) => {
        if (ticket === latest) setResults({ query, matches, failed });
      })
      .catch((reason: unknown) => {
        if (ticket === latest) setError(reason instanceof Error ? reason.message : String(reason));
      })
      .finally(() => {
        if (ticket === latest) setBusy(false);
      });
  };

  // A model loaded or removed changes what the last search and cached selection sets find.
  createEffect(
    on(
      modelKey,
      () => {
        selectionSetsStore.clearCachedMatches();
        setCacheRev((n) => n + 1);
        const lastQuery = results()?.query;
        if (lastQuery) run(lastQuery);
      },
      { defer: true }
    )
  );

  createEffect(
    on(
      matchInputsKey,
      () => {
        selectionSetsStore.clearCachedMatches();
        setCacheRev((n) => n + 1);
      },
      { defer: true }
    )
  );

  const labels = createMemo(() => {
    const byModel = new Map<ModelId, ReturnType<typeof elementLabels>>();
    for (const modelId of modelIds()) byModel.set(modelId, elementLabels(props.spatialTrees[modelId]));
    return byModel;
  });

  const rows = createMemo(() => {
    const r = results();
    if (!r) return [];
    const out: ElementRef[] = [];
    for (const modelId of modelIds()) {
      for (const expressId of r.matches[modelId] ?? []) {
        if (out.length >= MAX_ROWS) return out;
        out.push({ modelId, expressId });
      }
    }
    return out;
  });

  const total = createMemo(() => {
    const r = results();
    return r ? Object.values(r.matches).reduce((sum, ids) => sum + ids.length, 0) : 0;
  });

  const target = (): DisplayTarget | null => {
    const r = results();
    return r && total() > 0 ? { by: 'search', label: describeQuery(r.query), matches: r.matches } : null;
  };

  // A memo, so the field names follow a language switch.
  const searchFields = createMemo(() => getSearchFields());
  const fileName = (modelId: ModelId) => props.models.find((model) => model.id === modelId)?.fileName ?? modelId;

  // --- F6 helpers ---
  const savedSets = () => setsState().sets;
  const activeSetId = () => setsState().activeSetId;
  const activeSet = createMemo(() => savedSets().find((s) => s.id === activeSetId()) ?? null);

  const getCached = (id: string): SelectionSetMatches | undefined => {
    void cacheRev();
    return selectionSetsStore.getCachedMatches(id);
  };

  const evalSet = async (set: SelectionSet, force = false): Promise<SelectionSetMatches | null> => {
    if (readyModels().length === 0) return null;
    if (!force) {
      const cached = selectionSetsStore.getCachedMatches(set.id);
      if (cached) return cached;
    }
    setSelSetBusy(true);
    setSelSetError(null);
    try {
      const res = await evaluateSelectionSet(set, {
        models: readyModels(),
        spatialTrees: props.spatialTrees,
        kernel: props.kernel,
        alignments: alignmentEntries().map((e) => e.alignment),
        activeAlignmentName: activeAlignmentName()
      });
      selectionSetsStore.setCachedMatches(set.id, res);
      setCacheRev((n) => n + 1);
      return res;
    } catch (err) {
      setSelSetError(err instanceof Error ? err.message : t('selectionSets.errorFallback'));
      return null;
    } finally {
      setSelSetBusy(false);
    }
  };

  const handleEvaluateSet = async (set: SelectionSet) => {
    selectionSetsStore.setActiveSetId(set.id);
    await evalSet(set, true);
  };

  const handleIsolateSet = async (set: SelectionSet) => {
    selectionSetsStore.setActiveSetId(set.id);
    const res = await evalSet(set);
    if (res && res.totalCount > 0) {
      props.onIsolate({ by: 'search', label: set.name, matches: res.matches });
    }
  };

  const handleHideSet = async (set: SelectionSet) => {
    selectionSetsStore.setActiveSetId(set.id);
    const res = await evalSet(set);
    if (res && res.totalCount > 0) {
      props.onHide({ by: 'search', label: set.name, matches: res.matches });
    }
  };

  const handleColorOneSet = async (set: SelectionSet) => {
    if (!props.onApplyColorScheme) return;
    selectionSetsStore.setActiveSetId(set.id);
    const res = await evalSet(set);
    if (!res) return;
    const scheme = buildSelectionSetColorScheme([{ set, result: res }]);
    props.onApplyColorScheme(scheme);
  };

  const handleColorAllSets = async () => {
    if (!props.onApplyColorScheme || readyModels().length === 0) return;
    const evaluated: { set: SelectionSet; result: SelectionSetMatches }[] = [];
    for (const set of savedSets()) {
      const res = await evalSet(set);
      if (res) evaluated.push({ set, result: res });
    }
    const scheme = buildSelectionSetColorScheme(evaluated);
    props.onApplyColorScheme(scheme);
  };

  const openNewForm = () => {
    const nextColor = SELECTION_SET_COLORS[savedSets().length % SELECTION_SET_COLORS.length];
    setEditingId(null);
    setDraftName('');
    setDraftColor(nextColor);
    setDraftLogic('all');
    setDraftCriteria([defaultCriterionForKind('class')]);
    setSelSetError(null);
    setFormOpen(true);
  };

  const openEditForm = (set: SelectionSet) => {
    setEditingId(set.id);
    setDraftName(set.name);
    setDraftColor(set.colorHex);
    setDraftLogic(set.logic);
    setDraftCriteria(
      set.criteria.length > 0 ? set.criteria.map((c) => ({ ...c })) : [defaultCriterionForKind('class')]
    );
    setSelSetError(null);
    setFormOpen(true);
  };

  const updateCriterionAt = (index: number, next: SelectionCriterion) => {
    setDraftCriteria((prev) => prev.map((item, i) => (i === index ? next : item)));
  };

  const removeCriterionAt = (index: number) => {
    setDraftCriteria((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  };

  const canSaveDraft = createMemo(
    () => draftName().trim().length > 0 && draftCriteria().some(isActiveCriterion)
  );

  const handleSaveDraft = (event: SubmitEvent) => {
    event.preventDefault();
    if (!canSaveDraft()) return;
    const activeCriteria = draftCriteria().filter(isActiveCriterion);
    const editTarget = editingId();
    let saved: SelectionSet | null;
    if (editTarget) {
      saved = selectionSetsStore.updateSet(editTarget, {
        name: draftName(),
        colorHex: draftColor(),
        logic: draftLogic(),
        criteria: activeCriteria
      });
    } else {
      saved = selectionSetsStore.addSet({
        name: draftName(),
        colorHex: draftColor(),
        logic: draftLogic(),
        criteria: activeCriteria
      });
    }
    setCacheRev((n) => n + 1);
    setFormOpen(false);
    setEditingId(null);
    if (saved && readyModels().length > 0) {
      void evalSet(saved, true);
    }
  };

  const activeSetResult = createMemo(() => {
    const active = activeSet();
    if (!active) return null;
    return getCached(active.id) ?? null;
  });

  const activeSetRows = createMemo(() => {
    const res = activeSetResult();
    if (!res) return [];
    const out: ElementRef[] = [];
    for (const modelId of modelIds()) {
      for (const expressId of res.matches[modelId] ?? []) {
        if (out.length >= MAX_ROWS) return out;
        out.push({ modelId, expressId });
      }
    }
    return out;
  });

  return (
    <div class="search-panel">
      <div class="search-mode-bar" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={panelMode() === 'search'}
          class={`search-mode-btn ${panelMode() === 'search' ? 'active' : ''}`}
          data-testid="search-tab-quick"
          onClick={() => setPanelMode('search')}
        >
          {t('search.tabQuick')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={panelMode() === 'sets'}
          class={`search-mode-btn ${panelMode() === 'sets' ? 'active' : ''}`}
          data-testid="search-tab-sets"
          onClick={() => setPanelMode('sets')}
        >
          {savedSets().length > 0
            ? t('search.tabSetsCount', { count: savedSets().length })
            : t('search.tabSets')}
        </button>
      </div>

      <Show when={panelMode() === 'search'}>
        <Show
          when={props.models.length > 0}
          fallback={
            <div style={{ padding: '24px 12px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '12px' }}>
              {t('search.emptyModels')}
            </div>
          }
        >
          <form
            class="search-form"
            onSubmit={(event) => {
              event.preventDefault();
              const q = draft();
              if (isSearchable(q)) run(q);
            }}
          >
            <select
              class="select search-field"
              value={field()}
              onChange={(event) => setField(event.currentTarget.value as ElementQuery['field'])}
              title={t('search.fieldTitle')}
            >
              <For each={searchFields()}>
                {(item) => <option value={item.field}>{item.label}</option>}
              </For>
            </select>
            <Show when={field() === 'property'}>
              <input
                class="input search-property-name"
                value={propertyName()}
                onInput={(event) => setPropertyName(event.currentTarget.value)}
                onChange={(event) => setPropertyName(event.currentTarget.value)}
                placeholder={t('search.propertyPlaceholder')}
                title={t('search.propertyTitle')}
              />
            </Show>
            <div class="search-row">
              <input
                class="input search-text"
                value={text()}
                onInput={(event) => setText(event.currentTarget.value)}
                onChange={(event) => setText(event.currentTarget.value)}
                placeholder={
                  field() === 'globalId' ? t('search.globalIdPlaceholder') : t('search.textPlaceholder')
                }
                title={t('search.textPlaceholder')}
              />
              <button
                type="submit"
                class="btn btn-primary btn-icon search-submit"
                disabled={!isSearchable(draft()) || busy()}
                title={t('search.submitTitle')}
              >
                <Search size={14} />
              </button>
            </div>
          </form>

          <Show when={busy()}>
            <div class="search-busy">{t('search.busy')}</div>
          </Show>
          <Show when={error()}>
            <div class="search-error">{error()}</div>
          </Show>

          <Show when={results()}>
            {(res) => (
              <>
                <div class="search-summary">
                  <span class="search-count">{t('search.resultCount', { count: total() })}</span>
                  <button
                    type="button"
                    class="btn btn-ghost btn-icon search-isolate"
                    disabled={!target()}
                    onClick={() => {
                      const tgt = target();
                      if (tgt) props.onIsolate(tgt);
                    }}
                    title={t('search.isolateResultsTitle')}
                  >
                    <Focus size={14} />
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-icon search-hide"
                    disabled={!target()}
                    onClick={() => {
                      const tgt = target();
                      if (tgt) props.onHide(tgt);
                    }}
                    title={t('search.hideResultsTitle')}
                  >
                    <EyeOff size={14} />
                  </button>
                </div>
                <Show when={res().failed.length > 0}>
                  <div class="search-error">
                    {t('search.failedModels', { models: res().failed.map(fileName).join(', ') })}
                  </div>
                </Show>
                <div class="search-results">
                  <For each={rows()}>
                    {(ref) => {
                      const label = () => labels().get(ref.modelId)?.get(ref.expressId);
                      const selected = () =>
                        props.selectedRef?.modelId === ref.modelId && props.selectedRef.expressId === ref.expressId;
                      return (
                        <div
                          class={`search-result ${selected() ? 'selected' : ''}`}
                          data-model-id={ref.modelId}
                          data-express-id={ref.expressId}
                          onClick={() => props.onSelectElement(ref)}
                          title={props.models.length > 1 ? fileName(ref.modelId) : undefined}
                        >
                          <Box size={11} />
                          <span class="search-result-type">{label()?.type ?? `#${ref.expressId}`}</span>
                          <span class="search-result-name">{label()?.name ?? `#${ref.expressId}`}</span>
                        </div>
                      );
                    }}
                  </For>
                  <Show when={total() > rows().length}>
                    <div class="search-more">{t('search.moreResults', { count: total() - rows().length })}</div>
                  </Show>
                </div>
              </>
            )}
          </Show>
        </Show>
      </Show>

      <Show when={panelMode() === 'sets'}>
        <div class="selset-section" data-testid="selection-sets-panel">
          <Show when={setsState().notSaved}>
            <p class="session-not-saved" role="status" data-testid="selset-not-saved">
              <AlertTriangle size={14} />
              <span>{t('selectionSets.notSaved')}</span>
            </p>
          </Show>
          <div class="selset-toolbar">
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="selset-new-btn"
              onClick={openNewForm}
              title={t('selectionSets.newTitle')}
            >
              <Plus size={12} />
              <span>{t('selectionSets.newBtn')}</span>
            </button>
            <Show when={savedSets().length > 0 && props.onApplyColorScheme}>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="selset-color-all-btn"
                disabled={selSetBusy() || readyModels().length === 0}
                onClick={() => void handleColorAllSets()}
                title={t('selectionSets.colorAllTitle')}
              >
                <Palette size={12} />
                <span>{t('selectionSets.colorAllBtn')}</span>
              </button>
            </Show>
            <Show when={props.colorOverrideActive && props.onClearColorScheme}>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                data-testid="selset-clear-color-btn"
                onClick={() => props.onClearColorScheme?.()}
                title={t('selectionSets.clearColorsTitle')}
              >
                <X size={12} />
                <span>{t('selectionSets.clearColorsBtn')}</span>
              </button>
            </Show>
          </div>

          <datalist id="selset-class-suggestions">
            <For each={suggestions().classes}>{(c) => <option value={c} />}</For>
          </datalist>
          <datalist id="selset-storey-suggestions">
            <For each={suggestions().storeys}>{(s) => <option value={s} />}</For>
          </datalist>

          <Show when={formOpen()}>
            <form class="selset-form" onSubmit={handleSaveDraft} data-testid="selset-form">
              <div class="selset-form-header">
                <span>{editingId() ? t('selectionSets.formTitleEdit') : t('selectionSets.formTitleNew')}</span>
                <button
                  type="button"
                  class="btn btn-ghost btn-icon"
                  onClick={() => setFormOpen(false)}
                  title={t('selectionSets.cancelBtn')}
                >
                  <X size={12} />
                </button>
              </div>

              <label class="selset-field">
                <span class="selset-label">{t('selectionSets.nameLabel')}</span>
                <input
                  class="input"
                  data-testid="selset-name-input"
                  value={draftName()}
                  onInput={(e) => setDraftName(e.currentTarget.value)}
                  onChange={(e) => setDraftName(e.currentTarget.value)}
                  placeholder={t('selectionSets.namePlaceholder')}
                />
              </label>

              <div class="selset-field">
                <span class="selset-label">{t('selectionSets.colorLabel')}</span>
                <div class="selset-swatches">
                  <For each={SELECTION_SET_COLORS}>
                    {(hex) => (
                      <button
                        type="button"
                        class={`selset-swatch ${draftColor() === hex ? 'selected' : ''}`}
                        style={{ 'background-color': hex }}
                        aria-pressed={draftColor() === hex}
                        title={t('selectionSets.colorSwatchTitle', { hex })}
                        onClick={() => setDraftColor(hex)}
                      />
                    )}
                  </For>
                </div>
              </div>

              <label class="selset-field">
                <span class="selset-label">{t('selectionSets.logicLabel')}</span>
                <select
                  class="select"
                  data-testid="selset-logic-select"
                  value={draftLogic()}
                  onChange={(e) => setDraftLogic(e.currentTarget.value as SelectionLogic)}
                >
                  <option value="all">{t('selectionSets.logicAll')}</option>
                  <option value="any">{t('selectionSets.logicAny')}</option>
                </select>
              </label>

              <div class="selset-criteria-block">
                <div class="selset-criteria-header">
                  <span class="selset-label">
                    {t('selectionSets.criteriaHeading', { count: draftCriteria().length })}
                  </span>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="selset-add-criterion-btn"
                    onClick={() =>
                      setDraftCriteria((prev) => [...prev, defaultCriterionForKind('class')])
                    }
                  >
                    <Plus size={11} />
                    <span>{t('selectionSets.addCriterionBtn')}</span>
                  </button>
                </div>

                <Index each={draftCriteria()}>
                  {(criterion, index) => (
                    <div class="selset-criterion-row" data-criterion-index={index}>
                      <div class="selset-criterion-top">
                        <select
                          class="select selset-criterion-kind"
                          value={criterion().kind}
                          title={t('selectionSets.kindTitle')}
                          onChange={(e) =>
                            updateCriterionAt(
                              index,
                              defaultCriterionForKind(e.currentTarget.value as SelectionCriterion['kind'])
                            )
                          }
                        >
                          <option value="class">{t('selectionSets.kindClass')}</option>
                          <option value="name">{t('selectionSets.kindName')}</option>
                          <option value="storey">{t('selectionSets.kindStorey')}</option>
                          <option value="material">{t('selectionSets.kindMaterial')}</option>
                          <option value="property">{t('selectionSets.kindProperty')}</option>
                          <option value="pkRange">{t('selectionSets.kindPkRange')}</option>
                        </select>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          disabled={draftCriteria().length <= 1}
                          onClick={() => removeCriterionAt(index)}
                          title={t('selectionSets.removeCriterionTitle')}
                        >
                          <X size={12} />
                        </button>
                      </div>

                      <Show when={criterion().kind === 'class'}>
                        <input
                          class="input"
                          list="selset-class-suggestions"
                          value={(criterion() as Extract<SelectionCriterion, { kind: 'class' }>).value}
                          placeholder={t('selectionSets.classPlaceholder')}
                          onInput={(e) =>
                            updateCriterionAt(index, { kind: 'class', value: e.currentTarget.value })
                          }
                          onChange={(e) =>
                            updateCriterionAt(index, { kind: 'class', value: e.currentTarget.value })
                          }
                        />
                      </Show>

                      <Show when={criterion().kind === 'name'}>
                        <input
                          class="input"
                          value={(criterion() as Extract<SelectionCriterion, { kind: 'name' }>).value}
                          placeholder={t('selectionSets.nameValuePlaceholder')}
                          onInput={(e) =>
                            updateCriterionAt(index, { kind: 'name', value: e.currentTarget.value })
                          }
                          onChange={(e) =>
                            updateCriterionAt(index, { kind: 'name', value: e.currentTarget.value })
                          }
                        />
                      </Show>

                      <Show when={criterion().kind === 'storey'}>
                        <input
                          class="input"
                          list="selset-storey-suggestions"
                          value={(criterion() as Extract<SelectionCriterion, { kind: 'storey' }>).value}
                          placeholder={t('selectionSets.storeyPlaceholder')}
                          onInput={(e) =>
                            updateCriterionAt(index, { kind: 'storey', value: e.currentTarget.value })
                          }
                          onChange={(e) =>
                            updateCriterionAt(index, { kind: 'storey', value: e.currentTarget.value })
                          }
                        />
                      </Show>

                      <Show when={criterion().kind === 'material'}>
                        <input
                          class="input"
                          value={(criterion() as Extract<SelectionCriterion, { kind: 'material' }>).value}
                          placeholder={t('selectionSets.materialPlaceholder')}
                          onInput={(e) =>
                            updateCriterionAt(index, { kind: 'material', value: e.currentTarget.value })
                          }
                          onChange={(e) =>
                            updateCriterionAt(index, { kind: 'material', value: e.currentTarget.value })
                          }
                        />
                      </Show>

                      <Show when={criterion().kind === 'property'}>
                        {(() => {
                          const propCrit = () => criterion() as PropertyCriterion;
                          return (
                            <div class="selset-prop-inputs">
                              <input
                                class="input"
                                value={propCrit().propertyName}
                                placeholder={t('selectionSets.propNamePlaceholder')}
                                onInput={(e) =>
                                  updateCriterionAt(index, {
                                    ...propCrit(),
                                    propertyName: e.currentTarget.value
                                  })
                                }
                                onChange={(e) =>
                                  updateCriterionAt(index, {
                                    ...propCrit(),
                                    propertyName: e.currentTarget.value
                                  })
                                }
                              />
                              <select
                                class="select"
                                value={propCrit().operator}
                                title={t('selectionSets.propOpTitle')}
                                onChange={(e) =>
                                  updateCriterionAt(index, {
                                    ...propCrit(),
                                    operator: e.currentTarget.value as SelectionPropertyOperator
                                  })
                                }
                              >
                                <option value="contains">{t('selectionSets.opContains')}</option>
                                <option value="equals">{t('selectionSets.opEquals')}</option>
                                <option value="exists">{t('selectionSets.opExists')}</option>
                                <option value="gt">{t('selectionSets.opGt')}</option>
                                <option value="lt">{t('selectionSets.opLt')}</option>
                              </select>
                              <Show when={propCrit().operator !== 'exists'}>
                                <input
                                  class="input"
                                  value={propCrit().value}
                                  placeholder={t('selectionSets.propValuePlaceholder')}
                                  onInput={(e) =>
                                    updateCriterionAt(index, {
                                      ...propCrit(),
                                      value: e.currentTarget.value
                                    })
                                  }
                                  onChange={(e) =>
                                    updateCriterionAt(index, {
                                      ...propCrit(),
                                      value: e.currentTarget.value
                                    })
                                  }
                                />
                              </Show>
                            </div>
                          );
                        })()}
                      </Show>

                      <Show when={criterion().kind === 'pkRange'}>
                        {(() => {
                          const pkCrit = () => criterion() as PkRangeCriterion;
                          return (
                            <div class="selset-pk-inputs">
                              <div class="selset-pk-pair">
                                <input
                                  type="number"
                                  step="any"
                                  class="input"
                                  value={pkCrit().minPkM}
                                  placeholder={t('selectionSets.pkStartPlaceholder')}
                                  onInput={(e) => {
                                    const n = Number(e.currentTarget.value);
                                    if (Number.isFinite(n)) {
                                      updateCriterionAt(index, { ...pkCrit(), minPkM: n });
                                    }
                                  }}
                                />
                                <input
                                  type="number"
                                  step="any"
                                  class="input"
                                  value={pkCrit().maxPkM}
                                  placeholder={t('selectionSets.pkEndPlaceholder')}
                                  onInput={(e) => {
                                    const n = Number(e.currentTarget.value);
                                    if (Number.isFinite(n)) {
                                      updateCriterionAt(index, { ...pkCrit(), maxPkM: n });
                                    }
                                  }}
                                />
                              </div>
                              <Show
                                when={alignmentEntries().length > 0}
                                fallback={<div class="selset-hint">{t('selectionSets.pkNoAlignmentHint')}</div>}
                              >
                                <select
                                  class="select"
                                  value={pkCrit().alignmentName ?? ''}
                                  title={t('selectionSets.pkAlignmentTitle')}
                                  onChange={(e) =>
                                    updateCriterionAt(index, {
                                      ...pkCrit(),
                                      alignmentName: e.currentTarget.value || undefined
                                    })
                                  }
                                >
                                  <option value="">{t('selectionSets.pkAlignmentActive')}</option>
                                  <For each={alignmentEntries()}>
                                    {(entry) => (
                                      <option value={entry.alignment.name}>{entry.alignment.name}</option>
                                    )}
                                  </For>
                                </select>
                              </Show>
                            </div>
                          );
                        })()}
                      </Show>
                    </div>
                  )}
                </Index>
              </div>

              <Show when={!canSaveDraft()}>
                <div class="selset-hint">{t('selectionSets.saveInvalidHint')}</div>
              </Show>

              <div class="selset-form-actions">
                <button
                  type="submit"
                  class="btn btn-primary btn-xs"
                  data-testid="selset-save-btn"
                  disabled={!canSaveDraft()}
                >
                  {t('selectionSets.saveBtn')}
                </button>
                <button
                  type="button"
                  class="btn btn-ghost btn-xs"
                  data-testid="selset-cancel-btn"
                  onClick={() => setFormOpen(false)}
                >
                  {t('selectionSets.cancelBtn')}
                </button>
              </div>
            </form>
          </Show>

          <Show when={selSetBusy()}>
            <div class="search-busy">{t('selectionSets.evaluating')}</div>
          </Show>
          <Show when={selSetError()}>
            <div class="search-error">{selSetError()}</div>
          </Show>

          <Show
            when={savedSets().length > 0}
            fallback={
              <Show when={!formOpen()}>
                <div class="selset-empty">{t('selectionSets.emptyHint')}</div>
              </Show>
            }
          >
            <div class="selset-list">
              <For each={savedSets()}>
                {(set) => {
                  const cached = () => getCached(set.id);
                  const isActive = () => activeSetId() === set.id;
                  return (
                    <div
                      class={`selset-card ${isActive() ? 'active' : ''}`}
                      data-selset-id={set.id}
                      onClick={() => selectionSetsStore.setActiveSetId(set.id)}
                    >
                      <div class="selset-card-top">
                        <span class="selset-dot" style={{ 'background-color': set.colorHex }} />
                        <span class="selset-card-name" title={set.name}>
                          {set.name}
                        </span>
                        <span class="selset-card-count tabular-nums">
                          {cached()
                            ? t('selectionSets.matchCount', { count: cached()!.totalCount })
                            : t('selectionSets.notEvaluated')}
                        </span>
                      </div>

                      <div class="selset-chips">
                        <Show when={set.criteria.length > 1}>
                          <span class="selset-logic-badge">
                            {set.logic === 'all'
                              ? t('selectionSets.logicBadgeAll')
                              : t('selectionSets.logicBadgeAny')}
                          </span>
                        </Show>
                        <For each={set.criteria}>
                          {(c) => <span class="selset-chip">{formatCriterionChip(c)}</span>}
                        </For>
                      </div>

                      <div class="selset-card-actions" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          data-testid="selset-eval-btn"
                          disabled={selSetBusy() || readyModels().length === 0}
                          onClick={() => void handleEvaluateSet(set)}
                          title={t('selectionSets.evaluateTitle')}
                        >
                          <Play size={12} />
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          data-testid="selset-isolate-btn"
                          disabled={selSetBusy() || readyModels().length === 0}
                          onClick={() => void handleIsolateSet(set)}
                          title={t('selectionSets.isolateTitle', { name: set.name })}
                        >
                          <Focus size={12} />
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          data-testid="selset-hide-btn"
                          disabled={selSetBusy() || readyModels().length === 0}
                          onClick={() => void handleHideSet(set)}
                          title={t('selectionSets.hideTitle', { name: set.name })}
                        >
                          <EyeOff size={12} />
                        </button>
                        <Show when={props.onApplyColorScheme}>
                          <button
                            type="button"
                            class="btn btn-ghost btn-icon"
                            data-testid="selset-color-btn"
                            disabled={selSetBusy() || readyModels().length === 0}
                            onClick={() => void handleColorOneSet(set)}
                            title={t('selectionSets.colorOneTitle', { name: set.name })}
                          >
                            <Palette size={12} />
                          </button>
                        </Show>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          data-testid="selset-edit-btn"
                          onClick={() => openEditForm(set)}
                          title={t('selectionSets.editTitle', { name: set.name })}
                        >
                          <Sliders size={12} />
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          data-testid="selset-delete-btn"
                          onClick={() => {
                            selectionSetsStore.removeSet(set.id);
                            setCacheRev((n) => n + 1);
                          }}
                          title={t('selectionSets.deleteTitle', { name: set.name })}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>

          <Show when={activeSet() && activeSetResult()}>
            {(_) => (
              <div class="selset-results">
                <div class="search-summary">
                  <span class="search-count">
                    {t('selectionSets.activeResultsHeader', {
                      name: activeSet()!.name,
                      count: t('selectionSets.matchCount', { count: activeSetResult()!.totalCount })
                    })}
                  </span>
                </div>
                <Show
                  when={activeSetRows().length > 0}
                  fallback={<div class="selset-hint">{t('selectionSets.noMatches')}</div>}
                >
                  <div class="search-results">
                    <For each={activeSetRows()}>
                      {(ref) => {
                        const label = () => labels().get(ref.modelId)?.get(ref.expressId);
                        const selected = () =>
                          props.selectedRef?.modelId === ref.modelId &&
                          props.selectedRef.expressId === ref.expressId;
                        return (
                          <div
                            class={`search-result ${selected() ? 'selected' : ''}`}
                            data-model-id={ref.modelId}
                            data-express-id={ref.expressId}
                            onClick={() => props.onSelectElement(ref)}
                            title={props.models.length > 1 ? fileName(ref.modelId) : undefined}
                          >
                            <Box size={11} />
                            <span class="search-result-type">{label()?.type ?? `#${ref.expressId}`}</span>
                            <span class="search-result-name">{label()?.name ?? `#${ref.expressId}`}</span>
                          </div>
                        );
                      }}
                    </For>
                    <Show when={activeSetResult()!.totalCount > activeSetRows().length}>
                      <div class="search-more">
                        {t('search.moreResults', {
                          count: activeSetResult()!.totalCount - activeSetRows().length
                        })}
                      </div>
                    </Show>
                  </div>
                </Show>
              </div>
            )}
          </Show>
        </div>
      </Show>
    </div>
  );
};
