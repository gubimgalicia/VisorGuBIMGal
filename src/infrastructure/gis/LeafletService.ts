import L from 'leaflet';
import { DEFAULT_GALICIA_CENTER } from '../../domain/coordinates/Coordinates';
import { linesToPaint, MAX_PAINTED_POINTS } from '../../domain/gis/gisProjection';

export interface MapMarkerData {
  id: string;
  title: string;
  lat: number;
  lng: number;
}

export interface MapAlignmentPolyline {
  id: string;
  name: string;
  pkRange: string;
  points: [number, number][];
  active: boolean;
}

export interface MapModelContourData {
  id: string;
  title: string;
  footprintPolygon: [number, number][];
  polylines: [number, number][][];
}

export interface MapModelZenithalData {
  id: string;
  title: string;
  imageUrl: string;
  bounds: [[number, number], [number, number]];
}

/** A polyline that paints what `linesToPaint` says. Leaflet has already clipped `_parts` to the view. */
const ModelLines = L.Polyline.extend({
  _simplifyPoints(this: { _parts: L.Point[][]; options: { onPaint?: (complete: boolean) => void } }) {
    const { parts, complete } = linesToPaint(this._parts, MAX_PAINTED_POINTS);
    this._parts = parts;
    (L.Polyline.prototype as unknown as { _simplifyPoints(): void })._simplifyPoints.call(this);
    this.options.onPaint?.(complete);
  }
}) as unknown as new (
  latLngs: L.LatLng[][],
  options: L.PolylineOptions & { onPaint?: (complete: boolean) => void }
) => L.Polyline;

export class LeafletService {
  private map: L.Map | null = null;
  private zenithalLayer: L.LayerGroup | null = null;
  private contoursLayer: L.LayerGroup | null = null;
  private alignmentsLayer: L.LayerGroup | null = null;
  private markersLayer: L.LayerGroup | null = null;
  private zenithalOverlays: L.ImageOverlay[] = [];
  private tileLayers: L.TileLayer[] = [];

  initialize(
    container: HTMLElement,
    onMapClick?: (lat: number, lng: number) => void,
    onTileStatus?: (ok: boolean) => void
  ): L.Map {
    if (this.map) {
      this.map.remove();
    }

    const map = L.map(container, {
      center: DEFAULT_GALICIA_CENTER,
      zoom: 12,
      zoomControl: true
    });

    // OpenStreetMap standard
    const osmTiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 20,
      maxNativeZoom: 19
    });

    // PNOA Ortofoto (IGN España WMS)
    const pnoaWms = L.tileLayer.wms('https://www.ign.es/wms-inspire/pnoa-ma', {
      layers: 'OI.OrthoimageCoverage',
      format: 'image/png',
      transparent: true,
      maxZoom: 21,
      attribution: '&copy; Instituto Geográfico Nacional de España'
    });

    this.tileLayers = [pnoaWms, osmTiles];
    if (onTileStatus) {
      for (const layer of this.tileLayers) {
        layer.on('tileload', () => onTileStatus(true));
        layer.on('tileerror', () => onTileStatus(false));
      }
    }

    pnoaWms.addTo(map);

    L.control
      .layers(
        {
          'Ortofoto PNOA (IGN)': pnoaWms,
          OpenStreetMap: osmTiles
        },
        undefined,
        { position: 'topright' }
      )
      .addTo(map);

    // Z-order bottom -> top: zenithal raster -> vector contours -> alignments -> markers
    this.zenithalLayer = L.layerGroup().addTo(map);
    this.contoursLayer = L.layerGroup().addTo(map);
    this.alignmentsLayer = L.layerGroup().addTo(map);
    this.markersLayer = L.layerGroup().addTo(map);
    this.zenithalOverlays = [];

    if (onMapClick) {
      map.on('click', (e) => {
        onMapClick(e.latlng.lat, e.latlng.lng);
      });
    }

    this.map = map;
    return map;
  }

  updateModelMarkers(markers: MapMarkerData[], fitBounds = true): void {
    if (!this.markersLayer || !this.map) return;
    this.markersLayer.clearLayers();

    const bounds = L.latLngBounds([]);

    for (const marker of markers) {
      const latLng = L.latLng(marker.lat, marker.lng);
      bounds.extend(latLng);

      const customIcon = L.divIcon({
        className: 'custom-map-pin',
        html: `<div style="background:#005bbf; color:white; border-radius:50%; width:28px; height:28px; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 6px rgba(0,0,0,0.4); font-size:12px; font-weight:bold; border:2px solid white;">BIM</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const m = L.marker(latLng, { icon: customIcon });
      m.bindPopup(`<strong>${escapePopupText(marker.title)}</strong><br/>Coordenadas: ${marker.lat.toFixed(5)}, ${marker.lng.toFixed(5)}`);
      m.addTo(this.markersLayer);
    }

    if (fitBounds && markers.length > 0 && bounds.isValid()) {
      this.map.fitBounds(bounds, { maxZoom: 16, padding: [40, 40] });
    }
  }

  /** Renders georeferenced BIM vector plan contours and footprint polygons (G1 mode a). */
  updateModelContours(
    contours: MapModelContourData[],
    fitBounds = false,
    onDetail?: (complete: boolean) => void
  ): void {
    if (!this.contoursLayer || !this.map) return;
    this.contoursLayer.clearLayers();
    /** Models with lines in view that are not painted. */
    const incomplete = new Set<string>();
    onDetail?.(true);
    if (contours.length === 0) return;

    const bounds = L.latLngBounds([]);

    for (const item of contours) {
      if (item.footprintPolygon.length >= 3) {
        const ring = item.footprintPolygon.map(([lat, lng]) => L.latLng(lat, lng));
        for (const ll of ring) bounds.extend(ll);
        const poly = L.polygon(ring, {
          color: '#0099cc',
          weight: 1.5,
          opacity: 0.9,
          fillColor: '#0099cc',
          fillOpacity: 0.14,
          className: 'gis-model-footprint'
        });
        poly.bindPopup(`<strong>${escapePopupText(item.title)}</strong>`);
        poly.addTo(this.contoursLayer);
      }

      if (item.polylines.length > 0) {
        const multiLatLngs = item.polylines.map((pts) =>
          pts.map(([lat, lng]) => {
            const ll = L.latLng(lat, lng);
            bounds.extend(ll);
            return ll;
          })
        );
        // Subtle light halo under dark/blue CAD edges for contrast on both PNOA orthophoto and OSM.
        new ModelLines(multiLatLngs, {
          color: '#ffffff',
          weight: 2.6,
          opacity: 0.55,
          interactive: false,
          className: 'gis-model-contour-halo'
        }).addTo(this.contoursLayer);

        new ModelLines(multiLatLngs, {
          color: '#005bbf',
          weight: 1.3,
          opacity: 0.95,
          interactive: false,
          className: 'gis-model-contour-line',
          onPaint: (complete) => {
            if (complete) incomplete.delete(item.id);
            else incomplete.add(item.id);
            onDetail?.(incomplete.size === 0);
          }
        }).addTo(this.contoursLayer);
      }
    }

    if (fitBounds && bounds.isValid()) {
      this.map.fitBounds(bounds, { maxZoom: 19, padding: [36, 36] });
    }
  }

  /** Renders georeferenced transparent zenithal orthographic captures (G1 mode b). */
  updateModelZenithals(
    zenithals: MapModelZenithalData[],
    opacity: number,
    fitBounds = false
  ): void {
    if (!this.zenithalLayer || !this.map) return;
    this.zenithalLayer.clearLayers();
    this.zenithalOverlays = [];
    if (zenithals.length === 0) return;

    const clamped = Math.max(0, Math.min(1, opacity));
    const bounds = L.latLngBounds([]);

    for (const item of zenithals) {
      const imgBounds = L.latLngBounds(
        L.latLng(item.bounds[0][0], item.bounds[0][1]),
        L.latLng(item.bounds[1][0], item.bounds[1][1])
      );
      bounds.extend(imgBounds);
      const overlay = L.imageOverlay(item.imageUrl, imgBounds, {
        opacity: clamped,
        interactive: false,
        className: 'gis-model-zenithal'
      });
      overlay.addTo(this.zenithalLayer);
      this.zenithalOverlays.push(overlay);
    }

    if (fitBounds && bounds.isValid()) {
      this.map.fitBounds(bounds, { maxZoom: 19, padding: [36, 36] });
    }
  }

  /** Adjusts zenithal raster overlay opacity in real time without re-rendering. */
  setZenithalOpacity(opacity: number): void {
    const clamped = Math.max(0, Math.min(1, opacity));
    for (const overlay of this.zenithalOverlays) {
      overlay.setOpacity(clamped);
    }
  }

  fitToPoints(points: readonly [number, number][], maxZoom = 18): void {
    if (!this.map || points.length === 0) return;
    const bounds = L.latLngBounds(points.map(([lat, lng]) => L.latLng(lat, lng)));
    if (bounds.isValid()) {
      this.map.fitBounds(bounds, { maxZoom, padding: [36, 36] });
    }
  }

  updateAlignments(polylines: MapAlignmentPolyline[], fitToAlignments = false): void {
    if (!this.alignmentsLayer || !this.map) return;
    this.alignmentsLayer.clearLayers();
    if (polylines.length === 0) return;

    const bounds = L.latLngBounds([]);
    for (const poly of polylines) {
      if (poly.points.length < 2) continue;
      const latLngs = poly.points.map(([lat, lng]) => L.latLng(lat, lng));
      for (const ll of latLngs) bounds.extend(ll);
      const line = L.polyline(latLngs, {
        color: poly.active ? '#0099cc' : '#33bce8',
        weight: poly.active ? 4 : 2.5,
        opacity: poly.active ? 0.95 : 0.7,
        className: 'gis-alignment-polyline'
      });
      line.bindPopup(`<strong>${escapePopupText(poly.name)}</strong><br/>${escapePopupText(poly.pkRange)}`);
      line.addTo(this.alignmentsLayer);
    }

    if (fitToAlignments && bounds.isValid()) {
      this.map.fitBounds(bounds, { maxZoom: 16, padding: [40, 40] });
    }
  }

  setCenter(lat: number, lng: number, zoom = 14): void {
    this.map?.setView([lat, lng], zoom);
  }

  invalidateSize(): void {
    this.map?.invalidateSize();
  }

  redrawTiles(): void {
    for (const layer of this.tileLayers) {
      layer.redraw();
    }
  }

  destroy(): void {
    this.map?.remove();
    this.map = null;
    this.zenithalLayer = null;
    this.contoursLayer = null;
    this.alignmentsLayer = null;
    this.markersLayer = null;
    this.zenithalOverlays = [];
    this.tileLayers = [];
  }
}

export const leafletService = new LeafletService();

/**
 * Leaflet popups take HTML. File names and LandXML alignment names come from user files, so they
 * are escaped before they reach `bindPopup`.
 */
export function escapePopupText(text: string): string {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
