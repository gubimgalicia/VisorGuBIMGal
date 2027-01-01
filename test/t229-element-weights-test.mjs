// B12: declared IFC weights (IfcQuantityWeight) converted to kg in elementQuantities and qtoEngine,
// checked with synthetic units/edge cases and against the real building-5d.ifc model via WASM.
// Run: node --experimental-strip-types test/t229-element-weights-test.mjs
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

const {
  extractDeclaredQuantities,
  massKgFactor,
  resolveElementQuantities,
  resolveElementQuantitiesDetailed
} = await import('../src/ui/viewer/elementQuantities.ts');
const { aggregateQto, collectQtoRows } = await import('../src/ui/viewer/qtoEngine.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const near = (actual, expected, eps = 1e-9, label = '') =>
  assert.ok(Math.abs(actual - expected) <= eps, `${label ? `${label}: ` : ''}${actual} != ${expected}`);

function box(sx, sy, sz) {
  const p = (x, y, z) => [x * sx, y * sy, z * sz];
  const faces = [
    [p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0)],
    [p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1)],
    [p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1)],
    [p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0)],
    [p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0)],
    [p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1)]
  ];
  const positions = [];
  const indices = [];
  for (const face of faces) {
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

const qto = (props, setName = 'Qto_Base') => ({
  propertySets: [
    { name: 'Pset_Common', properties: [{ name: 'NetWeight', value: 999, kind: 'property', unit: 'kg' }] },
    { name: setName, properties: props.map((p) => ({ kind: 'quantity', ...p })) }
  ]
});

await test('massKgFactor converts SI mass prefixes, metric tonnes and imperial units, rejecting other dimensions', () => {
  assert.equal(massKgFactor(undefined), 1);
  assert.equal(massKgFactor(''), 1);
  assert.equal(massKgFactor('  '), 1);
  assert.equal(massKgFactor('kg'), 1);
  near(massKgFactor('g'), 1e-3);
  near(massKgFactor('mg'), 1e-6);
  near(massKgFactor('cg'), 1e-5);
  near(massKgFactor('dg'), 1e-4);
  near(massKgFactor('dag'), 1e-2);
  near(massKgFactor('hg'), 0.1);
  // Case-sensitive SI prefix: Mg is megagram (1000 kg), mg is milligram (1e-6 kg).
  near(massKgFactor('Mg'), 1000);
  near(massKgFactor('Gg'), 1e6);
  near(massKgFactor('µg'), 1e-9, 1e-18);
  near(massKgFactor('μg'), 1e-9, 1e-18);
  near(massKgFactor('ng'), 1e-12, 1e-21);

  assert.equal(massKgFactor('t'), 1000);
  assert.equal(massKgFactor('tm'), 1000);
  assert.equal(massKgFactor('tn'), 1000);
  assert.equal(massKgFactor('tonne'), 1000);
  assert.equal(massKgFactor('Toneladas'), 1000);
  assert.equal(massKgFactor('metric ton'), 1000);
  assert.equal(massKgFactor('kilogram'), 1);
  near(massKgFactor('gram'), 1e-3);
  near(massKgFactor('lb'), 0.45359237);
  near(massKgFactor('lbs'), 0.45359237);
  near(massKgFactor('pound'), 0.45359237);
  near(massKgFactor('oz'), 0.45359237 / 16);
  near(massKgFactor('short ton'), 0.45359237 * 2000);
  near(massKgFactor('long ton'), 0.45359237 * 2240);

  for (const bad of ['m', 'm²', 'm³', 'mm', 'l', 'N', 'kN', 's', 'ft', 'kg/m3']) {
    assert.equal(massKgFactor(bad), undefined, bad);
  }
});

await test('extractDeclaredQuantities prefers NetWeight > Weight > GrossWeight, converts to kg, ignores properties', () => {
  const d1 = extractDeclaredQuantities(
    qto([
      { name: 'GrossWeight', value: 60_000, unit: 'g', type: 'IfcQuantityWeight' },
      { name: 'Weight', value: 55_000, unit: 'g', type: 'IfcQuantityWeight' },
      { name: 'NetWeight', value: 45_000, unit: 'g', type: 'IfcQuantityWeight' }
    ])
  );
  near(d1.weight.value, 45);
  assert.equal(d1.weight.name, 'NetWeight');
  assert.equal(d1.weight.setName, 'Qto_Base');

  const d2 = extractDeclaredQuantities(
    qto([
      { name: 'GrossWeight', value: 0.25, unit: 't', type: 'IfcQuantityWeight' },
      { name: 'Weight', value: 100, unit: 'lb', type: 'IfcQuantityWeight' }
    ])
  );
  near(d2.weight.value, 45.359237);
  assert.equal(d2.weight.name, 'Weight');

  // Localized custom IfcQuantityWeight name falls back when standard keys are absent.
  const d3 = extractDeclaredQuantities(
    qto([{ name: 'PesoAcero', value: 1.2, unit: 'Mg', type: 'IfcQuantityWeight' }])
  );
  near(d3.weight.value, 1200);
  assert.equal(d3.weight.name, 'PesoAcero');

  // Properties (not quantities), wrong IfcQuantity subtype, negative values and wrong units are ignored.
  const ignored = extractDeclaredQuantities({
    propertySets: [
      {
        name: 'BadSet',
        properties: [
          { name: 'NetWeight', value: 12, kind: 'property', unit: 'kg' },
          { name: 'Weight', value: 5, kind: 'quantity', type: 'IfcQuantityLength', unit: 'm' },
          { name: 'NetWeight', value: -10, kind: 'quantity', type: 'IfcQuantityWeight', unit: 'kg' },
          { name: 'GrossWeight', value: 20, kind: 'quantity', type: 'IfcQuantityWeight', unit: 'kN' }
        ]
      }
    ]
  });
  assert.equal(ignored.weight, undefined);
});

await test('absent weight stays undefined (never 0), explicit 0 kg stays 0, rejected volume set distrusts its own weight', () => {
  const noWeight = resolveElementQuantitiesDetailed({ propertySets: [] }, box(1, 1, 1));
  assert.equal(noWeight.declaredWeight, undefined);
  assert.equal(noWeight.usableWeight, undefined);
  assert.equal(noWeight.weight, undefined);
  assert.equal(resolveElementQuantities({ propertySets: [] }, box(1, 1, 1)).weight, undefined);

  const zeroWeight = resolveElementQuantitiesDetailed(
    qto([{ name: 'NetWeight', value: 0, unit: 'kg', type: 'IfcQuantityWeight' }]),
    box(1, 1, 1)
  );
  assert.equal(zeroWeight.declaredWeight, 0);
  assert.equal(zeroWeight.usableWeight, 0);
  assert.equal(zeroWeight.weight, 0);

  // A corrupted set whose volume is >10x off the mesh is not trusted for weight either.
  const badSet = resolveElementQuantitiesDetailed(
    qto([
      { name: 'NetVolume', value: 1000, unit: 'm³', type: 'IfcQuantityVolume' },
      { name: 'NetWeight', value: 500, unit: 'kg', type: 'IfcQuantityWeight' }
    ]),
    box(1, 1, 1)
  );
  assert.equal(badSet.volumeSource, 'mesh-ifc-rejected');
  assert.equal(badSet.declaredWeight, 500);
  assert.equal(badSet.usableWeight, undefined);
  assert.equal(badSet.weight, undefined);

  // Weight in a separate quantity set stays trusted even if another set's volume was rejected.
  const splitSets = resolveElementQuantitiesDetailed(
    {
      propertySets: [
        {
          name: 'Qto_Corrupt',
          properties: [{ kind: 'quantity', name: 'NetVolume', value: 1000, unit: 'm³', type: 'IfcQuantityVolume' }]
        },
        {
          name: 'Qto_Rebar',
          properties: [{ kind: 'quantity', name: 'NetWeight', value: 45, unit: 'kg', type: 'IfcQuantityWeight' }]
        }
      ]
    },
    box(1, 1, 1)
  );
  assert.equal(splitSets.volumeSource, 'mesh-ifc-rejected');
  assert.equal(splitSets.usableWeight, 45);
  assert.equal(splitSets.weight, 45);
});

await test('building-5d.ifc via WASM kernel: all 6 rebars yield 45 kg (270 kg total), all other 30 elements have no weight', async () => {
  const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
  api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
  const ifcBytes = readFileSync(path.join(FIXTURE_DIR, 'building-5d.ifc'));
  const expected = JSON.parse(readFileSync(path.join(FIXTURE_DIR, 'building-5d.expected.json'), 'utf8'));
  const model = new api.Model(new Uint8Array(ifcBytes));
  try {
    const spatialTree = JSON.parse(model.spatialTreeJson());
    const models = [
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
    ];
    const rows = await collectQtoRows({
      models,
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

    assert.equal(rows.length, 36);
    for (const row of rows) {
      const want = expected.elements[row.globalId];
      assert.ok(want, `unexpected GUID ${row.globalId}`);
      if (want.kg !== undefined) {
        assert.equal(row.declaredWeight, want.kg, want.name);
        assert.equal(row.usableWeight, want.kg, want.name);
        assert.equal(row.weight, want.kg, want.name);
      } else {
        assert.equal(row.declaredWeight, undefined, want.name);
        assert.equal(row.usableWeight, undefined, want.name);
        assert.equal(row.weight, undefined, want.name);
      }
    }

    const byClass = aggregateQto(rows, 'class');
    assert.equal(byClass.totals.count, 36);
    near(byClass.totals.weight, 270);
    assert.equal(byClass.totals.weightCount, 6);

    const rebarGroup = byClass.groups.find((g) => g.label === 'IfcReinforcingMesh');
    assert.ok(rebarGroup);
    assert.equal(rebarGroup.count, 6);
    near(rebarGroup.weight, 270);
    assert.equal(rebarGroup.weightCount, 6);

    const wallGroup = byClass.groups.find((g) => g.label === 'IfcWall');
    assert.ok(wallGroup);
    assert.equal(wallGroup.weight, 0);
    assert.equal(wallGroup.weightCount, 0);
  } finally {
    model.free();
  }
});

await test('collectQtoRows includeHiddenModels includes hidden models when another model is visible', async () => {
  const models = [
    { id: 'v', fileName: 'Visible.ifc', fileSize: 10, status: 'ready', visible: true, units: 'm', elementCount: 1, meshCount: 1 },
    { id: 'h', fileName: 'Hidden.ifc', fileSize: 10, status: 'ready', visible: false, units: 'm', elementCount: 1, meshCount: 1 }
  ];
  const makeTree = (id, name) => ({
    root: {
      expressId: 1,
      type: 'IfcProject',
      name: 'P',
      elements: [{ expressId: id, type: 'IfcReinforcingBar', name, via: 'contains' }],
      children: []
    },
    unassigned: []
  });
  const spatialTrees = { v: makeTree(10, 'Bar V'), h: makeTree(20, 'Bar H') };
  const kernel = {
    async getElementDetails(ref) {
      return {
        expressId: ref.expressId,
        modelId: ref.modelId,
        globalId: `G-${ref.expressId}`,
        type: 'IfcReinforcingBar',
        name: `Bar ${ref.expressId}`,
        materials: [],
        propertySets: [
          {
            name: 'BaseQuantities',
            properties: [{ kind: 'quantity', type: 'IfcQuantityWeight', name: 'Weight', value: ref.expressId, unit: 'kg' }]
          }
        ]
      };
    },
    async elementMesh() {
      return box(1, 0.1, 0.1);
    }
  };

  const visibleOnly = await collectQtoRows({ models, spatialTrees, kernel });
  assert.equal(visibleOnly.length, 1);
  assert.equal(visibleOnly[0].usableWeight, 10);

  const withHidden = await collectQtoRows({ models, spatialTrees, kernel, includeHiddenModels: true });
  assert.equal(withHidden.length, 2);
  const agg = aggregateQto(withHidden, 'class');
  near(agg.totals.weight, 30);
  assert.equal(agg.totals.weightCount, 2);
});

console.log(`t229: ${passed} passed`);
