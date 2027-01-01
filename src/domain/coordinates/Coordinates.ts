import proj4 from 'proj4';
import type { CoordinateReference, ModelBounds } from '../models/ModelRecord';
import { onMap, type ScenePlacement } from './scenePlacement';

function defineUtm(firstCode: number, firstZone: number, lastZone: number, datum: string): void {
  for (let zone = firstZone; zone <= lastZone; zone++) {
    proj4.defs(`EPSG:${firstCode + zone - firstZone}`, `+proj=utm +zone=${zone} ${datum} +units=m +no_defs +type=crs`);
  }
}

const GRS80 = '+ellps=GRS80 +towgs84=0,0,0,0,0,0,0';
defineUtm(25828, 28, 38, GRS80); // ETRS89; Spain is in 25828 to 25831
defineUtm(4083, 28, 28, GRS80); // REGCAN95, Canary Islands
defineUtm(32601, 1, 60, '+datum=WGS84');
defineUtm(32701, 1, 60, '+south +datum=WGS84');
defineUtm(26901, 1, 23, GRS80); // NAD83
defineUtm(31965, 11, 22, GRS80); // SIRGAS 2000
defineUtm(31977, 17, 25, `+south ${GRS80}`);
defineUtm(28348, 48, 58, `+south ${GRS80}`); // GDA94
defineUtm(7848, 48, 58, `+south ${GRS80}`); // GDA2020
defineUtm(7791, 32, 34, GRS80); // RDN2008, Italy

/** National grids. The older datums are good to a few metres. */
const NATIONAL_CRS: Record<string, string> = {
  // Portugal, PT-TM06
  3763: `+proj=tmerc +lat_0=39.6682583333333 +lon_0=-8.13310833333333 +k=1 +x_0=0 +y_0=0 ${GRS80}`,
  // France, Lambert-93
  2154: `+proj=lcc +lat_0=46.5 +lon_0=3 +lat_1=49 +lat_2=44 +x_0=700000 +y_0=6600000 ${GRS80}`,
  // Belgium, Lambert 2008
  3812: `+proj=lcc +lat_0=50.797815 +lon_0=4.35921583333333 +lat_1=49.8333333333333 +lat_2=51.1666666666667 +x_0=649328 +y_0=665262 ${GRS80}`,
  // Netherlands, RD New
  28992: '+proj=sterea +lat_0=52.1561605555556 +lon_0=5.38763888888889 +k=0.9999079 +x_0=155000 +y_0=463000 +ellps=bessel +towgs84=565.4171,50.3319,465.5524,-0.398957,0.343988,-1.877402,4.0725',
  // United Kingdom, British National Grid
  27700: '+proj=tmerc +lat_0=49 +lon_0=-2 +k=0.9996012717 +x_0=400000 +y_0=-100000 +ellps=airy +towgs84=446.448,-125.157,542.06,0.15,0.247,0.842,-20.489',
  // Switzerland, LV95
  2056: '+proj=somerc +lat_0=46.9524055555556 +lon_0=7.43958333333333 +k_0=1 +x_0=2600000 +y_0=1200000 +ellps=bessel +towgs84=674.374,15.056,405.346,0,0,0,0',
  // Poland, PL-1992
  2180: `+proj=tmerc +lat_0=0 +lon_0=19 +k=0.9993 +x_0=500000 +y_0=-5300000 ${GRS80}`,
  // Sweden, SWEREF99 TM
  3006: `+proj=utm +zone=33 ${GRS80}`,
  // Finland, TM35FIN
  3067: `+proj=utm +zone=35 ${GRS80}`
};
for (const [code, definition] of Object.entries(NATIONAL_CRS)) {
  proj4.defs(`EPSG:${code}`, `${definition} +units=m +no_defs +type=crs`);
}

// Santiago de Compostela (Galicia default center)
export const DEFAULT_GALICIA_CENTER: [number, number] = [42.8782, -8.5448];

export interface GeoLocation {
  lat: number;
  lng: number;
}

/** Making a converter costs more than using it, and a plan has tens of thousands of points. */
const toWgs84 = new Map<string, proj4.Converter>();

/** `[lat, lng]`, or null when proj4 does not know the CRS or the point is not on it. */
export function mapToLatLng(crsId: string, eastings: number, northings: number): [number, number] | null {
  if (!proj4.defs(crsId)) return null;
  try {
    let converter = toWgs84.get(crsId);
    if (!converter) toWgs84.set(crsId, (converter = proj4(crsId, 'EPSG:4326')));
    const [lng, lat] = converter.forward([eastings, northings]);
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
