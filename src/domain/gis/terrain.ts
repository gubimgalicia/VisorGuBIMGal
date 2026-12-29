import {
  applyAffine2DPoint,
  extractAffine2DFromLocalToMap,
  invertAffine2D
} from '../alignment/landXml';
import { latLngToMap, mapToLatLng } from '../coordinates/Coordinates';
import type { ModelRecord } from '../models/ModelRecord';

/** Geographic extent in degrees. */
export interface GeoBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** A tile of the EPSG:4326 TMS pyramid: two tiles at level 0, `y` counted from the south. */
export interface TerrainTileId {
  z: number;
  x: number;
  y: number;
}

/** A decoded quantized-mesh-1.0 tile. `u` runs west to east and `v` south to north, in 0..1. */
export interface QuantizedMesh {
  u: Float64Array;
  v: Float64Array;
  /** Metres, in the source's vertical reference. */
  height: Float64Array;
  indices: Uint32Array;
}

/** Terrain in a model's own coordinates, ready for the renderer. */
export interface TerrainMesh {
  origin: readonly [number, number, number];
  /** xyz per vertex, relative to `origin`. */
  positions: Float32Array;
  /** Per vertex, `(0, 0)` at the image's north-west corner. */
  uvs: Float32Array;
  indices: Uint32Array;
}

type GeoreferencedModel = Pick<ModelRecord, 'bounds' | 'coordinateReference'>;

/** Finest level used: tiles about 610 m tall. */
export const TERRAIN_MAX_ZOOM = 15;
export const TERRAIN_MAX_TILES = 30;
const QUANT_MAX = 32767;
const HEADER_BYTES = 88;

export function terrainTileBox({ z, x, y }: TerrainTileId): GeoBox {
  const span = 180 / 2 ** z;
  return {
    west: x * span - 180,
    east: (x + 1) * span - 180,
    south: y * span - 90,
    north: (y + 1) * span - 90
  };
}

/** The extent of the model plus `marginM` metres around it; null when it cannot be placed. */
export function terrainAreaForModel(model: GeoreferencedModel, marginM: number): GeoBox | null {
  const { bounds, coordinateReference } = model;
  const crsId = coordinateReference?.crsId;
  const toMap = coordinateReference?.localToMap && extractAffine2DFromLocalToMap(coordinateReference.localToMap);
  if (!bounds || !crsId || !toMap) return null;
  const { min, max } = bounds;
  const corners = [
    [min.x - marginM, min.y - marginM],
    [max.x + marginM, min.y - marginM],
    [max.x + marginM, max.y + marginM],
    [min.x - marginM, max.y + marginM]
  ].map(([x, y]) => {
    const [e, n] = applyAffine2DPoint(toMap, [x, y]);
    return mapToLatLng(crsId, e, n);
  });
  if (!corners.every((corner) => corner !== null)) return null;
  const lats = corners.map(([lat]) => lat);
  const lngs = corners.map(([, lng]) => lng);
  return {
    south: Math.min(...lats),
    north: Math.max(...lats),
    west: Math.min(...lngs),
    east: Math.max(...lngs)
  };
}

/** The tiles covering `area`, at the finest level that needs no more than `TERRAIN_MAX_TILES`. */
export function terrainTilesFor(area: GeoBox): TerrainTileId[] {
  for (let z = TERRAIN_MAX_ZOOM; z >= 0; z--) {
    const span = 180 / 2 ** z;
    const x0 = Math.floor((area.west + 180) / span);
    const x1 = Math.floor((area.east + 180) / span);
    const y0 = Math.floor((area.south + 90) / span);
    const y1 = Math.floor((area.north + 90) / span);
    const columns = x1 - x0 + 1;
    const count = columns * (y1 - y0 + 1);
    if (count > TERRAIN_MAX_TILES) continue;
    return Array.from({ length: count }, (_, i) => ({
      z,
      x: x0 + (i % columns),
      y: y0 + Math.floor(i / columns)
    }));
  }
  return [];
}

/** Throws a RangeError when the data is cut short or points outside itself. */
export function decodeQuantizedMesh(data: ArrayBuffer): QuantizedMesh {
  const view = new DataView(data);
  const minHeight = view.getFloat32(24, true);
  const maxHeight = view.getFloat32(28, true);
  const count = view.getUint32(HEADER_BYTES, true);
  let at = HEADER_BYTES + 4;
  if (at + count * 6 > data.byteLength) throw new RangeError('Truncated terrain tile');

  // Each value is the zigzag-encoded difference from the one before.
  const readDeltas = (scale: (value: number) => number): Float64Array => {
    const out = new Float64Array(count);
    let value = 0;
    for (let i = 0; i < count; i++, at += 2) {
      const encoded = view.getUint16(at, true);
      value += (encoded >> 1) ^ -(encoded & 1);
      out[i] = scale(value / QUANT_MAX);
    }
    return out;
  };
  const u = readDeltas((t) => t);
  const v = readDeltas((t) => t);
  const height = readDeltas((t) => minHeight + t * (maxHeight - minHeight));

  const wide = count > 65536;
  if (wide) at = Math.ceil(at / 4) * 4;
  const indexCount = view.getUint32(at, true) * 3;
  at += 4;
  const indexBytes = wide ? 4 : 2;
  if (at + indexCount * indexBytes > data.byteLength) throw new RangeError('Truncated terrain tile');
  const indices = new Uint32Array(indexCount);
  // High water mark encoding: 0 is a vertex not used before.
  let highest = 0;
  for (let i = 0; i < indexCount; i++, at += indexBytes) {
    const code = wide ? view.getUint32(at, true) : view.getUint16(at, true);
    const index = highest - code;
    if (index < 0 || index >= count) throw new RangeError('Terrain index out of range');
    indices[i] = index;
    if (code === 0) highest++;
  }
  return { u, v, height, indices };
}

/**
 * Moves a tile into the model's coordinates: degrees to the model's CRS, then the inverse of
 * `localToMap`. Heights are taken as metres in the CRS's vertical reference. Null when the model
 * cannot be placed.
 */
export function terrainMeshForModel(
  tile: TerrainTileId,
  mesh: QuantizedMesh,
  model: GeoreferencedModel
): TerrainMesh | null {
  const crsId = model.coordinateReference?.crsId;
  const m = model.coordinateReference?.localToMap;
  const toMap = m && extractAffine2DFromLocalToMap(m);
  const toLocal = toMap && invertAffine2D(toMap);
  if (!crsId || !m || !toLocal || !(Math.abs(m[10]) > 1e-12)) return null;

  const box = terrainTileBox(tile);
  const count = mesh.u.length;
  const absolute = new Float64Array(count * 3);
  const uvs = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    const lat = box.south + mesh.v[i] * (box.north - box.south);
    const lng = box.west + mesh.u[i] * (box.east - box.west);
    const map = latLngToMap(crsId, lat, lng);
    if (!map) return null;
    const [x, y] = applyAffine2DPoint(toLocal, map);
    absolute.set([x, y, (mesh.height[i] - m[2] * x - m[6] * y - m[14]) / m[10]], i * 3);
    uvs.set([mesh.u[i], 1 - mesh.v[i]], i * 2);
  }
  const origin = [absolute[0], absolute[1], absolute[2]] as const;
  const positions = Float32Array.from(absolute, (value, i) => value - origin[i % 3]);
  return { origin, positions, uvs, indices: mesh.indices };
}
