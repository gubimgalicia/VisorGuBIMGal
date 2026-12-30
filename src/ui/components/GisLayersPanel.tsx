import { createEffect, createMemo, createSignal, on, onCleanup, Show, type Component } from 'solid-js';
import type { RendererPort, TerrainTile } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { terrainAreaForModel, terrainRootsFor } from '../../domain/gis/terrain';
import { TerrainStreamer, type TerrainStatus } from '../../domain/gis/terrainStreamer';
import { IGN_MAX_ZOOM, ignTileLoader } from '../../infrastructure/gis/ignTerrain';
import { MIN_TERRAIN_OPACITY } from '../stores/workspaceStore';
import { t } from '../i18n';

interface GisLayersPanelProps {
  models: readonly ModelRecord[];
  renderer: RendererPort;
  subscribeFrame: (cb: () => void) => () => void;
  on: boolean;
  onToggle: (on: boolean) => void;
  /** Per cent. */
  opacity: number;
  onChangeOpacity: (opacity: number) => void;
}

/** The ground reaches at least this far from the model. */
const REACH_M = 10_000;

/**
 * The layers of the 3D GIS. IGN terrain and orthophoto under the first visible georeferenced model,
 * and under every other placed by the same reference. Must stay mounted: it also loads the tiles.
 */
export const GisLayersPanel: Component<GisLayersPanelProps> = (props) => {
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
    if (!model()) return t('terrain.noModel');
    if (p?.loading) return t('terrain.loading');
    return p && p.failed > 0 ? t('terrain.failed') : '';
  };

  return (
    <div class="gis-layer" data-testid="gis-layer-terrain">
      <label class="gis-layer-name" title={t('terrain.toggleTitle')}>
        <input type="checkbox" checked={props.on} onChange={(e) => props.onToggle(e.currentTarget.checked)} />
        <span>{t('terrain.layer')}</span>
      </label>
      <Show when={props.on}>
        <span role="status">{status()}</span>
        <Show when={progress()}>
          <label class="gis-opacity-control" title={t('terrain.opacityTitle')}>
            <span>{t('gis.opacityLabel', { pct: props.opacity })}</span>
            <input
              type="range"
              min={MIN_TERRAIN_OPACITY}
              max={100}
              step={5}
              class="gis-opacity-slider"
              value={props.opacity}
              onInput={(e) => props.onChangeOpacity(Number(e.currentTarget.value))}
            />
          </label>
        </Show>
        <span class="gis-layer-credit">{t('terrain.credit')}</span>
      </Show>
    </div>
  );
};
