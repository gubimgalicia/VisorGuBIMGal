// Unit tests for L1 + L2: LandXML vertical profiles (<Profile><ProfAlign>),
// shared alignmentStore, transverse PK cross-section cut planes, plan with PK labels,
// longitudinal profile SVG/DXF R12 generation, and batch ZIP export.
// Run: node --experimental-strip-types test/t175-landxml-alignment-l1-l2-test.mjs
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

const {
  bindAlignmentToModel,
  evaluateVerticalProfile,
  effectiveStationStep,
  parseLandXml,
  pkDecimalsForStep,
  sampleAlignmentStations
} = await import('../src/domain/alignment/landXml.ts');
const { createAlignmentStore } = await import('../src/ui/stores/alignmentStore.ts');
const {
  buildAlignment3dSection,
  buildAlignmentCrossSectionCut,
  exportAlignmentSectionsZip,
  generateAlignmentPlanSheet,
  generateLongitudinalProfileSheet
} = await import('../src/ui/viewer/alignmentDrawings.ts');
const { readZip } = await import('../src/domain/archive/zipArchive.ts');

const SAMPLE_LANDXML_WITH_PROFILE = `<?xml version="1.0" encoding="UTF-8"?>
<LandXML version="1.2">
  <Units><Metric linearUnit="meter" angularUnit="grads" directionUnit="grads" /></Units>
  <Alignments>
    <Alignment name="EJE_GALICIA_01" staStart="100.0" length="300.0">
      <CoordGeom>
        <Line length="200.0">
          <Start>4750000.0 536000.0</Start>
          <End>4750000.0 536200.0</End>
        </Line>
        <Curve rot="ccw" radius="100.0" length="100.0">
          <Start>4750000.0 536200.0</Start>
          <Center>4750100.0 536200.0</Center>
          <End>4750045.969769 536284.147098</End>
        </Curve>
      </CoordGeom>
      <Profile name="Rasante_Principal">
        <ProfAlign name="Rasante_Diseno">
          <PVI>100.0 10.0</PVI>
          <ParaCurve length="100.0">250.0 16.0</ParaCurve>
          <PVI>400.0 13.0</PVI>
        </ProfAlign>
      </Profile>
    </Alignment>
  </Alignments>
</LandXML>`;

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

await test('parseLandXml parses <Profile><ProfAlign> PVI and ParaCurve with C0/C1 continuity and exact midpoint offset', () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  assert.equal(doc.alignments.length, 1);
  const al = doc.alignments[0];
  assert.ok(al.profile, 'expected primary vertical profile');
  assert.equal(al.profile.name, 'Rasante_Diseno');
  assert.equal(al.profile.vertices.length, 3);

  // Tangent grades: g1 = (16 - 10) / 150 = +0.04, g2 = (13 - 16) / 150 = -0.02
  const g1 = 0.04;
  const g2 = -0.02;
  const L = 100.0;

  // Outside curve (before BVC = 200)
  const s150 = evaluateVerticalProfile(al.profile, 150);
  assert.equal(s150.inCurve, false);
  assert.ok(Math.abs(s150.elevation - 12.0) < 1e-12);
  assert.ok(Math.abs(s150.grade - g1) < 1e-12);

  // C0 and C1 continuity at BVC (s = 200) and EVC (s = 300)
  const bvcL = evaluateVerticalProfile(al.profile, 199.999999);
  const bvcR = evaluateVerticalProfile(al.profile, 200.000001);
  assert.ok(Math.abs(bvcL.elevation - bvcR.elevation) < 1e-5);
  assert.ok(Math.abs(bvcL.grade - bvcR.grade) < 1e-5);

  const evcL = evaluateVerticalProfile(al.profile, 299.999999);
  const evcR = evaluateVerticalProfile(al.profile, 300.000001);
  assert.ok(Math.abs(evcL.elevation - evcR.elevation) < 1e-5);
  assert.ok(Math.abs(evcL.grade - evcR.grade) < 1e-5);

  // Exact civil parabolic midpoint offset at PVI (s = 250): e = (g2 - g1) * L / 8 = -0.75 m
  const mid = evaluateVerticalProfile(al.profile, 250);
  assert.equal(mid.inCurve, true);
  const expectedMidZ = 16.0 + ((g2 - g1) * L) / 8;
  assert.ok(Math.abs(mid.elevation - expectedMidZ) < 1e-12, `got ${mid.elevation}, expected ${expectedMidZ}`);
  assert.ok(Math.abs(mid.grade - (g1 + g2) / 2) < 1e-12);
});

await test('parseLandXml scales millimeter vertical profiles consistently', () => {
  const mmXml = `<?xml version="1.0"?>
  <LandXML version="1.2">
    <Units><Metric linearUnit="millimeter" /></Units>
    <Alignments>
      <Alignment name="MM_AXIS" staStart="0">
        <CoordGeom>
          <Line length="100000"><Start>0 0</Start><End>0 100000</End></Line>
        </CoordGeom>
        <Profile><ProfAlign name="P_MM">
          <PVI>0 5000</PVI>
          <PVI>100000 10000</PVI>
        </ProfAlign></Profile>
      </Alignment>
    </Alignments>
  </LandXML>`;
  const doc = parseLandXml(mmXml);
  const prof = doc.alignments[0].profile;
  assert.ok(prof);
  const mid = evaluateVerticalProfile(prof, 50);
  assert.ok(Math.abs(mid.elevation - 7.5) < 1e-9);
  assert.ok(Math.abs(mid.grade - 0.05) < 1e-9);
});

await test('alignmentStore loads multiple alignments, toggles visibility, tracks activeId, and removes cleanly', () => {
  const store = createAlignmentStore();
  const res = store.loadLandXmlText('eje.xml', SAMPLE_LANDXML_WITH_PROFILE);
  assert.equal(res.error, null);
  assert.equal(res.added.length, 1);
  assert.equal(store.getState().entries.length, 1);
  const id = res.added[0].id;
  assert.equal(store.getState().activeId, id);
  assert.equal(store.getState().entries[0].visible, true);

  store.toggleVisibility(id);
  assert.equal(store.getState().entries[0].visible, false);

  store.removeAlignment(id);
  assert.equal(store.getState().entries.length, 0);
  assert.equal(store.getState().activeId, null);

  const emptyRes = store.loadLandXmlText('empty.xml', '<LandXML version="1.2"></LandXML>');
  assert.ok(emptyRes.error !== null);
  assert.equal(emptyRes.added.length, 0);
});

await test('buildAlignmentCrossSectionCut builds Cut::Plane normal to axis tangent and 3D face section', () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const spec = buildAlignmentCrossSectionCut(bound, 150, { depth: 2.5 });
  assert.equal(spec.pkLabel, '0+150.00');
  assert.equal(spec.cut.kind, 'plane');
  assert.ok(Math.abs(spec.origin[0] - 536050) < 1e-6);
  assert.ok(Math.abs(spec.origin[1] - 4750000) < 1e-6);
  // Uses vertical profile elevation at PK 150 (12.0 m)
  assert.ok(Math.abs(spec.origin[2] - 12.0) < 1e-6);
  // Line goes along +X (Easting): normal = [1, 0, 0]
  assert.ok(Math.abs(spec.normal[0] - 1) < 1e-9);
  assert.ok(Math.abs(spec.normal[1]) < 1e-9);
  assert.equal(spec.cut.depth, 2.5);
  // Depth 0 is the cut alone and must reach the kernel; only an omitted depth means unlimited.
  assert.equal(buildAlignmentCrossSectionCut(bound, 150, { depth: 0 }).cut.depth, 0);
  assert.ok(!('depth' in buildAlignmentCrossSectionCut(bound, 150).cut));

  const sec3d = buildAlignment3dSection(
    { mode: 'off', axis: 'z', position: 0.5, flip: false, boxMin: null, boxMax: null, face: null },
    spec
  );
  assert.equal(sec3d.mode, 'face');
  assert.deepEqual(sec3d.face?.origin, spec.origin);
  assert.deepEqual(sec3d.face?.normal, spec.normal);
});

await test('generateAlignmentPlanSheet produces valid SVG and DXF R12 with PK labels', () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const sheet = generateAlignmentPlanSheet(bound, { stepMeters: 50 });
  assert.equal(sheet.stationCount, 7); // 100, 150, 200, 250, 300, 350, 400
  assert.match(sheet.svg, /<svg[\s>]/);
  assert.match(sheet.svg, /0\+100\.00/);
  assert.match(sheet.svg, /0\+400\.00/);
  assert.match(sheet.dxf, /\$ACADVER\r\n1\r\nAC1009/);
  assert.match(sheet.dxf, /0\r\nLINE\r\n8\r\nALIGN_AXIS/);
  assert.match(sheet.dxf, /0\r\nTEXT\r\n8\r\nALIGN_PK_TEXT/);
  assert.match(sheet.dxf, /0\+100\.00/);
  assert.match(sheet.dxf, /\r\nEOF\r\n$/);
});

await test('generateLongitudinalProfileSheet renders design rasante, guitar table, SVG and DXF R12', () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const sheet = generateLongitudinalProfileSheet(bound, {
    stepMeters: 50,
    verticalExaggeration: 5,
    modelBounds: { min: { x: 0, y: 0, z: 8 }, max: { x: 100, y: 10, z: 18 } }
  });
  assert.equal(sheet.stationCount, 7);
  assert.match(sheet.svg, /Perfil longitudinal/);
  assert.match(sheet.svg, /Rasante/);
  assert.match(sheet.svg, /15\.25/); // exact midpoint elevation at PK 250!
  assert.match(sheet.dxf, /\$ACADVER\r\n1\r\nAC1009/);
  assert.match(sheet.dxf, /PROF_RASANTE/);
  assert.match(sheet.dxf, /PROF_MODEL_ENV/);
  assert.match(sheet.dxf, /\r\nEOF\r\n$/);
});

await test('exportAlignmentSectionsZip generates DXF+SVG every N m and summary CSV inside a valid ZIP', async () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const cutsReceived = [];
  let nextId = 1;
  const mockKernel = {
    async generateDrawing(_models, opts) {
      cutsReceived.push(opts.cut);
      return { drawingId: `d-${nextId++}`, diagnostics: [], bounds: { min: [0, 0], max: [1, 1] }, segmentCount: 4 };
    },
    async exportDrawing(id, cfg) {
      return {
        filename: `${cfg.fileName}.${cfg.format}`,
        mimeType: cfg.format === 'svg' ? 'image/svg+xml' : 'application/dxf',
        content: cfg.format === 'svg' ? `<svg>${id}</svg>` : `0\nSECTION\n2\nEOF\n`
      };
    },
    async discardDrawing() {}
  };

  const stations = sampleAlignmentStations(doc.alignments[0], 100, 100, 300);
  assert.deepEqual(stations, [100, 200, 300]);

  const res = await exportAlignmentSectionsZip(['m1'], bound, mockKernel, {
    startStation: 100,
    endStation: 300,
    stepMeters: 100,
    depth: 1.5
  });
  assert.equal(res.sections.length, 3);
  assert.equal(cutsReceived.length, 3);
  assert.equal(cutsReceived[0].kind, 'plane');
  assert.match(res.summaryCsv, /0\+100\.00/);
  assert.match(res.summaryCsv, /0\+300\.00/);

  const archive = await readZip(res.zipBytes);
  const names = [...archive.keys()].sort();
  assert.equal(names.length, 7); // 3 DXF + 3 SVG + sections_summary.csv
  assert.ok(names.includes('sections_summary.csv'));
});

await test('sub-metre PK steps down to 1 mm are honoured and labelled distinctly', async () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const alignment = doc.alignments[0];
  const bound = bindAlignmentToModel(alignment);

  assert.deepEqual(sampleAlignmentStations(alignment, 0.15, 100, 100.6), [100, 100.15, 100.3, 100.45, 100.6]);
  assert.deepEqual(sampleAlignmentStations(alignment, 0.001, 100, 100.003), [100, 100.001, 100.002, 100.003]);

  assert.equal(pkDecimalsForStep(20), 0);
  assert.equal(pkDecimalsForStep(2.5), 1);
  assert.equal(pkDecimalsForStep(0.15, 2), 2);
  assert.equal(pkDecimalsForStep(0.001, 2), 3);
  assert.equal(effectiveStationStep(10, 0.1), 0.1); // 101 stations: under the cap
  assert.ok(effectiveStationStep(100, 0.1) > 0.2); // 1001 stations: widened to fit 500

  const plan = generateAlignmentPlanSheet(bound, { stepMeters: 0.001, startStation: 100, endStation: 100.003 });
  assert.equal(plan.stationCount, 4);
  assert.match(plan.svg, /0\+100\.002/);

  const profile = generateLongitudinalProfileSheet(bound, { stepMeters: 0.1, startStation: 100, endStation: 100.5 });
  assert.equal(profile.stationCount, 6);
  assert.match(profile.svg, /0\+100\.4</);

  const mockKernel = {
    async generateDrawing() {
      return { drawingId: 'd', diagnostics: [], bounds: { min: [0, 0], max: [1, 1] }, segmentCount: 1 };
    },
    async exportDrawing(_id, cfg) {
      return { filename: `${cfg.fileName}.${cfg.format}`, mimeType: 'text/plain', content: '' };
    },
    async discardDrawing() {}
  };
  const res = await exportAlignmentSectionsZip(['m1'], bound, mockKernel, {
    startStation: 100,
    endStation: 100.002,
    stepMeters: 0.001
  });
  assert.deepEqual(
    res.sections.map((s) => s.pkLabel),
    ['0+100.000', '0+100.001', '0+100.002']
  );
});

/** A mock kernel whose drawings can go into a combined grid; it records what the grid received. */
function gridKernel({ failAt = -1 } = {}) {
  const log = { added: [], written: null, discarded: [], drawingsAlive: new Set() };
  let nextId = 1;
  let calls = 0;
  const kernel = {
    async generateDrawing() {
      if (calls++ === failAt) throw new Error('boom');
      const drawingId = `d-${nextId++}`;
      log.drawingsAlive.add(drawingId);
      return { drawingId, diagnostics: [], bounds: { min: [0, 0], max: [1, 1] }, segmentCount: 1 };
    },
    async exportDrawing(_id, cfg) {
      return { filename: `${cfg.fileName}.${cfg.format}`, mimeType: 'text/plain', content: 'x' };
    },
    async discardDrawing(id) {
      log.drawingsAlive.delete(id);
    },
    async createDrawingGrid() {
      return 'grid-1';
    },
    async addDrawingToGrid(gridId, drawingId, cell) {
      // Added while the drawing still exists: the grid copies its 2D result before the discard.
      assert.ok(log.drawingsAlive.has(drawingId), `${drawingId} was discarded before joining the grid`);
      log.added.push({ gridId, drawingId, ...cell });
    },
    async writeDrawingGrid(gridId, options, onChunk) {
      log.written = { gridId, options };
      const enc = new TextEncoder();
      for (const piece of ['0\r\nSECTION\r\n', 'cells', '0\r\nEOF\r\n']) await onChunk(enc.encode(piece));
    },
    async discardDrawingGrid(gridId) {
      log.discarded.push(gridId);
    }
  };
  return { kernel, log };
}

await test('the section batch ZIP also holds every section joined in one combined DXF', async () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const { kernel, log } = gridKernel();
  const res = await exportAlignmentSectionsZip(['m1'], bound, kernel, {
    startStation: 100,
    endStation: 100.3,
    stepMeters: 0.15,
    depth: 0,
    includeHiddenLines: true,
    includeHatching: false
  });
  assert.equal(res.combinedDxfPath, 'secciones_all.dxf');
  assert.deepEqual(
    log.added.map((c) => [c.pkM, c.pkLabel, c.title]),
    [
      [100, '0+100.00', 'PK 0+100.00 (prof. 0.000 m)'],
      [100.15, '0+100.15', 'PK 0+100.15 (prof. 0.000 m)'],
      [100.3, '0+100.30', 'PK 0+100.30 (prof. 0.000 m)']
    ]
  );
  assert.deepEqual(log.written, { gridId: 'grid-1', options: { includeHiddenLines: true, includeHatching: false } });
  assert.deepEqual(log.discarded, ['grid-1']);
  assert.equal(log.drawingsAlive.size, 0);

  const archive = await readZip(res.zipBytes);
  assert.equal(new TextDecoder().decode(archive.get('secciones_all.dxf')), '0\r\nSECTION\r\ncells0\r\nEOF\r\n');
  assert.equal(archive.size, 3 * 2 + 2); // DXF + SVG per section, the combined DXF, the CSV

  // Unlimited depth reads as such in the cell titles.
  const unlimited = gridKernel();
  await exportAlignmentSectionsZip(['m1'], bound, unlimited.kernel, {
    startStation: 100,
    endStation: 100,
    stepMeters: 1
  });
  assert.equal(unlimited.log.added[0].title, 'PK 0+100.00 (prof. sin límite)');
});

await test('a failed section still frees the combined grid, and a kernel without grids still exports', async () => {
  const doc = parseLandXml(SAMPLE_LANDXML_WITH_PROFILE);
  const bound = bindAlignmentToModel(doc.alignments[0]);
  const { kernel, log } = gridKernel({ failAt: 1 });
  await assert.rejects(
    exportAlignmentSectionsZip(['m1'], bound, kernel, { startStation: 100, endStation: 300, stepMeters: 100 }),
    /boom/
  );
  assert.deepEqual(log.discarded, ['grid-1']);
  assert.equal(log.written, null);

  const { createDrawingGrid, addDrawingToGrid, writeDrawingGrid, discardDrawingGrid, ...plain } = gridKernel().kernel;
  const res = await exportAlignmentSectionsZip(['m1'], bound, plain, {
    startStation: 100,
    endStation: 300,
    stepMeters: 100
  });
  assert.equal(res.combinedDxfPath, null);
  assert.equal((await readZip(res.zipBytes)).size, 3 * 2 + 1);
});

console.log(`ALL ${passed} L1 + L2 LandXML alignment & drawing tests passed.`);
