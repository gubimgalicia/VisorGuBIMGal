import { createEffect, createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import { ChevronRight, ChevronDown, Folder, Building, Layers, Box, Focus, EyeOff } from './icons';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { SpatialElement, SpatialNode, SpatialTree } from '../../domain/kernel/KernelPort';
import type { DisplayTarget } from '../viewer/displayRule';
import { t } from '../i18n';

interface SpatialTreePanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  onSelectElement: (ref: ElementRef) => void;
  selectedRef: ElementRef | null;
  onIsolate: (target: DisplayTarget) => void;
  onHide: (target: DisplayTarget) => void;
}

/** Height of every element row. It is fixed so that rows not drawn still take their place. */
const ELEMENT_ROW_PX = 22;
const ROWS_PER_BLOCK = 50;

export const SpatialTreePanel: Component<SpatialTreePanelProps> = (props) => {
  const [expandedNodes, setExpandedNodes] = createSignal<Record<string, boolean>>({ root: true });

  const toggleNode = (nodeKey: string) => {
    setExpandedNodes((prev) => ({ ...prev, [nodeKey]: !prev[nodeKey] }));
  };

  const makeModelKey = (modelId: ModelId) => `model-${modelId}`;

  const ElementRow: Component<{ modelId: ModelId; elem: SpatialElement }> = (rowProps) => {
    const isSelected = () =>
      props.selectedRef?.modelId === rowProps.modelId &&
      props.selectedRef?.expressId === rowProps.elem.expressId;
    const label = () =>
      rowProps.elem.name
        ? t('tree.elementLabelWithName', { id: rowProps.elem.expressId, name: rowProps.elem.name })
        : t('tree.elementLabel', { id: rowProps.elem.expressId });
    return (
      <div
        class="tree-element-row"
        data-testid="tree-element"
        title={label()}
        style={{
          height: `${ELEMENT_ROW_PX}px`,
          background: isSelected() ? 'var(--accent-strong)' : 'transparent',
          color: isSelected() ? 'white' : 'var(--text-secondary)'
        }}
        onClick={() => props.onSelectElement({ modelId: rowProps.modelId, expressId: rowProps.elem.expressId })}
      >
        <Box size={11} />
        <span>{label()}</span>
      </div>
    );
  };

  /**
   * All the elements of a group. A storey may have tens of thousands, so they go in blocks of a
   * known height, and only the blocks in or near the visible part of the panel draw their rows.
   */
  const ElementRows: Component<{ modelId: ModelId; elements: readonly SpatialElement[] }> = (listProps) => {
    let list!: HTMLDivElement;
    const [near, setNear] = createSignal<ReadonlySet<number>>(new Set());
    const starts = createMemo(() =>
      Array.from({ length: Math.ceil(listProps.elements.length / ROWS_PER_BLOCK) }, (_, i) => i * ROWS_PER_BLOCK)
    );
    createEffect(() => {
      if (starts().length === 0) return;
      const observer = new IntersectionObserver(
        (entries) =>
          setNear((prev) => {
            const next = new Set(prev);
            for (const { target, isIntersecting } of entries) {
              const start = Number((target as HTMLElement).dataset.start);
              if (isIntersecting) next.add(start);
              else next.delete(start);
            }
            return next;
          }),
        // The margin only counts from the element that scrolls.
        { root: list.closest('.panel-body'), rootMargin: '400px 0px' }
      );
      for (const block of list.children) observer.observe(block);
      onCleanup(() => observer.disconnect());
    });
    return (
      <div ref={list}>
        <For each={starts()}>
          {(start) => {
            const rows = () => listProps.elements.slice(start, start + ROWS_PER_BLOCK);
            return (
              <div data-start={start} style={{ height: `${rows().length * ELEMENT_ROW_PX}px` }}>
                <Show when={near().has(start)}>
                  <For each={rows()}>{(elem) => <ElementRow modelId={listProps.modelId} elem={elem} />}</For>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    );
  };

  const SpatialNodeBranch: Component<{ modelId: ModelId; node: SpatialNode }> = (branchProps) => {
    const nodeKey = () => `${branchProps.modelId}-node-${branchProps.node.expressId}`;
    const isExpanded = () => !!expandedNodes()[nodeKey()];
    const label = () => branchProps.node.name || t('tree.storeyFallback', { id: branchProps.node.expressId });
    const target = (): DisplayTarget => ({
      by: 'spatial',
      modelId: branchProps.modelId,
      expressId: branchProps.node.expressId,
      name: label()
    });

    return (
      <div style={{ 'margin-top': '4px' }}>
        <div
          class="tree-spatial-row"
          style={{
            display: 'flex',
            'align-items': 'center',
            gap: '6px',
            cursor: 'pointer',
            color: 'var(--text-muted)'
          }}
          onClick={() => toggleNode(nodeKey())}
        >
          <Show when={isExpanded()} fallback={<ChevronRight size={12} />}>
            <ChevronDown size={12} />
          </Show>
          <Layers size={13} color="#10b981" />
          <span class="tree-spatial-label">
            {t('tree.spatialCount', { label: label(), count: branchProps.node.elements.length })}
          </span>
          <button
            type="button"
            class="tree-spatial-action tree-isolate"
            onClick={(event) => {
              event.stopPropagation();
              props.onIsolate(target());
            }}
            title={t('common.isolate')}
          >
            <Focus size={12} />
          </button>
          <button
            type="button"
            class="tree-spatial-action tree-hide"
            onClick={(event) => {
              event.stopPropagation();
              props.onHide(target());
            }}
            title={t('common.hide')}
          >
            <EyeOff size={12} />
          </button>
        </div>

        <Show when={isExpanded()}>
          <div style={{ 'padding-left': '18px', 'margin-top': '2px' }}>
            <For each={branchProps.node.children}>
              {(child) => <SpatialNodeBranch modelId={branchProps.modelId} node={child} />}
            </For>
            <ElementRows modelId={branchProps.modelId} elements={branchProps.node.elements} />
          </div>
        </Show>
      </div>
    );
  };

  return (
    <Show
      when={props.models.length > 0}
      fallback={
        <div style={{ padding: '24px 12px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '12px' }}>
          {t('tree.empty')}
        </div>
      }
    >
      <div style={{ 'font-size': '12px' }}>
        <For each={props.models}>
          {(model) => {
            const tree = () => props.spatialTrees[model.id];
            const rootNode = () => tree()?.root;
            const storeys = () => rootNode()?.children ?? [];
            const unassigned = () => tree()?.unassigned ?? [];
            const modelKey = () => makeModelKey(model.id);

            return (
              <div style={{ 'margin-bottom': '12px' }}>
                <div
                  style={{
                    display: 'flex',
                    'align-items': 'center',
                    gap: '6px',
                    padding: '4px 0',
                    'font-weight': 600,
                    color: 'var(--accent)',
                    cursor: 'pointer'
                  }}
                  onClick={() => toggleNode(modelKey())}
                >
                  <Show when={expandedNodes()[modelKey()]} fallback={<ChevronRight size={14} />}>
                    <ChevronDown size={14} />
                  </Show>
                  <Building size={14} />
                  <span title={model.fileName}>{model.fileName}</span>
                </div>

                <Show when={expandedNodes()[modelKey()]}>
                  <div style={{ 'padding-left': '16px' }}>
                    <Show when={rootNode()}>
                      {(root) => (
                        <div style={{ padding: '2px 0', color: 'var(--text-secondary)' }}>
                          <div
                            style={{ display: 'flex', 'align-items': 'center', gap: '6px', cursor: 'pointer' }}
                            onClick={() => toggleNode(`${model.id}-proj-${root().expressId}`)}
                          >
                            <Show
                              when={expandedNodes()[`${model.id}-proj-${root().expressId}`]}
                              fallback={<ChevronRight size={12} />}
                            >
                              <ChevronDown size={12} />
                            </Show>
                            <Folder size={13} color="#f59e0b" />
                            <span>{root().name || t('tree.projectFallback')}</span>
                          </div>
                        </div>
                      )}
                    </Show>

                    <For each={storeys()}>
                      {(node) => <SpatialNodeBranch modelId={model.id} node={node} />}
                    </For>

                    <ElementRows modelId={model.id} elements={rootNode()?.elements ?? []} />
                    <ElementRows modelId={model.id} elements={unassigned()} />
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
};
