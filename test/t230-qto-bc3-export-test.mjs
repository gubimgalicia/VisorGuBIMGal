// B4: QTO -> BC3 budget conversion, preview exclusions, multi-set deduplication, GUIDs,
// and end-to-end export/readback on building-5d.ifc via WASM.
// Run: node --experimental-strip-types test/t230-qto-bc3-export-test.mjs
// GUBIM_KERNEL_PKG=<folder> uses a kernel built elsewhere, such as in another worktree.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = path.join(REPO, 'test/fixtures/generated');
const PKG = process.env.GUBIM_KERNEL_PKG ?? path.join(REPO, 'src/infrastructure/kernel/pkg');

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { conceptOf } = await import('../src/domain/cost/types.ts');
const { collectQtoRows } = await import('../src/ui/viewer/qtoEngine.ts');
const { buildBudgetFromQto, exportQtoToBc3 } = await import('../src/ui/viewer/qtoBudget.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const near = (a, b, eps = 1e-6, label = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${label ? `${label}: ` : ''}${a} != ${b}`);
const flat = (item) => [item, ...item.children.flatMap(flat)];

function makeRow(id, overrides = {}) {
  return {
    modelId: 'm1',
    modelName: 'Modelo.ifc',
    expressId: id,
    ifcClass: 'IfcWall',
    name: `Elemento ${id}`,
    storey: 'Planta 1',
    globalId: `2Bc35DGubim${String(id).padStart(11, '0')}`,
    material: 'Hormigón',
    pkM: null,
    length: 5,
    area: 40, // Raw mesh area (all faces) — must NOT be exported when usableArea is absent.
    volume: 2,
    volumeSource: 'ifc',
    declaredLength: 5,
    declaredArea: undefined,
    declaredVolume: 2,
    declaredWeight: undefined,
    meshArea: 40,
    meshVolume: 2,
    meshClosed: true,
    triangles: 12,
    volumeDiffPct: 0,
    qaStatus: 'ok',
    usableLength: undefined,
    usableArea: undefined,
    usableWeight: undefined,
    ...overrides
  };
}

await test('building-5d.ifc via WASM: auto export by storey includes all 36 elements with exact units, GUIDs and clean BC3 readback', async () => {
  const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
  api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
  const ifcBytes = readFileSync(path.join(FIXTURE_DIR, 'building-5d.ifc'));
  const expected = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'building-5d.expected.json'), 'utf8'));
  const model = new api.Model(new Uint8Array(ifcBytes));
  try {
    const spatialTree = JSON.parse(model.spatialTreeJson());
    const rows = await collectQtoRows({
      models: [
        {
          id: 'm1',
          fileName: 'building-5d.ifc',
          fileSize: ifcBytes.byteLength,
          schema: 'IFC4',
          status: 'ready',
          visible: true,
          units: 'm',
          elementCount: 36,
          meshCount: 36
        }
      ],
      spatialTrees: { m1: spatialTree },
      kernel: {
        async getElementDetails(ref) {
          return JSON.parse(model.elementDetailsJson(ref.expressId));
        },
        async elementMesh(_m, id) {
          const view = model.elementMesh(id);
          if (!view) return null;
          const mesh = {
            positions: view.takePositions(),
            indices: view.takeIndices(),
            edges: view.takeEdges()
          };
          view.free();
          return mesh;
        }
      }
    });

    const { preview, written } = exportQtoToBc3(rows, {
      groupBy: 'storey',
      measure: 'auto',
      title: 'Edificio 5D',
      date: '30122026'
    });

    assert.deepEqual(written.warnings, []);
    assert.equal(preview.chapters.length, 2);
    assert.equal(preview.includedCount, 36);
    assert.equal(preview.excluded.length, 0);
    assert.equal(preview.doubtfulVolumeCount, 0);
    assert.equal(preview.missingGuidCount, 0);
    assert.deepEqual(preview.budget.bimFiles, ['building-5d.ifc']);

    // Check units and quantities for key classes in Planta baja.
    const pb = preview.chapters.find((c) => c.label === 'Planta baja');
    assert.ok(pb);
    const rebar = pb.items.find((i) => i.summary.includes('IfcReinforcingMesh'));
    assert.equal(rebar.unit, 'kg');
    near(rebar.quantity, 270);
    const footing = pb.items.find((i) => i.summary.includes('IfcFooting'));
    assert.equal(footing.unit, 'm3');
    near(footing.quantity, 4.32);
    const slab = pb.items.find((i) => i.summary.includes('IfcSlab'));
    assert.equal(slab.unit, 'm2');
    near(slab.quantity, 80);
    const wall = pb.items.find((i) => i.summary.includes('IfcWall'));
    assert.equal(wall.unit, 'm2');
    near(wall.quantity, 98.56);
    const toilet = pb.items.find((i) => i.summary.includes('IfcSanitaryTerminal'));
    assert.equal(toilet.unit, 'u');
    near(toilet.quantity, 1);

    // Re-read the exported BC3 bytes with parseBc3: zero warnings, all 36 GUIDs intact, 1 GUID = 1 unit.
    const parsed = parseBc3(written.bytes);
    assert.deepEqual(parsed.warnings, []);
    assert.deepEqual(parsed.budget.bimFiles, ['building-5d.ifc']);
    const items = flat(parsed.budget.root).filter((i) => !i.chapter);
    const allGuids = items.flatMap((i) => i.lines.flatMap((l) => l.guids));
    assert.equal(allGuids.length, 36);
    assert.equal(new Set(allGuids).size, 36);
    for (const guid of Object.keys(expected.elements)) {
      assert.ok(allGuids.includes(guid), `missing GUID ${guid}`);
    }
    for (const item of items) {
      for (const line of item.lines) {
        assert.equal(line.guids.length, 1);
        assert.equal(line.dims[0], 1);
      }
      assert.ok(conceptOf(parsed.budget, item.concept));
    }
  } finally {
    model.free();
  }
});

await test('exclusions never write unverified mesh area, run-length, open-mesh volume, or missing weight as zero', () => {
  const rows = [
    makeRow(1, { qaStatus: 'ok', volume: 3, usableArea: 12, usableLength: 4, usableWeight: 50 }),
    makeRow(2, { qaStatus: 'open-mesh', volume: 99, volumeSource: 'open-mesh', meshClosed: false }),
    makeRow(3, { qaStatus: 'no-geometry', volume: 0, volumeSource: 'none', meshClosed: false }),
    makeRow(4, { qaStatus: 'divergence', volume: 5, volumeSource: 'ifc', volumeDiffPct: 12 }),
    makeRow(5, { qaStatus: 'rejected', volume: 6, volumeSource: 'mesh-ifc-rejected', globalId: '' })
  ];

  // Volume: excludes open-mesh (#2) and no-geometry (#3), includes divergence (#4) and rejected (#5) with warning count.
  const vol = buildBudgetFromQto(rows, { groupBy: 'class', measure: 'volume', date: '30122026' });
  assert.equal(vol.includedCount, 3);
  assert.equal(vol.excluded.length, 2);
  assert.equal(vol.excludedByReason['open-mesh'], 1);
  assert.equal(vol.excludedByReason['no-geometry'], 1);
  assert.equal(vol.doubtfulVolumeCount, 2);
  assert.equal(vol.missingGuidCount, 1);
  near(vol.items[0].quantity, 14); // 3 + 5 + 6

  // Area: only #1 has usableArea; #2..#5 have raw mesh `area = 40` which MUST be excluded.
  const area = buildBudgetFromQto(rows, { groupBy: 'class', measure: 'area', date: '30122026' });
  assert.equal(area.includedCount, 1);
  assert.equal(area.excluded.length, 4);
  assert.equal(area.excludedByReason['no-usable-area'], 4);
  near(area.items[0].quantity, 12);

  // Length: only #1 has usableLength; #2..#5 have `length = 5` (e.g. height) which MUST be excluded.
  const len = buildBudgetFromQto(rows, { groupBy: 'class', measure: 'length', date: '30122026' });
  assert.equal(len.includedCount, 1);
  assert.equal(len.excludedByReason['no-usable-length'], 4);
  near(len.items[0].quantity, 4);

  // Weight: only #1 has usableWeight; #2..#5 MUST be excluded, never exported as 0 kg.
  const wt = buildBudgetFromQto(rows, { groupBy: 'class', measure: 'weight', date: '30122026' });
  assert.equal(wt.includedCount, 1);
  assert.equal(wt.excludedByReason['no-weight'], 4);
  near(wt.items[0].quantity, 50);

  // Count: includes all 5 elements regardless of missing geometry/quantities.
  const cnt = buildBudgetFromQto(rows, { groupBy: 'class', measure: 'count', date: '30122026' });
  assert.equal(cnt.includedCount, 5);
  assert.equal(cnt.excluded.length, 0);
  near(cnt.items[0].quantity, 5);
});

await test('selectionSet grouping deduplicates elements belonging to multiple sets and keeps chapter codes contiguous', () => {
  const rows = [
    makeRow(1, { ifcClass: 'IfcColumn', storey: 'PB', pkM: 25, material: 'Hormigón', volume: 2 }),
    makeRow(2, { ifcClass: 'IfcBeam', storey: 'PB', pkM: 125, material: 'Acero', volume: 3 }),
    // Duplicate input row for element #1 must also be deduplicated.
    makeRow(1, { ifcClass: 'IfcColumn', storey: 'PB', pkM: 25, material: 'Hormigón', volume: 2 }),
    // Open-mesh element in its own set: its chapter becomes empty and codes stay contiguous.
    makeRow(3, { ifcClass: 'IfcWall', storey: 'P1', pkM: null, qaStatus: 'open-mesh', volumeSource: 'open-mesh', volume: 10 })
  ];

  const selectionSets = [
    { set: { id: 's0', name: 'Solo abiertas' }, result: { matches: { m1: [3] }, totalCount: 1 } },
    { set: { id: 's1', name: 'Estructura' }, result: { matches: { m1: [1, 2] }, totalCount: 2 } },
    { set: { id: 's2', name: 'Pilares' }, result: { matches: { m1: [1] }, totalCount: 1 } }
  ];

  const bySet = buildBudgetFromQto(rows, {
    groupBy: 'selectionSet',
    measure: 'volume',
    selectionSets,
    date: '30122026'
  });
  assert.equal(bySet.includedCount, 2);
  assert.equal(bySet.multiSetCount, 1);
  assert.equal(bySet.excluded.length, 1);
  // Empty 'Solo abiertas' chapter skipped -> 'Estructura' starts at contiguous '01'.
  assert.deepEqual(bySet.chapters.map((c) => [c.code, c.label]), [['01', 'Estructura']]);

  // PK bin and material groupings produce clean round-trippable BC3 in ANSI, 850 and UTF-8.
  for (const groupBy of ['pkBin', 'material']) {
    for (const charset of ['ANSI', '850', 'UTF-8']) {
      const { preview, written } = exportQtoToBc3(rows, {
        groupBy,
        measure: 'volume',
        pkBinSizeM: 100,
        charset,
        date: '30122026'
      });
      assert.deepEqual(written.warnings, [], `${groupBy}/${charset}`);
      const parsed = parseBc3(written.bytes);
      // FIEBDC-3 only standardises ANSI/850/437, so parseBc3 flags non-ASCII UTF-8 with a charset warning.
      const nonCharsetWarnings = parsed.warnings.filter((w) => !(charset === 'UTF-8' && w.kind === 'charset'));
      assert.deepEqual(nonCharsetWarnings, [], `${groupBy}/${charset} readback`);
      assert.equal(parsed.budget.root.children.length, preview.chapters.length);
    }
  }
});

await test('small elements keep their measure, and one that is in two models counts once', () => {
  const small = makeRow(1, { usableArea: 0.0042, declaredArea: 0.0042 });
  const measured = buildBudgetFromQto([small], { groupBy: 'class', measure: 'area' });
  assert.equal(measured.items.length, 1);
  assert.ok(measured.budget.decimals.quantity > 3);
  near(measured.items[0].quantity, 0.0042, 1e-9);

  const row = makeRow(2, { usableArea: 10, declaredArea: 10 });
  const twice = buildBudgetFromQto([row, { ...row, modelId: 'm2' }], { groupBy: 'class', measure: 'area' });
  assert.equal(twice.duplicateCount, 1);
  near(twice.items[0].quantity, 10);
});

await test('non-IFC GUIDs count as missing GUID and are not appended as raw #text in comments (R0-A02)', () => {
  const validGuid = '2Bc35DGubim00000000099';
  const rows = [
    makeRow(1, { name: 'E1', globalId: 'abc-123', volume: 10 }),
    makeRow(2, { name: 'E2', globalId: validGuid, volume: 5 })
  ];
  const { preview, written } = exportQtoToBc3(rows, {
    groupBy: 'storey',
    measure: 'volume',
    date: '31122026'
  });
  assert.equal(preview.missingGuidCount, 1, 'non-IFC GUID must count as missing GUID');
  assert.equal(preview.items[0].guidCount, 1, 'only valid IFC GUID should be counted as linked');
  const parsed = parseBc3(written.bytes);
  const lines = parsed.budget.root.children[0].children[0].lines;
  const line1 = lines.find((l) => l.comment.startsWith('E1'));
  const line2 = lines.find((l) => l.comment.startsWith('E2'));
  assert.equal(line1?.comment, 'E1');
  assert.deepEqual(line1?.guids, []);
  assert.equal(line2?.comment, 'E2');
  assert.deepEqual(line2?.guids, [validGuid]);
});

console.log(`t230: ${passed} passed`);
