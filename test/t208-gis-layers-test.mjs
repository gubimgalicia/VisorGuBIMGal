// Unit tests for the GIS catalogue: what each place is offered and which images cover a tile.
// Run: node --experimental-strip-types test/t208-gis-layers-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { BASE_MAPS, OVERLAYS, TERRAINS } = await import('../src/domain/gis/gisCatalogue.ts');
const { groundMaxZoom, imageRequests, layersAt, pickLayer } = await import('../src/domain/gis/gisLayers.ts');
const { terrainTileBox } = await import('../src/domain/gis/terrain.ts');
const { latLngToMap, mapToLatLng } = await import('../src/domain/coordinates/Coordinates.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

const tileAt = (lat, lng, z) => ({ z, x: Math.floor((lng + 180) / (180 / 2 ** z)), y: Math.floor((lat + 90) / (180 / 2 ** z)) });
const AROUND = { west: -8.73, south: 42.23, east: -8.71, north: 42.25 };

test('every layer is complete, unique and allowed by the desktop policy', () => {
  const all = [...TERRAINS, ...BASE_MAPS, ...OVERLAYS];
  assert.equal(new Set(all.map(({ id }) => id)).size, all.length);
  const policy = readFileSync('desktop/content-security-policy.txt', 'utf8');
  const allowed = policy.match(/connect-src ([^;]*)/)[1].split(' ');
  for (const layer of all) {
    const { origin, protocol } = new URL(layer.url ?? layer.source.url);
    assert.equal(protocol, 'https:', layer.id);
    assert.ok(allowed.includes(origin), `${origin} is missing from the desktop policy`);
    assert.ok(layer.name && layer.credit && layer.terms.startsWith('https://'), layer.id);
    assert.equal(Boolean(layer.country), Boolean(layer.area), layer.id);
  }
});

test('each place gets its national layers first, and the worldwide ones always', () => {
  const best = (lat, lng) => [pickLayer(layersAt(TERRAINS, [lat, lng]), null).id, pickLayer(layersAt(BASE_MAPS, [lat, lng]), null).id];
  for (const [lat, lng] of [[42.24, -8.72], [43.36, -8.41], [42.0, -8.64], [40.42, -3.7], [41.39, 2.17], [37.39, -5.99], [28.1, -15.4], [39.57, 2.65], [38.88, -6.97]])
    assert.deepEqual(best(lat, lng), ['es-ign-mdt', 'es-pnoa'], `${lat}, ${lng}`);
  assert.deepEqual(best(38.72, -9.14), ['world-reearth', 'pt-ortos']);
  assert.deepEqual(best(41.15, -8.61), ['world-reearth', 'pt-ortos']);
  assert.deepEqual(best(48.86, 2.35), ['world-reearth', 'fr-ortho']);
  assert.deepEqual(best(-1.29, 36.82), ['world-reearth', 'world-sentinel2']);
  assert.equal(pickLayer(layersAt(BASE_MAPS, [48.86, 2.35]), 'es-pnoa').id, 'fr-ortho');
});

test('Mercator tiles cover the ground tile, also past their finest zoom', () => {
  for (const z of [10, 14, 19]) {
    const tile = tileAt(42.24, -8.72, z);
    const box = terrainTileBox(tile);
    const requests = imageRequests({ kind: 'mercator', url: 'https://t/{z}/{x}/{y}', maxZoom: 17 }, tile, AROUND);
    assert.ok(requests.length <= 3);
    assert.ok(requests[0].box.north >= box.north && requests.at(-1).box.south <= box.south);
    for (const [i, r] of requests.entries()) {
      assert.ok(r.box.west <= box.west && r.box.east >= box.east);
      if (i > 0) assert.ok(Math.abs(r.box.north - requests[i - 1].box.south) < 1e-12);
    }
  }
  // The tile OpenStreetMap has at this point.
  const urls = imageRequests({ kind: 'mercator', url: 'https://t/{z}/{x}/{y}', maxZoom: 19 }, tileAt(42.24, -8.72, 14), AROUND).map((r) => r.url);
  assert.ok(urls.includes('https://t/15/15590/12134'), urls.join());
  const [flipped] = imageRequests({ kind: 'mercator', url: 'https://t/{z}/{x}/{-y}', maxZoom: 19 }, tileAt(42.24, -8.72, 14), AROUND);
  assert.equal(Number(flipped.url.split('/').at(-1)) + Number(urls[0].split('/').at(-1)), 2 ** 15 - 1);
});

test('geodetic tiles count their rows from the north', () => {
  const [request] = imageRequests({ kind: 'geodetic', url: 'https://t/{z}/{x}/{y}', maxZoom: 19 }, { z: 2, x: 5, y: 3 }, AROUND);
  assert.deepEqual(request, { url: 'https://t/2/5/0', box: terrainTileBox({ z: 2, x: 5, y: 3 }) });
  const [parent] = imageRequests({ kind: 'geodetic', url: 'https://t/{z}/{x}/{y}', maxZoom: 1 }, { z: 2, x: 5, y: 3 }, AROUND);
  assert.deepEqual(parent, { url: 'https://t/1/2/0', box: terrainTileBox({ z: 1, x: 2, y: 1 }) });
});

test('a WMS is asked once per tile, or once for all when it forbids tiles', () => {
  const tile = tileAt(42.24, -8.72, 16);
  const next = { ...tile, x: tile.x + 1 };
  const source = { kind: 'wms', url: 'https://w', layers: 'A,B', format: 'image/png' };
  const [one] = imageRequests(source, tile, AROUND);
  const box = terrainTileBox(tile);
  const query = new URL(one.url).searchParams;
  assert.equal(query.get('BBOX'), [box.west, box.south, box.east, box.north].join());
  assert.equal(query.get('LAYERS'), 'A,B');
  assert.deepEqual(imageRequests({ ...source, maxZoom: 15 }, tile, AROUND)[0].box, terrainTileBox(tileAt(42.24, -8.72, 15)));
  const single = { ...source, single: true };
  assert.deepEqual(imageRequests(single, tile, AROUND), imageRequests(single, next, AROUND));
  assert.deepEqual(imageRequests(single, tileAt(43, -8, 16), AROUND), []);
});

test('the ground is as fine as its finest image', () => {
  const terrain = { ...TERRAINS[1], maxZoom: 14 };
  assert.equal(groundMaxZoom(terrain, [{ kind: 'mercator', url: '', maxZoom: 10 }]), 14);
  assert.equal(groundMaxZoom(terrain, [{ kind: 'mercator', url: '', maxZoom: 17 }]), 16);
  assert.equal(groundMaxZoom(terrain, [{ kind: 'mercator', url: '', maxZoom: 22 }]), 19);
});

test('models all over the world can be placed', () => {
  // Published control points of each grid: [EPSG, lat, lng, easting, northing, metres].
  for (const [code, lat, lng, east, north, tolerance] of [
    [2154, 46.5, 3, 700000, 6600000, 0.01],
    [28992, 52.155172897, 5.387203657, 155000, 463000, 1],
    [27700, 52.6580078, 1.716074, 651409.804, 313177.45, 5],
    [2056, 46.9510827, 7.4386324, 2600000, 1200000, 2],
    [3763, 39.6682583333, -8.1331083333, 0, 0, 0.01],
    [3812, 50.797815, 4.3592158333, 649328, 665262, 0.01],
    [2180, 0, 19, 500000, -5300000, 0.01],
    [32719, -33.45, -70.66, 345706, 6297446, 2000],
    [7856, -33.87, 151.21, 334400, 6251000, 2000]
  ]) {
    const [e, n] = latLngToMap(`EPSG:${code}`, lat, lng);
    assert.ok(Math.hypot(e - east, n - north) < tolerance, `EPSG:${code}: ${e}, ${n}`);
    const [backLat, backLng] = mapToLatLng(`EPSG:${code}`, e, n);
    assert.ok(Math.hypot(backLat - lat, backLng - lng) < 1e-6);
  }
});

console.log(`${passed} passed`);
