import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { parseDxfPlan } = await import('../src/domain/cost/dxfPlanReader.ts');
const { inspectDwgBytes, parsePdfPlan } = await import('../src/domain/cost/pdfPlanReader.ts');
const {
  METERS_PER_PDF_POINT,
  calibrateScale,
  findNearestSnap,
  hitTestPlanEntity,
  pdfRatioScale,
  planApplyToBudget,
  planMeasurementTotal,
  planMeasurementToLine,
  polygonArea,
  polylineLength
} = await import('../src/domain/cost/planMeasure.ts');

const enc = new TextEncoder();
const mustRead = (text) => {
  const r = readBudget(typeof text === 'string' ? enc.encode(text) : text);
  assert.equal(r.ok, true);
  return r.value;
};

const near = (a, b, eps = 1e-4) => assert.ok(Math.abs(a - b) <= eps, `expected ${a} ≈ ${b} (±${eps})`);

const SAMPLE_DXF = [
  '0', 'SECTION',
  '2', 'HEADER',
  '9', '$INSUNITS',
  '70', '6', // meters
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'TABLES',
  '0', 'TABLE',
  '2', 'LAYER',
  '0', 'LAYER', '2', 'MUROS', '62', '1',
  '0', 'LAYER', '2', 'SOLADOS', '62', '3',
  '0', 'ENDTAB',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'BLOCKS',
  '0', 'BLOCK', '2', 'PILAR', '10', '0', '20', '0',
  '0', 'LWPOLYLINE', '8', '0', '70', '1',
  '10', '0', '20', '0',
  '10', '0.5', '20', '0',
  '10', '0.5', '20', '0.5',
  '10', '0', '20', '0.5',
  '0', 'ENDBLK',
  '0', 'ENDSEC',
  '0', 'SECTION',
  '2', 'ENTITIES',
  // 10m line on layer MUROS
  '0', 'LINE', '8', 'MUROS', '10', '0', '20', '0', '11', '10', '21', '0',
  // 4m x 3m = 12 m2 closed rectangle on SOLADOS
  '0', 'LWPOLYLINE', '8', 'SOLADOS', '70', '1',
  '10', '0', '20', '0',
  '10', '4', '20', '0',
  '10', '4', '20', '3',
  '10', '0', '20', '3',
  // Circle of radius 2m -> area = 4*pi, circumference = 4*pi
  '0', 'CIRCLE', '8', 'SOLADOS', '10', '8', '20', '5', '40', '2',
  // Semicircle bulge (bulge = 1.0 over chord of 4m -> radius = 2m, arc length = 2*pi)
  '0', 'LWPOLYLINE', '8', 'MUROS', '70', '0',
  '10', '0', '20', '6', '42', '1.0',
  '10', '4', '20', '6',
  // INSERT of PILAR block (0.5 x 0.5 = 0.25 m2) scaled 2x -> 1.00 m2
  '0', 'INSERT', '8', 'MUROS', '2', 'PILAR', '10', '12', '20', '2', '41', '2', '42', '2', '50', '0',
  '0', 'ENDSEC',
  '0', 'EOF'
].join('\r\n');

const BUDGET_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Obra A10|0|',
  '~D|OBRA##|C01#\\1\\1\\|',
  '~C|C01#||Albañilería|0|',
  '~D|C01#|P01\\1\\10\\P02\\1\\5\\P03\\1\\2\\%IMP\\1\\0.05\\|',
  '~C|P01|m2|Tabiquería interior|40.00|',
  '~C|P02|m2|Solado cerámico|55.00|',
  '~C|P03|u|Puerta de paso|220.00|',
  '~C|%IMP|%|Imprevistos|0|',
  '~M|C01#\\P01|1\\1\\|10|\\Existente\\1\\10\\\\\\\\|'
].join('\r\n');

function buildMinimalVectorPdf(compressed) {
  // Rectangle 72pt x 144pt (1 in x 2 in -> at 1:100 = 2.54 m x 5.08 m)
  const streamText = '0 0 0 RG 10 10 72 144 re S\n';
  const rawStream = compressed ? deflateSync(Buffer.from(streamText, 'latin1')) : Buffer.from(streamText, 'latin1');
  const filter = compressed ? '/Filter /FlateDecode ' : '';
  const parts = [
    '%PDF-1.4\n',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 595 842] >> endobj\n',
    '3 0 obj << /Type /Page /Parent 2 0 R /Contents 4 0 R >> endobj\n',
    `4 0 obj << ${filter}/Length ${rawStream.length} >>\nstream\n`
  ];
  const tail = '\nendstream\nendobj\n%%EOF\n';
  return Buffer.concat([Buffer.from(parts.join(''), 'latin1'), rawStream, Buffer.from(tail, 'latin1')]);
}

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log('t306 measure on plans (A10)');

await test('parses DXF $INSUNITS, layers, LINE, closed LWPOLYLINE, CIRCLE, bulge arcs and INSERT blocks with exact geometry', () => {
  const parsed = parseDxfPlan(SAMPLE_DXF);
  assert.equal(parsed.insUnits, 6);
  assert.equal(parsed.metersPerUnit, 1);
  assert.deepEqual(parsed.layers.map((l) => l.name), ['MUROS', 'SOLADOS']);
  assert.equal(parsed.entities.length, 5);

  const line = parsed.entities[0];
  assert.equal(line.kind, 'line');
  near(line.length, 10);

  const rect = parsed.entities[1];
  assert.equal(rect.kind, 'polygon');
  assert.equal(rect.closed, true);
  near(rect.length, 14);
  near(rect.area, 12);

  const circle = parsed.entities[2];
  assert.equal(circle.kind, 'circle');
  near(circle.length, 4 * Math.PI, 1e-3);
  near(circle.area, 4 * Math.PI, 1e-3);

  const arcPoly = parsed.entities[3];
  near(arcPoly.length, 2 * Math.PI, 1e-3);

  const blockInsert = parsed.entities[4];
  assert.equal(blockInsert.closed, true);
  near(blockInsert.area, 1.0);

  // Snapping & hit testing
  const snap = findNearestSnap({ x: 4.02, y: 2.98 }, parsed.entities, new Set(['SOLADOS']), 0.2);
  assert.ok(snap);
  near(snap.point.x, 4);
  near(snap.point.y, 3);

  const hit = hitTestPlanEntity({ x: 5, y: 0.05 }, parsed.entities, new Set(['MUROS']), 0.2);
  assert.equal(hit?.id, line.id);
});

await test('parses uncompressed and FlateDecode vector PDFs and detects encrypted PDFs & binary DWG headers', async () => {
  for (const compressed of [false, true]) {
    const pdfBytes = new Uint8Array(buildMinimalVectorPdf(compressed));
    const parsed = await parsePdfPlan(pdfBytes);
    assert.equal(parsed.encrypted, false);
    assert.equal(parsed.pages.length, 1);
    const page = parsed.pages[0];
    assert.equal(page.widthPt, 595);
    assert.equal(page.heightPt, 842);
    assert.equal(page.entities.length, 1);
    const rect = page.entities[0];
    assert.equal(rect.closed, true);
    near(rect.area, 72 * 144, 1e-2);
    // At 1:100 scale, 72 pt = 2.54 m, 144 pt = 5.08 m -> area = 12.9032 m2
    const scale100 = pdfRatioScale(100);
    near(scale100.metersPerUnit, METERS_PER_PDF_POINT * 100);
    const areaSqM = rect.area * scale100.metersPerUnit * scale100.metersPerUnit;
    near(areaSqM, 2.54 * 5.08, 1e-3);
  }

  // Encrypted PDF detection
  const encPdf = enc.encode('%PDF-1.7\n1 0 obj << /Encrypt 2 0 R >> endobj\n%%EOF');
  const encRes = await parsePdfPlan(encPdf);
  assert.equal(encRes.encrypted, true);

  // DWG binary header vs misnamed ASCII DXF
  const dwg = inspectDwgBytes(enc.encode('AC1032\0\0\0binarydwg'));
  assert.equal(dwg.isBinaryDwg, true);
  assert.equal(dwg.versionLabel, '2018+');

  const dxfAsDwg = inspectDwgBytes(enc.encode('0\r\nSECTION\r\n2\r\nENTITIES\r\n'));
  assert.equal(dxfAsDwg.isAsciiDxf, true);
  assert.equal(dxfAsDwg.isBinaryDwg, false);
});

await test('calibrates raster scale, computes lengths/areas/counts with deductions & multipliers, and handles uncalibrated state', () => {
  // 200 px corresponds to 5.00 m -> 0.025 m/px
  const scale = calibrateScale({ x: 0, y: 0 }, { x: 200, y: 0 }, 5);
  assert.ok(scale);
  near(scale.metersPerUnit, 0.025);
  assert.equal(calibrateScale({ x: 0, y: 0 }, { x: 0, y: 0 }, 5), null);
  assert.equal(calibrateScale({ x: 0, y: 0 }, { x: 100, y: 0 }, 0), null);

  // 400 px x 200 px rectangle = 10 m x 5 m = 50 m2
  const areaM = {
    id: 'a1',
    kind: 'area',
    label: 'Salón',
    targetItemId: 'C01/P02',
    points: [{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 200 }, { x: 0, y: 200 }],
    sign: 1,
    multiplier: 1
  };
  near(polygonArea(areaM.points), 80_000);
  near(planMeasurementTotal(areaM, scale), 50);

  // Deduction of 120 px wall length * 2.5 m height = -(3 m * 2.5 m) = -7.5 m2
  const lenDeduct = {
    id: 'l1',
    kind: 'length',
    label: 'Hueco',
    targetItemId: 'C01/P01',
    points: [{ x: 0, y: 0 }, { x: 120, y: 0 }],
    sign: -1,
    multiplier: 2.5
  };
  near(polylineLength(lenDeduct.points), 120);
  near(planMeasurementTotal(lenDeduct, scale), -7.5);

  // Uncalibrated: length & area return null, count STILL works!
  const uncal = { metersPerUnit: null, source: 'uncalibrated' };
  assert.equal(planMeasurementTotal(areaM, uncal), null);
  const countM = {
    id: 'c1',
    kind: 'count',
    label: 'Puertas',
    targetItemId: 'C01/P03',
    points: [{ x: 10, y: 10 }, { x: 20, y: 20 }, { x: 30, y: 30 }],
    sign: 1,
    multiplier: 1
  };
  assert.equal(planMeasurementTotal(countM, uncal), 3);
});

await test('pushes measurements into multiple budget items in one undo step with exact PEM and lossless BC3 round-trip', () => {
  const read = mustRead(BUDGET_BC3);
  const scale = { metersPerUnit: 1, source: 'dxf-units' };
  const measurements = [
    // Append 6m * 2.8m = 16.80 m2 to P01 (already has 10 m2 line -> 26.80 m2)
    {
      id: 'm1',
      kind: 'length',
      label: 'Tabique norte',
      targetItemId: 'C01/P01',
      points: [{ x: 0, y: 0 }, { x: 6, y: 0 }],
      sign: 1,
      multiplier: 2.8
    },
    // Deduct 1m * 2m = -2.00 m2 from P01 -> 24.80 m2
    {
      id: 'm2',
      kind: 'area',
      label: 'Descuento hueco',
      targetItemId: 'C01/P01',
      points: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 2 }, { x: 0, y: 2 }],
      sign: -1,
      multiplier: 1
    },
    // P02 had manual qty 5 without lines -> switches to 12.00 m2 (flagged as replacedManualQuantity!)
    {
      id: 'm3',
      kind: 'area',
      label: 'Solado cocina',
      targetItemId: 'C01/P02',
      points: [{ x: 0, y: 0 }, { x: 4, y: 0 }, { x: 4, y: 3 }, { x: 0, y: 3 }],
      sign: 1,
      multiplier: 1
    },
    // Count 3 doors on P03
    {
      id: 'm4',
      kind: 'count',
      label: 'Puertas P1',
      targetItemId: 'C01/P03',
      points: [{ x: 1, y: 1 }, { x: 2, y: 1 }, { x: 3, y: 1 }],
      sign: 1,
      multiplier: 1
    },
    // Percentage item must be skipped cleanly
    {
      id: 'm5',
      kind: 'count',
      label: 'Ignorado',
      targetItemId: 'C01/%IMP',
      points: [{ x: 0, y: 0 }],
      sign: 1,
      multiplier: 1
    }
  ];

  // Verify individual MeasurementLine dims
  const line1 = planMeasurementToLine(measurements[0], scale, read.budget.decimals, 'planta.dxf');
  assert.ok(line1);
  assert.deepEqual(line1.dims, [1, 6, null, 2.8]);
  assert.equal(line1.comment, '[planta.dxf] Tabique norte');

  const preview = planApplyToBudget(read, measurements, scale, 'planta.dxf');
  assert.ok(preview);
  assert.equal(preview.skippedCount, 1);
  assert.equal(preview.items.length, 3);
  assert.equal(preview.change.do, 'several');

  const p01Summary = preview.items.find((i) => i.code === 'P01');
  const p02Summary = preview.items.find((i) => i.code === 'P02');
  const p03Summary = preview.items.find((i) => i.code === 'P03');
  assert.equal(p01Summary?.beforeQuantity, 10);
  assert.equal(p01Summary?.afterQuantity, 24.8);
  assert.equal(p01Summary?.replacedManualQuantity, false);
  assert.equal(p02Summary?.afterQuantity, 12);
  assert.equal(p02Summary?.replacedManualQuantity, true);
  assert.equal(p03Summary?.afterQuantity, 3);

  const edited = editBudget(read, preview.change);
  const afterAmounts = budgetAmounts(edited.budget, read.amounts.basis);
  assert.equal(afterAmounts.pem, preview.afterPem);

  // Round-trip through BC3 write & read: exact same PEM!
  const written = writeBc3(edited.budget);
  const reRead = mustRead(written.bytes);
  assert.equal(reRead.amounts.pem, afterAmounts.pem);
  assert.equal(reRead.amounts.total, afterAmounts.total);
});

console.log(`t306: ${passed} passed`);
