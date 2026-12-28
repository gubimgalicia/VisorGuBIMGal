import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { MapPin, RefreshCw, WifiOff, X, Navigation } from './icons';
import {
  leafletService,
  type MapAlignmentPolyline,
  type MapModelContourData,
  type MapModelZenithalData
} from '../../infrastructure/gis/LeafletService';
import type { KernelPort } from '../../domain/kernel/KernelPort';
import type { RendererPort } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { mapToLatLng } from '../../domain/coordinates/Coordinates';
import { formatStationPk, sampleAlignmentPolyline } from '../../domain/alignment/landXml';
import {
  chainMapSegments,
  computeModelGeoFrame,
  parseDxfPlanLines,
  projectPlanToGisContours,
  type GisOverlayMode,
  type ModelGeoFrame
} from '../../domain/gis/gisProjection';
import type { LoadedAlignmentEntry } from '../stores/alignmentStore';
import {
  initialGisOnlineState,
  reduceGisOnlineState,
  type GisOnlineState
} from '../viewer/gisOnline';
import { formatFixed, t } from '../i18n';

interface GisMapPanelProps {
  models: ModelRecord[];
  alignments?: LoadedAlignmentEntry[];
  activeAlignmentId?: string | null;
  kernel?: Pick<KernelPort, 'generateDrawing' | 'exportDrawing' | 'discardDrawing'>;
  renderer?: Pick<RendererPort, 'captureOrthoTopDown'>;
  height?: number;
  onClose: () => void;
  onUpdateModelLocation?: (modelId: string, lat: number, lng: number) => void;
}

export const GisMapPanel: Component<GisMapPanelProps> = (props) => {
  let mapContainerRef: HTMLDivElement | undefined;
  const [clickedCoords, setClickedCoords] = createSignal<{ lat: number; lng: number } | null>(null);
  const [overlayMode, setOverlayMode] = createSignal<GisOverlayMode>('contours');
  const [zenithalOpacity, setZenithalOpacity] = createSignal<number>(0.85);
  const [projectionBusy, setProjectionBusy] = createSignal(false);
  const [allLinesPainted, setAllLinesPainted] = createSignal(true);
  const [zenithalRefreshRev, setZenithalRefreshRev] = createSignal(0);
  const [conn, setConn] = createSignal<GisOnlineState>(
    initialGisOnlineState(typeof navigator !== 'undefined' ? navigator.onLine : true)
  );

  // Per-model projection caches keyed by model id + mesh count + CRS.
  const contourCache = new Map<string, MapModelContourData>();
  const zenithalCache = new Map<string, MapModelZenithalData>();
  let hasInitialFit = false;
  let projectionTicket = 0;

  const visibleReadyModels = createMemo(() =>
    props.models.filter((m) => m.status === 'ready' && m.visible)
  );

  const geoFrames = createMemo<ModelGeoFrame[]>(() => {
    const out: ModelGeoFrame[] = [];
    for (const m of visibleReadyModels()) {
      const frame = computeModelGeoFrame(m);
      if (frame) out.push(frame);
    }
    return out;
  });

  const modelCacheKey = (frame: ModelGeoFrame) => {
    const m = visibleReadyModels().find((item) => item.id === frame.modelId);
    return `${frame.modelId}:${frame.crsId}:${m?.meshCount ?? 0}`;
  };

  onMount(() => {
    if (typeof window !== 'undefined') {
      const handleOnline = () => {
        setConn((prev) => reduceGisOnlineState(prev, 'browser-online'));
        leafletService.redrawTiles();
      };
      const handleOffline = () => {
        setConn((prev) => reduceGisOnlineState(prev, 'browser-offline'));
      };
      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);
      onCleanup(() => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
      });
    }

    if (!mapContainerRef) return;
    leafletService.initialize(
      mapContainerRef,
      (lat, lng) => {
        setClickedCoords({ lat, lng });
        if (props.models.length > 0 && props.onUpdateModelLocation) {
          props.onUpdateModelLocation(props.models[0].id, lat, lng);
        }
      },
      (ok) => {
        setConn((prev) => reduceGisOnlineState(prev, ok ? 'tile-load' : 'tile-error'));
      }
    );

    let resizeRaf = 0;
    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver(() => {
            if (resizeRaf) cancelAnimationFrame(resizeRaf);
            resizeRaf = requestAnimationFrame(() => {
              resizeRaf = 0;
              leafletService.invalidateSize();
            });
          })
        : null;
    resizeObserver?.observe(mapContainerRef);

    const raf = requestAnimationFrame(() => leafletService.invalidateSize());
    const timer = window.setTimeout(() => {
      leafletService.invalidateSize();
    }, 200);

    onCleanup(() => {
      projectionTicket++;
      resizeObserver?.disconnect();
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      leafletService.destroy();
    });
  });

  // Update markers, vector contours (cad-slicer map frame), and zenithal orthographic captures (G1).
  createEffect(() => {
    const mode = overlayMode();
    const frames = geoFrames();
    const models = props.models;
    void zenithalRefreshRev();

    // Every model with a map position keeps its pin, in every overlay mode: the pin's popup is
    // where the model's coordinates are read, and the contours/zenithal image only add its shape.
    const markers = models
      .filter((m) => m.coordinateReference?.latLng)
      .map((m) => ({
        id: m.id,
        title: m.fileName,
        lat: m.coordinateReference!.latLng![0],
        lng: m.coordinateReference!.latLng![1]
      }));

    const shouldFitNow = !hasInitialFit && (frames.length > 0 || markers.length > 0);
    leafletService.updateModelMarkers(markers, shouldFitNow && frames.length === 0);

    const wantContours = mode === 'contours' || mode === 'both';
    const wantZenithal = mode === 'zenithal' || mode === 'both';

    if (!wantContours) {
      leafletService.updateModelContours([], false, setAllLinesPainted);
    }
    if (!wantZenithal) {
      leafletService.updateModelZenithals([], zenithalOpacity());
    }
    if ((!wantContours && !wantZenithal) || frames.length === 0) {
      if (shouldFitNow && markers.length > 0) hasInitialFit = true;
      setProjectionBusy(false);
      return;
    }

    const ticket = ++projectionTicket;
    const opacity = zenithalOpacity();

    // Immediate footprint quad preview while cad-slicer / GPU capture runs asynchronously.
    if (wantContours) {
      const immediate: MapModelContourData[] = frames.map((frame) => {
        const cached = contourCache.get(modelCacheKey(frame));
        return (
          cached ?? {
            id: frame.modelId,
            title: frame.fileName,
            footprintPolygon: frame.footprintQuad,
            polylines: []
          }
        );
      });
      leafletService.updateModelContours(immediate, shouldFitNow, setAllLinesPainted);
      if (shouldFitNow) hasInitialFit = true;
    }

    void (async () => {
      setProjectionBusy(true);
      try {
        if (wantContours) {
          const contourResults: MapModelContourData[] = [];
          for (const frame of frames) {
            if (ticket !== projectionTicket) return;
            const key = modelCacheKey(frame);
            const cached = contourCache.get(key);
            if (cached) {
              contourResults.push(cached);
              continue;
            }
            let computed: MapModelContourData = {
              id: frame.modelId,
              title: frame.fileName,
              footprintPolygon: frame.footprintQuad,
              polylines: []
            };
            if (props.kernel) {
              let drawingId: string | null = null;
              try {
                const generated = await props.kernel.generateDrawing([frame.modelId], {
                  cut: { kind: 'plan', elevation: frame.planCutMapZ },
                  frame: { kind: 'map' },
                  includeProjection: true,
                  includeHiddenLines: false,
                  includeHatching: false
                });
                drawingId = generated.drawingId;
                const exported = await props.kernel.exportDrawing(drawingId, {
                  format: 'dxf',
                  fileName: 'gis-footprint.dxf',
                  units: 'm',
                  showHiddenLines: false,
                  showHatching: false
                });
                const segments = parseDxfPlanLines(exported.content);
                const mapPolylines = chainMapSegments(segments);
                const projected = projectPlanToGisContours(frame, mapPolylines);
                computed = {
                  id: projected.modelId,
                  title: projected.fileName,
                  footprintPolygon: projected.footprintPolygon,
                  polylines: projected.polylines
                };
              } catch {
                // Keep exact bounding footprint quad fallback when cad-slicer skips the model.
              } finally {
                if (drawingId) {
                  void props.kernel.discardDrawing(drawingId).catch(() => undefined);
                }
              }
            }
            contourCache.set(key, computed);
            contourResults.push(computed);
          }
          if (ticket === projectionTicket) {
            leafletService.updateModelContours(contourResults, false, setAllLinesPainted);
          }
        }

        if (wantZenithal) {
          const zenithalResults: MapModelZenithalData[] = [];
          for (const frame of frames) {
            if (ticket !== projectionTicket) return;
            const key = modelCacheKey(frame);
            const cached = zenithalCache.get(key);
            if (cached) {
              zenithalResults.push(cached);
              continue;
            }
            if (props.renderer?.captureOrthoTopDown) {
              const imageUrl = await props.renderer.captureOrthoTopDown({
                modelId: frame.modelId,
                ...frame.orthoCapture
              });
              if (imageUrl) {
                const entry: MapModelZenithalData = {
                  id: frame.modelId,
                  title: frame.fileName,
                  imageUrl,
                  bounds: frame.geoBounds
                };
                zenithalCache.set(key, entry);
                zenithalResults.push(entry);
              }
            }
          }
          if (ticket === projectionTicket) {
            const fitZenithal = !hasInitialFit && zenithalResults.length > 0;
            leafletService.updateModelZenithals(zenithalResults, opacity, fitZenithal);
            if (fitZenithal) hasInitialFit = true;
          }
        }
      } finally {
        if (ticket === projectionTicket) {
          setProjectionBusy(false);
        }
      }
    })();
  });

  // Live opacity update for zenithal overlay without re-capturing GPU image.
  createEffect(() => {
    leafletService.setZenithalOpacity(zenithalOpacity());
  });

  createEffect(() => {
    const entries = (props.alignments ?? []).filter((e) => e.visible);
    if (entries.length === 0) {
      leafletService.updateAlignments([]);
      return;
    }
    const modelCrs = props.models.find((m) => m.coordinateReference?.crsId)?.coordinateReference?.crsId;
    const polylines: MapAlignmentPolyline[] = [];
    for (const entry of entries) {
      const b = entry.alignment.bounds2D;
      const looksUtm29 = b.minX >= 100000 && b.maxX <= 900000 && b.minY >= 3900000 && b.maxY <= 5200000;
      const crsId = modelCrs ?? (looksUtm29 ? 'EPSG:25829' : undefined);
      if (!crsId) continue;
      const step = Math.max(2, Math.min(15, entry.alignment.length / 60));
      const samples = sampleAlignmentPolyline(entry.alignment, step);
      const pts: [number, number][] = [];
      for (const s of samples) {
        const ll = mapToLatLng(crsId, s.point[0], s.point[1]);
        if (ll) pts.push(ll);
      }
      if (pts.length >= 2) {
        polylines.push({
          id: entry.id,
          name: entry.alignment.name,
          pkRange: t('alignments.pkRange', {
            start: formatStationPk(entry.alignment.staStart, 0),
            end: formatStationPk(entry.alignment.staEnd, 0)
          }),
          points: pts,
          active: entry.id === props.activeAlignmentId
        });
      }
    }
    const hasModels =
      geoFrames().length > 0 || props.models.some((m) => m.coordinateReference?.latLng);
    leafletService.updateAlignments(polylines, !hasModels && polylines.length > 0);
  });

  const handleCenterModel = () => {
    const frames = geoFrames();
    if (frames.length > 0) {
      const pts = frames.flatMap((f) => f.footprintQuad);
      leafletService.fitToPoints(pts, 19);
      return;
    }
    const firstWithCoords = props.models.find((m) => m.coordinateReference?.latLng);
    if (firstWithCoords?.coordinateReference?.latLng) {
      const [lat, lng] = firstWithCoords.coordinateReference.latLng;
      leafletService.setCenter(lat, lng, 16);
    }
  };

  const handleRefreshZenithal = () => {
    zenithalCache.clear();
    setZenithalRefreshRev((n) => n + 1);
  };

  const handleRetryTiles = () => {
    setConn((prev) => reduceGisOnlineState(prev, 'retry'));
    leafletService.redrawTiles();
  };

  const georefModels = createMemo(() =>
    props.models.filter((m) => m.coordinateReference?.latLng)
  );
  const showOpacityControl = () =>
    geoFrames().length > 0 && (overlayMode() === 'zenithal' || overlayMode() === 'both');

  return (
    <div
      class="gis-drawer"
      style={props.height !== undefined ? { height: `${props.height}px` } : undefined}
    >
      <div class="gis-header-bar">
        <div class="gis-header-left">
          <MapPin size={14} color="var(--accent-text)" />
          <span class="gis-header-title">{t('gis.headerTitle')}</span>
          <Show when={conn().status === 'offline'}>
            <span class="gis-offline-badge">
              <WifiOff size={12} />
              <span>{t('gis.offlineBadge')}</span>
            </span>
          </Show>
          <Show when={projectionBusy()}>
            <span class="gis-busy-badge">{t('gis.projectingBadge')}</span>
          </Show>
          <Show when={!allLinesPainted()}>
            <span class="gis-busy-badge" data-testid="gis-detail-badge">
              {t('gis.detailBadge')}
            </span>
          </Show>
          <Show when={clickedCoords()}>
            <span class="gis-coords tabular-nums">
              {t('gis.coordsLabel', {
                lat: formatFixed(clickedCoords()!.lat, 5),
                lng: formatFixed(clickedCoords()!.lng, 5)
              })}
            </span>
          </Show>
        </div>

        <div class="gis-header-controls">
          <Show when={geoFrames().length > 0}>
            <select
              class="select gis-mode-select"
              data-testid="gis-overlay-mode"
              value={overlayMode()}
              onChange={(e) => setOverlayMode(e.currentTarget.value as GisOverlayMode)}
              title={t('gis.overlayModeTitle')}
              aria-label={t('gis.overlayModeTitle')}
            >
              <option value="marker">{t('gis.modeMarker')}</option>
              <option value="contours">{t('gis.modeContours')}</option>
              <option value="zenithal">{t('gis.modeZenithal')}</option>
              <option value="both">{t('gis.modeBoth')}</option>
            </select>
          </Show>
          <Show when={showOpacityControl()}>
            <label class="gis-opacity-control" title={t('gis.opacityTitle')}>
              <span>{t('gis.opacityLabel', { pct: Math.round(zenithalOpacity() * 100) })}</span>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                class="gis-opacity-slider"
                data-testid="gis-zenithal-opacity"
                value={Math.round(zenithalOpacity() * 100)}
                onInput={(e) => setZenithalOpacity(Number(e.currentTarget.value) / 100)}
              />
            </label>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              data-testid="gis-refresh-zenithal"
              disabled={projectionBusy()}
              onClick={handleRefreshZenithal}
              title={t('gis.refreshZenithalTitle')}
            >
              <RefreshCw size={13} />
            </button>
          </Show>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            onClick={handleCenterModel}
            title={t('gis.centerModelTitle')}
          >
            <Navigation size={14} />
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            onClick={() => props.onClose()}
            title={t('gis.closeTitle')}
          >
            <X size={14} />
          </button>
        </div>
      </div>

      <div class="gis-map-stage">
        <div ref={mapContainerRef} class="gis-map-view" />
        <Show when={conn().status === 'offline'}>
          <div class="gis-offline-banner" role="status">
            <div class="gis-offline-title">
              <WifiOff size={15} />
              <span>{t('gis.offlineTitle')}</span>
            </div>
            <p class="gis-offline-desc">{t('gis.offlineDescription')}</p>
            <Show when={georefModels().length > 0}>
              <div class="gis-offline-coords">
                <For each={georefModels()}>
                  {(m) => (
                    <div class="gis-offline-coord-row">
                      <span>
                        {t('gis.offlineModelCoord', {
                          fileName: m.fileName,
                          crs: m.coordinateReference?.crsId ?? t('gis.crsLocal'),
                          lat: formatFixed(m.coordinateReference!.latLng![0], 5),
                          lng: formatFixed(m.coordinateReference!.latLng![1], 5)
                        })}
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
            <button
              type="button"
              class="btn btn-secondary btn-sm gis-offline-retry-btn"
              onClick={handleRetryTiles}
            >
              <RefreshCw size={12} />
              <span>{t('gis.offlineRetryBtn')}</span>
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
};
