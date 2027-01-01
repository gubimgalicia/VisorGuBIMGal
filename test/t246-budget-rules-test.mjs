// G2: Rule-based budget creation & update from IFC models (tested with building-5d.ifc via WASM).
// Run: node --experimental-strip-types test/t246-budget-rules-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE_DIR = path.join(REPO, 'test/fixtures/generated');
const PKG = process.env.GUBIM_KERNEL_PKG ?? path.join(REPO, 'src/infrastructure/kernel/pkg');

const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { compareBudgetWithModel } = await import('../src/domain/cost/compareQuantities.ts');
const {
  evaluateBudgetRules,
  parseRuleSetJson,
  serializeRuleSet
} = await import('../src/domain/cost/budgetRules.ts');
const { planRuleUpdate } = await import('../src/domain/cost/ruleUpdate.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { collectRuleElements } = await import('../src/ui/viewer/ruleElements.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

const makeEl = (id, overrides = {}) => ({
  modelId: 'm1',
  modelName: 'Test.ifc',
  expressId: id,
  globalId: `GUID_${String(id).padStart(6, '0')}`,
  ifcClass: 'IfcWall',
  name: `Wall ${id}`,
  storey: 'Planta Baja',
  elementType: 'Muro 20cm',
  material: 'Ladrillo',
  properties: { 'Pset_WallCommon.IsExternal': 'true', IsExternal: 'true' },
  volume: 5.0,
  qaStatus: 'ok',
  usableArea: 25.0,
  usableLength: 8.0,
  usableWeight: undefined,
  ...overrides
});

await test('building-5d.ifc via WASM: rules create budget with multi-rule walls, BC3 concept reuse, and Compare finds 0 differences', async () => {
  const api = await import(pathToFileURL(path.join(PKG, 'wasm_api.js')).href);
  api.initSync({ module: readFileSync(path.join(PKG, 'wasm_api_bg.wasm')) });
  const ifcBytes = readFileSync(path.join(FIXTURE_DIR, 'building-5d.ifc'));
  const bc3Bytes = readFileSync(path.join(FIXTURE_DIR, 'building-5d.bc3'));
  const { budget: sourceBudget } = parseBc3(bc3Bytes);
  const model = new api.Model(new Uint8Array(ifcBytes));

  try {
    const spatialTree = JSON.parse(model.spatialTreeJson());
    const collected = await collectRuleElements({
      models: [
        {
          id: 'm1',
          fileName: 'building-5d.ifc',
          fileSize: ifcBytes.byteLength,
          schema: 'IFC4',
          status: 'ready',
          visible: false, // hidden model: must STILL be included by default!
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

    assert.equal(collected.elements.length, 36);
    assert.equal(collected.hiddenModelsIncluded, 1);

    const rules = [
      {
        id: 'r-footing',
        enabled: true,
        filter: { ifcClass: 'IfcFooting' },
        chapterCode: '01',
        chapterName: 'Cimentación',
        itemCode: '01.01',
        unit: 'm3',
        summary: 'Hormigón en zapatas',
        price: 86.88,
        fromBc3Concept: '01.01', // Inherits text + breakdown from building-5d.bc3!
        measure: 'volume'
      },
      {
        id: 'r-rebar',
        enabled: true,
        filter: { ifcClass: 'IfcReinforcingBar, IfcReinforcingMesh' },
        chapterCode: '01',
        chapterName: 'Cimentación',
        itemCode: '01.02',
        unit: 'kg',
        summary: 'Acero en zapatas',
        price: 1.35,
        measure: 'weight'
      },
      {
        id: 'r-columns',
        enabled: true,
        filter: { ifcClass: 'IfcColumn' },
        chapterCode: '02',
        chapterName: 'Estructura',
        itemCode: '02.01',
        unit: 'm3',
        summary: 'Pilares de hormigón',
        price: 310.25,
        measure: 'volume'
      },
      {
        id: 'r-slabs',
        enabled: true,
        filter: { ifcClass: 'IfcSlab' },
        chapterCode: '02',
        chapterName: 'Estructura',
        itemCode: '02.02',
        unit: 'm2',
        summary: 'Forjados',
        price: 64.9,
        measure: 'area'
      },
      // TWO rules on the SAME walls: blockwork (1x area) AND plaster both faces (2x factor)!
      {
        id: 'r-wall-block',
        enabled: true,
        filter: { ifcClass: 'IfcWall' },
        chapterCode: '03',
        chapterName: 'Albañilería',
        itemCode: '03.01',
        unit: 'm2',
        summary: 'Fábrica de ladrillo',
        price: 38.75,
        measure: 'area'
      },
      {
        id: 'r-wall-plaster',
        enabled: true,
        filter: { ifcClass: 'IfcWall' },
        chapterCode: '03',
        chapterName: 'Albañilería',
        itemCode: '03.02',
        unit: 'm2',
        summary: 'Enlucido ambas caras',
        price: 12.45,
        measure: 'area',
        factor: 2
      },
      {
        id: 'r-sanitary',
        enabled: true,
        filter: { ifcClass: 'IfcSanitaryTerminal' },
        chapterCode: '04',
        chapterName: 'Instalaciones',
        itemCode: '04.01',
        unit: 'u',
        summary: 'Aparatos sanitarios',
        price: 185,
        measure: 'count'
      }
    ];

    const res = evaluateBudgetRules(collected.elements, rules, {
      title: 'Edificio 5D por reglas',
      sourceBudget
    });

    assert.equal(res.unmatched.length, 0, 'all 36 elements matched');
    assert.equal(res.unmeasurable.length, 0, 'all 36 elements measurable');
    assert.equal(res.multiRule.length, 8, '8 walls appear in both blockwork and plaster rules');
    // Breakdown inherited from open BC3 for 01.01
    assert.ok(res.budget.concepts['01.01'].breakdown.length >= 2, '01.01 inherited breakdown from open BC3');
    assert.ok(res.budget.concepts['O01'], 'referenced breakdown resource O01 copied');

    // Write to BC3 and parse back (exact workflow of §4 of docs/23)
    const { bytes, warnings } = writeBc3(res.budget, { charset: 'ANSI' });
    assert.deepEqual(warnings, []);
    const { budget: roundTripped } = parseBc3(bytes);
    const amounts = budgetAmounts(roundTripped);

    // Build model quantities map from collected elements and run Compare: MUST find ZERO differences!
    const modelByGuid = new Map(
      collected.elements.map((el) => [
        el.globalId,
        {
          volume: el.volume,
          usableArea: el.usableArea,
          usableLength: el.usableLength,
          usableWeight: el.usableWeight
        }
      ])
    );
    const cmp = compareBudgetWithModel(roundTripped, amounts, modelByGuid);
    assert.equal(cmp.summary.differsCount, 0, JSON.stringify(cmp.rows));
    assert.equal(cmp.summary.missingInModelCount, 0);
    assert.equal(cmp.summary.unmeasuredCount, 0);
    assert.equal(cmp.summary.matchCount, 7, 'every single created item must match the model');
  } finally {
    model.free();
  }
});

await test('never invents undeclared area/length, handles duplicate GUIDs across models, small elements, and JSON round-trip', () => {
  const elements = [
    makeEl(1, { globalId: 'DUP-1', modelId: 'm1', usableArea: 10, volume: 2 }),
    makeEl(2, { globalId: 'DUP-1', modelId: 'm2', usableArea: 12, volume: 2.5 }), // Same GUID in later model wins
    makeEl(3, { globalId: 'NO-AREA', usableArea: undefined, usableLength: undefined }), // Must NOT invent area!
    makeEl(4, { globalId: 'OPEN-MESH', qaStatus: 'open-mesh', volume: undefined }),
    makeEl(5, { globalId: 'TINY-BOLT', ifcClass: 'IfcFastener', volume: 0.0004, usableArea: undefined }),
    makeEl(6, { globalId: 'UNMATCHED', ifcClass: 'IfcDoor', material: 'Madera' })
  ];

  const rules = [
    {
      id: 'r-area',
      enabled: true,
      filter: { ifcClass: 'IfcWall' },
      chapterCode: '01',
      chapterName: 'Muros',
      itemCode: '01.01',
      unit: 'm2',
      summary: 'Muros área',
      price: 50,
      measure: 'area'
    },
    {
      id: 'r-vol',
      enabled: true,
      filter: { ifcClass: 'IfcWall' },
      chapterCode: '01',
      chapterName: 'Muros',
      itemCode: '01.02',
      unit: 'm3',
      summary: 'Muros volumen',
      price: 100,
      measure: 'volume'
    },
    {
      id: 'r-bolts',
      enabled: true,
      filter: { ifcClass: 'IfcFastener' },
      chapterCode: '02',
      chapterName: 'Tornillería',
      itemCode: '02.01',
      unit: 'm3',
      summary: 'Pernos pequeños',
      price: 5000,
      measure: 'volume'
    }
  ];

  const res = evaluateBudgetRules(elements, rules);
  assert.equal(res.duplicateGuidCount, 1, 'duplicate GUID counted once');
  assert.equal(res.unmatched.length, 1);
  assert.equal(res.unmatched[0].globalId, 'UNMATCHED');

  // NO-AREA is unmeasurable for area rule with exact reason 'no-usable-area'
  assert.ok(
    res.unmeasurable.some((u) => u.element.globalId === 'NO-AREA' && u.reason === 'no-usable-area'),
    'missing declared area reported, never invented'
  );
  // OPEN-MESH is unmeasurable for volume rule with exact reason 'open-mesh'
  assert.ok(
    res.unmeasurable.some((u) => u.element.globalId === 'OPEN-MESH' && u.reason === 'open-mesh'),
    'open mesh reported, never invented'
  );

  // DUP-1 took model m2's 12 m² (not m1's 10 m², and not 22 m²!)
  const areaItem = leavesOf(res.budget.root).find((it) => it.code === '01.01');
  assert.equal(areaItem.quantity, 37, '12 (DUP-1 from m2) + 25 (OPEN-MESH has usableArea=25)');

  // Tiny bolt 0.0004 m³ preserved with 5 decimals instead of rounding to 0!
  const boltItem = leavesOf(res.budget.root).find((it) => it.code === '02.01');
  assert.equal(boltItem.quantity, 0.0004);

  // JSON rule set round-trip
  const json = serializeRuleSet({ version: 1, name: 'Mis reglas', rules });
  const parsed = parseRuleSetJson(json);
  assert.ok(parsed);
  assert.equal(parsed.rules.length, 3);
  assert.equal(parsed.rules[0].filter.ifcClass, 'IfcWall');
  assert.equal(parseRuleSetJson('not json'), null);
});

await test('planRuleUpdate shows changed/added/removed items and preserve prices, texts, manual lines and manual items', () => {
  const initialElements = [
    makeEl(1, { globalId: '0W10000000000000000000', usableArea: 20 }),
    makeEl(2, { globalId: '0W20000000000000000000', usableArea: 30 }),
    makeEl(3, { globalId: '0F10000000000000000000', ifcClass: 'IfcFooting', volume: 4 })
  ];
  const rules = [
    {
      id: 'r-walls',
      enabled: true,
      filter: { ifcClass: 'IfcWall' },
      chapterCode: '01',
      chapterName: 'Muros',
      itemCode: '01.01',
      unit: 'm2',
      summary: 'Muros',
      price: 50,
      measure: 'area'
    },
    {
      id: 'r-footings',
      enabled: true,
      filter: { ifcClass: 'IfcFooting' },
      chapterCode: '01',
      chapterName: 'Muros',
      itemCode: '01.02',
      unit: 'm3',
      summary: 'Zapatas',
      price: 100,
      measure: 'volume'
    },
    {
      id: 'r-slabs',
      enabled: true,
      filter: { ifcClass: 'IfcSlab' },
      chapterCode: '02',
      chapterName: 'Forjados',
      itemCode: '02.01',
      unit: 'm2',
      summary: 'Forjados',
      price: 80,
      measure: 'area'
    }
  ];

  // Initial budget + user hand-edits: custom price (65), long text, manual line (+5 m²), and a purely manual item (99.01)!
  const initEval = evaluateBudgetRules(initialElements, rules);
  const existing = initEval.budget;
  existing.concepts['01.01'].prices = [65];
  existing.concepts['01.01'].text = 'Texto largo personalizado por el técnico.';
  const wallItem = leavesOf(existing.root).find((it) => it.code === '01.01');
  wallItem.lines.push({ kind: 'normal', comment: 'Remate manual', guids: [], dims: [1, 5, null, null] });
  wallItem.quantity = 55;
  existing.concepts['99.01'] = { code: '99.01', unit: 'u', summary: 'Partida manual', prices: [1200], breakdown: [] };
  existing.root.children[0].children.push({
    id: '01/99.01',
    concept: '99.01',
    code: '99.01',
    chapter: false,
    children: [],
    quantity: 1,
    lines: [{ kind: 'normal', comment: 'A mano', guids: [], dims: [1, null, null, null] }]
  });
  const existingAmounts = budgetAmounts(existing);

  // Model changes: W2 grows 30 -> 40, F1 disappears, new Slab S1 (60 m²) appears!
  const nextElements = [
    makeEl(1, { globalId: '0W10000000000000000000', usableArea: 20 }),
    makeEl(2, { globalId: '0W20000000000000000000', usableArea: 40 }),
    makeEl(4, { globalId: '0S10000000000000000000', ifcClass: 'IfcSlab', usableArea: 60 })
  ];
  const nextEval = evaluateBudgetRules(nextElements, rules, { sourceBudget: existing, sourceAmounts: existingAmounts, decimals: existing.decimals });
  const diff = planRuleUpdate(existing, existingAmounts, nextEval);

  assert.equal(diff.changedCount, 1);
  assert.equal(diff.addedCount, 1);
  assert.equal(diff.removedCount, 1);
  assert.equal(diff.manualItemsPreserved, 1);

  const wallDiff = diff.rows.find((r) => r.code === '01.01');
  assert.equal(wallDiff.status, 'changed');
  assert.equal(wallDiff.oldQuantity, 55);
  assert.equal(wallDiff.newQuantity, 65, '20 + 40 from model + 5 manual line preserved');
  assert.equal(wallDiff.unitPrice, 65, 'edited price preserved');
  assert.equal(wallDiff.manualLinesKept, 1);

  const updated = diff.budget;
  const updatedWalls = leavesOf(updated.root).find((it) => it.code === '01.01');
  const updatedManual = leavesOf(updated.root).find((it) => it.code === '99.01');
  const updatedSlab = leavesOf(updated.root).find((it) => it.code === '02.01');
  const removedFooting = leavesOf(updated.root).find((it) => it.code === '01.02');

  assert.equal(updatedWalls.quantity, 65);
  assert.equal(updated.concepts['01.01'].prices[0], 65);
  assert.equal(updated.concepts['01.01'].text, 'Texto largo personalizado por el técnico.');
  assert.ok(updatedWalls.lines.some((l) => l.comment === 'Remate manual' && l.guids.length === 0));
  assert.ok(updatedManual && updatedManual.quantity === 1, 'purely manual item untouched');
  assert.ok(updatedSlab && updatedSlab.quantity === 60, 'new slab item added');
  assert.equal(removedFooting, undefined, 'disappeared footing removed');
});

await test('scales smoothly to 25,000 elements across multiple rules without slowing down', () => {
  const many = Array.from({ length: 25_000 }, (_, i) =>
    makeEl(i + 1, {
      ifcClass: i % 2 === 0 ? 'IfcWall' : 'IfcColumn',
      storey: `Planta ${i % 10}`,
      material: i % 3 === 0 ? 'Hormigón HA-25' : 'Ladrillo',
      volume: 1.5,
      usableArea: 10
    })
  );
  const rules = [
    { id: 'r1', enabled: true, filter: { ifcClass: 'IfcWall' }, chapterCode: '01', chapterName: 'Muros', itemCode: '01.01', unit: 'm2', summary: 'Muros', price: 30, measure: 'area' },
    { id: 'r2', enabled: true, filter: { ifcClass: 'IfcWall' }, chapterCode: '01', chapterName: 'Muros', itemCode: '01.02', unit: 'm2', summary: 'Enlucido', price: 12, measure: 'area', factor: 2 },
    { id: 'r3', enabled: true, filter: { ifcClass: 'IfcColumn', material: 'HA-25' }, chapterCode: '02', chapterName: 'Pilares', itemCode: '02.01', unit: 'm3', summary: 'Pilares', price: 250, measure: 'volume' }
  ];
  const t0 = performance.now();
  const res = evaluateBudgetRules(many, rules);
  const elapsed = performance.now() - t0;
  assert.equal(res.consideredCount, 25_000);
  assert.equal(res.multiRule.length, 12_500);
  assert.ok(elapsed < 2000, `25k elements rule eval took ${elapsed.toFixed(0)}ms`);
});

console.log(`\nt246-budget-rules-test: ${passed} passed`);
