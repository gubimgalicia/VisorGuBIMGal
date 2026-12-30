// Unit tests for the 3D terrain prototype: tile choice, quantized-mesh decoding and placement in
// the model's coordinates.
// Run: node --experimental-strip-types test/t205-terrain-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { latLngToMap } = await import('../src/domain/coordinates/Coordinates.ts');
const {
  TERRAIN_MAX_ROOTS,
  TERRAIN_ROOT_ZOOM,
  cutQuantizedMesh,
  decodeQuantizedMesh,
  terrainAreaForModel,
  terrainMeshForModel,
  terrainTileBox,
  terrainRootsFor,
  withSkirts
} = await import('../src/domain/gis/terrain.ts');

const { TerrainStreamer, terrainTileKey } = await import('../src/domain/gis/terrainStreamer.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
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

await test('decodes vertices, heights and indices', () => {
  const mesh = decodeQuantizedMesh(encode(SQUARE));
  assert.deepEqual([...mesh.u], [0, 1, 0, 1]);
  assert.deepEqual([...mesh.v], [0, 0, 1, 1]);
  assert.deepEqual([...mesh.height], [200, 300, 300, 200]);
  assert.deepEqual([...mesh.indices], SQUARE.indices);
});

await test('rejects cut or corrupt tiles', () => {
  const good = encode(SQUARE);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, 50)), RangeError);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, 100)), RangeError);
  assert.throws(() => decodeQuantizedMesh(good.slice(0, good.byteLength - 2)), RangeError);
  const bad = encode(SQUARE);
  new DataView(bad).setUint16(bad.byteLength - 2, 60000, true);
  assert.throws(() => decodeQuantizedMesh(bad), RangeError);
});

await test('roots cover the area, coarser for a huge model', () => {
  for (const [size, finest] of [[40, true], [300000, false]]) {
    const area = terrainAreaForModel(model(0.4, 537200, 4747300, 250, size), 10000);
    const tiles = terrainRootsFor(area);
    assert.ok(tiles.length > 0 && tiles.length <= TERRAIN_MAX_ROOTS);
    assert.equal(tiles[0].z === TERRAIN_ROOT_ZOOM, finest);
    const boxes = tiles.map(terrainTileBox);
    assert.ok(Math.min(...boxes.map((b) => b.west)) <= area.west);
    assert.ok(Math.max(...boxes.map((b) => b.east)) >= area.east);
    assert.ok(Math.min(...boxes.map((b) => b.south)) <= area.south);
    assert.ok(Math.max(...boxes.map((b) => b.north)) >= area.north);
  }
});

await test('terrain lands on its map position through a turned model', () => {
  const placed = model(0.7);
  const tile = terrainRootsFor(terrainAreaForModel(placed, 0))[0];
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

await test('a model without georeference gets no terrain', () => {
  const { bounds } = model(0);
  assert.equal(terrainAreaForModel({ bounds }, 750), null);
  assert.equal(terrainMeshForModel({ z: 15, x: 0, y: 0 }, decodeQuantizedMesh(encode(SQUARE)), { bounds }), null);
});

/** Area and mean height of a mesh over the unit square. */
function measure({ u, v, height, indices }) {
  let area = 0;
  let volume = 0;
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.subarray(i, i + 3);
    const part = Math.abs((u[b] - u[a]) * (v[c] - v[a]) - (u[c] - u[a]) * (v[b] - v[a])) / 2;
    area += part;
    volume += (part * (height[a] + height[b] + height[c])) / 3;
  }
  return { area, volume };
}

await test('cut pieces fill their tile and together keep the ground', () => {
  const from = { z: 16, x: 100, y: 200 };
  const mesh = decodeQuantizedMesh(encode({ ...SQUARE, u: [0, Q, 0, Q], v: [0, 0, Q, Q], indices: [0, 1, 2, 2, 1, 3] }));
  const whole = measure(mesh);
  let volume = 0;
  for (let i = 0; i < 64; i++) {
    const piece = cutQuantizedMesh(mesh, from, { z: 19, x: 800 + (i % 8), y: 1600 + Math.floor(i / 8) });
    const { area, volume: part } = measure(piece);
    assert.ok(Math.abs(area - 1) < 1e-9);
    assert.ok([...piece.u, ...piece.v].every((t) => t >= 0 && t <= 1));
    volume += part / 64;
  }
  assert.ok(Math.abs(volume - whole.volume) < 1e-6);
  assert.equal(cutQuantizedMesh(mesh, from, from), mesh);
});

await test('skirts hang from the four edges only', () => {
  const mesh = decodeQuantizedMesh(encode(SQUARE));
  const skirted = withSkirts(mesh, 12);
  assert.equal(skirted.indices.length, mesh.indices.length + 4 * 6);
  assert.deepEqual([...skirted.height.slice(0, 4)], [...mesh.height]);
  assert.equal(Math.min(...skirted.height), 200 - 12);
});

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A flat world of 1000 m around the origin per root, with the ground at height 0. */
function streamerWorld({ fail = () => false } = {}) {
  const world = { loaded: new Set(), removed: 0, drawn: [], status: null, time: 0, asked: [], peak: 0, active: 0 };
  const root = { z: 10, x: 0, y: 0 };
  const boxOf = ({ z, x, y }) => {
    const size = 20000 / 2 ** (z - 10);
    return { min: [x * size - 10000, y * size - 10000, 0], max: [(x + 1) * size - 10000, (y + 1) * size - 10000, 0] };
  };
  world.boxOf = boxOf;
  world.streamer = new TerrainStreamer({
    roots: [root],
    maxZoom: 19,
    load: async (id) => {
      world.asked.push(terrainTileKey(id));
      world.peak = Math.max(world.peak, ++world.active);
      await tick();
      world.active--;
      if (fail(id)) throw new Error('down');
      return boxOf(id);
    },
    add: (key) => world.loaded.add(key),
    remove: (key) => {
      world.removed++;
      world.loaded.delete(key);
      assert.ok(!world.drawn.includes(key), 'a drawn tile was removed');
    },
    draw: (keys) => (world.drawn = keys),
    onStatus: (status) => (world.status = status),
    now: () => world.time
  });
  /** The drawn tiles must cover the root exactly once, every time. */
  world.covered = () => world.drawn.reduce((sum, key) => sum + 4 ** (10 - Number(key.split('/')[0])), 0);
  world.settle = async (view) => {
    for (let i = 0; i < 400; i++) {
      world.streamer.update(view);
      if (world.drawn.length > 0) {
        assert.equal(world.covered(), 1);
        assert.ok(world.drawn.every((key) => world.loaded.has(key)));
      }
      await tick();
      if (!world.status.loading && i > 2) break;
    }
    world.streamer.update(view);
  };
  return world;
}
const view = (x, y, z, mayShow = () => true) => ({ eye: [x, y, z], pixelScale: 900, perspective: true, mayShow });
const zooms = (world) => world.drawn.map((key) => Number(key.split('/')[0]));

await test('detail follows the camera, without holes', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    const world = streamerWorld();
    await world.settle(view(0, 0, 50));
    assert.equal(Math.max(...zooms(world)), 19);
    assert.ok(Math.min(...zooms(world)) <= 13, 'far ground stays coarse');
    assert.ok(world.peak <= 8);
    await world.settle(view(0, 0, 40000));
    assert.ok(Math.max(...zooms(world)) <= 11, 'coarse again from afar');

    // Out of view: covered, but not refined.
    const away = streamerWorld();
    await away.settle(view(0, 0, 50, () => false));
    assert.deepEqual(away.drawn, ['10/0/0']);
  } finally {
    console.warn = warn;
  }
});

await test('tiles left behind are freed', async () => {
  const world = streamerWorld();
  for (let i = -4; i <= 4; i++) await world.settle({ ...view(i * 2000, i * 2000, 50), pixelScale: 300 });
  assert.ok(world.removed > 0);
  assert.ok(world.loaded.size <= 300, `${world.loaded.size} tiles kept`);
});

await test('a failed tile keeps its parent on screen and is asked for again later', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let down = true;
    const world = streamerWorld({ fail: ({ z }) => down && z === 11 });
    await world.settle(view(0, 0, 50));
    assert.deepEqual(world.drawn, ['10/0/0']);
    assert.deepEqual(world.status, { loading: false, failed: 4 });
    assert.equal(world.asked.length, 5);
    down = false;
    world.time = 31_000;
    await world.settle(view(0, 0, 50));
    assert.equal(world.status.failed, 0);
    assert.ok(world.drawn.length > 4);
  } finally {
    console.warn = warn;
  }
});

await test('another feed replaces the tiles on screen without holes, and only those', async () => {
  const world = streamerWorld();
  await world.settle(view(0, 0, 3000));
  const before = [...world.drawn];
  const served = [];
  world.streamer.refresh({
    maxZoom: 19,
    load: async (id) => {
      served.push(terrainTileKey(id));
      await tick();
      return world.boxOf(id);
    }
  });
  assert.deepEqual(world.drawn, before);
  await world.settle(view(0, 0, 3000));
  assert.deepEqual(world.drawn, before);
  assert.deepEqual([...served].sort(), [...before].sort());
});

console.log(`${passed} passed`);
