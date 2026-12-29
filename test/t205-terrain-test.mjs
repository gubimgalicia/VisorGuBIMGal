// Unit tests for the 3D terrain prototype: tile choice, quantized-mesh decoding and placement in
// the model's coordinates.
// Run: node --experimental-strip-types test/t205-terrain-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { latLngToMap } = await import('../src/domain/coordinates/Coordinates.ts');
const {
  TERRAIN_MAX_TILES,
  TERRAIN_MAX_ZOOM,
  decodeQuantizedMesh,
  terrainAreaForModel,
  terrainMeshForModel,
  terrainTileBox,
  terrainTilesFor
} = await import('../src/domain/gis/terrain.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

/** Writes a quantized-mesh tile from plain quantized values and indices. */
function encode({ min, max, u, v, h, indices }) {
  const buffer = new ArrayBuffer(92 + u.length * 6 + 4 + indices.length * 2);
  const view = new DataView(buffer);
  view.setFloat32(24, min, true);
  view.setFloat32(28, max, true);
  view.setUint32(88, u.length, true);
  let at = 92;
  for (const values of [u, v, h]) {
    let last = 0;
    for (const value of values) {
      const delta = value - last;
      view.setUint16(at, (delta << 1) ^ (delta >> 31), true);
      last = value;
      at += 2;
    }
  }
  view.setUint32(at, indices.length / 3, true);
  at += 4;
  let highest = 0;
  for (const index of indices) {
    view.setUint16(at, highest - index, true);
    if (index === highest) highest++;
    at += 2;
  }
  return buffer;
}

const Q = 32767;
const SQUARE = { min: 200, max: 300, u: [0, Q, 0, Q], v: [0, 0, Q, Q], h: [0, Q, Q, 0], indices: [0, 1, 2, 2, 1, 3] };

/** A model turned by `angle` whose origin is at (e, n, z) in UTM 29N. */
function model(angle, e = 537200, n = 4747300, z = 250, size = 40) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  return {
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: size, y: 20, z: 10 } },
    coordinateReference: {
      crsId: 'EPSG:25829',
      source: 'ifc-map-conversion',
      confidence: 'verified',
      localToMap: [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, e, n, z, 1]
    }
  };
}

test('decodes vertices, heights and indices', () => {
  const mesh = decodeQuantizedMesh(encode(SQUARE));
  assert.deepEqual([...mesh.u], [0, 1, 0, 1]);
  assert.deepEqual([...mesh.v], [0, 0, 1, 1]);
  assert.deepEqual([...mesh.height], [200, 300, 300, 200]);
  assert.deepEqual([...mesh.indices], SQUARE.indices);
});

test('rejects cut or corrupt tiles', () => {
  const good = encode(SQUARE);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, 50)), RangeError);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, 100)), RangeError);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, good.byteLength - 2)), RangeError);
  const bad = encode(SQUARE);
  new DataView(bad).setUint16(bad.byteLength - 2, 60000, true);
  assert.throws(() => decodeQuantizedMesh(bad), RangeError);
});

test('tiles cover the area, coarser for a long model', () => {
  for (const [size, finest] of [[40, true], [20000, false]]) {
    const area = terrainAreaForModel(model(0.4, 537200, 4747300, 250, size), 750);
    const tiles = terrainTilesFor(area);
    assert.ok(tiles.length > 0 && tiles.length <= TERRAIN_MAX_TILES);
    assert.equal(tiles[0].z === TERRAIN_MAX_ZOOM, finest);
    const boxes = tiles.map(terrainTileBox);
    assert.ok(Math.min(...boxes.map((b) => b.west)) <= area.west);
    assert.ok(Math.max(...boxes.map((b) => b.east)) >= area.east);
    assert.ok(Math.min(...boxes.map((b) => b.south)) <= area.south);
    assert.ok(Math.max(...boxes.map((b) => b.north)) >= area.north);
  }
});

test('terrain lands on its map position through a turned model', () => {
  const placed = model(0.7);
  const tile = terrainTilesFor(terrainAreaForModel(placed, 0))[0];
  const box = terrainTileBox(tile);
  const mesh = terrainMeshForModel(tile, decodeQuantizedMesh(encode(SQUARE)), placed);
  const m = placed.coordinateReference.localToMap;
  const corners = [[box.south, box.west, 200], [box.south, box.east, 300], [box.north, box.west, 300], [box.north, box.east, 200]];
  corners.forEach(([lat, lng, height], i) => {
    const [x, y, z] = [0, 1, 2].map((k) => mesh.origin[k] + mesh.positions[i * 3 + k]);
    const [e, n] = latLngToMap('EPSG:25829', lat, lng);
    assert.ok(Math.hypot(m[0] * x + m[4] * y + m[12] - e, m[1] * x + m[5] * y + m[13] - n) < 1e-3);
    assert.ok(Math.abs(z + m[14] - height) < 1e-3);
  });
  // The image's first row is the north edge.
  assert.deepEqual([...mesh.uvs], [0, 1, 1, 1, 0, 0, 1, 0]);
});

test('a model without georeference gets no terrain', () => {
  const { bounds } = model(0);
  assert.equal(terrainAreaForModel({ bounds }, 750), null);
  assert.equal(terrainMeshForModel({ z: 15, x: 0, y: 0 }, decodeQuantizedMesh(encode(SQUARE)), { bounds }), null);
});

console.log(`${passed} passed`);
