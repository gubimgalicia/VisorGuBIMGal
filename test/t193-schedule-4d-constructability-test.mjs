// Unit tests for 4D Installation Constructability & Swept Collision Analysis (Track 2):
// - Precast vs. Cast-in-Situ construction method resolution & smart IFC defaults
// - Tower/Mobile Crane reach, min radius, hook height, load-chart overload & boom/hoist collisions
// - Concrete Pump reach, height & 3-segment articulated boom + end-hose collisions
// - Swept trajectory (vertical-drop, tilt-up column rotation, swing-in, horizontal-slide) & resting-contact exclusion
// - KernelPort.detectSweptCollisions packed-buffer delegation
// - Structural support (missing-support, single-end-support) & overhead obstruction checks
// - Concurrent workspace & stacked overhead work hazard checks
// - Store undo/redo, JSON round-trip, IndexedDB persistence, and BCF 3.0 topic creation.
// Run: node --experimental-strip-types test/t193-schedule-4d-constructability-test.mjs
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

const { runConstructabilityAudit } = await import('../src/domain/schedule4d/constructability.ts');
const {
  interpolateCraneCapacityKg,
  resolveConstructionMethod,
  resolveInstallManeuver,
  suggestSiteEquipment
} = await import('../src/domain/schedule4d/constructabilityDefaults.ts');
const {
  buildConcretePumpRig,
  buildManeuverTrajectory,
  buildTowerCraneRig
} = await import('../src/domain/schedule4d/trajectory.ts');
const { parseScheduleJson, serializeScheduleJson } = await import('../src/domain/schedule4d/exchange.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { sanitizeSchedule4dPayload, SESSION_SCHEMA_VERSION } = await import(
  '../src/infrastructure/storage/sessionDb.ts'
);
const { buildConstructabilityBcfTopic, buildConstructabilityIssueIsolation } = await import(
  '../src/ui/viewer/constructabilityUi.ts'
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

function makeModelAndTree(elements) {
  const model = {
    id: 'm1',
    fileName: 'frame.ifc',
    fileSize: 1024,
    schema: 'IFC4',
    status: 'ready',
    visible: true,
    meshCount: elements.length,
    bounds: { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 10 } }
  };
  const tree = {
    root: {
      expressId: 1,
      type: 'IfcProject',
      name: 'Demo',
      children: [
        {
          expressId: 2,
          type: 'IfcBuildingStorey',
          name: 'Level 1',
          level: 0,
          children: [],
          elements: elements.map((e) => ({
            expressId: e.id,
            type: e.type,
            name: e.name,
            via: 'contains'
          }))
        }
      ],
      elements: []
    },
    unassigned: []
  };
  const boxes = new Map();
  for (const e of elements) {
    boxes.set(e.id, new Float64Array(e.box));
  }
  return {
    models: [model],
    spatialTrees: { m1: tree },
    elementBoxesByModel: { m1: boxes }
  };
}

const noopKernel = {
  async getElementDetails() {
    return null;
  }
};

await test('1. Precast vs Cast-in-Situ classification & smart IFC maneuver defaults', async () => {
  assert.equal(resolveConstructionMethod('IfcBeam', 'Beam-1', { method: 'cast-in-situ' }, 'precast').method, 'cast-in-situ');
  assert.equal(resolveConstructionMethod('IfcBeam', 'Precast Beam B1', undefined, 'auto').method, 'precast');
  assert.equal(resolveConstructionMethod('IfcSlab', 'Slab In-Situ L1', undefined, 'auto').method, 'cast-in-situ');
  // Glazed windows remain rigid precast even when schedule default is cast-in-situ
  assert.equal(resolveConstructionMethod('IfcWindow', 'W-01', undefined, 'cast-in-situ').method, 'precast');
  assert.equal(resolveConstructionMethod('IfcBeam', 'B-01', undefined, 'cast-in-situ').method, 'cast-in-situ');

  assert.equal(resolveInstallManeuver('IfcColumn', 'precast'), 'tilt-up');
  assert.equal(resolveInstallManeuver('IfcBeam', 'precast'), 'vertical-drop');
  assert.equal(resolveInstallManeuver('IfcWindow', 'precast'), 'horizontal-slide');
  assert.equal(resolveInstallManeuver('IfcBeam', 'cast-in-situ'), 'pour-in-place');
  assert.equal(resolveInstallManeuver('IfcBeam', 'precast', { maneuver: 'swing-in' }), 'swing-in');
});

await test('2. Tower crane reach, min radius, hook height & load chart overload', async () => {
  const scene = makeModelAndTree([
    { id: 10, type: 'IfcBeam', name: 'Far Beam', box: [45, 0, 3, 50, 0.5, 3.6] },
    { id: 11, type: 'IfcBeam', name: 'Too Close Beam', box: [0.2, 0.2, 3, 1.2, 0.7, 3.6] },
    { id: 12, type: 'IfcBeam', name: 'High Heavy Beam', box: [15, 0, 22, 22, 1.0, 24] }
  ]);
  const crane = {
    id: 'TC1',
    name: 'Tower Crane 1',
    kind: 'tower-crane',
    base: [0, 0, 0],
    mastHeightM: 20,
    jibLengthM: 35,
    minRadiusM: 3,
    counterJibLengthM: 10,
    mastRadiusM: 1.0,
    maxCapacityKg: 10_000,
    tipCapacityKg: 2_000
  };
  assert.ok(interpolateCraneCapacityKg(crane, 3) === 10_000);
  assert.ok(interpolateCraneCapacityKg(crane, 35) === 2_000);

  const schedule = {
    version: '1.0',
    project_name: 'Crane Test',
    start_date: '2026-04-01',
    default_method: 'precast',
    site_equipment: [crane],
    steps: [
      {
        id: 'S1',
        name: 'Beams',
        phase: 'Structure',
        kind: 'construct',
        duration_days: 5,
        start_date: '2026-04-01',
        end_date: '2026-04-06',
        depends_on: [],
        lag_days: 0,
        ifc_guids: []
      }
    ]
  };

  const report = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-04-01',
      stepMatches: { S1: { m1: [10, 11, 12] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'full-schedule', checkEquipment: true, checkSwept: false, checkSequence: false, checkWorkspace: false }
  );

  const codes = new Set(report.issues.map((i) => i.code));
  assert.ok(codes.has('crane-out-of-reach'), 'expected crane-out-of-reach');
  assert.ok(codes.has('crane-too-close'), 'expected crane-too-close');
  assert.ok(codes.has('crane-height-exceeded'), 'expected crane-height-exceeded');
  assert.ok(codes.has('crane-overload'), 'expected crane-overload');
});

await test('3. Cast-in-Situ concrete pump prompt, reach, vertical limit & articulated boom collision', async () => {
  const scene = makeModelAndTree([
    // Already installed tall parapet wall directly between pump (0,-10,0) and slab (0,10,3)
    { id: 1, type: 'IfcWall', name: 'Tall Perimeter Wall', box: [-5, 0, 0, 5, 0.5, 16] },
    { id: 2, type: 'IfcSlab', name: 'Poured Slab L1', box: [-2, 8, 3, 2, 12, 3.3] },
    { id: 3, type: 'IfcSlab', name: 'Far Slab', box: [-2, 40, 3, 2, 44, 3.3] }
  ]);

  const baseSchedule = {
    version: '1.0',
    project_name: 'Cast-in-Situ Test',
    start_date: '2026-05-01',
    default_method: 'cast-in-situ',
    site_equipment: [],
    steps: [
      {
        id: 'W1',
        name: 'Wall',
        phase: 'Core',
        kind: 'construct',
        duration_days: 4,
        start_date: '2026-05-01',
        end_date: '2026-05-05',
        depends_on: [],
        lag_days: 0,
        ifc_guids: []
      },
      {
        id: 'SL1',
        name: 'Pour Slabs',
        phase: 'Slabs',
        kind: 'construct',
        duration_days: 4,
        start_date: '2026-05-05',
        end_date: '2026-05-09',
        depends_on: ['W1'],
        lag_days: 0,
        ifc_guids: []
      }
    ]
  };

  // Without a concrete pump placed, cast-in-situ warns `no-pump-configured`
  const noPumpReport = await runConstructabilityAudit(
    {
      schedule: baseSchedule,
      activeDate: '2026-05-05',
      stepMatches: { W1: { m1: [1] }, SL1: { m1: [2, 3] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'active-date', checkEquipment: true, checkSwept: false, checkSequence: false, checkWorkspace: false }
  );
  assert.ok(noPumpReport.issues.some((i) => i.code === 'no-pump-configured'));

  // Place a Concrete Pump at (0, -10, 0) with 28 m horizontal reach and 12 m vertical reach
  const pump = {
    id: 'CP1',
    name: 'Concrete Pump 1',
    kind: 'concrete-pump',
    pumpType: 'boom-truck',
    base: [0, -10, 0],
    verticalReachM: 12,
    horizontalReachM: 28,
    minReachM: 3,
    boomPivotHeightM: 3.5,
    hoseDropLengthM: 4.0,
    boomClearanceRadiusM: 0.45
  };
  const rig = buildConcretePumpRig(pump, scene.elementBoxesByModel.m1.get(2));
  assert.equal(rig.capsules.length, 4, 'boom-truck should build 3 boom segments + 1 end-hose');

  const pumpReport = await runConstructabilityAudit(
    {
      schedule: { ...baseSchedule, site_equipment: [pump] },
      activeDate: '2026-05-05',
      stepMatches: { W1: { m1: [1] }, SL1: { m1: [2, 3] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'active-date', checkEquipment: true, checkSwept: false, checkSequence: false, checkWorkspace: false }
  );
  const codes = new Set(pumpReport.issues.map((i) => i.code));
  assert.ok(codes.has('pump-out-of-reach'), 'Far slab should exceed concrete pump horizontal reach');
  assert.ok(codes.has('pump-boom-collision'), 'Articulated boom should collide with 16m tall wall');
});

await test('4. Column tilt-up 90° rotation collision vs. clear path & resting-contact exclusion', async () => {
  // Column at x=[0, 0.5], y=[0, 0.5], z=[0, 4.0] tilting up from +X hits an existing wall at x=[2.0, 2.4]
  const sceneBlocked = makeModelAndTree([
    { id: 1, type: 'IfcFooting', name: 'Footing', box: [-0.5, -0.5, -0.5, 1.0, 1.0, 0.0] },
    { id: 2, type: 'IfcWall', name: 'Adjacent Wall', box: [2.0, -1.0, 0.0, 2.4, 2.0, 3.0] },
    { id: 3, type: 'IfcColumn', name: 'Precast Column C1', box: [0.0, 0.0, 0.0, 0.5, 0.5, 4.0] }
  ]);
  const schedule = {
    version: '1.0',
    project_name: 'Column Tilt-Up Test',
    start_date: '2026-06-01',
    default_method: 'precast',
    steps: [
      {
        id: 'BASE',
        name: 'Footing & Wall',
        phase: 'Sub',
        kind: 'construct',
        duration_days: 3,
        start_date: '2026-06-01',
        end_date: '2026-06-04',
        depends_on: [],
        lag_days: 0,
        ifc_guids: []
      },
      {
        id: 'COL',
        name: 'Tilt-up Column',
        phase: 'Struct',
        kind: 'construct',
        duration_days: 2,
        start_date: '2026-06-04',
        end_date: '2026-06-06',
        depends_on: ['BASE'],
        lag_days: 0,
        ifc_guids: [],
        install: { method: 'precast', maneuver: 'tilt-up', tilt_direction: '+x', rotation_deg: 90 }
      }
    ]
  };

  const blockedReport = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-06-04',
      stepMatches: { BASE: { m1: [1, 2] }, COL: { m1: [3] } },
      ...sceneBlocked,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'active-date', checkEquipment: false, checkSwept: true, checkSequence: false, checkWorkspace: false }
  );

  const rotIssue = blockedReport.issues.find((i) => i.code === 'rotation-collision');
  assert.ok(rotIssue, 'expected rotation-collision when column swings through wall at x=2.0');
  assert.equal(rotIssue.obstacleElement?.ref.expressId, 2);
  assert.ok(rotIssue.t !== undefined && rotIssue.t >= 0 && rotIssue.t < 1);
  assert.ok(rotIssue.maneuverPreview?.pivotLine, 'rotation issue should expose 3D pivot line');

  // Verify resting contact against Footing #1 (z=0.0) did NOT produce a false-positive collision when wall is far away
  const sceneClear = makeModelAndTree([
    { id: 1, type: 'IfcFooting', name: 'Footing', box: [-0.5, -0.5, -0.5, 1.0, 1.0, 0.0] },
    { id: 2, type: 'IfcWall', name: 'Far Wall', box: [8.0, -1.0, 0.0, 8.4, 2.0, 3.0] },
    { id: 3, type: 'IfcColumn', name: 'Precast Column C1', box: [0.0, 0.0, 0.0, 0.5, 0.5, 4.0] }
  ]);
  const clearReport = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-06-04',
      stepMatches: { BASE: { m1: [1, 2] }, COL: { m1: [3] } },
      ...sceneClear,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'active-date', checkEquipment: false, checkSwept: true, checkSequence: false, checkWorkspace: false }
  );
  assert.equal(clearReport.issues.length, 0, 'resting footing contact must not cause swept collision');
});

await test('5. KernelPort.detectSweptCollisions narrow-phase delegation & packed float formats', async () => {
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcSlab', name: 'Upper Slab', box: [0, 0, 5.0, 6, 4, 5.3] },
    { id: 2, type: 'IfcBeam', name: 'Lower Beam', box: [1, 1, 2.5, 5, 1.4, 3.0] }
  ]);
  const crane = suggestSiteEquipment('tower-crane', scene.models[0].bounds, []);
  let receivedReq = null;
  const mockKernel = {
    async getElementDetails() {
      return null;
    },
    async detectSweptCollisions(req) {
      receivedReq = req;
      return {
        sweptHits: req.sweptQueries.map((q) =>
          q.queryId.endsWith('::soft')
            ? {
                queryId: q.queryId,
                obstacle: q.obstacles[0],
                kind: 'soft',
                tOrSegment: 0.3,
                penetrationM: 0,
                gapM: 0.02,
                point: [3, 1.2, 5.32]
              }
            : {
                queryId: q.queryId,
                obstacle: q.obstacles[0],
                kind: 'hard',
                tOrSegment: 0.42,
                penetrationM: 0.145,
                gapM: 0,
                point: [3, 1.2, 5.1]
              }
        ),
        capsuleHits: [],
        elapsedMs: 4
      };
    }
  };

  const schedule = {
    version: '1.0',
    project_name: 'Kernel Delegation',
    start_date: '2026-07-01',
    default_method: 'precast',
    site_equipment: [crane],
    steps: [
      { id: 'S1', name: 'Upper Slab', phase: 'P1', kind: 'construct', duration_days: 2, start_date: '2026-07-01', end_date: '2026-07-03', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 'S2', name: 'Lower Beam', phase: 'P2', kind: 'construct', duration_days: 2, start_date: '2026-07-03', end_date: '2026-07-05', depends_on: ['S1'], lag_days: 0, ifc_guids: [] }
    ]
  };

  const report = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-07-03',
      stepMatches: { S1: { m1: [1] }, S2: { m1: [2] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: mockKernel
    },
    { scope: 'active-date', checkEquipment: true, checkSwept: true, checkSequence: true, checkWorkspace: false }
  );

  assert.equal(report.usedKernelNarrowPhase, true);
  assert.ok(receivedReq && receivedReq.sweptQueries.length === 2, 'hard (clearance 0) + soft companion query');
  assert.equal(receivedReq.sweptQueries[0].clearanceM, 0);
  assert.ok(receivedReq.sweptQueries[1].queryId.endsWith('::soft'));
  assert.equal(receivedReq.sweptQueries[0].posesFlat.length % 17, 0, 'posesFlat must pack 17 floats/pose');
  assert.ok(receivedReq.capsuleQueries.length === 1);
  assert.equal(receivedReq.capsuleQueries[0].capsulesFlat.length % 7, 0, 'capsulesFlat must pack 7 floats/capsule');
  // Hard hit at t=0.42 must win over earlier soft hit at t=0.30 without creating a duplicate issue
  const sweptIssues = report.issues.filter((i) => i.category === 'swept');
  assert.equal(sweptIssues.length, 1);
  assert.equal(sweptIssues[0].severity, 'error');
  assert.equal(sweptIssues[0].t, 0.42);
  assert.ok(report.issues.some((i) => i.code === 'overhead-obstruction'));
});

await test('6. Structural support checks (floating beam, single-end cantilever, supported beam)', async () => {
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcColumn', name: 'Col Left', box: [0, 0, 0, 0.5, 0.5, 3.0] },
    { id: 2, type: 'IfcColumn', name: 'Col Right', box: [5.5, 0, 0, 6.0, 0.5, 3.0] },
    { id: 3, type: 'IfcBeam', name: 'Beam Supported', box: [0, 0, 3.0, 6.0, 0.5, 3.5] },
    { id: 4, type: 'IfcBeam', name: 'Beam Floating', box: [10, 0, 3.0, 16.0, 0.5, 3.5] },
    { id: 5, type: 'IfcBeam', name: 'Beam One-End', box: [0, 0, 3.0, 4.0, 0.5, 3.5] }
  ]);
  const schedule = {
    version: '1.0',
    project_name: 'Support Test',
    start_date: '2026-08-01',
    default_method: 'precast',
    steps: [
      { id: 'COLS', name: 'Columns', phase: 'P1', kind: 'construct', duration_days: 3, start_date: '2026-08-01', end_date: '2026-08-04', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 'BEAMS', name: 'Beams', phase: 'P2', kind: 'construct', duration_days: 3, start_date: '2026-08-04', end_date: '2026-08-07', depends_on: ['COLS'], lag_days: 0, ifc_guids: [] }
    ]
  };
  const report = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-08-04',
      stepMatches: { COLS: { m1: [1, 2] }, BEAMS: { m1: [3, 4, 5] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'active-date', checkEquipment: false, checkSwept: false, checkSequence: true, checkWorkspace: false }
  );

  assert.ok(!report.issues.some((i) => i.primaryElement.ref.expressId === 3), 'fully supported beam should pass');
  assert.ok(
    report.issues.some((i) => i.primaryElement.ref.expressId === 4 && i.code === 'missing-support'),
    'floating beam must raise missing-support error'
  );
  assert.ok(
    report.issues.some((i) => i.primaryElement.ref.expressId === 5 && i.code === 'single-end-support'),
    'single-end beam must raise single-end-support warning'
  );
});

await test('7. Concurrent workspace overlap & stacked overhead work hazard', async () => {
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcWall', name: 'Wall A', box: [0, 0, 0, 4, 0.3, 3] },
    { id: 2, type: 'IfcWall', name: 'Wall B Nearby', box: [0.5, 0.8, 0, 4, 1.1, 3] },
    { id: 3, type: 'IfcSlab', name: 'Upper Slab', box: [0, 0, 6, 4, 2, 6.3] }
  ]);
  const schedule = {
    version: '1.0',
    project_name: 'Workspace Test',
    start_date: '2026-09-01',
    steps: [
      { id: 'T1', name: 'Crew A', phase: 'P1', kind: 'construct', duration_days: 5, start_date: '2026-09-01', end_date: '2026-09-06', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 'T2', name: 'Crew B', phase: 'P1', kind: 'construct', duration_days: 5, start_date: '2026-09-02', end_date: '2026-09-07', depends_on: [], lag_days: 0, ifc_guids: [] },
      { id: 'T3', name: 'Crew Upper', phase: 'P2', kind: 'construct', duration_days: 5, start_date: '2026-09-03', end_date: '2026-09-08', depends_on: [], lag_days: 0, ifc_guids: [] }
    ]
  };
  const report = await runConstructabilityAudit(
    {
      schedule,
      activeDate: '2026-09-04',
      stepMatches: { T1: { m1: [1] }, T2: { m1: [2] }, T3: { m1: [3] } },
      ...scene,
      unscheduledMode: 'hide',
      kernel: noopKernel
    },
    { scope: 'full-schedule', checkEquipment: false, checkSwept: false, checkSequence: false, checkWorkspace: true }
  );
  assert.ok(report.issues.some((i) => i.code === 'concurrent-workspace-clash'));
  assert.ok(report.issues.some((i) => i.code === 'overhead-work-hazard'));
});

await test('8. Store undo/redo, JSON round-trip, IndexedDB persistence & BCF 3.0 export', async () => {
  const store = createSchedule4dStore();
  const tc = suggestSiteEquipment('tower-crane', { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 10 } }, []);
  const cp = suggestSiteEquipment('concrete-pump', { min: { x: 0, y: 0, z: 0 }, max: { x: 20, y: 20, z: 10 } }, [tc]);

  store.setSchedule({
    version: '1.0',
    project_name: 'Persist Demo',
    start_date: '2026-10-01',
    steps: [
      {
        id: 'S1',
        name: 'Columns',
        phase: 'Struct',
        kind: 'construct',
        duration_days: 5,
        start_date: '2026-10-01',
        end_date: '2026-10-06',
        depends_on: [],
        lag_days: 0,
        ifc_guids: [],
        install: { method: 'precast', maneuver: 'tilt-up', rotation_deg: 90, tilt_direction: '+y' }
      }
    ]
  });

  store.setDefaultMethod('cast-in-situ');
  store.upsertEquipment(tc);
  store.upsertEquipment(cp);
  assert.equal(store.getState().schedule?.site_equipment?.length, 2);
  assert.equal(store.getState().schedule?.default_method, 'cast-in-situ');

  // Undo removes pump, redo brings it back
  assert.equal(store.undo(), true);
  assert.equal(store.getState().schedule?.site_equipment?.length, 1);
  assert.equal(store.redo(), true);
  assert.equal(store.getState().schedule?.site_equipment?.length, 2);

  // JSON round-trip preserves default_method, site_equipment, and step.install
  const json = serializeScheduleJson(store.getState().schedule);
  const parsed = parseScheduleJson(json);
  assert.equal(parsed.default_method, 'cast-in-situ');
  assert.equal(parsed.site_equipment?.length, 2);
  assert.equal(parsed.steps[0].install?.maneuver, 'tilt-up');
  assert.equal(parsed.steps[0].install?.tilt_direction, '+y');

  // IndexedDB sessionDb sanitization preserves new fields
  const sanitized = sanitizeSchedule4dPayload({
    version: SESSION_SCHEMA_VERSION,
    updatedAt: Date.now(),
    data: { schedule: parsed, activeDate: '2026-10-02', visualPreset: 'status' }
  });
  assert.equal(sanitized?.schedule?.default_method, 'cast-in-situ');
  assert.equal(sanitized?.schedule?.site_equipment?.length, 2);
  assert.equal(sanitized?.schedule?.steps[0].install?.rotation_deg, 90);

  // Tower crane rig & trajectory sanity
  const craneRig = buildTowerCraneRig(tc, [5, 5, 3, 10, 5.5, 3.5]);
  assert.equal(craneRig.capsules.length, 3);
  const traj = buildManeuverTrajectory([0, 0, 0, 0.5, 0.5, 4], 'tilt-up', {
    approachHeightM: 4,
    approachDistanceM: 3,
    rotationDeg: 90,
    directionVec: [1, 0],
    sampleSteps: 10
  });
  assert.equal(traj.poses.length, 11);
  assert.ok(traj.poses[traj.poses.length - 1].t <= 0.9601);

  // BCF 3.0 topic + 3D isolation builder
  const sampleIssue = {
    id: 'iss-1',
    severity: 'error',
    category: 'swept',
    code: 'rotation-collision',
    date: '2026-10-01',
    stepId: 'S1',
    stepName: 'Columns',
    method: 'precast',
    maneuver: 'tilt-up',
    primaryElement: { ref: { modelId: 'm1', expressId: 10 }, type: 'IfcColumn', name: 'C1', storey: 'L1', box: [0, 0, 0, 0.5, 0.5, 4] },
    obstacleElement: { ref: { modelId: 'm1', expressId: 20 }, type: 'IfcWall', name: 'W1', storey: 'L1', box: [2, 0, 0, 2.3, 3, 3] },
    point: [2, 0.25, 1.5],
    t: 0.4,
    penetrationM: 0.12
  };
  const iso = buildConstructabilityIssueIsolation(sampleIssue, 'Collision');
  assert.deepEqual(iso.displayTarget.matches.m1, [10, 20]);
  const bcf = buildConstructabilityBcfTopic(sampleIssue, null, 'guid-1', 1, {
    title: 'Tilt-up collision',
    description: 'Collides with W1'
  });
  assert.equal(bcf.topicType, 'Constructability4D');
  assert.equal(bcf.priority, 'High');
  assert.ok(bcf.labels.includes('4D'));
});

console.log(`\nALL ${passed} constructability tests passed.`);
