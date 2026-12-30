import { groundMaxZoom, imageRequests, type BaseMap, type ImageRequest, type Overlay, type TerrainSource } from '../../domain/gis/gisLayers';
import {
  cutQuantizedMesh,
  decodeQuantizedMesh,
  skirtDepth,
  terrainAreaForModel,
  terrainMeshForModel,
  terrainTileAtMost,
  terrainTileBox,
  withSkirts,
  type GeoBox,
  type QuantizedMesh,
  type TerrainTileId
} from '../../domain/gis/terrain';
import type { TerrainFeed } from '../../domain/gis/terrainStreamer';
import type { TerrainTile } from '../../domain/kernel/RendererPort';
import type { ModelRecord } from '../../domain/models/ModelRecord';

export interface GroundLayers {
  terrain: TerrainSource;
  base: BaseMap;
  /** Bottom to top. */
  overlays: readonly { layer: Overlay; /** 0 to 1. */ opacity: number }[];
}

const TILE_PX = 256;
const MAX_CACHED_MESHES = 300;
/** Some 30 kB each. */
const MAX_CACHED_IMAGES = 1000;
/** Metres around the model that a service without tiles is asked for. */
const SINGLE_MARGIN_M = 300;
const OVERLAY_TIMEOUT_MS = 20_000;
/** An overlay that fails this many times in a row is left out, not to hold back the ground. */
const MAX_FAILURES = 4;
const BLANK = '#d5d5cf';

class HttpError extends Error {
  readonly status: number;

  constructor(status: number, url: string) {
    super(`HTTP ${status}: ${url}`);
    this.status = status;
  }
}

/** Remembers the latest results and shares the ones under way; failures are forgotten. */
function createCache<T>(limit: number): (key: string, make: () => Promise<T>) => Promise<T> {
  const entries = new Map<string, Promise<T>>();
  return (key, make) => {
    const entry = entries.get(key) ?? make();
    entries.delete(key);
    entries.set(key, entry);
    entry.catch(() => {
      if (entries.get(key) === entry) entries.delete(key);
    });
    const oldest = entries.keys().next().value;
    if (entries.size > limit && oldest !== undefined) entries.delete(oldest);
    return entry;
  };
}

async function fetchMesh(url: string, signal: AbortSignal): Promise<QuantizedMesh> {
  const headers = { Accept: 'application/vnd.quantized-mesh,application/octet-stream;q=0.9' };
  const response = await fetch(url, { signal, headers });
  if (!response.ok) throw new HttpError(response.status, url);
  return decodeQuantizedMesh(await response.arrayBuffer());
}

async function fetchImage(url: string, signal: AbortSignal): Promise<Blob> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new HttpError(response.status, url);
  const blob = await response.blob();
  // A WMS tells its errors in XML, with a 200.
  if (!blob.type.startsWith('image/')) throw new Error(`Not an image: ${url}`);
  return blob;
}

/**
 * The ground under `model`, tile by tile, in its coordinates. What it downloads is kept between
 * feeds, so changing an opacity asks for nothing again. `onFailing` gives the overlays that do not answer.
 */
export function createGroundSource(
  model: ModelRecord,
  onFailing: (overlayIds: readonly string[]) => void
): (layers: GroundLayers) => TerrainFeed<TerrainTile> {
  const meshes = createCache<QuantizedMesh>(MAX_CACHED_MESHES);
  const images = createCache<Blob>(MAX_CACHED_IMAGES);
  const around = terrainAreaForModel(model, SINGLE_MARGIN_M);
  if (!around) throw new Error('Model without a usable georeference');

  const loadMesh = async (terrain: TerrainSource, id: TerrainTileId, signal: AbortSignal) => {
    const source = terrainTileAtMost(id, terrain.maxZoom);
    const url = terrain.url
      .replace('{z}', String(source.z))
      .replace('{x}', String(source.x))
      .replace('{y}', String(source.y));
    const mesh = await meshes(url, () => fetchMesh(url, signal));
    const placed = terrainMeshForModel(id, withSkirts(cutQuantizedMesh(mesh, source, id), skirtDepth(id.z)), model);
    if (!placed) throw new Error('Model without a usable georeference');
    return placed;
  };

  const loadImages = (requests: readonly ImageRequest[], signal: AbortSignal) =>
    Promise.all(
      requests.map(async ({ url, box }) => ({ blob: await images(url, () => fetchImage(url, signal)), box }))
    );

  return ({ terrain, base, overlays }) => {
    const failures = new Map<string, number>();

    const loadBase = async (id: TerrainTileId, signal: AbortSignal) => {
      try {
        return await loadImages(imageRequests(base.source, id, around), signal);
      } catch (err) {
        // Past the edge of a national map there is no tile: the ground goes on without its picture.
        if (err instanceof HttpError && (err.status === 404 || err.status === 400)) return [];
        throw err;
      }
    };

    const loadOverlay = async (layer: Overlay, id: TerrainTileId, signal: AbortSignal) => {
      const failed = failures.get(layer.id) ?? 0;
      if (id.z < layer.minZoom || failed >= MAX_FAILURES) return [];
      try {
        const limit = AbortSignal.any([signal, AbortSignal.timeout(OVERLAY_TIMEOUT_MS)]);
        const loaded = await loadImages(imageRequests(layer.source, id, around), limit);
        if (failures.delete(layer.id)) onFailing([...failures.keys()]);
        return loaded;
      } catch (err) {
        if (signal.aborted) throw err;
        // Tiled services answer 404 where there is nothing to draw.
        if (err instanceof HttpError && err.status === 404) return [];
        console.warn(`GIS layer ${layer.id} failed:`, err);
        failures.set(layer.id, failed + 1);
        onFailing([...failures.keys()]);
        return [];
      }
    };

    return {
      maxZoom: groundMaxZoom(terrain, [base.source, ...overlays.map(({ layer }) => layer.source)]),
      load: async (id, signal) => {
        const [placed, background, ...above] = await Promise.all([
          loadMesh(terrain, id, signal),
          loadBase(id, signal),
          ...overlays.map(({ layer }) => loadOverlay(layer, id, signal))
        ]);
        const image = await compose(terrainTileBox(id), [
          { pieces: background, opacity: 1 },
          ...above.map((pieces, i) => ({ pieces, opacity: overlays[i].opacity }))
        ]);
        return { ...placed, image };
      }
    };
  };
}

async function compose(
  tile: GeoBox,
  layers: readonly { pieces: readonly { blob: Blob; box: GeoBox }[]; opacity: number }[]
): Promise<ImageBitmap> {
  const canvas = new OffscreenCanvas(TILE_PX, TILE_PX);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  context.fillStyle = BLANK;
  context.fillRect(0, 0, TILE_PX, TILE_PX);
  const perLng = TILE_PX / (tile.east - tile.west);
  // Within one tile Mercator's rows are even to a tenth of a pixel, so stretching is enough.
  const perLat = TILE_PX / (tile.north - tile.south);
  for (const { pieces, opacity } of layers) {
    context.globalAlpha = opacity;
    for (const { blob, box } of pieces) {
      const bitmap = await createImageBitmap(blob);
      // Whole pixels: a seam shows between two images that share one.
      const left = Math.round((box.west - tile.west) * perLng);
      const top = Math.round((tile.north - box.north) * perLat);
      const right = Math.round((box.east - tile.west) * perLng);
      const bottom = Math.round((tile.north - box.south) * perLat);
      context.drawImage(bitmap, left, top, right - left, bottom - top);
      bitmap.close();
    }
  }
  return canvas.transferToImageBitmap();
}
