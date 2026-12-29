import type { TerrainTile } from '../../domain/kernel/RendererPort';
import {
  cutQuantizedMesh,
  decodeQuantizedMesh,
  skirtDepth,
  terrainMeshForModel,
  withSkirts,
  type QuantizedMesh,
  type TerrainTileId
} from '../../domain/gis/terrain';
import type { ModelRecord } from '../../domain/models/ModelRecord';

const TERRAIN_URL = 'https://qm-mdt.idee.es/1.0.0/terrain';
const ORTHO_URL = 'https://www.ign.es/wmts/pnoa-ma';
/** The IGN's terrain ends here; finer tiles take their part of one of these. */
const MESH_MAX_ZOOM = 16;
/** 15 cm per pixel. */
export const IGN_MAX_ZOOM = 19;
const MAX_CACHED_MESHES = 300;

async function fetchOk(url: string, signal: AbortSignal, accept?: string): Promise<Response> {
  const response = await fetch(url, { signal, headers: accept ? { Accept: accept } : undefined });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return response;
}

async function fetchMesh({ z, x, y }: TerrainTileId, signal: AbortSignal): Promise<QuantizedMesh> {
  const accept = 'application/vnd.quantized-mesh,application/octet-stream;q=0.9';
  const response = await fetchOk(`${TERRAIN_URL}/${z}/${x}/${y}.terrain?v=1.1.0`, signal, accept);
  return decodeQuantizedMesh(await response.arrayBuffer());
}

/** The PNOA tile of the same extent: both pyramids are EPSG:4326, this one counted from the north. */
async function fetchOrtho({ z, x, y }: TerrainTileId, signal: AbortSignal): Promise<ImageBitmap> {
  const query = new URLSearchParams({
    SERVICE: 'WMTS',
    VERSION: '1.0.0',
    REQUEST: 'GetTile',
    LAYER: 'OI.OrthoimageCoverage',
    STYLE: 'default',
    TILEMATRIXSET: 'EPSG:4326',
    TILEMATRIX: `EPSG:4326:${z}`,
    TILEROW: String(2 ** z - 1 - y),
    TILECOL: String(x),
    FORMAT: 'image/jpeg'
  });
  return createImageBitmap(await (await fetchOk(`${ORTHO_URL}?${query}`, signal)).blob());
}

/** Loads the IGN's terrain with its orthophoto, tile by tile, in the coordinates of `model`. */
export function ignTileLoader(
  model: ModelRecord
): (id: TerrainTileId, signal: AbortSignal) => Promise<TerrainTile> {
  const meshes = new Map<string, Promise<QuantizedMesh>>();

  const sharedMesh = (id: TerrainTileId, signal: AbortSignal): Promise<QuantizedMesh> => {
    const key = `${id.z}/${id.x}/${id.y}`;
    const known = meshes.get(key);
    if (known) return known;
    const mesh = fetchMesh(id, signal);
    mesh.catch(() => meshes.delete(key));
    meshes.set(key, mesh);
    const oldest = meshes.keys().next().value;
    if (meshes.size > MAX_CACHED_MESHES && oldest !== undefined) meshes.delete(oldest);
    return mesh;
  };

  return async (id, signal) => {
    const up = 2 ** Math.max(0, id.z - MESH_MAX_ZOOM);
    const source = { z: Math.min(id.z, MESH_MAX_ZOOM), x: Math.floor(id.x / up), y: Math.floor(id.y / up) };
    const [mesh, image] = await Promise.all([sharedMesh(source, signal), fetchOrtho(id, signal)]);
    const cut = withSkirts(cutQuantizedMesh(mesh, source, id), skirtDepth(id.z));
    const placed = terrainMeshForModel(id, cut, model);
    if (!placed) throw new Error('Model without a usable georeference');
    return { ...placed, image };
  };
}
