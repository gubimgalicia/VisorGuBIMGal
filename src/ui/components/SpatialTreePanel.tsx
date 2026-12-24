import { createSignal, For, Show, type Component } from 'solid-js';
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
    return (
      <div
        style={{
          padding: '2px 6px',
          'border-radius': '4px',
          cursor: 'pointer',
          display: 'flex',
          'align-items': 'center',
          gap: '6px',
          background: isSelected() ? 'var(--accent-strong)' : 'transparent',
          color: isSelected() ? 'white' : 'var(--text-secondary)'
        }}
        onClick={() => props.onSelectElement({ modelId: rowProps.modelId, expressId: rowProps.elem.expressId })}
      >
        <Box size={11} />
        <span>
          {rowProps.elem.name
            ? t('tree.elementLabelWithName', { id: rowProps.elem.expressId, name: rowProps.elem.name })
            : t('tree.elementLabel', { id: rowProps.elem.expressId })}
        </span>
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
            <For each={branchProps.node.elements.slice(0, 50)}>
              {(elem) => <ElementRow modelId={branchProps.modelId} elem={elem} />}
            </For>
            <Show when={branchProps.node.elements.length > 50}>
              <div style={{ color: 'var(--text-muted)', 'font-size': '11px', padding: '2px 6px' }}>
                {t('common.ellipsisAndMore', { count: branchProps.node.elements.length - 50 })}
              </div>
            </Show>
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

                    <Show when={(rootNode()?.elements.length ?? 0) > 0}>
                      <For each={rootNode()!.elements.slice(0, 50)}>
                        {(elem) => <ElementRow modelId={model.id} elem={elem} />}
                      </For>
                    </Show>
                    <Show when={unassigned().length > 0}>
                      <For each={unassigned().slice(0, 50)}>
                        {(elem) => <ElementRow modelId={model.id} elem={elem} />}
                      </For>
                    </Show>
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
