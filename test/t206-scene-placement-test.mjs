// Unit tests for placing each model by its own georeference: docs/17.
// Run: node --experimental-strip-types test/t206-scene-placement-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { describeGeoreference, effectiveOwnReference, placeInScene, sameCrs } = await import(
  '../src/domain/coordinates/scenePlacement.ts'
);
const { withPinAtModel } = await import('../src/domain/coordinates/Coordinates.ts');
const { relativeModelTransform } = await import('../src/infrastructure/kernel/drawingRequest.ts');
const { createModelsStore } = await import('../src/ui/stores/modelsStore.ts');
const { convertIfcAlignments } = await import('../src/domain/alignment/ifcAlignment.ts');
const { bindAlignmentToModel } = await import('../src/domain/alignment/landXml.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`PASS ${name}`);
}

const toMap = (e, n, h, degrees = 0, scale = 1) => {
  const c = Math.cos((degrees * Math.PI) / 180) * scale;
  const s = Math.sin((degrees * Math.PI) / 180) * scale;
  return [c, s, 0, 0, -s, c, 0, 0, 0, 0, scale, 0, e, n, h, 1];
};
const crs = (localToMap, more = {}) => ({
  crsId: 'EPSG:25830',
  source: 'ifc-map-conversion',
  confidence: 'verified',
  localToMap,
  ...more
});
const apply = (m, [x, y, z]) => [0, 1, 2].map((r) => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);
const near = (a, b, eps = 1e-6) => a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < eps, `${a} != ${b}`));
const box = (x, y, z, size = 20) => ({ min: { x, y, z }, max: { x: x + size, y: y + size, z: z + size } });
const ON = { enabled: true };

const utm = crs(toMap(0, 0, 0));
const local = crs(toMap(440290.202, 4474250.905, 655.12, -30));

test('a point lands on the same map place, whichever model is the reference', () => {
  for (const [scene, own] of [[utm, local], [local, utm]]) {
    const { status, placement, reference, ownReference } = placeInScene(scene, own, true);
    assert.equal(status, 'placed');
    assert.equal(reference.localToMap, scene.localToMap);
    assert.equal(ownReference, own);
    const point = own === local ? [10, 20, 3] : [440298, 4474260, 658];
    near(apply(reference.localToMap, apply(placement, point)), apply(own.localToMap, point));
  }
});

test('the first model and one with the same georeference are not moved', () => {
  assert.deepEqual(placeInScene(undefined, local, true).placement, null);
  const same = placeInScene(local, crs([...local.localToMap]), true);
  assert.equal(same.status, 'reference');
  assert.equal(same.placement, null);
});

test('models that cannot be placed keep their own reference', () => {
  const cases = [
    ['none', { source: 'unknown', confidence: 'unknown' }],
    ['none', crs(new Array(16).fill(0))],
    ['crs-mismatch', { ...local, crsId: 'EPSG:25829' }],
    ['scale-mismatch', crs(toMap(440290, 4474250, 0, 0, 0.001))]
  ];
  for (const [status, own] of cases) {
    const placed = placeInScene(utm, own, true);
    assert.equal(placed.status, status);
    assert.equal(placed.placement, null);
    assert.equal(placed.reference, own);
  }
  assert.equal(placeInScene(utm, crs(toMap(440290, 4474250, 0, 0, 0.9996)), true).status, 'placed');
});

test('a vertical datum only tells two apart when both declare one', () => {
  assert.ok(sameCrs(utm, { ...utm, verticalDatum: 'Alicante' }));
  assert.ok(!sameCrs({ ...utm, verticalDatum: 'NAP' }, { ...utm, verticalDatum: 'Alicante' }));
});

test('switched off, a model takes the scene as it is, or loses its georeference when alone', () => {
  assert.equal(placeInScene(utm, local, false).reference, utm);
  assert.equal(placeInScene(utm, local, false).placement, null);
  const alone = placeInScene(undefined, local, false).reference;
  assert.equal(alone.localToMap, undefined);
  assert.equal(alone.crsId, undefined);
});

test('UTM coordinates without a CRS ask for one, and picking it places the model', () => {
  const file = { source: 'ifc-site', confidence: 'unknown', latLng: [40.4, -3.7] };
  const bounds = box(440387, 4474330, 640);
  const before = placeInScene(local, effectiveOwnReference(file, ON), true);
  assert.equal(before.status, 'none');
  assert.equal(describeGeoreference(file, ON, before, bounds).asksCrs, true);
  assert.equal(describeGeoreference(file, ON, before, box(0, 0, 0)).asksCrs, false);

  const picked = { enabled: true, crsId: 'EPSG:25830' };
  const after = placeInScene(local, effectiveOwnReference(file, picked), true);
  assert.equal(after.status, 'placed');
  assert.equal(after.reference.confidence, 'user-supplied');
  // Still offered, so a wrong pick can be put right.
  const placedMin = apply(after.placement, [440387, 4474330, 640]);
  assert.equal(describeGeoreference(file, picked, after, box(...placedMin)).asksCrs, true);
  // A file that does declare its CRS is not overruled.
  assert.equal(effectiveOwnReference(local, { enabled: true, crsId: 'EPSG:25829' }).crsId, 'EPSG:25830');
});

test('the height of IfcSite is offered only when the file leaves it out', () => {
  const file = crs(toMap(440500, 4474500, 0), { siteElevation: 600.5 });
  const offer = (reference, settings, bounds) => {
    const own = effectiveOwnReference(reference, settings);
    return describeGeoreference(reference, settings, placeInScene(undefined, own, true), bounds).siteElevation;
  };
  assert.equal(offer(file, ON, box(0, 0, -6)), 600.5);
  assert.equal(offer(file, { enabled: true, useSiteElevation: true }, box(0, 0, -6)), 600.5, 'can be undone');
  assert.equal(offer(file, ON, box(0, 0, 630)), undefined, 'already modelled at its altitude');
  assert.equal(offer({ ...file, localToMap: toMap(0, 0, 640) }, ON, box(0, 0, -6)), undefined);
  assert.equal(offer({ ...file, siteElevation: 0 }, ON, box(0, 0, -6)), undefined);
  assert.equal(effectiveOwnReference(file, { enabled: true, useSiteElevation: true }).localToMap[14], 600.5);
  assert.equal(file.localToMap[14], 0, 'the file is not touched');
});

test('the pin is at the model, not at the origin of its coordinates', () => {
  const pin = (scene, own, bounds) => withPinAtModel(placeInScene(scene, own, true), bounds).latLng;
  const there = pin(undefined, utm, box(440290.202, 4474250.905, 640));
  near(there, [40.4169, -3.7035], 0.001);
  // The origin, when it is in the model, alone and among others.
  near(pin(undefined, local, box(-10, -10, 0)), there, 1e-6);
  near(pin(utm, local, box(440273, 4474240, 640, 40)), there, 1e-6);
});

test('the scene outlives its first model and starts again when none is left', () => {
  const store = createModelsStore();
  const place = (id, own, settings = ON) => store.placeModel(id, own, settings);
  assert.equal(place('a', local).status, 'reference');
  // Placed before 'a' has finished loading: there is still one reference only.
  assert.equal(place('b', utm).status, 'placed');
  assert.equal(place('x', { ...utm, crsId: 'EPSG:25829' }).status, 'crs-mismatch');
  store.removeModel('a');
  assert.equal(place('c', utm).reference.localToMap, local.localToMap);
  // Loaded again, a model does not become its own reference.
  assert.equal(place('c', utm).status, 'placed');
  for (const id of ['b', 'c']) store.removeModel(id);
  assert.equal(place('d', utm).status, 'reference');
  store.recordLoadFailure('d', { name: 'd.ifc', size: 1 }, 'x');
  assert.equal(place('e', local).status, 'reference');
});

test('placed models are not moved a second time in the clash DXF', () => {
  const a = placeInScene(undefined, local, true).reference;
  const b = placeInScene(a, utm, true).reference;
  assert.equal(relativeModelTransform(b, a), undefined);
});

test("a model's own alignment follows it, placed or switched off", () => {
  const raw = [{
    expressId: 1, name: 'eje', staStart: 0, verticalProfiles: [],
    horizontalSegments: [{ kind: 'LINE', start: [5, 7], startDirection: 0, startRadius: 0, endRadius: 0, length: 10 }]
  }];
  const start = (own, enabled) => {
    const placed = placeInScene(local, own, enabled);
    const { alignments } = convertIfcAlignments(raw, placed.ownReference);
    assert.equal(alignments.length, 1);
    const { point } = bindAlignmentToModel(alignments[0], placed.reference).evaluateLocal(0);
    return { point, placement: placed.placement };
  };
  const own = crs(toMap(440303, 4474260, 640, 15));
  const placed = start(own, true);
  near(placed.point, apply(placed.placement, [5, 7, 0]).slice(0, 2), 1e-5);
  near(start(own, false).point, [5, 7], 1e-5);
});

console.log(`\n${passed} tests passed`);
