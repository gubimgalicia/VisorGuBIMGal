import proj4 from 'proj4';
import type { CoordinateReference, ModelBounds } from '../models/ModelRecord';
import { onMap, type ScenePlacement } from './scenePlacement';

// ETRS89 / UTM zone 29N (Galicia & Western Spain)
proj4.defs(
  'EPSG:25829',
  '+proj=utm +zone=29 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs'
);

// ETRS89 / UTM zone 30N (Central Spain)
proj4.defs(
  'EPSG:25830',
  '+proj=utm +zone=30 +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs +type=crs'
);

// Santiago de Compostela (Galicia default center)
export const DEFAULT_GALICIA_CENTER: [number, number] = [42.8782, -8.5448];

export interface GeoLocation {
  lat: number;
  lng: number;
}

/** `[lat, lng]`, or null when proj4 does not know the CRS or the point is not on it. */
export function mapToLatLng(crsId: string, eastings: number, northings: number): [number, number] | null {
  if (!proj4.defs(crsId)) return null;
  try {
    const [lng, lat] = proj4(crsId, 'EPSG:4326', [eastings, northings]);
    return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
  } catch {
    return null;
  }
}

/** `[eastings, northings]` in `crsId`, or null when proj4 does not know the CRS. */
export function latLngToMap(crsId: string, lat: number, lng: number): [number, number] | null {
  if (!proj4.defs(crsId)) return null;
  try {
    const [eastings, northings] = proj4('EPSG:4326', crsId, [lng, lat]);
    return Number.isFinite(eastings) && Number.isFinite(northings) ? [eastings, northings] : null;
  } catch {
    return null;
  }
}

export function utm29NToLatLng(eastings: number, northings: number): GeoLocation {
  try {
    const [lng, lat] = proj4('EPSG:25829', 'EPSG:4326', [eastings, northings]);
    return { lat, lng };
  } catch (err) {
    console.warn('Failed to project UTM 29N to LatLng:', err);
    return { lat: DEFAULT_GALICIA_CENTER[0], lng: DEFAULT_GALICIA_CENTER[1] };
  }
}

export function latLngToUtm29N(lat: number, lng: number): [number, number] {
  try {
    const [eastings, northings] = proj4('EPSG:4326', 'EPSG:25829', [lng, lat]);
    return [eastings, northings];
  } catch (err) {
    console.warn('Failed to project LatLng to UTM 29N:', err);
    return [537000, 4747000];
  }
}

export function detectCrsFromText(name?: string, desc?: string): string | undefined {
  const text = `${name || ''} ${desc || ''}`.toUpperCase();
  if (text.includes('25829') || (text.includes('UTM') && text.includes('29'))) {
    return 'EPSG:25829';
  }
  if (text.includes('25830') || (text.includes('UTM') && text.includes('30'))) {
    return 'EPSG:25830';
  }
  if (text.includes('4326') || text.includes('WGS84')) {
    return 'EPSG:4326';
  }
  if (text.includes('3857') || text.includes('PSEUDO-MERCATOR')) {
    return 'EPSG:3857';
  }
  return undefined;
}

/**
 * The map pin at the model's origin, or at the nearest point of its box: with UTM coordinates in
 * the geometry the origin is thousands of kilometres away.
 */
export function withPinAtModel(
  { reference, placement }: ScenePlacement,
  bounds: ModelBounds | undefined
): CoordinateReference {
  if (!reference.crsId || !reference.localToMap || !bounds) return reference;
  const x = Math.min(Math.max(placement?.[12] ?? 0, bounds.min.x), bounds.max.x);
  const y = Math.min(Math.max(placement?.[13] ?? 0, bounds.min.y), bounds.max.y);
  const at = { x, y, z: bounds.min.z };
  const { e, n } = onMap(reference, { min: at, max: at });
  const latLng = mapToLatLng(reference.crsId, e, n);
  return latLng ? { ...reference, latLng } : reference;
}
