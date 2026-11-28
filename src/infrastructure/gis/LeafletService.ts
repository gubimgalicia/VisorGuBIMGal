import L from 'leaflet';
import { DEFAULT_GALICIA_CENTER } from '../../domain/coordinates/Coordinates';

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

export class LeafletService {
  private map: L.Map | null = null;
  private markersLayer: L.LayerGroup | null = null;
  private alignmentsLayer: L.LayerGroup | null = null;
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
      maxZoom: 19
    });

    // PNOA Ortofoto (IGN España WMS)
    const pnoaWms = L.tileLayer.wms('https://www.ign.es/wms-inspire/pnoa-ma', {
      layers: 'OI.OrthoimageCoverage',
      format: 'image/png',
      transparent: true,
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

    this.markersLayer = L.layerGroup().addTo(map);
    this.alignmentsLayer = L.layerGroup().addTo(map);

    if (onMapClick) {
      map.on('click', (e) => {
        onMapClick(e.latlng.lat, e.latlng.lng);
      });
    }

    this.map = map;
    return map;
  }

  updateModelMarkers(markers: MapMarkerData[]): void {
    if (!this.markersLayer || !this.map) return;
    this.markersLayer.clearLayers();

    const bounds = L.latLngBounds([]);

    for (const marker of markers) {
      const latLng = L.latLng(marker.lat, marker.lng);
      bounds.extend(latLng);

      const customIcon = L.divIcon({
        className: 'custom-map-pin',
        html: `<div style="background:#2563eb; color:white; border-radius:50%; width:28px; height:28px; display:flex; align-items:center; justify-content:center; box-shadow:0 2px 6px rgba(0,0,0,0.4); font-size:12px; font-weight:bold; border:2px solid white;">BIM</div>`,
        iconSize: [28, 28],
        iconAnchor: [14, 14]
      });

      const m = L.marker(latLng, { icon: customIcon });
      m.bindPopup(`<strong>${marker.title}</strong><br/>Coordenadas: ${marker.lat.toFixed(5)}, ${marker.lng.toFixed(5)}`);
      m.addTo(this.markersLayer);
    }

    if (markers.length > 0) {
      this.map.fitBounds(bounds, { maxZoom: 15, padding: [40, 40] });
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
      line.bindPopup(`<strong>${poly.name}</strong><br/>${poly.pkRange}`);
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
    this.markersLayer = null;
    this.alignmentsLayer = null;
    this.tileLayers = [];
  }
}

export const leafletService = new LeafletService();
