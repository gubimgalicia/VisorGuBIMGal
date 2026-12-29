import { createEffect, createMemo, createSignal, on, onCleanup, Show, type Component } from 'solid-js';
import { Map as MapIcon } from './icons';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { terrainAreaForModel } from '../../domain/gis/terrain';
import { loadIgnTerrain, type TerrainLoadProgress } from '../../infrastructure/gis/ignTerrain';
import { t } from '../i18n';

interface TerrainControlProps {
  models: readonly ModelRecord[];
  renderer: RendererPort;
}

/**
 * Prototype: IGN terrain and orthophoto under the first visible georeferenced model.
 * shortcut: one model's coordinates place the ground, until each model is placed by its own.
 */
export const TerrainControl: Component<TerrainControlProps> = (props) => {
  const [on3d, setOn3d] = createSignal(false);
  const [progress, setProgress] = createSignal<TerrainLoadProgress | null>(null);
  const model = createMemo(() =>
    props.models.find((m) => m.status === 'ready' && m.visible && terrainAreaForModel(m, 0) !== null)
  );
  const modelId = createMemo(() => model()?.id);

  createEffect(
    on([on3d, modelId], ([enabled]) => {
      const target = model();
      if (!enabled || !target) return;
      const { renderer } = props;
      const abort = new AbortController();
      onCleanup(() => {
        abort.abort();
        setProgress(null);
        renderer.clearTerrain?.();
      });
      void loadIgnTerrain(target, abort.signal, (tile) => renderer.addTerrainTile?.(tile), setProgress);
    })
  );

  const status = () => {
    const p = progress();
    if (!model()) return t('terrain.noModel');
    if (!p) return '';
    if (p.done < p.total) return t('terrain.loading', { done: p.done, total: p.total });
    return p.failed > 0 ? t('terrain.failed', { failed: p.failed, total: p.total }) : '';
  };

  return (
    <div class="terrain-control">
      <button
        type="button"
        class={`btn btn-secondary btn-sm terrain-toggle-btn ${on3d() ? 'active' : ''}`}
        aria-pressed={on3d()}
        disabled={!model()}
        onClick={() => setOn3d((value) => !value)}
      >
        <MapIcon size={14} />
        <span>{t('terrain.toggle')}</span>
      </button>
      <span role="status" class="terrain-status">{status()}</span>
      <Show when={progress()}>
        <span class="terrain-credit">{t('terrain.credit')}</span>
      </Show>
    </div>
  );
};
