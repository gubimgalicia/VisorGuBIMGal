import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { MapPin, RefreshCw, WifiOff, X, Navigation } from './icons';
import { leafletService, type MapAlignmentPolyline } from '../../infrastructure/gis/LeafletService';
import type { ModelRecord } from '../../domain/models/ModelRecord';
import { mapToLatLng } from '../../domain/coordinates/Coordinates';
import { formatStationPk, sampleAlignmentPolyline } from '../../domain/alignment/landXml';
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
  onClose: () => void;
  onUpdateModelLocation?: (modelId: string, lat: number, lng: number) => void;
}

export const GisMapPanel: Component<GisMapPanelProps> = (props) => {
  let mapContainerRef: HTMLDivElement | undefined;
  const [clickedCoords, setClickedCoords] = createSignal<{ lat: number; lng: number } | null>(null);
  const [conn, setConn] = createSignal<GisOnlineState>(
    initialGisOnlineState(typeof navigator !== 'undefined' ? navigator.onLine : true)
  );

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

    const raf = requestAnimationFrame(() => leafletService.invalidateSize());
    const timer = window.setTimeout(() => {
      leafletService.invalidateSize();
    }, 200);

    onCleanup(() => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      leafletService.destroy();
    });
  });

  createEffect(() => {
    const markers = props.models
      .filter((m) => m.coordinateReference?.latLng)
      .map((m) => ({
        id: m.id,
        title: m.fileName,
        lat: m.coordinateReference!.latLng![0],
        lng: m.coordinateReference!.latLng![1]
      }));

    leafletService.updateModelMarkers(markers);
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
    const hasMarkers = props.models.some((m) => m.coordinateReference?.latLng);
    leafletService.updateAlignments(polylines, !hasMarkers && polylines.length > 0);
  });

  const handleCenterModel = () => {
    const firstWithCoords = props.models.find((m) => m.coordinateReference?.latLng);
    if (firstWithCoords?.coordinateReference?.latLng) {
      const [lat, lng] = firstWithCoords.coordinateReference.latLng;
      leafletService.setCenter(lat, lng, 16);
    }
  };

  const handleRetryTiles = () => {
    setConn((prev) => reduceGisOnlineState(prev, 'retry'));
    leafletService.redrawTiles();
  };

  const georefModels = createMemo(() =>
    props.models.filter((m) => m.coordinateReference?.latLng)
  );

  return (
    <div class="gis-drawer">
      <div
        style={{
          padding: '6px 12px',
          background: 'var(--surface-base)',
          'border-bottom': '1px solid var(--border-default)',
          display: 'flex',
          'align-items': 'center',
          'justify-content': 'space-between',
          'font-size': '12px',
          color: 'var(--text-secondary)'
        }}
      >
        <div style={{ display: 'flex', 'align-items': 'center', gap: '8px' }}>
          <MapPin size={14} color="var(--accent-text)" />
          <span style={{ 'font-weight': 600 }}>{t('gis.headerTitle')}</span>
          <Show when={conn().status === 'offline'}>
            <span class="gis-offline-badge">
              <WifiOff size={12} />
              <span>{t('gis.offlineBadge')}</span>
            </span>
          </Show>
          <Show when={clickedCoords()}>
            <span class="tabular-nums" style={{ 'font-family': 'var(--font-mono)', 'font-size': '11px', color: 'var(--text-muted)' }}>
              {t('gis.coordsLabel', {
                lat: formatFixed(clickedCoords()!.lat, 5),
                lng: formatFixed(clickedCoords()!.lng, 5)
              })}
            </span>
          </Show>
        </div>

        <div style={{ display: 'flex', 'align-items': 'center', gap: '6px' }}>
          <button
            class="btn btn-ghost btn-icon"
            onClick={handleCenterModel}
            title={t('gis.centerModelTitle')}
          >
            <Navigation size={14} />
          </button>
          <button class="btn btn-ghost btn-icon" onClick={() => props.onClose()} title={t('gis.closeTitle')}>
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
