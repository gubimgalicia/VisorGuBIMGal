// C7: durations calculated from the quantities of the model.
// Run: node --experimental-strip-types test/t206-quantity-duration-test.mjs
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

const D = await import('../src/domain/schedule4d/quantityDuration.ts');
const { resolveScheduleDates, stepBindingKey } = await import('../src/domain/schedule4d/schedule.ts');
const { isValidStepProduction } = await import('../src/domain/schedule4d/types.ts');
const X = await import('../src/domain/schedule4d/exchange.ts');
const B = await import('../src/ui/components/gantt/ganttBulk.ts');
const { rescheduleStep } = await import('../src/ui/components/gantt/ganttLayout.ts');
const { measureSteps } = await import('../src/ui/viewer/stepQuantities.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');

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

const prod = (over = {}) => ({ measure: 'volume', rate_per_day: 10, crews: 1, quantity: 40, ...over });
const step = (id, over = {}) => ({
  id, name: `Task ${id}`, phase: 'P', kind: 'construct', duration_days: 4, start_date: '2026-01-05', end_date: '2026-01-09',
  depends_on: [], lag_days: 0, links: [], ifc_guids: [], ...over
});
const plan = (steps, extra = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...extra }).schedule;
const measured = (steps, value, extra = {}) =>
  Object.fromEntries(steps.map((s) => {
    const q = { value, counted: 2, unusable: 0, doubtful: 0, ...extra };
    return [s.id, { binding: stepBindingKey(s), quantities: { volume: q, area: q, length: q, count: q } }];
  }));

await test('the duration is the whole days that the crews need, one at least', () => {
  const days = (over) => D.durationFromQuantity(prod(over));
  assert.equal(days({ quantity: 184.2, rate_per_day: 25, crews: 2 }), 4);
  assert.equal(days({ quantity: 200, rate_per_day: 25, crews: 2 }), 4);
  assert.equal(days({ quantity: 200.1, rate_per_day: 25, crews: 2 }), 5);
  assert.equal(days({ quantity: 0.2 }), 1);
  assert.equal(days({ quantity: 1.1, rate_per_day: 0.1 }), 11, 'no extra day from binary fractions');
  for (const bad of [{ quantity: 0 }, { quantity: NaN }, { quantity: Infinity }, { rate_per_day: 0 }, { rate_per_day: -1 }, { crews: 0 }]) {
    assert.equal(days(bad), null, JSON.stringify(bad));
  }
});

await test('a tally leaves out what has no usable quantity, and says how many', () => {
  const q = D.tallyQuantities(4, [
    { volume: 2, area: 5, length: 3 },
    { volume: 3.0004, doubtfulVolume: true },
    { area: 0 }
  ]);
  assert.deepEqual(q.volume, { value: 5, counted: 2, unusable: 2, doubtful: 1 });
  assert.deepEqual(q.area, { value: 5, counted: 1, unusable: 3, doubtful: 0 });
  assert.deepEqual(q.length, { value: 3, counted: 1, unusable: 3, doubtful: 0 });
  assert.deepEqual(q.count, { value: 4, counted: 4, unusable: 0, doubtful: 0 });
});

// ---------------------------------------------------------------------------

/** Box with its triangles facing outwards; without its last triangle it is open. */
function box(x, y, z, open = false) {
  const p = [[0, 0, 0], [x, 0, 0], [x, y, 0], [0, y, 0], [0, 0, z], [x, 0, z], [x, y, z], [0, y, z]];
  const idx = [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7];
  return { positions: new Float64Array(p.flat()), indices: new Uint32Array(open ? idx.slice(0, -3) : idx) };
}
const qto = (...q) => [{ name: 'Qto', properties: q.map(([name, value, unit]) => ({ kind: 'quantity', name, value, unit })) }];
const ELEMENTS = {
  1: { mesh: box(1, 1, 2), psets: [] }, // closed, nothing declared: 2 m³
  2: { mesh: box(2, 2, 2), psets: qto(['NetVolume', 10, 'm³'], ['Length', 2, 'm'], ['NetSideArea', 4, 'm²']) }, // 8 m³ in 3D
  3: { mesh: box(1, 1, 1), psets: qto(['NetVolume', 1000, 'm³'], ['Length', 1000, 'm'], ['NetArea', 1000, 'm²']) }, // wrong units
  4: { mesh: box(1, 1, 1, true), psets: qto(['Height', 3, 'm']) }, // open; a height is not a length
  5: { mesh: null, psets: [] }
};
const model = (id, visible) => ({ id, fileName: `${id}.ifc`, status: 'ready', visible });
const tree = (ids) => ({
  root: { expressId: 900, type: 'IfcProject', children: [], elements: ids.map((expressId) => ({ expressId, type: 'IfcWall', via: 'contains' })) },
  unassigned: []
});
function fakeModel() {
  const read = [];
  return {
    read,
    models: [model('m1', true), model('m2', false)],
    spatialTrees: { m1: tree([1, 2, 3, 4, 5]), m2: tree([1]) },
    kernel: {
      async getElementDetails({ expressId }) {
        return { expressId, propertySets: ELEMENTS[expressId].psets };
      },
      async elementMesh(modelId, expressId) {
        read.push(`${modelId}:${expressId}`);
        return ELEMENTS[expressId].mesh;
      }
    }
  };
}

await test('measuring: each quantity by its own rules, hidden models too, shared elements once', async () => {
  const m = fakeModel();
  const out = await measureSteps({
    ...m,
    stepIds: ['A', 'B', 'none'],
    stepMatches: { A: { m1: [1, 2, 3, 4, 5] }, B: { m1: [1], m2: [1], gone: [7] } }
  });
  // 2 from the shape, 10 declared though the shape says 8, and 1 from the shape as 1000 is absurd.
  assert.deepEqual(out.A.volume, { value: 13, counted: 3, unusable: 2, doubtful: 2 });
  // The surface of the mesh is no area to work on, nor is what goes with a rejected volume.
  assert.deepEqual(out.A.area, { value: 4, counted: 1, unusable: 4, doubtful: 0 });
  assert.deepEqual(out.A.length, { value: 2, counted: 1, unusable: 4, doubtful: 0 });
  assert.equal(out.A.count.value, 5);
  assert.deepEqual(out.B.volume, { value: 4, counted: 2, unusable: 0, doubtful: 0 }, 'the hidden model counts');
  assert.deepEqual(out.none.count, { value: 0, counted: 0, unusable: 0, doubtful: 0 });
  assert.equal(m.read.length, 6);
  assert.equal(new Set(m.read).size, 6);
});

await test('measuring stops when it is cancelled', async () => {
  const run = new AbortController();
  run.abort();
  await assert.rejects(measureSteps({ ...fakeModel(), stepIds: ['A'], stepMatches: { A: { m1: [1] } }, signal: run.signal }), { name: 'AbortError' });
});

// ---------------------------------------------------------------------------

await test('the review tells what changes, what stays, what is held and what has no quantity', () => {
  const steps = plan([
    step('change', { production: prod() }),
    step('same', { production: prod({ quantity: 60 }), duration_days: 6 }),
    step('rate', { production: prod({ quantity: 60 }), duration_days: 2 }),
    step('hand', { production: prod({ manual_duration: true }) }),
    step('kept', { production: prod({ quantity: 60, manual_duration: true }) }),
    step('milestone', { production: prod(), duration_days: 0 }),
    step('started', { production: prod(), actual_start: '2026-01-05', percent_complete: 10 }),
    step('missing', { production: prod() }),
    step('plain')
  ]).steps;
  const found = measured(steps.filter((s) => s.id !== 'missing'), 60);
  const byId = Object.fromEntries(D.reviewDurations(steps, found, stepBindingKey).map((r) => [r.stepId, r]));
  assert.deepEqual(
    Object.fromEntries(Object.entries(byId).map(([id, r]) => [id, r.status])),
    { change: 'change', same: 'same', rate: 'change', hand: 'change', kept: 'same', milestone: 'held', started: 'held', missing: 'unmeasured' }
  );
  assert.deepEqual([byId.change.oldQuantity, byId.change.newQuantity, byId.change.oldDays, byId.change.newDays], [40, 60, 4, 6]);
  assert.equal(byId.hand.manual, true);

  // Another element was linked after measuring: that quantity is no longer the task's.
  const linked = steps.map((s) => ({ ...s, ifc_guids: ['new'] }));
  assert.ok(D.reviewDurations(linked, found, stepBindingKey).every((r) => r.status === 'unmeasured'));
  // A task named like a member of every object has no measurement either.
  assert.equal(D.reviewDurations([step('constructor', { production: prod() })], {}, stepBindingKey)[0].status, 'unmeasured');
  assert.equal(D.reviewDurations(steps, measured(steps, 0, { counted: 0 }), stepBindingKey)[0].status, 'unmeasured');
});

await test('applying changes only the chosen tasks, moves what follows, and is one step to undo', () => {
  const store = createSchedule4dStore();
  const link = (pred_id) => [{ pred_id, type: 'FS', lag_days: 0 }];
  store.setSchedule(plan([
    step('A', { production: prod() }),
    step('B', { production: prod({ manual_duration: true }), links: link('A') }),
    step('C', { production: prod(), links: link('B') }),
    step('S', { production: prod(), actual_start: '2026-01-05', percent_complete: 10 })
  ]));
  const before = store.getState().schedule;
  const reviews = D.reviewDurations(before.steps, measured(before.steps, 60), stepBindingKey);
  store.batchUpdateSteps(B.applyDurations(before, reviews, new Set(['A', 'B', 'S'])));
  const after = Object.fromEntries(store.getState().schedule.steps.map((s) => [s.id, s]));
  assert.deepEqual([after.A.duration_days, after.A.production], [6, prod({ quantity: 60 })]);
  assert.deepEqual([after.B.duration_days, after.B.production], [6, prod({ quantity: 60 })], 'no longer by hand');
  assert.equal(after.B.constraint, undefined);
  assert.deepEqual([after.C.duration_days, after.C.production], [4, prod()]);
  assert.equal(after.C.start_date, '2026-01-17');
  assert.deepEqual([after.S.duration_days, after.S.production], [4, prod()], 'started');
  store.undo();
  assert.deepEqual(store.getState().schedule, before);
});

await test('a duration written by hand is remembered as such; the calculated one is not', () => {
  const s = plan([step('A', { production: prod() })]).steps[0];
  const longer = rescheduleStep(s, s.start_date, 9);
  assert.equal(longer.production.manual_duration, true);
  assert.deepEqual(rescheduleStep(longer, s.start_date, 4).production, prod());
  assert.deepEqual(rescheduleStep(s, '2026-02-02', 4).production, prod(), 'a move is not a new duration');
  const p = plan([s]);
  assert.equal(B.changeSteps(p, new Set(['A']), { field: 'duration', value: 9 }).steps[0].production.manual_duration, true);
});

await test('an output for several tasks changes no duration, and keeps a quantity in the same units', () => {
  const p = plan([step('A', { production: prod({ manual_duration: true }) }), step('B')]);
  const set = (measure) => B.changeSteps(p, new Set(['A', 'B']), { field: 'production', value: { measure, rate_per_day: 5, crews: 2 } }).steps;
  assert.deepEqual(set('volume').map((s) => [s.duration_days, s.production]), [
    [4, { measure: 'volume', rate_per_day: 5, crews: 2, quantity: 40 }],
    [4, { measure: 'volume', rate_per_day: 5, crews: 2, quantity: 0 }]
  ]);
  assert.equal(set('area')[0].production.quantity, 0);
});

await test('the output survives JSON, copy and paste and the saved session; other formats carry the duration', async () => {
  const p = plan([step('A', { production: prod({ manual_duration: true }) })]);
  assert.deepEqual(X.parseScheduleJson(X.serializeScheduleJson(p)).steps[0].production, p.steps[0].production);
  const copied = B.tasksFromClipboard(B.tasksToClipboard(p.steps, new Set(['A'])).tasks);
  assert.deepEqual(B.pasteSteps(p.steps, copied, new Set(), new Set()).steps[1].production, p.steps[0].production);
  for (const back of [X.parseScheduleCsv(X.exportScheduleCsv(p)), X.parseMsProjectXml(X.exportMsProjectXml(p))]) {
    assert.deepEqual([back.steps[0].duration_days, back.steps[0].production], [4, undefined]);
  }
  const session = createSessionPersistence(createMemorySessionBackend());
  await session.saveSchedule4d({ schedule: p, activeDate: '2026-01-05', visualPreset: 'status' });
  assert.deepEqual((await session.loadAll()).schedule4d.schedule.steps[0].production, p.steps[0].production);
});

await test('an invalid output is refused, and costs a file only the output', () => {
  assert.ok(isValidStepProduction(prod({ quantity: 0 })));
  for (const bad of [null, {}, prod({ measure: 'weight' }), prod({ rate_per_day: 0 }), prod({ crews: -1 }), prod({ quantity: -1 }), prod({ quantity: '4' }), prod({ manual_duration: 'yes' })]) {
    assert.equal(isValidStepProduction(bad), false, JSON.stringify(bad));
  }
  const json = JSON.stringify({ steps: [{ ...step('A'), production: prod({ rate_per_day: 0 }) }] });
  assert.equal(X.parseScheduleJson(json).steps[0].production, undefined);
});

console.log(`t206-quantity-duration-test: ${passed} passed`);
