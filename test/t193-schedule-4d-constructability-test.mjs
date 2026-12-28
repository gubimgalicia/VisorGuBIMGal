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
  estimateElementWeightKg,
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
const {
  buildConstructabilityBcfTopic,
  buildConstructabilityIssueIsolation,
  formatConstructabilityIssueTitle
} = await import(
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

await test('7b. Two tasks in conflict side by side and one above the other get both warnings, with all their elements', async () => {
  const wall = (id, x, z) => ({ id, type: 'IfcWall', name: `W${id}`, box: [x, 0, z, x + 1, 0.3, z + 3] });
  const scene = makeModelAndTree([
    // First task: three walls, and one far from everything.
    wall(1, 0, 0), wall(2, 10, 0), wall(3, 20, 0), wall(4, 500, 0),
    // Second task: beside the first two walls, and above the last two of the three.
    wall(5, 1.5, 0), wall(6, 11.5, 0), wall(7, 10, 6), wall(8, 20, 6)
  ]);
  const task = (id, name) => ({ id, name, phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-09-01', end_date: '2026-09-06', depends_on: [], lag_days: 0, ifc_guids: [] });
  const report = await runConstructabilityAudit(
    {
      schedule: { version: '1.0', project_name: 'T', start_date: '2026-09-01', steps: [task('A', 'Crew A'), task('B', 'Crew B')] },
      activeDate: '2026-09-01', stepMatches: { A: { m1: [1, 2, 3, 4] }, B: { m1: [5, 6, 7, 8] } }, ...scene, unscheduledMode: 'hide', kernel: noopKernel
    },
    { scope: 'full-schedule', checkEquipment: false, checkSwept: false, checkSequence: false, checkWorkspace: true }
  );
  assert.deepEqual(report.issues.map((i) => i.code).sort(), ['concurrent-workspace-clash', 'overhead-work-hazard']);
  const ids = (elements) => elements.map((el) => el.ref.expressId).sort((x, y) => x - y);
  const [beside] = report.issues.filter((i) => i.code === 'concurrent-workspace-clash');
  const [above] = report.issues.filter((i) => i.code === 'overhead-work-hazard');
  assert.deepEqual([ids(beside.primaryElements), ids(beside.obstacleElements)], [[1, 2], [5, 6]]);
  assert.deepEqual([ids(above.primaryElements), ids(above.obstacleElements)], [[2, 3], [7, 8]]);
  assert.match(formatConstructabilityIssueTitle(beside), /2 y 2/);
  const { displayTarget, colorsByModel } = buildConstructabilityIssueIsolation(above, 'x');
  assert.deepEqual([...displayTarget.matches.m1].sort((x, y) => x - y), [2, 3, 7, 8]);
  assert.equal(colorsByModel.get('m1').size, 4);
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

const step = (id, start, end, extra = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date: start, end_date: end,
  depends_on: [], lag_days: 0, ifc_guids: [], ...extra
});
const NO_CHECKS = { scope: 'full-schedule', checkEquipment: false, checkSwept: false, checkSequence: false, checkWorkspace: false };
const audit = (scene, steps, stepMatches, options, extra = {}) =>
  runConstructabilityAudit(
    {
      schedule: { version: '1.0', project_name: 'T', start_date: '2026-01-01', default_method: 'precast', steps, ...extra.schedule },
      activeDate: '2026-01-01', stepMatches, ...scene, unscheduledMode: 'hide',
      kernel: extra.kernel ?? noopKernel, measureVolumeM3: extra.measureVolumeM3, isCancelled: extra.isCancelled
    },
    { ...NO_CHECKS, ...options }
  );

await test('9. The report counts what was not checked', async () => {
  const scene = makeModelAndTree(
    Array.from({ length: 6 }, (_, i) => ({ id: i + 1, type: 'IfcBeam', name: `B${i}`, box: [i * 5, 0, 0, i * 5 + 1, 1, 1] }))
  );
  const steps = [step('A', '2026-01-01', '2026-01-06'), step('EMPTY', '2026-01-06', '2026-01-11')];
  const report = await audit(scene, steps, { A: { m1: [1, 2, 3, 4, 5, 6] } }, { maxElementsPerStep: 4 });
  assert.equal(report.checkedElements, 4);
  assert.equal(report.skippedElements, 2);
  assert.equal(report.stepsWithoutElements, 1);
});

await test('10. A beam may rest on columns of its own step, but not on nothing', async () => {
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcColumn', name: 'C1', box: [0, 0, 3, 0.5, 0.5, 6] },
    { id: 2, type: 'IfcColumn', name: 'C2', box: [5.5, 0, 3, 6, 0.5, 6] },
    { id: 3, type: 'IfcBeam', name: 'On both', box: [0, 0, 6, 6, 0.5, 6.5] },
    { id: 4, type: 'IfcBeam', name: 'Floating', box: [20, 0, 6, 26, 0.5, 6.5] },
    { id: 5, type: 'IfcSlab', name: 'Ground', box: [-1, -1, 0, 7, 2, 3] }
  ]);
  const steps = [step('G', '2026-01-01', '2026-01-06'), step('L1', '2026-01-06', '2026-01-11')];
  const report = await audit(scene, steps, { G: { m1: [5] }, L1: { m1: [1, 2, 3, 4] } }, { checkSequence: true });
  const unsupported = report.issues.filter((i) => i.code === 'missing-support' || i.code === 'single-end-support');
  assert.deepEqual(unsupported.map((i) => i.primaryElement.name), ['Floating']);
});

await test('11. Exact geometry decides overhead blockers when the kernel can test them', async () => {
  // The blocker's box covers the beam. Whether the solid does is the kernel's answer.
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcWall', name: 'Skewed wall', box: [0, 0, 0, 10, 10, 6] },
    { id: 2, type: 'IfcBeam', name: 'Beam', box: [2, 2, 1, 8, 2.5, 2] }
  ]);
  const steps = [step('W', '2026-01-01', '2026-01-06'), step('B', '2026-01-06', '2026-01-11')];
  const matches = { W: { m1: [1] }, B: { m1: [2] } };
  for (const [checkSwept, method, hits, expected] of [
    [true, 'precast', false, 0], [true, 'precast', true, 1],
    [false, 'precast', false, 0], [false, 'precast', true, 1],
    [true, 'cast-in-situ', false, 0], [true, 'cast-in-situ', true, 1]
  ]) {
    const kernel = {
      ...noopKernel,
      async detectSweptCollisions(req) {
        return {
          sweptHits: hits
            ? req.sweptQueries.filter((q) => !q.queryId.endsWith('::soft')).map((q) => ({
                queryId: q.queryId, obstacle: q.obstacles[0], kind: 'hard', tOrSegment: 0.5, penetrationM: 0.1, gapM: 0, point: [3, 2, 3]
              }))
            : [],
          capsuleHits: [], elapsedMs: 1
        };
      }
    };
    const report = await audit(scene, steps, matches, { checkSequence: true, checkSwept }, { kernel, schedule: { default_method: method } });
    const found = report.issues.filter((i) => i.code === 'overhead-obstruction').length;
    assert.equal(found, expected, `swept=${checkSwept} ${method} hits=${hits}`);
  }
  const boxes = await audit(scene, steps, matches, { checkSequence: true });
  assert.equal(boxes.issues.filter((i) => i.code === 'overhead-obstruction').length, 1, 'without a kernel, boxes decide');
});

await test('11b. Every obstacle in the way is reported, not only the first three', async () => {
  // Five slabs one above another, and a beam lowered or poured under all of them.
  const scene = makeModelAndTree([
    ...Array.from({ length: 5 }, (_, i) => ({ id: i + 1, type: 'IfcSlab', name: `Slab ${i + 1}`, box: [0, 0, 3 + i * 0.6, 10, 10, 3.2 + i * 0.6] })),
    { id: 6, type: 'IfcBeam', name: 'Beam', box: [2, 2, 1, 8, 2.5, 2] }
  ]);
  const steps = [step('W', '2026-01-01', '2026-01-06'), step('B', '2026-01-06', '2026-01-11')];
  const matches = { W: { m1: [1, 2, 3, 4, 5] }, B: { m1: [6] } };
  // Cuts at the limit asked for, as the real kernels do.
  const hitsOf = (queries, max) => queries.flatMap((q) =>
    q.obstacles.slice(0, max > 0 ? max : undefined).map((obstacle, i) => ({
      queryId: q.queryId, obstacle, kind: 'hard', tOrSegment: 0, penetrationM: 0.1 * (i + 1), gapM: 0, point: [3, 2, 3]
    })));
  const kernel = {
    ...noopKernel,
    async detectSweptCollisions(req) {
      return { sweptHits: hitsOf(req.sweptQueries, req.maxHitsPerQuery), capsuleHits: hitsOf(req.capsuleQueries, req.maxHitsPerQuery), elapsedMs: 1 };
    }
  };
  const crane = suggestSiteEquipment('tower-crane', scene.models[0].bounds, []);
  const names = (report, code) => report.issues.filter((i) => code.test(i.code)).map((i) => i.obstacleElement.name).sort();
  const all = ['Slab 1', 'Slab 2', 'Slab 3', 'Slab 4', 'Slab 5'];
  for (const extra of [{ kernel }, {}]) {
    const swept = await audit(scene, steps, matches, { checkSwept: true }, extra);
    assert.deepEqual(names(swept, /swept-path/), all, `swept, kernel=${!!extra.kernel}`);
    const lifted = await audit(scene, steps, matches, { checkEquipment: true }, { ...extra, schedule: { site_equipment: [crane] } });
    assert.deepEqual(names(lifted, /crane-(boom|hoist)-collision/), all, `crane, kernel=${!!extra.kernel}`);
  }
  const poured = await audit(scene, steps, matches, { checkSequence: true }, { kernel, schedule: { default_method: 'cast-in-situ' } });
  assert.deepEqual(names(poured, /overhead-obstruction/), all, 'poured under them');
  assert.equal(new Set(poured.issues.map((i) => i.id)).size, poured.issues.length, 'ids are unique');
});

await test('12. Crane loads use the measured solid and the material, not the bounding box', async () => {
  const box = [0, 0, 0, 100, 40, 2]; // a curved rail: huge box, little steel
  assert.equal(Math.round(estimateElementWeightKg('IfcRailing', box, null, 0.5)), 3925);
  const mats = (name) => ({ propertySets: [], materials: [{ name }], attributes: {} });
  assert.equal(estimateElementWeightKg('IfcBeam', box, mats('S355'), 1), 7850);
  assert.equal(estimateElementWeightKg('IfcBeam', box, mats('Hormigón armado HA-30, acero B500'), 1), 2400);
  const declared = { ...mats('HA-30'), propertySets: [{ name: 'Qto', properties: [{ name: 'GrossWeight', value: 900 }] }] };
  assert.equal(estimateElementWeightKg('IfcBeam', box, declared, 1), 900, 'a declared weight wins');

  const scene = makeModelAndTree([{ id: 1, type: 'IfcRailing', name: 'Rail', box: [10, 0, 0, 30, 10, 2] }]);
  const crane = {
    id: 'TC', name: 'TC', kind: 'tower-crane', base: [0, 0, 0], mastHeightM: 30, jibLengthM: 60, minRadiusM: 3,
    counterJibLengthM: 10, mastRadiusM: 1, maxCapacityKg: 12000, tipCapacityKg: 3000
  };
  const run = (volume) =>
    audit(scene, [step('R', '2026-01-01', '2026-01-06')], { R: { m1: [1] } }, { checkEquipment: true }, {
      schedule: { site_equipment: [crane] }, measureVolumeM3: async () => volume
    });
  assert.equal((await run(0.2)).counts.errors, 0);
  assert.equal((await run(5)).issues[0].code, 'crane-overload');
  assert.equal((await run(null)).issues[0].code, 'crane-overload', 'an open mesh falls back to the box');
});

await test('13. Foundations are poured by default; hints and overrides still win', async () => {
  assert.equal(resolveConstructionMethod('IfcFooting', 'Pile cap', undefined, 'auto').method, 'cast-in-situ');
  assert.equal(resolveConstructionMethod('IfcPile', 'Pile 1').method, 'cast-in-situ');
  assert.equal(resolveConstructionMethod('IfcPile', 'Precast pile').method, 'precast');
  assert.equal(resolveConstructionMethod('IfcFooting', 'F', { method: 'precast' }, 'auto').method, 'precast');
  assert.equal(resolveConstructionMethod('IfcFooting', 'F', undefined, 'precast').method, 'precast');
  assert.equal(resolveConstructionMethod('IfcWall', 'W', undefined, 'auto').method, 'precast');
});

await test('14. A near miss is not worded as a collision, nor a contact as 0 mm', async () => {
  const el = (name) => ({ ref: { modelId: 'm1', expressId: 1 }, type: 'IfcBeam', name, storey: '', box: [0, 0, 0, 1, 1, 1] });
  const issue = {
    id: 'x', severity: 'warning', category: 'swept', code: 'swept-path-collision', date: '2026-01-01', stepId: 'S', stepName: 'S',
    method: 'precast', maneuver: 'vertical-drop', primaryElement: el('B1'), obstacleElement: el('W1'), point: [0, 0, 0], t: 0.5
  };
  const near = formatConstructabilityIssueTitle({ ...issue, penetrationM: 0, gapM: 0.032 });
  assert.match(near, /32 mm/);
  assert.doesNotMatch(near, /colisiona/);
  assert.match(formatConstructabilityIssueTitle({ ...issue, penetrationM: 0, gapM: 0.0003 }), /<1 mm/);
  assert.match(formatConstructabilityIssueTitle({ ...issue, penetrationM: 0.0002, gapM: 0 }), /colisiona.*<1 mm/);
});

await test('15. A long audit lets the page breathe and can be cancelled', async () => {
  const scene = makeModelAndTree([{ id: 1, type: 'IfcBeam', name: 'B', box: [0, 0, 0, 1, 1, 1] }]);
  await assert.rejects(
    audit(scene, [step('A', '2026-01-01', '2026-01-06')], { A: { m1: [1] } }, {}, { isCancelled: () => true }),
    { name: 'ConstructabilityAuditCancelled' }
  );
});

await test('16. Store: edits keep valid matches and reports, clearing is undoable, the planner stays connected', async () => {
  const store = createSchedule4dStore();
  store.setDetachedOpen(true);
  store.setSchedule({
    version: '1.0', project_name: 'T', start_date: '2026-01-01',
    steps: [step('A', '2026-01-01', '2026-01-06', { ifc_classes: ['IfcWall'] }), step('B', '2026-01-06', '2026-01-11')]
  }, { enable: true });
  assert.equal(store.getState().matchesStale, true);
  const matches = { A: { m1: [1] }, B: {} };
  store.setStepMatches(matches);
  assert.equal(store.getState().matchesStale, false);
  const report = { issues: [], counts: { total: 0 } };
  store.setConstructabilityReport(report);
  const stepA = () => store.getState().schedule.steps[0];

  store.upsertStep({ ...stepA(), color: '#123456', notes: 'n' });
  assert.equal(store.getState().constructabilityReport, report, 'a colour does not outdate the report');
  assert.deepEqual(store.getState().stepMatches, matches);

  store.upsertStep({ ...stepA(), start_date: '2026-01-03' });
  assert.equal(store.getState().constructabilityReport, null, 'a date does');
  assert.deepEqual(store.getState().stepMatches, matches, 'but not the matches');
  assert.equal(store.getState().matchesStale, false);

  store.upsertStep({ ...stepA(), ifc_classes: ['IfcBeam'] });
  assert.equal(store.getState().matchesStale, true);
  assert.deepEqual(store.getState().stepMatches.A, { m1: [1] }, 'the old matches stay until the new ones arrive');

  store.setSchedule(null);
  assert.equal(store.getState().enabled, false);
  assert.equal(store.undo(), true);
  assert.equal(store.getState().schedule.steps.length, 2);

  store.clearAll();
  assert.equal(store.getState().detachedOpen, true);
  store.hydrate(null);
  assert.equal(store.getState().detachedOpen, true);
});

const { mobileCraneOfClass, craneCanLift, MOBILE_CRANE_CLASSES } = await import(
  '../src/domain/schedule4d/constructabilityDefaults.ts'
);
const { groundLevelAt, planMobileCranes, suggestMobileCranes } = await import(
  '../src/domain/schedule4d/cranePlanner.ts'
);
const craneOf = (ratedT, base = [0, 0, 0]) =>
  mobileCraneOfClass(MOBILE_CRANE_CLASSES.find((c) => c.ratedT === ratedT), { id: `C${ratedT}`, name: `${ratedT} t` }, base);

await test('17. Mobile crane curves stay at or under the published load charts', async () => {
  // Radius (m) → tonnes, main boom, from the Liebherr tables of each size.
  const charts = {
    60: [[5, 34.3], [8, 21.3], [10, 15.9], [14, 9.5], [20, 5.4], [24, 4.1], [30, 1.4 * 1.6]],
    100: [[6.1, 65.6], [9.1, 38.7], [12.2, 25.4], [18.3, 14.4], [21.3, 11.6], [30.5, 6.6], [45.7, 2.5]],
    200: [[5, 117], [8, 82], [10, 63], [20, 29.2], [30, 16.7], [40, 10.6], [48, 5.8]],
    300: [[6.1, 130.8], [9.1, 92], [11, 75.7], [42.7, 10.4]],
    500: [[5, 268], [10, 161], [20, 71], [30, 42], [40, 21.9], [48, 17]]
  };
  for (const [ratedT, rows] of Object.entries(charts)) {
    for (const [radius, tonnes] of rows) {
      const kg = interpolateCraneCapacityKg(craneOf(Number(ratedT)), radius);
      assert.ok(kg <= tonnes * 1000 * 1.005, `${ratedT} t at ${radius} m: ${kg} > ${tonnes} t`);
      assert.ok(kg >= tonnes * 1000 * 0.6, `${ratedT} t at ${radius} m is too pessimistic: ${kg}`);
    }
  }
  assert.equal(craneCanLift(craneOf(60), [30, 0], 45, 10), false, 'the boom is too short for that radius and height');
});

await test('18. The plan covers a long site with real cranes, off the structure, and owns up to the rest', async () => {
  // A 200 m row of 20 t girders on foundations at z = 10, and one 900 t piece.
  const girders = Array.from({ length: 10 }, (_, i) => [i * 20, 0, 18, i * 20 + 18, 2, 20]);
  const footings = girders.map((g) => [g[0], -1, 6, g[0] + 3, 3, 10]);
  const lifts = girders.map((g) => ({ center: [(g[0] + g[3]) / 2, 1], topZ: 20, weightKg: 20_000, count: 1 }));
  const existing = [craneOf(60)].map((c) => ({ ...c, id: 'MC1' }));
  const { cranes, uncovered } = planMobileCranes(
    [...lifts, { center: [100, 1], topZ: 20, weightKg: 900_000, count: 1 }], [...girders, ...footings], footings, existing
  );
  assert.equal(uncovered, 1);
  assert.ok(cranes.length >= 2 && cranes.length <= 12, String(cranes.length));
  assert.ok(!cranes.some((c) => c.id === 'MC1'), 'ids in use are not repeated');
  assert.equal(new Set(cranes.map((c) => c.id)).size, cranes.length);
  for (const c of cranes) {
    assert.ok(c.maxRadiusM <= 60);
    assert.equal(c.base[2], 10, 'on the ground next to the foundations, not at the bottom of them');
    for (const b of [...girders, ...footings]) {
      assert.ok(c.base[0] < b[0] || c.base[0] > b[3] || c.base[1] < b[1] || c.base[1] > b[4], 'not inside anything');
    }
  }
  for (const l of lifts) assert.ok(cranes.some((c) => craneCanLift(c, l.center, l.topZ, l.weightKg)));
  assert.deepEqual(planMobileCranes([], [], [], []), { cranes: [], uncovered: 0 });
  assert.equal(groundLevelAt(0, 0, [], -3), -3);
});

await test('19. Suggested cranes pass the audit; the nearest one able to lift is used', async () => {
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcFooting', name: 'F', box: [0, 0, -2, 2, 2, 0] },
    { id: 2, type: 'IfcBeam', name: 'Heavy', box: [0, 0, 5, 12, 1, 7] },
    { id: 3, type: 'IfcBeam', name: 'Light', box: [30, 0, 5, 34, 0.4, 5.5] }
  ]);
  const steps = [step('F', '2026-01-01', '2026-01-06'), step('B', '2026-01-06', '2026-01-11')];
  const schedule = { version: '1.0', project_name: 'T', start_date: '2026-01-01', default_method: 'auto', steps };
  const stepMatches = { F: { m1: [1] }, B: { m1: [2, 3] } };
  const plan = await suggestMobileCranes({
    schedule, activeDate: '2026-01-01', stepMatches, ...scene, unscheduledMode: 'hide', kernel: noopKernel
  });
  assert.equal(plan.lifts, 2, 'the footing is poured');
  assert.equal(plan.uncovered, 0);
  const planned = await audit(scene, steps, stepMatches, { checkEquipment: true }, { schedule: { default_method: 'auto', site_equipment: plan.cranes } });
  assert.deepEqual(planned.issues.filter((i) => i.severity === 'error'), []);

  // A small crane beside the heavy beam does not hide the big one further away.
  const pair = { default_method: 'auto', site_equipment: [craneOf(60, [6, -8, 0]), craneOf(500, [6, -14, 0])] };
  const both = await audit(scene, steps, stepMatches, { checkEquipment: true }, { schedule: pair });
  assert.equal(both.issues.filter((i) => i.code === 'crane-overload').length, 0);
  const small = await audit(scene, steps, stepMatches, { checkEquipment: true }, { schedule: { ...pair, site_equipment: [pair.site_equipment[0]] } });
  assert.equal(small.issues.filter((i) => i.code === 'crane-overload').length, 1);

  const store = createSchedule4dStore();
  store.setSchedule({ ...schedule, steps });
  store.addEquipment(pair.site_equipment);
  assert.equal(store.getState().schedule.site_equipment.length, 2);
  store.undo();
  assert.equal((store.getState().schedule.site_equipment ?? []).length, 0, 'one undo removes them all');
});

await test('20. A mobile crane whose boom is too short for the radius and height together is reported', async () => {
  // 45 m out and 45 m up: each within the 100 t crane's limits, but the boom would need 64.4 m of its 60.
  const scene = makeModelAndTree([
    { id: 1, type: 'IfcBeam', name: 'Far and high', box: [44, -1, 44, 46, 1, 45] },
    { id: 2, type: 'IfcBeam', name: 'Within reach', box: [19, -1, 19, 21, 1, 20] }
  ]);
  const steps = [step('S', '2026-01-01', '2026-01-06')];
  const { issues } = await audit(scene, steps, { S: { m1: [1, 2] } }, { checkEquipment: true }, { schedule: { site_equipment: [craneOf(100)] } });
  const boom = issues.filter((i) => i.code === 'crane-boom-too-short');
  assert.deepEqual(boom.map((i) => [i.primaryElement.ref.expressId, i.severity]), [[1, 'error']]);
  assert.ok(Math.abs(boom[0].measuredM - 64.35) < 0.01, String(boom[0].measuredM));
  assert.equal(boom[0].limitM, 60);
  assert.match(formatConstructabilityIssueTitle(boom[0]), /100 t.*Far and high.*64/);
});

await test('21. An assigned crane that cannot serve is reported, never swapped for another', async () => {
  const scene = makeModelAndTree([{ id: 1, type: 'IfcBeam', name: 'B', box: [9, -1, 5, 11, 1, 6] }]);
  const mc1 = { ...craneOf(60), id: 'MC1', name: 'Crane one', activeFrom: '2026-06-01' };
  const mc2 = { ...craneOf(60), id: 'MC2', name: 'Crane two' };
  const pump = {
    id: 'CP1', name: 'Pump', kind: 'concrete-pump', pumpType: 'boom-truck', base: [0, 0, 0], verticalReachM: 30,
    horizontalReachM: 30, minReachM: 3, boomPivotHeightM: 3.5, hoseDropLengthM: 4, boomClearanceRadiusM: 0.45
  };
  const run = async (equipment_id) =>
    (await audit(
      scene, [step('S', '2026-01-01', '2026-01-06', { install: { method: 'precast', equipment_id } })],
      { S: { m1: [1] } }, { checkEquipment: true }, { schedule: { site_equipment: [mc1, mc2, pump] } }
    )).issues;
  for (const [id, name] of [['MC1', 'Crane one'], ['CP1', 'Pump'], ['GONE', 'GONE']]) {
    const issues = await run(id);
    assert.deepEqual(issues.map((i) => [i.code, i.severity, i.equipmentName]), [['assigned-equipment-unavailable', 'warning', name]]);
    assert.ok(formatConstructabilityIssueTitle(issues[0]).includes(name));
  }
  assert.deepEqual(await run('MC2'), [], 'the assigned crane works');
  assert.deepEqual(await run(undefined), [], 'with none assigned, the nearest active one is used');
});

console.log(`\nALL ${passed} constructability tests passed.`);
