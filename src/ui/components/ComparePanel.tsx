import { createEffect, createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { ChevronDown, ChevronRight, GitCompareArrows, X } from './icons';
import type { ElementChange } from '../../domain/compare/modelDiff';
import type { KernelPort } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { ColorSchemeResult } from '../viewer/colorByProperty';
import {
  buildCompareView,
  CHANGE_KIND_ORDER,
  COMPARE_STATUS_HEX,
  defaultComparePair,
  type CompareCategory,
  type CompareEntry,
  type CompareResultView
} from '../viewer/compareView';
import { t } from '../i18n';

interface ComparePanelProps {
  models: ModelRecord[];
  kernel: Pick<KernelPort, 'getElementSnapshots'>;
  selectedRef: ElementRef | null;
  onSelectAndFrame: (ref: ElementRef) => void;
  onApplyCompareColors: (scheme: ColorSchemeResult) => void;
  onClearCompareColors: () => void;
}

const MAX_GROUP_ROWS = 200;

function categoryLabel(category: CompareCategory): string {
  switch (category) {
    case 'added':
      return t('compare.statusAdded');
    case 'removed':
      return t('compare.statusRemoved');
    case 'changed':
      return t('compare.statusChanged');
  }
}

function changeKindLabel(kind: ElementChange): string {
  switch (kind) {
    case 'type':
      return t('compare.changeKindType');
    case 'name':
      return t('compare.changeKindName');
    case 'properties':
      return t('compare.changeKindProperties');
    case 'geometry':
      return t('compare.changeKindGeometry');
  }
}

export const ComparePanel: Component<ComparePanelProps> = (props) => {
  const readyModels = createMemo(() => props.models.filter((m) => m.status === 'ready'));
  const [beforeId, setBeforeId] = createSignal<ModelId>('');
  const [afterId, setAfterId] = createSignal<ModelId>('');
  const [result, setResult] = createSignal<CompareResultView | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [openGroups, setOpenGroups] = createSignal<Record<CompareCategory, boolean>>({
    added: true,
    removed: true,
    changed: true
  });
  let latestRun = 0;

  // Keep selected models valid as models are added or removed.
  createEffect(() => {
    const next = defaultComparePair(props.models, beforeId(), afterId());
    if (next.beforeId !== beforeId()) setBeforeId(next.beforeId);
    if (next.afterId !== afterId()) setAfterId(next.afterId);
  });

  // Clear the active comparison if either compared model is removed.
  createEffect(() => {
    const res = result();
    if (!res) return;
    const ready = readyModels();
    const hasBefore = ready.some((m) => m.id === res.beforeModelId);
    const hasAfter = ready.some((m) => m.id === res.afterModelId);
    if (!hasBefore || !hasAfter) {
      setResult(null);
      props.onClearCompareColors();
    }
  });

  const modelName = (id: ModelId) => props.models.find((m) => m.id === id)?.fileName ?? id;

  const handleRun = async (event: SubmitEvent) => {
    event.preventDefault();
    const bId = beforeId();
    const aId = afterId();
    if (!bId || !aId || bId === aId) return;
    const ticket = ++latestRun;
    setBusy(true);
    setError(null);
    try {
      const [beforeSnapshots, afterSnapshots] = await Promise.all([
        props.kernel.getElementSnapshots(bId),
        props.kernel.getElementSnapshots(aId)
      ]);
      if (ticket !== latestRun) return;
      const view = buildCompareView(bId, aId, beforeSnapshots, afterSnapshots, {
        added: t('compare.statusAdded'),
        removed: t('compare.statusRemoved'),
        changed: t('compare.statusChanged'),
        unchanged: t('compare.statusUnchanged')
      });
      setResult(view);
      setOpenGroups({ added: true, removed: true, changed: true });
      props.onApplyCompareColors(view.colorScheme);
    } catch (err) {
      if (ticket !== latestRun) return;
      setError(err instanceof Error ? err.message : t('compare.errorFallback'));
    } finally {
      if (ticket === latestRun) setBusy(false);
    }
  };

  const handleClear = () => {
    latestRun++;
    setResult(null);
    setError(null);
    props.onClearCompareColors();
  };

  const toggleGroup = (category: CompareCategory) => {
    setOpenGroups((prev) => ({ ...prev, [category]: !prev[category] }));
  };

  const entryTooltip = (entry: CompareEntry): string => {
    const name = modelName(entry.ref.modelId);
    return entry.category === 'removed'
      ? t('compare.entryTitleBefore', { modelName: name })
      : t('compare.entryTitleAfter', { modelName: name });
  };

  const sameModel = () => beforeId() !== '' && beforeId() === afterId();

  return (
    <Show
      when={readyModels().length >= 2}
      fallback={<div class="compare-empty">{t('compare.needTwoModels')}</div>}
    >
      <div class="compare-panel">
        <form class="compare-form" onSubmit={(e) => void handleRun(e)}>
          <label class="compare-field">
            <span class="compare-label">{t('compare.beforeLabel')}</span>
            <select
              class="select compare-before-select"
              value={beforeId()}
              onChange={(e) => setBeforeId(e.currentTarget.value)}
              title={t('compare.beforeTitle')}
            >
              <For each={readyModels()}>
                {(model) => <option value={model.id}>{model.fileName}</option>}
              </For>
            </select>
          </label>

          <label class="compare-field">
            <span class="compare-label">{t('compare.afterLabel')}</span>
            <select
              class="select compare-after-select"
              value={afterId()}
              onChange={(e) => setAfterId(e.currentTarget.value)}
              title={t('compare.afterTitle')}
            >
              <For each={readyModels()}>
                {(model) => <option value={model.id}>{model.fileName}</option>}
              </For>
            </select>
          </label>

          <Show when={sameModel()}>
            <div class="compare-hint">{t('compare.sameModelHint')}</div>
          </Show>

          <div class="compare-actions">
            <button
              type="submit"
              class="btn btn-primary compare-run-btn"
              style={{ flex: 1, 'justify-content': 'center' }}
              disabled={busy() || !beforeId() || !afterId() || sameModel()}
            >
              <GitCompareArrows size={14} />
              <span>{busy() ? t('compare.running') : t('compare.runBtn')}</span>
            </button>
            <Show when={result()}>
              <button
                type="button"
                class="btn btn-secondary compare-clear-btn"
                onClick={handleClear}
                title={t('compare.clearTitle')}
              >
                <X size={14} />
                <span>{t('compare.clearBtn')}</span>
              </button>
            </Show>
          </div>
        </form>

        <Show when={error()}>
          <div class="compare-error">{error()}</div>
        </Show>

        <Show when={result()}>
          {(res) => (
            <>
              <div class="compare-summary">
                <div class="compare-counts">
                  <span class="compare-count-pill compare-count-added" data-count={res().counts.added}>
                    <span class="compare-dot" style={{ 'background-color': COMPARE_STATUS_HEX.added }} />
                    <span>{t('compare.addedCount', { count: res().counts.added })}</span>
                  </span>
                  <span class="compare-count-pill compare-count-removed" data-count={res().counts.removed}>
                    <span class="compare-dot" style={{ 'background-color': COMPARE_STATUS_HEX.removed }} />
                    <span>{t('compare.removedCount', { count: res().counts.removed })}</span>
                  </span>
                  <span class="compare-count-pill compare-count-changed" data-count={res().counts.changed}>
                    <span class="compare-dot" style={{ 'background-color': COMPARE_STATUS_HEX.changed }} />
                    <span>{t('compare.changedCount', { count: res().counts.changed })}</span>
                  </span>
                  <span class="compare-count-pill compare-count-unchanged" data-count={res().counts.unchanged}>
                    <span class="compare-dot" style={{ 'background-color': COMPARE_STATUS_HEX.unchanged }} />
                    <span>{t('compare.unchangedCount', { count: res().counts.unchanged })}</span>
                  </span>
                </div>

                <Show when={res().counts.changed > 0}>
                  <div class="compare-change-kinds">
                    <For each={CHANGE_KIND_ORDER}>
                      {(kind) => {
                        const count = () => res().counts.byChangeKind[kind];
                        return (
                          <span
                            class={`compare-kind-badge ${count() === 0 ? 'zero' : ''}`}
                            data-change-kind={kind}
                            data-count={count()}
                          >
                            {t('compare.changeKindCount', { kind: changeKindLabel(kind), count: count() })}
                          </span>
                        );
                      }}
                    </For>
                  </div>
                </Show>

                <Show when={res().counts.duplicates > 0}>
                  <div class="compare-duplicates">
                    {t('compare.duplicatesNote', { count: res().counts.duplicates })}
                  </div>
                </Show>
              </div>

              <Show
                when={
                  !(res().counts.added === 0 && res().counts.removed === 0 && res().counts.changed === 0)
                }
                fallback={<div class="compare-no-diff">{t('compare.noDifferences')}</div>}
              >
                <div class="compare-groups">
                  <For each={res().groups}>
                    {(group) => (
                      <Show when={group.entries.length > 0}>
                        <section class="compare-group" data-category={group.category}>
                          <button
                            type="button"
                            class="compare-group-header"
                            onClick={() => toggleGroup(group.category)}
                          >
                            <Show when={openGroups()[group.category]} fallback={<ChevronRight size={13} />}>
                              <ChevronDown size={13} />
                            </Show>
                            <span
                              class="compare-dot"
                              style={{ 'background-color': COMPARE_STATUS_HEX[group.category] }}
                            />
                            <span class="compare-group-title">
                              {t('compare.groupHeader', {
                                label: categoryLabel(group.category),
                                count: group.entries.length
                              })}
                            </span>
                          </button>

                          <Show when={openGroups()[group.category]}>
                            <ul class="compare-entry-list">
                              <For each={group.entries.slice(0, MAX_GROUP_ROWS)}>
                                {(entry) => {
                                  const isSelected = () =>
                                    props.selectedRef?.modelId === entry.ref.modelId &&
                                    props.selectedRef.expressId === entry.ref.expressId;
                                  return (
                                    <li
                                      class={`compare-entry ${isSelected() ? 'selected' : ''}`}
                                      data-category={entry.category}
                                      data-global-id={entry.globalId}
                                      data-model-id={entry.ref.modelId}
                                      data-express-id={entry.ref.expressId}
                                      title={entryTooltip(entry)}
                                      onClick={() => props.onSelectAndFrame(entry.ref)}
                                    >
                                      <div class="compare-entry-top">
                                        <span class="compare-entry-name">
                                          {entry.name?.trim() || t('compare.unnamed')}
                                        </span>
                                        <span class="compare-entry-meta">
                                          {entry.ifcType} #{entry.ref.expressId}
                                        </span>
                                      </div>
                                      <Show when={entry.category === 'changed'}>
                                        <div class="compare-entry-details">
                                          <div class="compare-entry-tags">
                                            <For each={entry.changes}>
                                              {(kind) => (
                                                <span class="compare-entry-tag" data-kind={kind}>
                                                  {changeKindLabel(kind)}
                                                </span>
                                              )}
                                            </For>
                                          </div>
                                          <Show when={entry.changes.includes('name')}>
                                            <div class="compare-entry-sub">
                                              {t('compare.transitionDetail', {
                                                before: entry.beforeName?.trim() || t('compare.unnamed'),
                                                after: entry.name?.trim() || t('compare.unnamed')
                                              })}
                                            </div>
                                          </Show>
                                          <Show when={entry.changes.includes('type')}>
                                            <div class="compare-entry-sub">
                                              {t('compare.transitionDetail', {
                                                before: entry.beforeIfcType ?? '',
                                                after: entry.ifcType
                                              })}
                                            </div>
                                          </Show>
                                          <Show when={entry.properties.length > 0}>
                                            <div class="compare-entry-sub">
                                              {t('compare.propsChangedCount', { count: entry.properties.length })}
                                            </div>
                                          </Show>
                                        </div>
                                      </Show>
                                    </li>
                                  );
                                }}
                              </For>
                              <Show when={group.entries.length > MAX_GROUP_ROWS}>
                                <li class="compare-more">
                                  {t('common.ellipsisAndMore', {
                                    count: group.entries.length - MAX_GROUP_ROWS
                                  })}
                                </li>
                              </Show>
                            </ul>
                          </Show>
                        </section>
                      </Show>
                    )}
                  </For>
                </div>
              </Show>
            </>
          )}
        </Show>
      </div>
    </Show>
  );
};
