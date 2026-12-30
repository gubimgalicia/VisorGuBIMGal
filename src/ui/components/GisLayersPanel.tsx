import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component, type JSX } from 'solid-js';
import { BASE_MAPS, OVERLAYS, TERRAINS } from '../../domain/gis/gisCatalogue';
import { layersAt, pickLayer, type GisTheme } from '../../domain/gis/gisLayers';
import { terrainAreaForModel, terrainRootsFor } from '../../domain/gis/terrain';
import { TerrainStreamer, type TerrainStatus } from '../../domain/gis/terrainStreamer';
import type { RendererPort, TerrainTile } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { createGroundSource, type GroundLayers } from '../../infrastructure/gis/groundTiles';
import { t } from '../i18n';
import { useStore } from '../stores/useStore';
import { MIN_TERRAIN_OPACITY, workspaceStore, type GisGroup } from '../stores/workspaceStore';
import { GisLayerRow } from './GisLayerRow';
import { ChevronDown } from './icons';

interface GisLayersPanelProps {
  models: readonly ModelRecord[];
  renderer: RendererPort;
  subscribeFrame: (cb: () => void) => () => void;
}

/** The ground reaches at least this far from the model. */
const REACH_M = 10_000;
/** Moving a slider changes the layers many times a second. */
const REFRESH_MS = 200;
const THEMES: readonly GisTheme[] = ['cadastre', 'flood', 'geology', 'territory'];
/** Lines stay sharp; coloured areas let the ground show through. */
const DEFAULT_OPACITY: Record<GisTheme, number> = { cadastre: 100, flood: 60, geology: 60, territory: 60 };

/**
 * The layers of the 3D GIS: the ground under the first visible georeferenced model, and under every
 * other placed by the same reference. Must stay mounted: it also loads the tiles.
 */
export const GisLayersPanel: Component<GisLayersPanelProps> = (props) => {
  const gis = useStore(workspaceStore);
  const [progress, setProgress] = createSignal<TerrainStatus | null>(null);
  const [failing, setFailing] = createSignal<readonly string[]>([]);
  createEffect(() => props.renderer.setTerrainOpacity?.(gis().terrainOpacity / 100));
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

  /** What there is where the model stands. */
  const available = createMemo(() => {
    const target = model();
    const area = target && terrainAreaForModel(target, 0);
    if (!area) return null;
    const centre = [(area.south + area.north) / 2, (area.west + area.east) / 2] as const;
    return {
      terrains: layersAt(TERRAINS, centre),
      bases: layersAt(BASE_MAPS, centre),
      overlays: layersAt(OVERLAYS, centre)
    };
  });
  const chosenTerrain = createMemo(() => gis().gisTerrain);
  const chosenBase = createMemo(() => gis().gisBase);
  const chosenOverlays = createMemo(() => gis().gisOverlays);
  const layers = createMemo((): GroundLayers | null => {
    const here = available();
    const opacities = chosenOverlays();
    return (
      here && {
        terrain: pickLayer(here.terrains, chosenTerrain()),
        base: pickLayer(here.bases, chosenBase()),
        overlays: here.overlays
          .filter(({ id }) => opacities[id] !== undefined)
          .map((layer) => ({ layer, opacity: opacities[layer.id] / 100 }))
      }
    );
  });

  const isOn = createMemo(() => gis().terrain);
  createEffect(
    on([isOn, ground], ([enabled]) => {
      const target = model();
      const first = layers();
      const area = target && terrainAreaForModel(target, REACH_M);
      if (!enabled || !target || !first || !area) return;
      const { renderer } = props;
      const feedFor = createGroundSource(target, setFailing);
      const streamer = new TerrainStreamer<TerrainTile>({
        ...feedFor(first),
        roots: terrainRootsFor(area),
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
      createEffect(
        on(
          layers,
          (next) => {
            if (!next) return;
            const timer = setTimeout(() => {
              setFailing([]);
              streamer.refresh(feedFor(next));
              update();
            }, REFRESH_MS);
            onCleanup(() => clearTimeout(timer));
          },
          { defer: true }
        )
      );
      onCleanup(() => {
        stopFrames();
        streamer.dispose();
        setProgress(null);
        setFailing([]);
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
    <div class="gis-layers" data-testid="gis-layers">
      <label class="gis-layer-name gis-layers-switch" title={t('terrain.toggleTitle')}>
        <input
          type="checkbox"
          checked={isOn()}
          onChange={(e) => workspaceStore.setTerrain(e.currentTarget.checked)}
        />
        <span>{t('terrain.show')}</span>
      </label>
      <Show when={isOn()}>
        <span role="status">{status()}</span>
        <Show when={available()}>
          {(here) => (
            <>
              <OpacitySlider
                value={gis().terrainOpacity}
                title={t('terrain.opacityTitle')}
                onChange={workspaceStore.setTerrainOpacity}
              />
              <LayerGroup id="terrain">
                <For each={here().terrains}>
                  {(layer) => (
                    <GisLayerRow
                      layer={layer}
                      radioName="gis-terrain"
                      checked={layers()?.terrain.id === layer.id}
                      onChange={() => workspaceStore.setGisTerrain(layer.id)}
                    />
                  )}
                </For>
              </LayerGroup>
              <LayerGroup id="base">
                <For each={here().bases}>
                  {(layer) => (
                    <GisLayerRow
                      layer={layer}
                      radioName="gis-base"
                      checked={layers()?.base.id === layer.id}
                      onChange={() => workspaceStore.setGisBase(layer.id)}
                    />
                  )}
                </For>
              </LayerGroup>
              <LayerGroup id="wms">
                <For each={THEMES.filter((theme) => here().overlays.some((layer) => layer.theme === theme))}>
                  {(theme) => (
                    <>
                      <h4>{t(`gisLayers.theme.${theme}`)}</h4>
                      <For each={here().overlays.filter((layer) => layer.theme === theme)}>
                        {(layer) => (
                          <GisLayerRow
                            layer={layer}
                            checked={chosenOverlays()[layer.id] !== undefined}
                            onChange={(checked) =>
                              workspaceStore.setGisOverlay(layer.id, checked ? DEFAULT_OPACITY[theme] : null)
                            }
                          >
                            <OpacitySlider
                              value={chosenOverlays()[layer.id]}
                              title={t('gisLayers.opacityOf', { name: layer.name })}
                              onChange={(opacity) => workspaceStore.setGisOverlay(layer.id, opacity)}
                            />
                            <Show when={failing().includes(layer.id)}>
                              <span class="gis-layer-failing" role="status">
                                {t('gisLayers.failing')}
                              </span>
                            </Show>
                          </GisLayerRow>
                        )}
                      </For>
                    </>
                  )}
                </For>
              </LayerGroup>
              <p class="gis-layer-credit">{t('gisLayers.onlyHere')}</p>
            </>
          )}
        </Show>
      </Show>
    </div>
  );
};

/** A group of layers that folds; which ones are folded is remembered. */
const LayerGroup: Component<{ id: GisGroup; children: JSX.Element }> = (props) => {
  const workspace = useStore(workspaceStore);
  return (
    <details class="gis-layer-group" open={!workspace().gisFolded.includes(props.id)} data-group={props.id}>
      <summary
        onClick={(e) => {
          e.preventDefault();
          workspaceStore.toggleGisGroup(props.id);
        }}
      >
        <span>{t(`gisLayers.${props.id}`)}</span>
        <ChevronDown size={14} />
      </summary>
      <div class="gis-layer-group-body">{props.children}</div>
    </details>
  );
};

const OpacitySlider: Component<{ value: number; title: string; onChange: (value: number) => void }> = (props) => (
  <label class="gis-opacity-control" title={props.title}>
    <span>{t('gis.opacityLabel', { pct: props.value })}</span>
    <input
      type="range"
      min={MIN_TERRAIN_OPACITY}
      max={100}
      step={5}
      class="gis-opacity-slider"
      aria-label={props.title}
      value={props.value}
      onInput={(e) => props.onChange(Number(e.currentTarget.value))}
    />
  </label>
);
