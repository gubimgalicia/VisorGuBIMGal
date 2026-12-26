// Actions of the 4D schedule store: deleting, editing several tasks, equipment, matches and undo.
// Run: node --experimental-strip-types test/t204-schedule-store-test.mjs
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

const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { removeSteps } = await import('../src/ui/components/gantt/ganttBulk.ts');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

const link = (pred_id, lag_days = 0, type = 'FS') => ({ pred_id, type, lag_days });
const step = (id, over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date: '2026-01-05', end_date: '2026-01-10',
  depends_on: [], lag_days: 0, ifc_guids: [], ...over
});
const crane = (id) => ({ id, name: id, kind: 'mobile-crane', base: [0, 0, 0] });
const storeWith = (steps, over = {}) => {
  const store = createSchedule4dStore();
  store.hydrate({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...over });
  return store;
};
const plan = (store) => structuredClone(store.getState().schedule);
const byId = (store, id) => store.getState().schedule.steps.find((s) => s.id === id);
const report = { issues: [{ id: 'i1' }] };

test('deleting a task removes its links, dates its successors again and is undone in one go', () => {
  const planned = { start_date: '2026-01-05', end_date: '2026-01-10', duration_days: 5 };
  const store = storeWith(
    [step('A'), step('B', { links: [link('A')] }), step('C', { links: [link('A', 2), link('B', 1, 'SS')] }), step('D', { depends_on: ['A'] })],
    { baseline: { steps: { A: planned } } }
  );
  store.setSelectedStepId('A');
  store.setStepMatches({ A: { m: [1] }, B: { m: [2] } });
  const before = plan(store);
  store.removeStep('A');
  const after = plan(store);
  assert.deepEqual(after.steps.map((s) => s.id), ['B', 'C', 'D']);
  assert.deepEqual([byId(store, 'C').links, byId(store, 'C').depends_on, byId(store, 'C').lag_days], [[link('B', 1, 'SS')], ['B'], 1]);
  assert.deepEqual(byId(store, 'D').depends_on, []);
  assert.deepEqual(after.baseline, before.baseline, 'the baseline is what was planned');
  assert.equal(store.getState().selectedStepId, null);
  assert.deepEqual(store.getState().stepMatches, { B: { m: [2] } });
  // The planner deletes with its own function when several are selected.
  const bulk = storeWith(before.steps, { baseline: before.baseline });
  bulk.batchUpdateSteps(removeSteps(before.steps, new Set(['A'])));
  assert.deepEqual(plan(bulk).steps, after.steps);

  assert.ok(store.undo());
  assert.deepEqual(plan(store), before);
  assert.equal(store.getState().matchesStale, true, 'the elements of the restored task are looked up again');
  assert.ok(store.redo());
  assert.deepEqual(plan(store), after);
});

test('deleting what is no longer there changes nothing and keeps the redo', () => {
  const store = storeWith([step('A'), step('B', { links: [link('A')] })], { site_equipment: [crane('C1')] });
  store.upsertStep(step('A', { name: 'Renamed' }));
  store.undo();
  const state = store.getState();
  store.removeStep('gone');
  store.removeEquipment('gone');
  store.removeStepLink('B', 'gone');
  store.removeStepLink('gone', 'A');
  assert.equal(store.getState(), state);
  assert.equal(store.undo(), false, 'no empty steps to undo');
  assert.ok(store.redo());
  assert.equal(byId(store, 'A').name, 'Renamed');
});

test('an edit that changes nothing adds no step to undo and keeps the redo', () => {
  const calendar = { mode: 'workdays', holidays: ['2026-01-06'] };
  const store = storeWith([step('A'), step('B', { links: [link('A', 2)] })], {
    calendar, status_date: '2026-01-07', default_method: 'precast', site_equipment: [crane('C1')]
  });
  store.upsertStep(step('A', { name: 'Renamed' }));
  store.undo();
  const state = store.getState();
  for (const act of [
    (s) => s.addStepLink('B', link('A', 2)),
    (s) => s.addStepLink('gone', link('A')),
    (s) => s.addStepLink('B', link('gone')),
    (s) => s.setCalendar({ ...calendar }),
    (s) => s.setTracking({ status_date: '2026-01-07' }),
    (s) => s.setTracking({ baseline: null }),
    (s) => s.setDefaultMethod('precast'),
    (s) => s.upsertStep({ ...byId(s, 'B'), deadline: undefined }),
    (s) => s.batchUpdateSteps(plan(s).steps),
    (s) => s.upsertEquipment(crane('C1'))
  ]) {
    act(store);
    assert.equal(store.getState(), state, String(act));
  }
  assert.ok(store.redo());
  assert.equal(byId(store, 'A').name, 'Renamed');
  // Real changes still count, also one that only removes a field.
  store.setTracking({ status_date: null });
  store.addStepLink('B', link('A', 3));
  assert.ok(store.undo() && store.undo());
  assert.deepEqual([store.getState().schedule.status_date, byId(store, 'B').links], ['2026-01-07', [link('A', 2)]]);
});

test('several tasks change as one step to undo, without sharing objects with the caller', () => {
  const store = storeWith([step('A'), step('B', { links: [link('A')] }), step('C')]);
  store.setSelectedStepId('C');
  store.setActiveDate('2026-01-07');
  const before = plan(store);
  const next = [step('B', { links: [link('A')] }), step('A', { duration_days: 8 }), step('N')];
  store.batchUpdateSteps(next);
  assert.deepEqual(store.getState().schedule.steps.map((s) => [s.id, s.start_date, s.end_date]), [
    ['B', '2026-01-13', '2026-01-18'], ['A', '2026-01-05', '2026-01-13'], ['N', '2026-01-05', '2026-01-10']
  ]);
  assert.deepEqual([store.getState().selectedStepId, store.getState().activeDate], [null, '2026-01-07']);
  next[1].name = 'changed outside';
  assert.equal(byId(store, 'A').name, 'A');
  store.undo();
  assert.deepEqual(plan(store), before);
  assert.equal(store.getState().canUndo, false);

  const empty = createSchedule4dStore();
  empty.batchUpdateSteps([step('A', { start_date: '2026-03-02' })]);
  assert.equal(plan(empty).start_date, '2026-03-02', 'the first tasks make a plan');
  empty.undo();
  assert.equal(empty.getState().schedule, null);
});

test('deleting equipment frees its tasks and keeps the rest of their installation data', () => {
  const store = storeWith(
    [step('A', { install: { method: 'precast', equipment_id: 'C1', clearance_m: 0.2 } }), step('B', { install: { equipment_id: 'C2' } })],
    { site_equipment: [crane('C1'), crane('C2')] }
  );
  const before = plan(store);
  store.setPickingEquipmentId('C2');
  store.setConstructabilityReport(report);
  store.removeEquipment('C1');
  assert.deepEqual(plan(store).site_equipment.map((e) => e.id), ['C2']);
  assert.deepEqual(JSON.parse(JSON.stringify(byId(store, 'A').install)), { method: 'precast', clearance_m: 0.2 });
  assert.equal(byId(store, 'B').install.equipment_id, 'C2');
  assert.equal(store.getState().constructabilityReport, null, 'the audit counted on it');
  assert.equal(store.getState().pickingEquipmentId, 'C2');
  store.undo();
  assert.deepEqual(plan(store), before);
  store.removeEquipment('C2');
  assert.equal(store.getState().pickingEquipmentId, null);
});

test('picking a position ends when its equipment goes, whichever way', () => {
  const picking = () => {
    const store = storeWith([step('A')], { site_equipment: [crane('C1')] });
    store.upsertEquipment(crane('C2'));
    store.setPickingEquipmentId('C2');
    return store;
  };
  for (const act of [
    (s) => s.undo(),
    (s) => s.removeEquipment('C2'),
    (s) => s.setSchedule({ version: '1.0', project_name: 'other', start_date: '2026-01-05', steps: [] }),
    (s) => s.setSchedule(null),
    (s) => s.clearAll()
  ]) {
    const store = picking();
    act(store);
    assert.equal(store.getState().pickingEquipmentId, null, String(act));
  }
  const store = picking();
  store.upsertStep(step('A', { name: 'Other' }));
  assert.equal(store.getState().pickingEquipmentId, 'C2', 'other edits do not interrupt it');
});

test('hiding equipment is not an edit to undo, and keeps the audit', () => {
  const store = storeWith([step('A')], { site_equipment: [crane('C1'), crane('C2')] });
  const audit = { ...report };
  store.setConstructabilityReport(audit);
  const visible = () => plan(store).site_equipment.map((e) => e.visible !== false);
  store.toggleEquipmentVisibility('C1');
  assert.deepEqual(visible(), [false, true]);
  store.toggleEquipmentVisibility('C1');
  assert.deepEqual(visible(), [true, true]);
  assert.equal(store.getState().constructabilityReport, audit);
  assert.equal(store.getState().canUndo, false);
});

test('when the models change every match is resolved again, but the plan stays', () => {
  const store = storeWith([step('A')]);
  store.setStepMatches({ A: { m: [1] } });
  store.setConstructabilityReport(report);
  store.setInspectedIssue('i1');
  const { schedule, matchesVersion, matchesResetCount } = store.getState();
  store.clearMatches();
  const s = store.getState();
  assert.equal(s.schedule, schedule);
  assert.deepEqual([s.stepMatches, s.matchesStale, s.constructabilityReport, s.inspectedIssueId], [{}, true, null, null]);
  assert.deepEqual([s.matchesVersion, s.matchesResetCount], [matchesVersion + 1, matchesResetCount + 1]);
  const empty = createSchedule4dStore();
  empty.clearMatches();
  assert.equal(empty.getState().matchesStale, false, 'nothing to look up without a plan');
});

test('any run of edits can be undone and redone, up to 50', () => {
  let seed = 11;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    const store = storeWith(['A', 'B', 'C', 'D'].map((id) => step(id)), { site_equipment: [crane('C1')] });
    const seen = [plan(store)];
    for (let i = 0; i < 12; i++) {
      const steps = store.getState().schedule.steps;
      const id = steps[rnd(steps.length)]?.id ?? 'A';
      const other = steps[rnd(steps.length)]?.id ?? 'A';
      const state = store.getState();
      [
        () => store.removeStep(id),
        () => store.upsertStep(step(`N${i}`, { links: [link(id)] })),
        () => store.batchUpdateSteps(steps.map((s) => ({ ...s, duration_days: 1 + rnd(9) }))),
        () => store.addStepLink(id, link(other, rnd(3))),
        () => store.removeStepLink(id, other),
        () => store.upsertEquipment(crane(`E${i}`)),
        () => store.removeEquipment(store.getState().schedule.site_equipment.at(-1)?.id ?? 'none'),
        () => store.setTracking({ status_date: `2026-01-${10 + rnd(15)}` })
      ][rnd(8)]();
      if (store.getState() !== state) seen.push(plan(store));
    }
    for (let i = seen.length - 2; i >= 0; i--) {
      assert.ok(store.undo());
      assert.deepEqual(plan(store), seen[i], `round ${round}, undo to ${i}`);
    }
    assert.deepEqual([store.undo(), store.getState().canUndo], [false, false]);
    for (let i = 1; i < seen.length; i++) {
      assert.ok(store.redo());
      assert.deepEqual(plan(store), seen[i], `round ${round}, redo to ${i}`);
    }
    assert.deepEqual([store.redo(), store.getState().canRedo], [false, false]);
  }
  const store = storeWith([step('A')]);
  for (let i = 1; i <= 60; i++) store.upsertStep(step('A', { name: `n${i}` }));
  let undone = 0;
  while (store.undo()) undone++;
  assert.deepEqual([undone, byId(store, 'A').name], [50, 'n10']);
});

console.log(`t204-schedule-store-test: ${passed} passed`);
