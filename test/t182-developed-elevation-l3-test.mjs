// Unit tests for L3: Developed longitudinal elevation along LandXML alignment
// (wire encoding of kind = 4, adaptive sampling on curved/spiral alignments,
// DXF $EXTMIN/$EXTMAX bounds parsing, and PK/rasante overlay alignment in SVG & DXF).
// Run: node --experimental-strip-types test/t182-developed-elevation-l3-test.mjs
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

const { bindAlignmentToModel, parseLandXml } = await import(
  '../src/domain/alignment/landXml.ts'
);
const { drawingRequest } = await import('../src/infrastructure/kernel/drawingRequest.ts');
const {
  developedElevationFrame,
  generateDevelopedElevationSheet,
  overlayDevelopedElevationAnnotations,
  parseDxfDrawingBounds,
  sampleDevelopedAlignmentSamples
} = await import('../src/ui/viewer/alignmentDrawings.ts');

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

const CURVED_LANDXML = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
  <Units><Metric linearUnit="meter" angularUnit="decimal degrees"/></Units>
  <Alignments>
    <Alignment name="Eje Curvo" staStart="0" length="128.5398163">
      <CoordGeom>
        <Line length="50">
          <Start>4700000 500000</Start>
          <End>4700000 500050</End>
        </Line>
        <Curve rot="ccw" radius="50" length="78.5398163">
          <Start>4700000 500050</Start>
          <Center>4700050 500050</Center>
          <End>4700050 500100</End>
        </Curve>
      </CoordGeom>
      <Profile name="Rasante">
        <ProfAlign name="RasantePrincipal">
          <PVI>0 10.0</PVI>
          <PVI>128.54 15.0</PVI>
        </ProfAlign>
      </Profile>
    </Alignment>
  </Alignments>
</LandXML>`;

await test('drawingRequest encodes kind=4 developed cut with and without localToMap transform', () => {
  const options = {
    cut: {
      kind: 'developed',
      startPk: 10,
      endPk: 90,
      lateralOffset: -2.5,
      look: 'left',
      samples: [
        [0, 0, 0],
        [50, 50, 0],
        [100, 100, 10]
      ],
      depth: 12
    },
    frame: { kind: 'project' },
    includeProjection: true,
    includeHiddenLines: true,
    includeHatching: true
  };

  const withoutMat = drawingRequest(options);
  assert.equal(withoutMat[0], 4);
  assert.equal(withoutMat[1], 10);
  assert.equal(withoutMat[2], 90);
  assert.equal(withoutMat[3], -2.5);
  assert.equal(withoutMat[4], -1); // left
  assert.equal(withoutMat[5], 12);
  assert.equal(withoutMat[6], 1);
  assert.equal(withoutMat[7], 1); // hatching
  assert.equal(withoutMat[8], 1); // hidden
  assert.equal(withoutMat[9], 0); // has_transform = 0
  assert.equal(withoutMat[10], 3); // 3 samples
  assert.equal(withoutMat.length, 11 + 3 * 3);

  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500000, 4700000, 0, 1];
  const withMat = drawingRequest(options, identity);
  assert.equal(withMat[9], 1); // has_transform = 1
  assert.equal(withMat[10 + 16], 3); // sample count after 16-word mat4
  assert.equal(withMat.length, 10 + 16 + 1 + 3 * 3);
});

await test('sampleDevelopedAlignmentSamples keeps straight endpoints sparse and refines curves smoothly', () => {
  const parsed = parseLandXml(CURVED_LANDXML);
  assert.equal(parsed.alignments.length, 1);
  const bound = bindAlignmentToModel(parsed.alignments[0], {
    crsId: 'EPSG:25829',
    localToMap: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500000, 4700000, 0, 1]
  });

  const samples = sampleDevelopedAlignmentSamples(bound, 0, 128.54);
  assert.ok(samples.length > 35, `Expected refined curve samples, got ${samples.length}`);
  assert.ok(samples[0][0] <= 0.01);
  assert.ok(samples[samples.length - 1][0] >= 128.5);
  // Strictly ascending station values
  for (let i = 1; i < samples.length; i++) {
    assert.ok(samples[i][0] > samples[i - 1][0]);
  }
});

await test('parseDxfDrawingBounds and overlayDevelopedElevationAnnotations inject PK grid and <ProfAlign> rasante into SVG and DXF', async () => {
  const parsed = parseLandXml(CURVED_LANDXML);
  const bound = bindAlignmentToModel(parsed.alignments[0], {
    crsId: 'EPSG:25829',
    localToMap: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500000, 4700000, 0, 1]
  });

  const baseDxf = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1009',
    '9', '$EXTMIN', '10', '0.0', '20', '2.0', '30', '0.0',
    '9', '$EXTMAX', '10', '128.0', '20', '16.0', '30', '0.0',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LINE', '8', 'IfcBeam', '10', '0.0', '20', '10.0', '30', '0.0', '11', '128.0', '21', '15.0', '31', '0.0',
    '0', 'ENDSEC', '0', 'EOF'
  ].join('\r\n');

  const bounds = parseDxfDrawingBounds(baseDxf);
  assert.deepEqual(bounds, { minX: 0, minY: 2, maxX: 128, maxY: 16 });

  const baseSvg =
    '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 133.12 19.12"><g><path d="M2.56 8.56L130.56 3.56"/></g></svg>';

  const overlaid = overlayDevelopedElevationAnnotations(baseSvg, baseDxf, bound, {
    startPk: 0,
    endPk: 128,
    stepMeters: 20
  });
  assert.equal(overlaid.hasGeometry, true);
  assert.ok(overlaid.stationCount >= 7);
  assert.ok(overlaid.svg.includes('l3-pk-grid'));
  assert.ok(overlaid.svg.includes('0+000'));
  assert.ok(overlaid.svg.includes('<polyline')); // <ProfAlign> rasante
  assert.ok(overlaid.dxf.includes('L3_PK_GRID'));
  assert.ok(overlaid.dxf.includes('L3_PK_TEXT'));
  assert.ok(overlaid.dxf.includes('L3_RASANTE'));

  // End-to-end helper with mock kernel port
  let capturedCut = null;
  let discardedId = null;
  const sheet = await generateDevelopedElevationSheet(
    bound,
    ['m1'],
    {
      async generateDrawing(_ids, opts) {
        capturedCut = opts.cut;
        return { drawingId: 'd-l3', frame: opts.frame, diagnostics: [] };
      },
      async exportDrawing(_id, cfg) {
        return cfg.format === 'svg'
          ? { content: baseSvg, mimeType: 'image/svg+xml', filename: 'a.svg' }
          : { content: new TextEncoder().encode(baseDxf), mimeType: 'application/dxf', filename: 'a.dxf' };
      },
      async discardDrawing(id) {
        discardedId = id;
      }
    },
    { startStation: 10, endStation: 110, stepMeters: 25, lateralOffset: 1.5, lookSide: 'right', depth: 8 }
  );

  assert.equal(capturedCut?.kind, 'developed');
  assert.equal(capturedCut?.lateralOffset, 1.5);
  assert.equal(capturedCut?.depth, 8);
  assert.equal(discardedId, 'd-l3');
  assert.ok(sheet.svg.includes('l3-pk-grid'));
  assert.ok(sheet.dxf.includes('L3_RASANTE'));

  // Map-frame mode samples true map Easting/Northing so federated models in shared CRS align
  let mapFrameOpts = null;
  await generateDevelopedElevationSheet(
    bound,
    ['m1', 'm2'],
    {
      async generateDrawing(_ids, opts) {
        mapFrameOpts = opts;
        return { drawingId: 'd-l3-map', frame: opts.frame, diagnostics: [] };
      },
      async exportDrawing(_id, cfg) {
        return cfg.format === 'svg'
          ? { content: baseSvg, mimeType: 'image/svg+xml', filename: 'a.svg' }
          : { content: new TextEncoder().encode(baseDxf), mimeType: 'application/dxf', filename: 'a.dxf' };
      },
      async discardDrawing() {}
    },
    { frame: { kind: 'map' }, startStation: 0, endStation: 50, verticalShiftZ: 999, verticalScaleZ: 2 }
  );
  assert.equal(mapFrameOpts?.frame.kind, 'map');
  assert.ok(mapFrameOpts?.cut.samples[0][1] >= 500000, 'map frame must sample Easting in map CRS');
  assert.ok(mapFrameOpts?.cut.samples[0][2] >= 4700000, 'map frame must sample Northing in map CRS');
});

await test('developedElevationFrame uses the map frame only for federated models with distinct conversions', () => {
  const id = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const shifted = [...id];
  shifted[12] = 537000;
  const withMat = (m) => ({ coordinateReference: m ? { localToMap: m } : undefined });
  assert.deepEqual(developedElevationFrame([withMat(shifted)]), { kind: 'project' });
  assert.deepEqual(developedElevationFrame([withMat(id), withMat([...id])]), { kind: 'project' });
  assert.deepEqual(developedElevationFrame([withMat(id), withMat(shifted)]), { kind: 'map' });
  assert.deepEqual(developedElevationFrame([withMat(id), withMat(undefined)]), { kind: 'project' });
});

console.log(`\n${passed} tests passed.`);
