import type { TerrainTile } from '../../domain/kernel/RendererPort';
import {
  decodeQuantizedMesh,
  terrainAreaForModel,
  terrainMeshForModel,
  terrainTileBox,
  terrainTilesFor,
  type TerrainTileId
} from '../../domain/gis/terrain';
import type { ModelRecord } from '../../domain/models/ModelRecord';

const TERRAIN_URL = 'https://qm-mdt.idee.es/1.0.0/terrain';
const ORTHO_URL = 'https://www.ign.es/wms-inspire/pnoa-ma';
const ORTHO_PX = 1024;
const MARGIN_M = 750;
const PARALLEL_TILES = 6;

export interface TerrainLoadProgress {
  done: number;
  total: number;
  /** Tiles without terrain or without their orthophoto. */
  failed: number;
}

async function fetchOk(url: string, signal: AbortSignal, accept?: string): Promise<Response> {
  const response = await fetch(url, { signal, headers: accept ? { Accept: accept } : undefined });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response;
}

async function fetchMesh({ z, x, y }: TerrainTileId, signal: AbortSignal): Promise<ArrayBuffer> {
  const accept = 'application/vnd.quantized-mesh,application/octet-stream;q=0.9';
  return (await fetchOk(`${TERRAIN_URL}/${z}/${x}/${y}.terrain?v=1.1.0`, signal, accept)).arrayBuffer();
}

/** The PNOA orthophoto cut to exactly the tile's extent, so it needs no reprojection. */
async function fetchOrtho(tile: TerrainTileId, signal: AbortSignal): Promise<ImageBitmap> {
  const box = terrainTileBox(tile);
  const query = new URLSearchParams({
    SERVICE: 'WMS',
    VERSION: '1.3.0',
    REQUEST: 'GetMap',
    LAYERS: 'OI.OrthoimageCoverage',
    STYLES: '',
    CRS: 'EPSG:4326',
    // WMS 1.3.0 gives EPSG:4326 as latitude, longitude.
    BBOX: [box.south, box.west, box.north, box.east].join(','),
    WIDTH: String(ORTHO_PX),
    HEIGHT: String(ORTHO_PX),
    FORMAT: 'image/jpeg'
  });
  return createImageBitmap(await (await fetchOk(`${ORTHO_URL}?${query}`, signal)).blob());
}

/**
 * Loads the IGN's terrain and orthophoto around a georeferenced model, giving each tile as it
 * arrives. A tile without its photo is still given, untextured. Stops quietly once aborted.
 */
export async function loadIgnTerrain(
  model: ModelRecord,
  signal: AbortSignal,
  onTile: (tile: TerrainTile) => void,
  onProgress: (progress: TerrainLoadProgress) => void
): Promise<void> {
  const area = terrainAreaForModel(model, MARGIN_M);
  const pending = area ? terrainTilesFor(area) : [];
  const total = pending.length;
  let done = 0;
  let failed = 0;

  const loadOne = async (id: TerrainTileId): Promise<void> => {
    const [data, ortho] = await Promise.allSettled([fetchMesh(id, signal), fetchOrtho(id, signal)]);
    const image = ortho.status === 'fulfilled' ? ortho.value : null;
    try {
      if (signal.aborted) return;
      if (data.status === 'rejected') throw data.reason;
      const mesh = terrainMeshForModel(id, decodeQuantizedMesh(data.value), model);
      if (!mesh) throw new Error('Model without a usable georeference');
      onTile({ ...mesh, image });
      if (ortho.status === 'rejected') throw ortho.reason;
    } catch (err) {
      failed++;
      console.warn('Terrain tile failed:', err);
    } finally {
      image?.close();
    }
    onProgress({ done: ++done, total, failed });
  };

  onProgress({ done, total, failed });
  const worker = async (): Promise<void> => {
    for (let id = pending.shift(); id && !signal.aborted; id = pending.shift()) await loadOne(id);
  };
  await Promise.all(Array.from({ length: PARALLEL_TILES }, worker));
}
