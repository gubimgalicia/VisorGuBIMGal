import { createEffect, createMemo, createSignal, For, on, Show, type Component } from 'solid-js';
import { Search, Box, Focus, EyeOff } from './icons';
import type { ElementQuery, KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { DisplayTarget } from '../viewer/displayRule';
import {
  getSearchFields,
  describeQuery,
  elementLabels,
  isSearchable,
  searchModels
} from '../viewer/search';
import { t } from '../i18n';

interface SearchPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: Pick<KernelPort, 'findElements'>;
  selectedRef: ElementRef | null;
  onSelectElement: (ref: ElementRef) => void;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
}

/** Rows listed; the count and the isolate and hide actions cover every match. */
const MAX_ROWS = 200;

interface Results {
  query: ElementQuery;
  matches: Record<ModelId, number[]>;
  failed: ModelId[];
}

export const SearchPanel: Component<SearchPanelProps> = (props) => {
  const [field, setField] = createSignal<ElementQuery['field']>('any');
  const [text, setText] = createSignal('');
  const [propertyName, setPropertyName] = createSignal('');
  const [results, setResults] = createSignal<Results | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let latest = 0;

  const modelIds = createMemo(() => props.models.map((model) => model.id));
  const modelKey = createMemo(() => modelIds().join('|'));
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

  // A model loaded or removed changes what the last search finds.
  createEffect(
    on(
      modelKey,
      () => {
        const lastQuery = results()?.query;
        if (lastQuery) run(lastQuery);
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

  const searchFields = getSearchFields();
  const fileName = (modelId: ModelId) => props.models.find((model) => model.id === modelId)?.fileName ?? modelId;

  return (
    <Show
      when={props.models.length > 0}
      fallback={
        <div style={{ padding: '24px 12px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '12px' }}>
          {t('search.emptyModels')}
        </div>
      }
    >
      <div class="search-panel">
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
            <For each={searchFields}>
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
      </div>
    </Show>
  );
};
