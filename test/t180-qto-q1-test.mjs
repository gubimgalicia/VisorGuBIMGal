// Unit tests for Q1: QTO / Mediciones, geometric f64 volume QA divergence detection,
// 5 grouping dimensions (class, material, storey, LandXML PK bin, F6 selection set),
// 3D QA coloring, CSV export, and zero-dependency Excel (.xlsx) workbook round-trip.
// Run: node --experimental-strip-types test/t180-qto-q1-test.mjs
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
  classifyVolumeQaStatus,
  resolveElementQuantitiesDetailed
} = await import('../src/ui/viewer/elementQuantities.ts');
const {
  aggregateQto,
  buildQtoQaColorScheme,
  buildQtoSummaryCsv,
  buildQtoWorkbookSheets,
  collectQtoRows
} = await import('../src/ui/viewer/qtoEngine.ts');
const { writeXlsxWorkbook, indexToColumnLetters } = await import(
  '../src/domain/spreadsheet/xlsxWriter.ts'
);
const { listWorkbookSheets, readXlsxTable, resolveWorkbookTarget } = await import(
  '../src/domain/spreadsheet/xlsxReader.ts'
);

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

function makeBox(sx, sy, sz, origin = [0, 0, 0], { dropFace = false } = {}) {
  const [ox, oy, oz] = origin;
  const p = (x, y, z) => [ox + x * sx, oy + y * sy, oz + z * sz];
  const faces = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]
  ];
  const used = dropFace ? faces.slice(1) : faces;
  const positions = [];
  const indices = [];
  for (const face of used) {
    const base = positions.length / 3;
    for (const corner of face) positions.push(...corner);
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return {
    positions: new Float64Array(positions),
    indices: new Uint32Array(indices),
    edges: new Uint32Array()
  };
}

await test('resolveElementQuantitiesDetailed classifies ok, divergence (>5%), rejected (>10x), open-mesh, mesh-only and no-geometry', () => {
  // 1) Exact match: 2x2x2 = 8 m³ closed mesh vs 8.1 m³ declared -> -1.23% -> ok
  const ok = resolveElementQuantitiesDetailed(
    { propertySets: [{ name: 'Qto', properties: [{ kind: 'quantity', name: 'NetVolume', value: 8.1, unit: 'm³' }] }] },
    makeBox(2, 2, 2),
    5
  );
  assert.equal(ok.qaStatus, 'ok');
  assert.equal(ok.meshClosed, true);
  assert.ok(Math.abs(ok.meshVolume - 8) < 1e-9);
  assert.ok(ok.volumeDiffPct !== null && Math.abs(ok.volumeDiffPct) < 2);

  // 2) Divergence: 8 m³ closed mesh vs 10 m³ declared -> -20% -> divergence at 5%, ok at 25%
  const div = resolveElementQuantitiesDetailed(
    { propertySets: [{ name: 'Qto', properties: [{ kind: 'quantity', name: 'NetVolume', value: 10, unit: 'm³' }] }] },
    makeBox(2, 2, 2),
    5
  );
  assert.equal(div.qaStatus, 'divergence');
  assert.equal(div.volumeSource, 'ifc');
  assert.ok(Math.abs((div.volumeDiffPct ?? 0) - -20) < 1e-6);
  assert.equal(classifyVolumeQaStatus(div.volumeSource, div.volumeDiffPct, 25), 'ok');

  // 3) Rejected: > 10x error -> mesh volume wins, qaStatus = rejected
  const rej = resolveElementQuantitiesDetailed(
    { propertySets: [{ name: 'Qto', properties: [{ kind: 'quantity', name: 'NetVolume', value: 8000, unit: 'm³' }] }] },
    makeBox(2, 2, 2),
    5
  );
  assert.equal(rej.qaStatus, 'rejected');
  assert.equal(rej.volumeSource, 'mesh-ifc-rejected');
  assert.ok(Math.abs(rej.volume - 8) < 1e-9);

  // 4) Open mesh without declared volume
  const open = resolveElementQuantitiesDetailed({ propertySets: [] }, makeBox(2, 2, 2, [0, 0, 0], { dropFace: true }));
  assert.equal(open.qaStatus, 'open-mesh');

  // 5) Closed mesh without declared volume
  const meshOnly = resolveElementQuantitiesDetailed({ propertySets: [] }, makeBox(2, 2, 2));
  assert.equal(meshOnly.qaStatus, 'mesh-only');

  // 6) No geometry
  const none = resolveElementQuantitiesDetailed({ propertySets: [] }, null);
  assert.equal(none.qaStatus, 'no-geometry');
});

await test('collectQtoRows and aggregateQto group by class, material, storey, LandXML PK bin, and F6 selection set', async () => {
  const models = [
    {
      id: 'm1',
      fileName: 'Structure.ifc',
      fileSize: 1000,
      schema: 'IFC4',
      status: 'ready',
      visible: true,
      units: 'm',
      elementCount: 3,
      meshCount: 3,
      coordinateReference: {
        crsName: 'EPSG:25829',
        localToMap: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 500000, 4700000, 0, 1]
      }
    }
  ];

  const spatialTrees = {
    m1: {
      root: {
        expressId: 1,
        type: 'IfcProject',
        name: 'ExampleProject',
        elements: [],
        children: [
          {
            expressId: 10,
            type: 'IfcBuildingStorey',
            name: 'Nivel 1',
            children: [],
            elements: [
              { expressId: 101, type: 'IfcColumn', name: 'Pilar 1', via: 'contains' },
              { expressId: 102, type: 'IfcWall', name: 'Muro 1', via: 'contains' }
            ]
          },
          {
            expressId: 20,
            type: 'IfcBuildingStorey',
            name: 'Nivel 2',
            children: [],
            elements: [{ expressId: 201, type: 'IfcColumn', name: 'Pilar 2', via: 'contains' }]
          }
        ]
      },
      unassigned: []
    }
  };

  const details = new Map([
    [
      101,
      {
        expressId: 101,
        modelId: 'm1',
        globalId: 'GUID-101',
        type: 'IfcColumn',
        name: 'Pilar 1',
        materials: [{ name: 'Hormigón HA-30' }],
        propertySets: [
          { name: 'Qto', properties: [{ kind: 'quantity', name: 'NetVolume', value: 2.0, unit: 'm³' }] }
        ]
      }
    ],
    [
      102,
      {
        expressId: 102,
        modelId: 'm1',
        globalId: 'GUID-102',
        type: 'IfcWall',
        name: 'Muro 1',
        materials: [{ name: 'Hormigón HA-30' }],
        propertySets: [
          // Declared 10 m³ vs actual 8 m³ closed mesh -> -20% divergence QA issue!
          { name: 'Qto', properties: [{ kind: 'quantity', name: 'NetVolume', value: 10.0, unit: 'm³' }] }
        ]
      }
    ],
    [
      201,
      {
        expressId: 201,
        modelId: 'm1',
        globalId: 'GUID-201',
        type: 'IfcColumn',
        name: 'Pilar 2',
        materials: [{ name: 'Acero S275' }],
        propertySets: []
      }
    ]
  ]);

  const meshes = new Map([
    [101, makeBox(1, 1, 2, [25, 0, 0])],   // vol = 2, PK ~ 25.5 -> bin 0–50
    [102, makeBox(2, 2, 2, [70, 0, 0])],   // vol = 8, PK ~ 71 -> bin 50–100
    [201, makeBox(1, 1, 3, [120, 0, 0])]   // vol = 3, PK ~ 120.5 -> bin 100–150
  ]);

  const alignment = {
    name: 'Eje Principal',
    staStart: 0,
    length: 300,
    bounds2D: { minX: 500000, minY: 4700000, maxX: 500300, maxY: 4700000 },
    segments: [
      {
        kind: 'line',
        staStart: 0,
        length: 300,
        start: [500000, 4700000],
        end: [500300, 4700000],
        tangent: [1, 0]
      }
    ],
    profile: []
  };

  let progressCalls = 0;
  const rows = await collectQtoRows({
    models,
    spatialTrees,
    kernel: {
      async getElementDetails(ref) {
        return details.get(ref.expressId) ?? null;
      },
      async elementMesh(_m, id) {
        return meshes.get(id) ?? null;
      }
    },
    alignment,
    qaTolerancePct: 5,
    onProgress() {
      progressCalls++;
    }
  });

  assert.equal(rows.length, 3);
  assert.ok(progressCalls >= 2);

  // Group by class
  const byClass = aggregateQto(rows, 'class', { qaTolerancePct: 5 });
  assert.equal(byClass.groups.length, 2);
  assert.equal(byClass.totals.count, 3);
  assert.equal(byClass.totals.qaIssueCount, 1);
  assert.deepEqual(byClass.qaIssueMatches, { m1: [102] });

  // Group by material
  const byMat = aggregateQto(rows, 'material', { qaTolerancePct: 5 });
  assert.equal(byMat.groups.length, 2);
  const concrete = byMat.groups.find((g) => g.label === 'Hormigón HA-30');
  assert.ok(concrete);
  assert.equal(concrete.count, 2);
  assert.equal(concrete.qaIssueCount, 1);

  // Group by PK bin (50 m) — sorted numerically by station start
  const byPk = aggregateQto(rows, 'pkBin', { pkBinSizeM: 50, qaTolerancePct: 5 });
  assert.equal(byPk.groups.length, 3);
  assert.equal(byPk.groups[0].sortOrder, 0);
  assert.equal(byPk.groups[1].sortOrder, 50);
  assert.equal(byPk.groups[2].sortOrder, 100);

  // Group by F6 Selection Set
  const bySet = aggregateQto(rows, 'selectionSet', {
    selectionSets: [
      {
        set: {
          id: 'set-cols',
          name: 'Solo Pilares',
          colorHex: '#0099cc',
          logic: 'all',
          criteria: [{ kind: 'class', value: 'IfcColumn' }],
          createdAt: 1,
          updatedAt: 1
        },
        result: { matches: { m1: [101, 201] }, totalCount: 2 }
      }
    ]
  });
  assert.equal(bySet.groups.length, 2);
  assert.equal(bySet.groups[0].label, 'Solo Pilares');
  assert.equal(bySet.groups[0].count, 2);

  // Filter onlyQaIssues
  const onlyQa = aggregateQto(rows, 'class', { qaTolerancePct: 5, onlyQaIssues: true });
  assert.equal(onlyQa.totals.count, 1);
  assert.equal(onlyQa.groups[0].label, 'IfcWall');

  // 3D QA color scheme
  const scheme = buildQtoQaColorScheme(rows, 5);
  assert.equal(scheme.colorsByModel.get('m1')?.size, 3);
  assert.equal(scheme.legend.length, 3); // divergence, ok, mesh-only

  // Summary CSV
  const csv = buildQtoSummaryCsv(byClass.groups, byClass.totals, 'class');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('IfcColumn'));
  assert.ok(csv.includes('TOTAL'));

  // 3-sheet Excel (.xlsx) export + round-trip read via xlsxReader!
  assert.equal(indexToColumnLetters(0), 'A');
  assert.equal(indexToColumnLetters(25), 'Z');
  assert.equal(indexToColumnLetters(26), 'AA');

  const sheets = buildQtoWorkbookSheets(byClass.groups, byClass.totals, byClass.visibleRows, 'class');
  assert.equal(sheets.length, 3);
  const xlsxBytes = await writeXlsxWorkbook(sheets);
  assert.ok(xlsxBytes.byteLength > 200);

  const meta = await listWorkbookSheets(xlsxBytes);
  assert.deepEqual(meta.sheetNames, [sheets[0].name, sheets[1].name, sheets[2].name]);

  const summaryTable = await readXlsxTable(xlsxBytes, { sheetName: sheets[0].name });
  assert.equal(summaryTable.rows.length, 3); // IfcColumn, IfcWall, TOTAL
  const qaTable = await readXlsxTable(xlsxBytes, { sheetName: sheets[2].name });
  assert.equal(qaTable.rows.length, 1); // Only the divergent IfcWall (#102)
  assert.equal(qaTable.rows[0][sheets[2].headers[2]], 'GUID-102');
});

await test('xlsx sheet names drop edge apostrophes, and relative sheet targets resolve from xl/', async () => {
  const bytes = await writeXlsxWorkbook([
    { name: "'Resumen'", headers: ['A'], rows: [['1']] },
    { name: "Nick's", headers: ['A'], rows: [['2']] }
  ]);
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual(meta.sheetNames, ['Resumen', "Nick's"]);
  assert.equal(resolveWorkbookTarget('worksheets/sheet1.xml'), 'xl/worksheets/sheet1.xml');
  assert.equal(resolveWorkbookTarget('/xl/worksheets/sheet1.xml'), 'xl/worksheets/sheet1.xml');
  assert.equal(resolveWorkbookTarget('xl/worksheets/sheet1.xml'), 'xl/worksheets/sheet1.xml');
  assert.equal(resolveWorkbookTarget('../xl/worksheets/sheet2.xml'), 'xl/worksheets/sheet2.xml');
  assert.equal(resolveWorkbookTarget('./worksheets/./sheet3.xml'), 'xl/worksheets/sheet3.xml');
  assert.equal(resolveWorkbookTarget('../../etc/x.xml'), '');
});

await test('writeXlsxWorkbook handles a detail sheet of 200 000 elements (rebar-heavy bridge)', async () => {
  // 65c08fd spread one argument per row into Math.max and threw RangeError past ~100k rows.
  const rows = Array.from({ length: 200_000 }, (_, i) => [i + 1, 'IfcReinforcingBar', 0.0123, `GUID-${i}`]);
  rows[199_999] = [...rows[199_999], 'extra column'];
  const bytes = await writeXlsxWorkbook([
    { name: 'Detalle elementos', headers: ['id', 'class', 'volume', 'guid'], rows }
  ]);
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual(meta.sheetNames, ['Detalle elementos']);
  const table = await readXlsxTable(bytes, { sheetName: 'Detalle elementos' });
  assert.equal(table.rows.length, 200_000);
  assert.equal(table.rows[199_999].guid, 'GUID-199999');
});

console.log(`\n${passed} tests passed.`);
