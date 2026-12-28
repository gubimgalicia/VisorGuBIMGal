// Unit tests for G1: Georeferenced BIM projection on GIS map (ModelGeoFrame,
// true-north orthographic capture alignment including rotated IfcMapConversion &
// UTM meridian convergence, R12 DXF plan contour parsing/chaining, convex hull).
// Run: node --experimental-strip-types test/t181-gis-projection-g1-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});

const { latLngToMap, mapToLatLng } = await import('../src/domain/coordinates/Coordinates.ts');
const { applyAffine2DPoint } = await import('../src/domain/alignment/landXml.ts');
const {
  chainMapSegments,
  linesToPaint,
  computeConvexHull2D,
  computeModelGeoFrame,
  parseDxfPlanLines,
  projectPlanToGisContours
} = await import('../src/domain/gis/gisProjection.ts');
const { Camera } = await import('../src/infrastructure/renderer/Camera.ts');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

await test('latLngToMap and mapToLatLng round-trip accurately in EPSG:25829 and EPSG:25830', () => {
  const ll = mapToLatLng('EPSG:25829', 536500, 4747200);
  assert.ok(ll);
  const back = latLngToMap('EPSG:25829', ll[0], ll[1]);
  assert.ok(back);
  assert.ok(Math.abs(back[0] - 536500) < 1e-4);
  assert.ok(Math.abs(back[1] - 4747200) < 1e-4);

  assert.equal(latLngToMap('EPSG:999999', 42.8, -8.5), null);
});

await test('computeModelGeoFrame aligns rotated IfcMapConversion + meridian convergence to true WGS84 North/East', () => {
  // Model rotated +30 deg in UTM 29N (xAxisAbscissa = cos(30), xAxisOrdinate = sin(30)),
  // origin at Easting = 536000, Northing = 4747000, Elevation = 250 m.
  const theta = Math.PI / 6;
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  // Column-major 4x4 localToMap matrix:
  // col0 = [c, s, 0, 0], col1 = [-s, c, 0, 0], col2 = [0, 0, 1, 0], col3 = [536000, 4747000, 250, 1]
  const localToMap = [
    c, s, 0, 0,
    -s, c, 0, 0,
    0, 0, 1, 0,
    536000, 4747000, 250, 1
  ];

  const frame = computeModelGeoFrame({
    id: 'm-rot',
    fileName: 'Bridge.ifc',
    bounds: {
      min: { x: 0, y: -10, z: 0 },
      max: { x: 120, y: 10, z: 18 }
    },
    coordinateReference: {
      crsId: 'EPSG:25829',
      localToMap,
      latLng: mapToLatLng('EPSG:25829', 536000, 4747000) ?? undefined
    }
  });

  assert.ok(frame);
  assert.equal(frame.footprintQuad.length, 4);
  assert.ok(Math.abs(frame.planCutMapZ - (250 + 18 + 1)) < 1e-6);

  const [[southLat, westLng], [northLat, eastLng]] = frame.geoBounds;
  for (const [lat, lng] of frame.footprintQuad) {
    assert.ok(lat > southLat && lat < northLat, 'footprint latitude inside padded geoBounds');
    assert.ok(lng > westLng && lng < eastLng, 'footprint longitude inside padded geoBounds');
  }

  // Verify Camera.setOrthoTopDown projects the exact WGS84 East & North edge midpoints to NDC (+1, 0) and (0, +1)!
  const cam = new Camera();
  cam.setOrthoTopDown(
    frame.orthoCapture.target,
    frame.orthoCapture.halfWidthM,
    frame.orthoCapture.halfHeightM,
    frame.orthoCapture.azimuthRad
  );

  const midLat = (southLat + northLat) * 0.5;
  const midLng = (westLng + eastLng) * 0.5;
  const eastMap = latLngToMap('EPSG:25829', midLat, eastLng);
  const northMap = latLngToMap('EPSG:25829', northLat, midLng);
  assert.ok(eastMap && northMap);

  const eastLocal = applyAffine2DPoint(frame.mapToLocal2D, eastMap);
  const northLocal = applyAffine2DPoint(frame.mapToLocal2D, northMap);

  const ndcEast = cam.project([eastLocal[0], eastLocal[1], frame.orthoCapture.target[2]]);
  const ndcNorth = cam.project([northLocal[0], northLocal[1], frame.orthoCapture.target[2]]);
  assert.ok(ndcEast && ndcNorth);
  assert.ok(Math.abs(ndcEast.x - 1) < 1e-3, `East edge NDC x=${ndcEast.x} should be ~1`);
  assert.ok(Math.abs(ndcEast.y) < 1e-3, `East edge NDC y=${ndcEast.y} should be ~0`);
  assert.ok(Math.abs(ndcNorth.x) < 1e-3, `North edge NDC x=${ndcNorth.x} should be ~0`);
  assert.ok(Math.abs(ndcNorth.y - 1) < 1e-3, `North edge NDC y=${ndcNorth.y} should be ~1`);
});

await test('Every line of a detailed plan is kept, and only what is painted at once is limited', () => {
  // Separate lines, the last ones the shortest: they were the ones lost over 3000.
  const segments = Array.from({ length: 10_000 }, (_, i) => ({ ax: i, ay: 0, bx: i, by: 5 - i * 0.0004 }));
  assert.equal(chainMapSegments(segments).length, 10_000);

  const parts = [3, 9, 5].map((size) => [{ x: 0, y: 0 }, { x: size, y: 0 }]);
  assert.deepEqual(linesToPaint(parts, 6), { parts, complete: true });
  const some = linesToPaint(parts, 4);
  assert.equal(some.complete, false);
  assert.deepEqual(some.parts.map((part) => part[1].x), [9, 5], 'the largest ones');
  assert.equal(linesToPaint(parts, 1).parts.length, 1, 'never nothing');
});

await test('parseDxfPlanLines, chainMapSegments, computeConvexHull2D and projectPlanToGisContours build clean WGS84 contours', () => {
  const sampleDxf = [
    '0', 'SECTION',
    '2', 'ENTITIES',
    // A 20m x 10m rectangle split into 4 LINE entities in EPSG:25829
    '0', 'LINE', '8', 'IfcWall', '10', '536000', '20', '4747000', '11', '536020', '21', '4747000',
    '0', 'LINE', '8', 'IfcWall', '10', '536020', '20', '4747000', '11', '536020', '21', '4747010',
    '0', 'LINE', '8', 'IfcWall', '10', '536020', '20', '4747010', '11', '536000', '21', '4747010',
    '0', 'LINE', '8', 'IfcWall', '10', '536000', '20', '4747010', '11', '536000', '21', '4747000',
    // Micro-segment (< 2 cm) that should be filtered out
    '0', 'LINE', '8', 'IfcWall', '10', '536005', '20', '4747005', '11', '536005.005', '21', '4747005',
    '0', 'ENDSEC',
    '0', 'EOF'
  ].join('\r\n');

  const segments = parseDxfPlanLines(sampleDxf);
  assert.equal(segments.length, 5);

  const chained = chainMapSegments(segments);
  assert.equal(chained.length, 1); // 4 connected edges chained into 1 closed polyline; micro-segment filtered
  assert.equal(chained[0].length, 5);

  const hull = computeConvexHull2D([
    [0, 0],
    [10, 0],
    [5, 5], // interior point
    [10, 10],
    [0, 10]
  ]);
  assert.equal(hull.length, 4);

  const frame = computeModelGeoFrame({
    id: 'm1',
    fileName: 'Building.ifc',
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 10, z: 6 } },
    coordinateReference: {
      crsId: 'EPSG:25829',
      localToMap: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 536000, 4747000, 0, 1]
    }
  });
  assert.ok(frame);

  const contours = projectPlanToGisContours(frame, chained);
  assert.equal(contours.polylines.length, 1);
  assert.equal(contours.polylines[0].length, 5);
  assert.equal(contours.footprintPolygon.length, 4);
});

await test('computeModelGeoFrame returns null for non-georeferenced models', () => {
  const res = computeModelGeoFrame({
    id: 'local-only',
    fileName: 'Local.ifc',
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 3 } },
    coordinateReference: {}
  });
  assert.equal(res, null);
});

console.log(`\n${passed} tests passed.`);
