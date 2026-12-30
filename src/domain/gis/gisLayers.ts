import { terrainTileAtMost, terrainTileBox, type GeoBox, type TerrainTileId } from './terrain';

export type Ring = readonly (readonly [lng: number, lat: number])[];

export type GisTheme = 'geology' | 'flood' | 'territory' | 'cadastre';

export interface GisLayer {
  id: string;
  /** The product's own name: not translated. */
  name: string;
  /** ISO 3166 code; absent when worldwide. */
  country?: string;
  /** Where it has data; absent when worldwide. */
  area?: readonly Ring[];
  credit: string;
  /** The licence or terms of use. */
  terms: string;
}

/** Heights above sea level as quantized-mesh, in the EPSG:4326 TMS pyramid. */
export interface TerrainSource extends GisLayer {
  /** With `{z}`, `{x}` and `{y}`. */
  url: string;
  maxZoom: number;
}

export type ImageSource =
  /** The terrain's own pyramid: `{y}` counts from the north. */
  | { kind: 'geodetic'; url: string; maxZoom: number }
  /** Web Mercator tiles; `{-y}` counts from the south. */
  | { kind: 'mercator'; url: string; maxZoom: number }
  | {
      kind: 'wms';
      url: string;
      layers: string;
      format: 'image/png' | 'image/jpeg';
      /** Finer than this the service draws nothing, or nothing new: finer tiles take a piece of this one. */
      maxZoom?: number;
      /** One image around the model instead of one per tile, for services that forbid tiled requests. */
      single?: boolean;
    };

export interface BaseMap extends GisLayer {
  source: ImageSource;
}

export interface Overlay extends GisLayer {
  theme: GisTheme;
  source: ImageSource;
  /** Coarser tiles go without it: the service would draw nothing, or far too much. */
  minZoom: number;
}

export interface ImageRequest {
  url: string;
  box: GeoBox;
}

/** 15 cm per pixel. */
const GROUND_MAX_ZOOM = 19;
const TILE_PX = 256;
const SINGLE_PX = 2048;

function insideRing(ring: Ring, lng: number, lat: number): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function layersAt<T extends GisLayer>(layers: readonly T[], [lat, lng]: readonly [number, number]): T[] {
  return layers.filter(({ area }) => !area || area.some((ring) => insideRing(ring, lng, lat)));
}

/** The layer asked for, or the first one when it is not available here. */
export function pickLayer<T extends GisLayer>(available: readonly T[], id: string | null): T {
  return available.find((layer) => layer.id === id) ?? available[0];
}

/** How fine the ground's tiles need to be for these sources. */
export function groundMaxZoom(terrain: TerrainSource, images: readonly ImageSource[]): number {
  const finest = images.map((image) => {
    if (image.kind === 'wms') return GROUND_MAX_ZOOM;
    // A Mercator tile is as wide as a tile one level coarser in the terrain's pyramid.
    return image.kind === 'mercator' ? image.maxZoom - 1 : image.maxZoom;
  });
  return Math.min(GROUND_MAX_ZOOM, Math.max(terrain.maxZoom, ...finest));
}

function mercatorRow(lat: number, rows: number): number {
  return ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * rows;
}

function mercatorLat(row: number, rows: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / rows))) * 180) / Math.PI;
}

function fill(url: string, z: number, x: number, y: number, rows: number): string {
  return url
    .replace('{z}', String(z))
    .replace('{x}', String(x))
    .replace('{-y}', String(rows - 1 - y))
    .replace('{y}', String(y));
}

function mercatorRequests(url: string, maxZoom: number, tile: TerrainTileId): ImageRequest[] {
  const box = terrainTileBox(tile);
  const z = Math.min(tile.z + 1, maxZoom);
  const rows = 2 ** z;
  const x = Math.floor(tile.x / 2 ** (tile.z + 1 - z));
  const west = (x / rows) * 360 - 180;
  const first = Math.max(0, Math.floor(mercatorRow(box.north, rows)));
  const last = Math.min(rows - 1, Math.ceil(mercatorRow(box.south, rows)) - 1);
  return Array.from({ length: Math.max(0, last - first + 1) }, (_, i) => {
    const y = first + i;
    return {
      url: fill(url, z, x, y, rows),
      box: { west, east: west + 360 / rows, north: mercatorLat(y, rows), south: mercatorLat(y + 1, rows) }
    };
  });
}

function overlaps(a: GeoBox, b: GeoBox): boolean {
  return a.west < b.east && b.west < a.east && a.south < b.north && b.south < a.north;
}

/** The images that cover a tile of the ground. `around` is what a `single` image takes in. */
export function imageRequests(source: ImageSource, tile: TerrainTileId, around: GeoBox): ImageRequest[] {
  if (source.kind === 'mercator') return mercatorRequests(source.url, source.maxZoom, tile);
  if (source.kind === 'geodetic') {
    const from = terrainTileAtMost(tile, source.maxZoom);
    const rows = 2 ** from.z;
    return [{ url: fill(source.url, from.z, from.x, rows - 1 - from.y, rows), box: terrainTileBox(from) }];
  }
  const box = source.single ? around : terrainTileBox(terrainTileAtMost(tile, source.maxZoom ?? tile.z));
  if (source.single && !overlaps(box, terrainTileBox(tile))) return [];
  const size = String(source.single ? SINGLE_PX : TILE_PX);
  const query = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.1.1',
    REQUEST: 'GetMap',
    LAYERS: source.layers,
    STYLES: '',
    SRS: 'EPSG:4326',
    BBOX: [box.west, box.south, box.east, box.north].join(),
    WIDTH: size,
    HEIGHT: size,
    FORMAT: source.format,
    TRANSPARENT: source.format === 'image/png' ? 'TRUE' : 'FALSE'
  });
  return [{ url: `${source.url}?${query}`, box }];
}
