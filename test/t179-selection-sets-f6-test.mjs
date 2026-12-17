// Unit tests for F6 (Smart Selection Sets — compound evaluator, clash/color helpers,
// store + P1 IndexedDB persistence) and CAD picker cursor UX.
// Run: node --experimental-strip-types test/t179-selection-sets-f6-test.mjs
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
  buildSelectionSetColorScheme,
  evaluateSelectionSet,
  formatCriterionChip,
  isActiveCriterion,
  isStationInRange,
  isValidSelectionSet,
  SELECTION_SET_COLORS,
  selectionSetToClashSpecs
} = await import('../src/domain/selection/selectionSets.ts');
const { createSelectionSetsStore } = await import('../src/ui/stores/selectionSetsStore.ts');
const {
  createMemorySessionBackend,
  createSessionPersistence,
  SESSION_SCHEMA_VERSION,
  sanitizeSelectionSetsPayload
} = await import('../src/infrastructure/storage/sessionDb.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { attachCanvasInput, PICKER_CURSOR } = await import('../src/infrastructure/renderer/canvasInput.ts');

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

function makeFixture() {
  const models = [
    {
      id: 'm1',
      fileName: 'Structure.ifc',
      fileSize: 1000,
      schema: 'IFC4',
      status: 'ready',
      visible: true,
      units: 'm',
      elementCount: 5,
      meshCount: 5,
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
            name: 'Planta 1',
            children: [],
            elements: [
              { expressId: 101, type: 'IfcColumn', name: 'Pilar P1-A' },
              { expressId: 102, type: 'IfcWall', name: 'Muro Exterior N' },
              { expressId: 103, type: 'IfcSpace', name: 'Vestíbulo' }
            ]
          },
          {
            expressId: 20,
            type: 'IfcBuildingStorey',
            name: 'Planta 2',
            children: [],
            elements: [
              { expressId: 201, type: 'IfcColumn', name: 'Pilar P2-A' },
              { expressId: 202, type: 'IfcPipeSegment', name: 'Tubería DN150' }
            ]
          }
        ]
      },
      unassigned: []
    }
  };

  const detailsById = new Map([
    [
      101,
      {
        expressId: 101,
        modelId: 'm1',
        type: 'IfcColumn',
        name: 'Pilar P1-A',
        materials: [{ name: 'Hormigón HA-30' }],
        propertySets: [
          {
            name: 'Pset_ColumnCommon',
            properties: [
              { name: 'LoadBearing', value: true },
              { name: 'FireRating', value: 'R120' }
            ]
          },
          {
            name: 'Qto_ColumnBaseQuantities',
            properties: [{ name: 'Length', value: 3.4 }]
          }
        ]
      }
    ],
    [
      102,
      {
        expressId: 102,
        modelId: 'm1',
        type: 'IfcWall',
        name: 'Muro Exterior N',
        materials: [{ name: 'Ladrillo cerámico' }],
        propertySets: [
          {
            name: 'Pset_WallCommon',
            properties: [
              { name: 'IsExternal', value: true },
              { name: 'ThermalTransmittance', value: 0.45 }
            ]
          }
        ]
      }
    ],
    [
      201,
      {
        expressId: 201,
        modelId: 'm1',
        type: 'IfcColumn',
        name: 'Pilar P2-A',
        materials: [{ name: 'Acero S275' }],
        propertySets: [
          {
            name: 'Qto_ColumnBaseQuantities',
            properties: [{ name: 'Length', value: 4.8 }]
          }
        ]
      }
    ],
    [
      202,
      {
        expressId: 202,
        modelId: 'm1',
        type: 'IfcPipeSegment',
        name: 'Tubería DN150',
        materials: [{ name: 'PVC' }],
        propertySets: [
          {
            name: 'Pset_PipeSegmentTypeCommon',
            properties: [{ name: 'NominalDiameter', value: 150 }]
          }
        ]
      }
    ]
  ]);

  // Centroids along X (eastings = 500000 + x) -> PK = x for straight east alignment.
  const meshesById = new Map([
    [101, { positions: new Float64Array([10, 0, 0, 10, 1, 0, 10, 0, 3]), indices: new Uint32Array([0, 1, 2]) }],
    [102, { positions: new Float64Array([60, 0, 0, 60, 1, 0, 60, 0, 3]), indices: new Uint32Array([0, 1, 2]) }],
    [201, { positions: new Float64Array([150, 0, 0, 150, 1, 0, 150, 0, 3]), indices: new Uint32Array([0, 1, 2]) }],
    [202, { positions: new Float64Array([240, 0, 0, 240, 1, 0, 240, 0, 3]), indices: new Uint32Array([0, 1, 2]) }]
  ]);

  let detailCalls = 0;
  let meshCalls = 0;
  const kernel = {
    async findElements() {
      return [];
    },
    async getElementDetails(ref) {
      detailCalls++;
      return detailsById.get(ref.expressId) ?? null;
    },
    async elementMesh(_modelId, expressId) {
      meshCalls++;
      return meshesById.get(expressId) ?? null;
    }
  };

  const alignments = [
    {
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
    }
  ];

  return {
    models,
    spatialTrees,
    kernel,
    alignments,
    getCounts: () => ({ detailCalls, meshCalls })
  };
}

await test('evaluateSelectionSet combines class, storey and name with AND / OR and excludes IfcSpace by default', async () => {
  const fx = makeFixture();
  const andSet = {
    id: 's1',
    name: 'Pilares P1',
    colorHex: '#0099cc',
    logic: 'all',
    criteria: [
      { kind: 'class', value: 'IfcColumn' },
      { kind: 'storey', value: 'Planta 1' }
    ],
    createdAt: 1,
    updatedAt: 1
  };
  const r1 = await evaluateSelectionSet(andSet, fx);
  assert.deepEqual(r1.matches, { m1: [101] });
  assert.equal(r1.totalCount, 1);
  // Tree-only criteria must not call expensive details/mesh RPCs.
  assert.equal(fx.getCounts().detailCalls, 0);
  assert.equal(fx.getCounts().meshCalls, 0);

  const orSet = {
    ...andSet,
    logic: 'any',
    criteria: [
      { kind: 'class', value: 'IfcWall' },
      { kind: 'name', value: 'DN150' }
    ]
  };
  const r2 = await evaluateSelectionSet(orSet, fx);
  assert.deepEqual(r2.matches, { m1: [102, 202] });
  assert.equal(r2.totalCount, 2);

  // IfcSpace excluded unless explicitly requested.
  const spaceSet = {
    ...andSet,
    criteria: [{ kind: 'class', value: 'IfcSpace' }]
  };
  const r3 = await evaluateSelectionSet(spaceSet, fx);
  assert.deepEqual(r3.matches, { m1: [103] });
});

await test('evaluateSelectionSet filters by material and property operators (contains, equals, exists, gt, lt)', async () => {
  const fx = makeFixture();
  const base = { id: 's2', name: 'Test', colorHex: '#f97316', logic: 'all', createdAt: 1, updatedAt: 1 };

  const matRes = await evaluateSelectionSet(
    { ...base, criteria: [{ kind: 'material', value: 'hormigón' }] },
    fx
  );
  assert.deepEqual(matRes.matches, { m1: [101] });

  const gtRes = await evaluateSelectionSet(
    {
      ...base,
      criteria: [
        { kind: 'class', value: 'IfcColumn' },
        { kind: 'property', propertyName: 'Length', operator: 'gt', value: '4.0' }
      ]
    },
    fx
  );
  assert.deepEqual(gtRes.matches, { m1: [201] });

  const ltRes = await evaluateSelectionSet(
    {
      ...base,
      criteria: [{ kind: 'property', propertyName: 'ThermalTransmittance', operator: 'lt', value: '0.5' }]
    },
    fx
  );
  assert.deepEqual(ltRes.matches, { m1: [102] });

  const existsRes = await evaluateSelectionSet(
    {
      ...base,
      criteria: [{ kind: 'property', propertyName: 'FireRating', operator: 'exists', value: '' }]
    },
    fx
  );
  assert.deepEqual(existsRes.matches, { m1: [101] });

  const containsRes = await evaluateSelectionSet(
    {
      ...base,
      criteria: [{ kind: 'property', propertyName: 'FireRating', operator: 'contains', value: '120' }]
    },
    fx
  );
  assert.deepEqual(containsRes.matches, { m1: [101] });

  const eqRes = await evaluateSelectionSet(
    {
      ...base,
      criteria: [{ kind: 'property', propertyName: 'FireRating', operator: 'equals', value: 'r120' }]
    },
    fx
  );
  assert.deepEqual(eqRes.matches, { m1: [101] });
});

await test('evaluateSelectionSet filters by LandXML PK station range via alignment projection', async () => {
  const fx = makeFixture();
  const pkSet = {
    id: 's-pk',
    name: 'Tramo PK 50–180',
    colorHex: '#22c55e',
    logic: 'all',
    criteria: [{ kind: 'pkRange', minPkM: 50, maxPkM: 180, alignmentName: 'Eje Principal' }],
    createdAt: 1,
    updatedAt: 1
  };
  const res = await evaluateSelectionSet(pkSet, fx);
  // Centroids: 101->10m, 102->60m, 201->150m, 202->240m
  assert.deepEqual(res.matches, { m1: [102, 201] });
  assert.equal(res.totalCount, 2);
  assert.ok(formatCriterionChip(pkSet.criteria[0]).includes('PK'));
});

await test('PK ranges do not reach past the alignment ends, and a missing named alignment matches nothing', async () => {
  const fx = makeFixture();
  // Shorten the axis to PK 0-100: 201 (PK 150) and 202 (PK 240) lie past its end.
  const short = structuredClone(fx.alignments[0]);
  short.length = 100;
  short.bounds2D.maxX = 500100;
  short.segments[0].length = 100;
  short.segments[0].end = [500100, 4700000];
  fx.alignments = [short];
  const pkSet = (minPkM, maxPkM, alignmentName = 'Eje Principal') => ({
    id: 's-pk2',
    name: 'Tramo',
    colorHex: '#22c55e',
    logic: 'all',
    criteria: [{ kind: 'pkRange', minPkM, maxPkM, alignmentName }],
    createdAt: 1,
    updatedAt: 1
  });
  assert.deepEqual((await evaluateSelectionSet(pkSet(50, 100), fx)).matches, { m1: [102] });
  assert.deepEqual((await evaluateSelectionSet(pkSet(0, 20), fx)).matches, { m1: [101] });
  assert.equal((await evaluateSelectionSet(pkSet(0, 300, 'Eje Inexistente'), fx)).totalCount, 0);

  // Clamped projection: carried on along the end tangent.
  const atEnd = { station: 100, point: [100, 0], tangent: [1, 0], clamped: true };
  assert.equal(isStationInRange(atEnd, [100, 5], 50, 100), true, 'beside the end');
  assert.equal(isStationInRange(atEnd, [2100, 0], 50, 100), false, '2 km past the end');
  const atStart = { station: 0, point: [0, 0], tangent: [1, 0], clamped: true };
  assert.equal(isStationInRange(atStart, [-500, 0], 0, 50), false, 'before the start');
});

await test('a property criterion without a value is not active (except "exists")', () => {
  const prop = (operator, propertyName, value) => ({ kind: 'property', operator, propertyName, value });
  assert.equal(isActiveCriterion(prop('contains', 'FireRating', '')), false);
  assert.equal(isActiveCriterion(prop('equals', 'FireRating', '  ')), false);
  assert.equal(isActiveCriterion(prop('contains', 'FireRating', 'EI')), true);
  assert.equal(isActiveCriterion(prop('contains', '', 'EI')), true);
  assert.equal(isActiveCriterion(prop('exists', 'FireRating', '')), true);
});

await test('selectionSetToClashSpecs and buildSelectionSetColorScheme respect overlap priority and legend counts', () => {
  const setA = {
    id: 'a',
    name: 'Pilares',
    colorHex: '#ff0000',
    logic: 'all',
    criteria: [{ kind: 'class', value: 'IfcColumn' }],
    createdAt: 1,
    updatedAt: 1
  };
  const setB = {
    id: 'b',
    name: 'Planta 1',
    colorHex: '#00ff00',
    logic: 'all',
    criteria: [{ kind: 'storey', value: 'Planta 1' }],
    createdAt: 2,
    updatedAt: 2
  };
  const resA = { matches: { m1: [101, 201] }, totalCount: 2 };
  const resB = { matches: { m1: [101, 102] }, totalCount: 2 };

  const specs = selectionSetToClashSpecs(resA);
  assert.deepEqual(specs, [{ modelId: 'm1', expressIds: [101, 201] }]);

  const scheme = buildSelectionSetColorScheme([
    { set: setA, result: resA },
    { set: setB, result: resB }
  ]);
  assert.equal(scheme.legend.length, 2);
  assert.equal(scheme.legend[0].count, 2); // 101, 201
  assert.equal(scheme.legend[1].count, 1); // 102 only (101 won by earlier setA)
  const m1Colors = scheme.colorsByModel.get('m1');
  assert.ok(m1Colors);
  assert.equal(m1Colors.get(101), scheme.legend[0].rgba);
  assert.equal(m1Colors.get(102), scheme.legend[1].rgba);
});

await test('selectionSetsStore persists and hydrates via IndexedDB P1 sessionSync and sanitizes corrupt records', async () => {
  const sanitized = sanitizeSelectionSetsPayload({
    version: SESSION_SCHEMA_VERSION,
    updatedAt: 10,
    data: {
      sets: [
        {
          id: 'ok-1',
          name: 'Válido',
          colorHex: SELECTION_SET_COLORS[0],
          logic: 'all',
          criteria: [{ kind: 'class', value: 'IfcWall' }],
          createdAt: 10,
          updatedAt: 10
        },
        { id: '', name: 'Bad', colorHex: 'not-a-color', logic: 'xor', criteria: [] }
      ]
    }
  });
  assert.ok(sanitized);
  assert.equal(sanitized.sets.length, 1);
  assert.equal(isValidSelectionSet(sanitized.sets[0]), true);

  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const stores1 = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore(),
    selectionSets: createSelectionSetsStore()
  };

  const stop1 = startSessionSync(persistence, stores1, 5);
  await new Promise((r) => setTimeout(r, 15));
  stores1.selectionSets.addSet({
    name: 'Pilares Hormigón',
    colorHex: '#0099cc',
    logic: 'all',
    criteria: [
      { kind: 'class', value: 'IfcColumn' },
      { kind: 'material', value: 'Hormigón' }
    ]
  });
  await new Promise((r) => setTimeout(r, 30));
  stop1();

  const summary = await persistence.getSummary();
  assert.equal(summary.selectionSetsCount, 1);

  const stores2 = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore(),
    selectionSets: createSelectionSetsStore()
  };
  const stop2 = startSessionSync(persistence, stores2, 5);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(stores2.selectionSets.getState().sets.length, 1);
  assert.equal(stores2.selectionSets.getState().sets[0].name, 'Pilares Hormigón');
  stop2();

  await clearSessionAndReset(persistence, stores2);
  assert.equal(stores2.selectionSets.getState().sets.length, 0);
});

await test('CAD picker cursor stays active on click and only switches to grabbing when dragging to orbit', () => {
  assert.ok(PICKER_CURSOR.startsWith('url("data:image/svg+xml,'));
  assert.ok(PICKER_CURSOR.endsWith('default'));

  const listeners = new Map();
  const canvas = {
    style: { cursor: '' },
    width: 800,
    height: 600,
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
    removeEventListener(type) {
      listeners.delete(type);
    },
    setPointerCapture() {},
    releasePointerCapture() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 800, height: 600 };
    }
  };
  const camera = {
    getEyeLock: () => null,
    orbit() {},
    pan() {},
    zoom() {}
  };
  let picked = 0;
  let mode = 'select';
  const detach = attachCanvasInput(canvas, camera, {
    idleCursor: () => (mode === 'measure' ? 'crosshair' : PICKER_CURSOR),
    onViewChange() {},
    onClick() {
      picked++;
    }
  });

  // Initial cursor is picker.
  assert.equal(canvas.style.cursor, PICKER_CURSOR);

  // Simple left click without drag stays picker and triggers pick.
  listeners.get('pointerdown')({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100, shiftKey: false });
  assert.equal(canvas.style.cursor, PICKER_CURSOR);
  listeners.get('pointerup')({ pointerId: 1, pointerType: 'mouse', button: 0, clientX: 101, clientY: 101 });
  assert.equal(picked, 1);
  assert.equal(canvas.style.cursor, PICKER_CURSOR);

  // Dragging > CLICK_SLOP switches cursor to grabbing, then restores picker on release.
  listeners.get('pointerdown')({ pointerId: 2, pointerType: 'mouse', button: 0, clientX: 100, clientY: 100, shiftKey: false });
  listeners.get('pointermove')({ pointerId: 2, pointerType: 'mouse', clientX: 120, clientY: 110 });
  assert.equal(canvas.style.cursor, 'grabbing');
  listeners.get('pointerup')({ pointerId: 2, pointerType: 'mouse', button: 0, clientX: 120, clientY: 110 });
  assert.equal(canvas.style.cursor, PICKER_CURSOR);

  // Middle button pan uses move cursor, then restores picker.
  listeners.get('pointerdown')({ pointerId: 3, pointerType: 'mouse', button: 1, clientX: 50, clientY: 50, shiftKey: false });
  assert.equal(canvas.style.cursor, 'move');
  listeners.get('pointerup')({ pointerId: 3, pointerType: 'mouse', button: 1, clientX: 60, clientY: 60 });
  assert.equal(canvas.style.cursor, PICKER_CURSOR);

  // Measure mode returns crosshair.
  mode = 'measure';
  listeners.get('pointerdown')({ pointerId: 4, pointerType: 'mouse', button: 0, clientX: 20, clientY: 20, shiftKey: false });
  listeners.get('pointerup')({ pointerId: 4, pointerType: 'mouse', button: 0, clientX: 20, clientY: 20 });
  assert.equal(canvas.style.cursor, 'crosshair');

  detach();
});

console.log(`\n${passed} tests passed.`);
