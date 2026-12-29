import { createEffect, createMemo, createSignal, on, onCleanup, Show, type Component } from 'solid-js';
import { Map as MapIcon } from './icons';
import type { RendererPort, TerrainTile } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { terrainAreaForModel, terrainRootsFor } from '../../domain/gis/terrain';
import { TerrainStreamer, type TerrainStatus } from '../../domain/gis/terrainStreamer';
import { IGN_MAX_ZOOM, ignTileLoader } from '../../infrastructure/gis/ignTerrain';
import { t } from '../i18n';

interface TerrainControlProps {
  models: readonly ModelRecord[];
  renderer: RendererPort;
  subscribeFrame: (cb: () => void) => () => void;
  on: boolean;
  /** Per cent. */
  opacity: number;
  onChangeOn: (on: boolean) => void;
  onChangeOpacity: (opacity: number) => void;
}

/** The ground reaches at least this far from the model. */
const REACH_M = 10_000;

/**
 * IGN terrain and orthophoto under the first visible georeferenced model, and under
 * every other placed by the same reference.
 */
export const TerrainControl: Component<TerrainControlProps> = (props) => {
  const [progress, setProgress] = createSignal<TerrainStatus | null>(null);
  createEffect(() => props.renderer.setTerrainOpacity?.(props.opacity / 100));
  const model = createMemo(() =>
    props.models.find((m) => m.status === 'ready' && m.visible && terrainAreaForModel(m, 0) !== null)
  );
  /** The CRS of a visible georeferenced model that cannot be placed, when none can. */
  const unsupportedCrs = () =>
    model()
      ? undefined
      : props.models.find((m) => m.status === 'ready' && m.visible && m.coordinateReference?.localToMap)
          ?.coordinateReference?.crsId;
  /** Changes when another model carries the ground, or the same one is placed elsewhere. */
  const ground = createMemo(() => {
    const target = model();
    const reference = target?.coordinateReference;
    return target && [target.id, reference?.crsId, ...(reference?.localToMap ?? [])].join();
  });

  createEffect(
    on([() => props.on, ground], ([enabled]) => {
      const target = model();
      if (!enabled || !target) return;
      const area = terrainAreaForModel(target, REACH_M);
      if (!area) return;
      const { renderer } = props;
      const streamer = new TerrainStreamer<TerrainTile>({
        roots: terrainRootsFor(area),
        maxZoom: IGN_MAX_ZOOM,
        load: ignTileLoader(target),
        add: (key, tile) => {
          renderer.addTerrainTile?.(key, tile);
          tile.image.close();
        },
        remove: (key) => renderer.removeTerrainTile?.(key),
        draw: (keys) => renderer.setDrawnTerrain?.(keys),
        onStatus: setProgress
      });
      const update = (): void => {
        const view = renderer.getTerrainView?.();
        if (view) streamer.update(view);
      };
      const stopFrames = props.subscribeFrame(update);
      onCleanup(() => {
        stopFrames();
        streamer.dispose();
        setProgress(null);
        renderer.clearTerrain?.();
      });
      update();
    })
  );

  const status = () => {
    const p = progress();
    const crs = unsupportedCrs();
    if (crs) return t('terrain.unsupportedCrs', { crs });
    if (p?.loading) return t('terrain.loading');
    return p && p.failed > 0 ? t('terrain.failed') : '';
  };

  // Without a georeferenced model there is no ground to offer.
  return (
    <Show when={model() || unsupportedCrs()}>
    <div class="terrain-control">
      <button
        type="button"
        class={`btn btn-secondary btn-sm terrain-toggle-btn ${props.on ? 'active' : ''}`}
        aria-pressed={props.on}
        disabled={!model()}
        onClick={() => props.onChangeOn(!props.on)}
      >
        <MapIcon size={14} />
        <span>{t('terrain.toggle')}</span>
      </button>
      <span role="status" class="terrain-status">{status()}</span>
      <Show when={progress()}>
        <label class="gis-opacity-control terrain-opacity" title={t('terrain.opacityTitle')}>
          <span>{t('gis.opacityLabel', { pct: props.opacity })}</span>
          <input
            type="range"
            min={10}
            max={100}
            step={5}
            class="gis-opacity-slider"
            value={props.opacity}
            onInput={(e) => props.onChangeOpacity(Number(e.currentTarget.value))}
          />
        </label>
        <span class="terrain-credit">{t('terrain.credit')}</span>
      </Show>
    </div>
    </Show>
  );
};
