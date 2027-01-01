// B9: 3D color by cost & certification status (costColors.ts) and budget-vs-model quantity
// comparison (compareQuantities.ts), checked on building-5d.* via WASM and synthetic edge cases.
// Run: node --experimental-strip-types test/t234-cost-colors-compare-test.mjs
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
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { compareBudgetWithModel, parseMeasureUnit } = await import('../src/domain/cost/compareQuantities.ts');
const {
  buildCertificationColorScheme,
  buildCostColorScheme,
  computeElementCosts
} = await import('../src/ui/viewer/costColors.ts');
const { collectQtoRows } = await import('../src/ui/viewer/qtoEngine.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const near = (a, b, eps = 1e-6, label = '') =>
  assert.ok(Math.abs(a - b) <= eps, `${label ? `${label}: ` : ''}${a} != ${b}`);

await test('parseMeasureUnit maps SI/Spanish BC3 units and rejects non-3D units', () => {
  assert.deepEqual(parseMeasureUnit('m3'), { kind: 'volume', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('M³'), { kind: 'volume', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('m2'), { kind: 'area', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('m²'), { kind: 'area', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('ml'), { kind: 'length', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('m'), { kind: 'length', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('kg'), { kind: 'weight', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('t'), { kind: 'weight', unitScale: 1000 });
  assert.deepEqual(parseMeasureUnit('u'), { kind: 'count', unitScale: 1 });
  assert.deepEqual(parseMeasureUnit('ud.'), { kind: 'count', unitScale: 1 });

  for (const bad of ['', '%', 'h', 'd', 'PA', 'lote', 'kW']) {
    assert.equal(parseMeasureUnit(bad), null, bad);
  }
});

await test('building-5d.* via WASM: compareBudgetWithModel detects the planted 78 vs 80 m² slab difference, matches kg/m3/m2/u, and leaves budget untouched', async () => {
  const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
  api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
  const ifcBytes = readFileSync(path.join(FIXTURE_DIR, 'building-5d.ifc'));
  const bc3Bytes = new Uint8Array(readFileSync(path.join(FIXTURE_DIR, 'building-5d.bc3')));
  const expected = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'building-5d.expected.json'), 'utf8'));

  const { budget } = parseBc3(bc3Bytes);
  const budgetSnapshot = structuredClone(budget);
  const amounts = budgetAmounts(budget);

  const model = new api.Model(new Uint8Array(ifcBytes));
  try {
    const spatialTree = JSON.parse(model.spatialTreeJson());
    const qtoRows = await collectQtoRows({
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

    const modelByGuid = new Map();
    for (const r of qtoRows) {
      const noVol = r.qaStatus === 'open-mesh' || r.qaStatus === 'no-geometry';
      modelByGuid.set(r.globalId, {
        volume: noVol ? undefined : r.volume,
        usableArea: r.usableArea,
        usableLength: r.usableLength,
        usableWeight: r.usableWeight,
        doubtfulVolume: r.qaStatus === 'divergence' || r.qaStatus === 'rejected'
      });
    }

    const cmp = compareBudgetWithModel(budget, amounts, modelByGuid);
    // Pure read-only: budget must not be modified.
    assert.deepEqual(budget, budgetSnapshot);

    const byCode = new Map(cmp.rows.map((r) => [r.code, r]));
    assert.equal(cmp.summary.totalItems, 8);
    assert.equal(byCode.get('01.01').status, 'match');
    near(byCode.get('01.01').modelQuantity, 4.32);
    assert.equal(byCode.get('01.02').status, 'match');
    near(byCode.get('01.02').modelQuantity, 270);
    assert.equal(byCode.get('02.01').status, 'match');
    near(byCode.get('02.01').modelQuantity, 3.024);

    // Planted difference: Forjado P1 is 78 m² in budget vs 80 m² in model (158 vs 160).
    const slab = byCode.get('02.02');
    assert.equal(slab.status, 'differs');
    near(slab.budgetQuantity, 158);
    near(slab.modelQuantity, 160);
    near(slab.delta, 2);
    near(slab.amountDelta, 129.8); // 2 m² * 64.90 €/m²

    assert.equal(byCode.get('03.01').status, 'match');
    // 03.02 is 2-face plaster (394.24 m²) vs single-face NetSideArea (197.12 m²).
    assert.equal(byCode.get('03.02').status, 'both-faces');
    assert.deepEqual([cmp.summary.differsCount, cmp.summary.bothFacesCount, cmp.summary.netAmountDelta], [1, 1, 129.8]);
    near(byCode.get('03.02').delta, -197.12);

    assert.equal(byCode.get('04.01').status, 'match');
    assert.equal(byCode.get('04.02').status, 'unlinked');
    assert.equal(byCode.get('04.02').modelQuantity, null);

    // Element cost distribution: linked elements sum exactly to expected.linked (24,848.91 €).
    const elementCosts = computeElementCosts(budget, amounts);
    assert.equal(elementCosts.size, 36);
    const totalLinkedCost = [...elementCosts.values()].reduce((s, v) => s + v, 0);
    near(totalLinkedCost, Number(expected.linked), 0.02, 'sum of element costs');

    // Muro PB-1 belongs to both 03.01 (wall) and 03.02 (plaster): its cost combines both items.
    const wallGuid = Object.entries(expected.elements).find(([, e]) => e.name === 'Muro PB-1')[0];
    const wallCost = elementCosts.get(wallGuid);
    near(wallCost, 28 * 38.75 + 56 * 12.45, 0.02, 'wall combined cost');

    // 3D Cost color scheme: colors all 36 elements + 1 extra unlinked element.
    const elemRefs = [
      ...qtoRows.map((r) => ({ modelId: r.modelId, expressId: r.expressId, globalId: r.globalId })),
      { modelId: 'm1', expressId: 99999, globalId: 'UnlinkedElementGuid000' }
    ];
    const costScheme = buildCostColorScheme({ elements: elemRefs, budget, amounts });
    assert.equal(costScheme.colorsByModel.get('m1').size, 37);
    const legendTotal = costScheme.legend.reduce((s, l) => s + l.count, 0);
    assert.equal(legendTotal, 37);
    assert.equal(costScheme.legend.at(-1).count, 1, 'unlinked element in fallback band');

    // 3D Certification color scheme:
    // 01.01 & 01.02 = 100% certified, 02.02 = 50% partial, 03.01 = 100% + 03.02 = 0% (walls -> partial!), rest 0% pending.
    const certFractions = new Map([
      ['01/01.01', 1],
      ['01/01.02', 1],
      ['02/02.02', 0.5],
      ['03/03.01', 1],
      ['03/03.02', 0]
    ]);
    const certScheme = buildCertificationColorScheme({
      elements: elemRefs,
      budget,
      certifiedFractionByItemId: certFractions
    });
    assert.equal(certScheme.colorsByModel.get('m1').size, 37);
    const certByHex = new Map(certScheme.legend.map((l) => [l.hex, l.count]));
    assert.equal(certByHex.get('#22c55e'), 12, '6 footings + 6 rebars certified');
    assert.equal(certByHex.get('#f59e0b'), 10, '2 slabs (50%) + 8 walls (1 item certified, 1 pending) partial');
    assert.equal(certByHex.get('#38bdf8'), 14, '12 columns + 2 toilets pending');
    assert.equal(certByHex.get('#64748b'), 1, '1 unlinked element');
  } finally {
    model.free();
  }
});

await test('compareBudgetWithModel handles missing GUIDs, unmeasured elements, tonnes, unsupported units and extraGuids', () => {
  const bc3Text =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\|\r\n' +
    '~C|R##||Root|0|\r\n' +
    '~D|R##|01#\\1\\1\\|\r\n' +
    '~C|01#||Cap|0|\r\n' +
    '~D|01#|A\\1\\4.500\\B\\1\\10.000\\C\\1\\5.000\\D\\1\\8.000\\E\\1\\2.000\\|\r\n' +
    '~C|A|t|Acero en toneladas|1000|\r\n' +
    '~M|01#\\A|1\\1\\|4.500|\\Barra#2Bc35DGubim00000000001\\1\\4.5\\\\\\||\r\n' +
    '~C|B|m3|Malla abierta|100|\r\n' +
    '~M|01#\\B|1\\2\\|10.000|\\Malla#2Bc35DGubim00000000002\\1\\10\\\\\\||\r\n' +
    '~C|C|m3|GUID perdido|100|\r\n' +
    '~M|01#\\C|1\\3\\|5.000|\\Falta#2Bc35DGubim00000000099\\1\\5\\\\\\||\r\n' +
    '~C|D|h|Horas mano de obra|25|\r\n' +
    '~M|01#\\D|1\\4\\|8.000|\\Horas#2Bc35DGubim00000000001\\1\\8\\\\\\||\r\n' +
    '~C|E|m|Enlace por propiedad BC3|50|\r\n';
  const { budget } = parseBc3(Uint8Array.from(Buffer.from(bc3Text, 'latin1')));
  const amounts = budgetAmounts(budget);

  const modelByGuid = {
    '2Bc35DGubim00000000001': { usableWeight: 4500, usableLength: 2.0 },
    '2Bc35DGubim00000000002': { volume: undefined } // open mesh: unmeasured, NEVER 0
  };
  const extraGuidsByItemId = new Map([['01/E', ['2Bc35DGubim00000000001']]]);

  const cmp = compareBudgetWithModel(budget, amounts, modelByGuid, { extraGuidsByItemId });
  const byCode = new Map(cmp.rows.map((r) => [r.code, r]));

  assert.equal(byCode.get('A').status, 'match');
  near(byCode.get('A').modelQuantity, 4.5);

  assert.equal(byCode.get('B').status, 'unmeasured');
  assert.equal(byCode.get('B').modelQuantity, null);

  assert.equal(byCode.get('C').status, 'missing-in-model');
  assert.deepEqual(byCode.get('C').missingGuids, ['2Bc35DGubim00000000099']);

  assert.equal(byCode.get('D').status, 'unsupported-unit');

  assert.equal(byCode.get('E').status, 'match');
  near(byCode.get('E').modelQuantity, 2.0);
});

await test('computeElementCosts excludes unlinked measurement lines and preserves signed deductions', () => {
  // 10 m at 10 €/m = 100 €: 4 m (g1), 4 m (g2), 2 m without GUID -> 40 € each (not 50 €).
  // Second item: 8 m at 10 €/m = 80 €: +4 m (g1), -1 m deduction (g1), +5 m (g2) -> g1 gets 30 €, g2 gets 50 €.
  const g1 = '2Bc35DGubim00000000011';
  const g2 = '2Bc35DGubim00000000012';
  const bc3Text =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\|\r\n' +
    '~C|R##||Root|180|\r\n' +
    '~D|R##|01#\\1\\1\\|\r\n' +
    '~C|01#||Cap|180|\r\n' +
    '~D|01#|A\\1\\10\\B\\1\\8\\|\r\n' +
    '~C|A|m|Con parte sin GUID|10|\r\n' +
    `~M|01#\\A|1\\1\\|10|\\Elem 1#${g1}\\1\\4\\\\\\\\Elem 2#${g2}\\1\\4\\\\\\\\Sin elem\\1\\2\\\\\\||\r\n` +
    '~C|B|m|Con deducción|10|\r\n' +
    `~M|01#\\B|1\\2\\|8|\\Tramo 1#${g1}\\1\\4\\\\\\\\Hueco#${g1}\\-1\\1\\\\\\\\Tramo 2#${g2}\\1\\5\\\\\\||\r\n`;
  const { budget } = parseBc3(Uint8Array.from(Buffer.from(bc3Text, 'latin1')));
  const amounts = budgetAmounts(budget);
  const costs = computeElementCosts(budget, amounts);
  near(costs.get(g1), 40 + 30, 1e-6, 'g1 cost with unlinked line and deduction');
  near(costs.get(g2), 40 + 50, 1e-6, 'g2 cost with unlinked line and deduction');
});

console.log(`t234: ${passed} passed`);
