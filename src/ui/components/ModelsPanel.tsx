import { For, Show, type Component } from 'solid-js';
import { Eye, EyeOff, Trash2, Globe, Layers, AlertCircle, LocateFixed, RotateCcw, Navigation } from './icons';
import type { ElementRef, GeoreferenceSettings, ModelRecord, ModelId } from '../../domain/models/ModelRecord';
import { formatStationPk } from '../../domain/alignment/landXml';
import type { LoadedAlignmentEntry } from '../stores/alignmentStore';
import { canRetryModel } from '../viewer/modelRetry';
import { ModelDiagnostics } from './ModelDiagnostics';
import { ModelGeoreferenceControls } from './ModelGeoreferenceControls';
import { formatBytes, formatFixed, formatLength, t } from '../i18n';

interface ModelsPanelProps {
  models: ModelRecord[];
  /** Frames the model in the 3D view. */
  onCenterModel: (model: ModelRecord) => void;
  onToggleVisibility: (id: ModelId) => void;
  onRemoveModel: (id: ModelId) => void;
  onLocateOnGis: (model: ModelRecord) => void;
  onSelectElement: (ref: ElementRef) => void;
  onRetryModel?: (id: ModelId) => void;
  onGeoreferenceChange: (id: ModelId, settings: GeoreferenceSettings) => void;
  isWorking: boolean;
  retryableModelIds?: ReadonlySet<ModelId>;
  alignments?: LoadedAlignmentEntry[];
  activeAlignmentId?: string | null;
  onSelectAlignment?: (id: string) => void;
  onToggleAlignmentVisibility?: (id: string) => void;
  onRemoveAlignment?: (id: string) => void;
}

export const ModelsPanel: Component<ModelsPanelProps> = (props) => {
  const alignments = () => props.alignments ?? [];

  return (
    <Show
      when={props.models.length > 0 || alignments().length > 0}
      fallback={
        <div style={{ padding: '24px 12px', 'text-align': 'center', color: 'var(--text-muted)' }}>
          <Layers size={36} style={{ margin: '0 auto 12px', opacity: 0.5 }} />
          <p style={{ 'font-size': '13px', 'font-weight': 500 }}>{t('models.emptyTitle')}</p>
          <p style={{ 'font-size': '11px', 'margin-top': '4px' }}>
            {t('models.emptyHint')}
          </p>
        </div>
      }
    >
      <div>
        <Show when={props.models.length > 0}>
          <div style={{ display: 'flex', 'justify-content': 'space-between', 'margin-bottom': '10px' }}>
            <span style={{ 'font-size': '11px', color: 'var(--text-muted)', 'text-transform': 'uppercase', 'font-weight': 600 }}>
              {t('models.federatedHeading', { count: props.models.length })}
            </span>
          </div>
        </Show>

        <For each={props.models}>
          {(model) => {
            const retryAvailable = () => {
              const hasSource = props.retryableModelIds ? props.retryableModelIds.has(model.id) : true;
              return Boolean(props.onRetryModel) && canRetryModel(model, hasSource);
            };

            return (
              <div class="model-card" data-status={model.status}>
                <div class="model-card-header">
                  <span class="model-card-name" title={model.fileName}>
                    {model.fileName}
                  </span>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    <button
                      type="button"
                      class="btn btn-ghost btn-icon model-center-btn"
                      disabled={!model.visible || !model.bounds}
                      onClick={() => props.onCenterModel(model)}
                      title={t('models.centerModelTitle')}
                      aria-label={t('models.centerModelTitle')}
                    >
                      <LocateFixed size={14} />
                    </button>
                    <button
                      class="btn btn-ghost btn-icon"
                      onClick={() => props.onToggleVisibility(model.id)}
                      title={model.visible ? t('models.hideModelTitle') : t('models.showModelTitle')}
                    >
                      <Show when={model.visible} fallback={<EyeOff size={14} color="var(--text-muted)" />}>
                        <Eye size={14} color="var(--accent-text)" />
                      </Show>
                    </button>
                    <button
                      class="btn btn-ghost btn-icon"
                      onClick={() => props.onRemoveModel(model.id)}
                      title={t('models.removeModelTitle')}
                    >
                      <Trash2 size={14} color="#f87171" />
                    </button>
                  </div>
                </div>

                <div class="model-card-meta">
                  <span class="meta-chip">{model.schema || t('models.schemaFallback')}</span>
                  <span class="meta-chip">{formatBytes(model.fileSize)}</span>
                  <span>{t('common.elementsAbbrev', { count: model.elementCount })}</span>
                </div>

                <Show when={model.coordinateReference?.crsId}>
                  <div
                    style={{
                      'margin-top': '6px',
                      display: 'flex',
                      'align-items': 'center',
                      gap: '4px',
                      'font-size': '11px',
                      color: 'var(--accent)',
                      cursor: 'pointer'
                    }}
                    onClick={() => props.onLocateOnGis(model)}
                    title={t('models.locateOnGisTitle')}
                  >
                    <Globe size={12} />
                    <span>{t('models.viewOnMap', { crsId: model.coordinateReference!.crsId! })}</span>
                  </div>
                </Show>

                <ModelGeoreferenceControls
                  model={model}
                  hasOthers={props.models.some((m) => m.id !== model.id && m.coordinateReference?.localToMap)}
                  disabled={props.isWorking}
                  onChange={(settings) => props.onGeoreferenceChange(model.id, settings)}
                />

                <Show when={model.errorMessage || model.status === 'error'}>
                  <div
                    class="model-card-error"
                    style={{
                      'margin-top': '6px',
                      display: 'flex',
                      'align-items': 'center',
                      'justify-content': 'space-between',
                      gap: '6px',
                      color: '#f87171',
                      'font-size': '11px'
                    }}
                  >
                    <div style={{ display: 'flex', 'align-items': 'center', gap: '4px', 'min-width': 0, flex: 1 }}>
                      <AlertCircle size={12} style={{ 'flex-shrink': 0 }} />
                      <span style={{ overflow: 'hidden', 'text-overflow': 'ellipsis' }}>
                        {model.errorMessage || t('models.kernelStoppedFallback')}
                      </span>
                    </div>
                    <Show when={retryAvailable()}>
                      <button
                        type="button"
                        class="btn btn-secondary btn-sm model-retry-btn"
                        style={{ 'white-space': 'nowrap', 'flex-shrink': 0 }}
                        onClick={() => props.onRetryModel?.(model.id)}
                        title={t('models.retryModelTitle')}
                      >
                        <RotateCcw size={12} />
                        <span>{t('common.retry')}</span>
                      </button>
                    </Show>
                  </div>
                </Show>

                <Show when={model.diagnostics}>
                  <ModelDiagnostics
                    modelId={model.id}
                    diagnostics={model.diagnostics!}
                    onSelectElement={props.onSelectElement}
                  />
                </Show>
              </div>
            );
          }}
        </For>

        <Show when={alignments().length > 0}>
          <div style={{ 'margin-top': props.models.length > 0 ? '14px' : '0' }}>
            <div style={{ display: 'flex', 'justify-content': 'space-between', 'margin-bottom': '8px' }}>
              <span style={{ 'font-size': '11px', color: 'var(--text-muted)', 'text-transform': 'uppercase', 'font-weight': 600 }}>
                {t('alignments.heading', { count: alignments().length })}
              </span>
            </div>
            <For each={alignments()}>
              {(entry) => {
                const isActive = () => entry.id === props.activeAlignmentId;
                return (
                  <div
                    class={`alignment-card ${isActive() ? 'active' : ''}`}
                    data-testid="alignment-card"
                    data-alignment-name={entry.alignment.name}
                    onClick={() => props.onSelectAlignment?.(entry.id)}
                    title={t('alignments.selectTitle')}
                  >
                    <div class="model-card-header">
                      <span class="model-card-name" style={{ display: 'flex', 'align-items': 'center', gap: '5px' }} title={entry.fileName}>
                        <Navigation size={12} color="var(--accent-text)" />
                        <span>
                          {entry.alignment.desc && entry.alignment.desc !== entry.alignment.name
                            ? `${entry.alignment.name} — ${entry.alignment.desc}`
                            : entry.alignment.name}
                        </span>
                      </span>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onToggleAlignmentVisibility?.(entry.id);
                          }}
                          title={entry.visible ? t('alignments.hideTitle') : t('alignments.showTitle')}
                          aria-label={entry.visible ? t('alignments.hideTitle') : t('alignments.showTitle')}
                        >
                          <Show when={entry.visible} fallback={<EyeOff size={14} color="var(--text-muted)" />}>
                            <Eye size={14} color="var(--accent-text)" />
                          </Show>
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon"
                          onClick={(e) => {
                            e.stopPropagation();
                            props.onRemoveAlignment?.(entry.id);
                          }}
                          title={t('alignments.removeTitle')}
                          aria-label={t('alignments.removeTitle')}
                        >
                          <Trash2 size={14} color="#f87171" />
                        </button>
                      </div>
                    </div>
                    <div class="model-card-meta tabular-nums">
                      <span class="meta-chip">
                        {entry.source === 'ifc' ? t('alignments.sourceIfc') : t('alignments.sourceLandXml')}
                      </span>
                      <span class="meta-chip">
                        {t('alignments.pkRange', {
                          start: formatStationPk(entry.alignment.staStart, 0),
                          end: formatStationPk(entry.alignment.staEnd, 0)
                        })}
                      </span>
                      <span class="meta-chip">{formatLength(entry.alignment.length)}</span>
                      <Show when={entry.alignment.profile}>
                        {(prof) => (
                          <span class="meta-chip">
                            {t('alignments.profileBadge', {
                              min: formatFixed(prof().minElevation, 1),
                              max: formatFixed(prof().maxElevation, 1)
                            })}
                          </span>
                        )}
                      </Show>
                    </div>
                    <Show when={entry.warnings.length > 0}>
                      <div style={{ 'margin-top': '5px', 'font-size': '11px', color: 'var(--status-warn)' }}>
                        {entry.warnings[0].message}
                      </div>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
};
