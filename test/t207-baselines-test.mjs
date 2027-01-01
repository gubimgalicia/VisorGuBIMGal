// C8: several baselines, one of them active.
// Run: node --experimental-strip-types test/t207-baselines-test.mjs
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

const K = await import('../src/domain/schedule4d/tracking.ts');
const { resolveScheduleDates } = await import('../src/domain/schedule4d/schedule.ts');
const { isValidConstructionSchedule, MAX_BASELINES } = await import('../src/domain/schedule4d/types.ts');
const X = await import('../src/domain/schedule4d/exchange.ts');
const { newStepId } = await import('../src/ui/components/gantt/ganttLayout.ts');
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

const step = (id, days, over = {}) => ({
  id, name: id, phase: 'P', kind: 'construct', duration_days: days, start_date: '2026-01-05', end_date: '2026-01-06',
  depends_on: [], lag_days: 0, links: [], ifc_guids: [], ...over
});
const plan = (steps, extra = {}) =>
  resolveScheduleDates({ version: '1.0', project_name: 'x', start_date: '2026-01-05', steps, ...extra }).schedule;
const patched = (schedule, patch) =>
  resolveScheduleDates({ ...schedule, baseline: patch.baseline ?? undefined, baselines: patch.baselines ?? undefined }).schedule;
const summary = (s) => [s.baseline?.id, (s.baselines ?? []).map((b) => `${b.id} ${b.name}`)];
/** Three baselines, of 5, 6 and 7 days; the plan now takes 8. */
const three = () => {
  let s = plan([step('T1', 5), step('T2', 1)]);
  for (const days of [6, 7, 8]) {
    s = patched(s, K.addBaseline(s, '2026-01-02'));
    s = plan([{ ...s.steps[0], duration_days: days }, s.steps[1]], { baseline: s.baseline, baselines: s.baselines });
  }
  return s;
};
const variance = (s) => K.finishVariance(s.steps[0], s.baseline);

await test('the last baseline saved is the active one, and any other can be chosen', () => {
  const s = three();
  assert.deepEqual(summary(s), ['B3', ['B1 Línea base 1', 'B2 Línea base 2', 'B3 Línea base 3']]);
  assert.equal(variance(s), 1);
  const first = patched(s, K.selectBaseline(s, 'B1'));
  assert.equal(variance(first), 3);
  assert.deepEqual(first.baselines, s.baselines);
  assert.equal(K.trackingSummary(first).varianceDays, 3);
  assert.equal(K.selectBaseline(s, 'no'), null);
});

await test('renaming and replacing change the active one in both places; removing activates another', () => {
  const s = patched(three(), K.selectBaseline(three(), 'B2'));
  const named = patched(s, K.changeActiveBaseline(s, { name: '  Contract ' }));
  assert.deepEqual(summary(named), ['B2', ['B1 Línea base 1', 'B2 Contract', 'B3 Línea base 3']]);
  assert.equal(named.baseline.name, 'Contract');
  assert.equal(K.changeActiveBaseline(s, { name: '  ' }).baseline.name, 'Línea base 2', 'never without a name');

  const replaced = patched(named, K.changeActiveBaseline(named, { savedOn: '2026-02-01' }));
  assert.deepEqual([variance(replaced), replaced.baseline.saved_on, replaced.baseline.name], [0, '2026-02-01', 'Contract']);
  assert.equal(replaced.baselines[1], replaced.baseline);
  assert.equal(replaced.baselines[0], named.baselines[0]);

  const removed = patched(named, K.removeActiveBaseline(named));
  assert.deepEqual(summary(removed), ['B3', ['B1 Línea base 1', 'B3 Línea base 3']]);
  const added = patched(removed, K.addBaseline(removed, '2026-03-01'));
  assert.deepEqual(summary(added), ['B2', ['B1 Línea base 1', 'B3 Línea base 3', 'B2 Línea base 4']], 'no name twice');
  let left = added;
  for (let i = 0; i < 3; i++) left = patched(left, K.removeActiveBaseline(left));
  assert.deepEqual([left.baseline, left.baselines], [undefined, undefined]);
});

await test('eleven fit, and no more', () => {
  let s = plan([step('T1', 5)]);
  for (let i = 0; i < MAX_BASELINES; i++) s = patched(s, K.addBaseline(s, '2026-01-02'));
  assert.equal(s.baselines.length, 11);
  assert.equal(K.addBaseline(s, '2026-01-02'), null);
  assert.ok(isValidConstructionSchedule(s));
  assert.equal(isValidConstructionSchedule({ ...s, baselines: [...s.baselines, { ...s.baseline, id: 'B12' }] }), false);
  assert.equal(isValidConstructionSchedule({ ...s, baselines: [s.baseline, s.baseline] }), false);
});

await test('a plan from before opens as it was, and its baseline joins the list at the next change', () => {
  const old = plan([step('T1', 8)], { baseline: { saved_on: '2026-01-02', steps: { T1: { start_date: '2026-01-05', end_date: '2026-01-10', duration_days: 5 } } } });
  assert.deepEqual([Object.keys(old.baseline), old.baselines, variance(old)], [['saved_on', 'steps'], undefined, 3]);
  assert.deepEqual(K.baselinesOf(old).map((b) => [b.id, b.name]), [['B1', 'Línea base']]);
  const added = patched(old, K.addBaseline(old, '2026-02-01'));
  assert.deepEqual(summary(added), ['B2', ['B1 Línea base', 'B2 Línea base 2']]);
  assert.deepEqual(added.baselines[0].steps, old.baseline.steps);
  assert.deepEqual(K.removeActiveBaseline(old), { baseline: null, baselines: null });
});

await test('a new task takes no id of a task deleted from any baseline', () => {
  const s = three();
  const gone = { start_date: '2026-01-05', end_date: '2026-01-06', duration_days: 1 };
  s.baselines = [{ ...s.baselines[0], steps: { ...s.baselines[0].steps, T3: gone } }, ...s.baselines.slice(1)];
  assert.equal(newStepId(s.steps, K.everyBaselineStep(s)), 'T4');
});

await test('each change is one step to undo', () => {
  const store = createSchedule4dStore();
  const s = three();
  store.setSchedule(s);
  store.setTracking(K.selectBaseline(s, 'B1'));
  store.setTracking(K.removeActiveBaseline(store.getState().schedule));
  assert.deepEqual(summary(store.getState().schedule), ['B3', ['B2 Línea base 2', 'B3 Línea base 3']]);
  store.undo();
  assert.equal(summary(store.getState().schedule)[0], 'B1');
  store.undo();
  assert.deepEqual(store.getState().schedule, s);
  store.redo();
  assert.equal(variance(store.getState().schedule), 3);
});

await test('they survive JSON and the saved session', async () => {
  const s = patched(three(), K.selectBaseline(three(), 'B2'));
  const back = X.parseScheduleJson(X.serializeScheduleJson(s));
  assert.deepEqual([back.baseline, back.baselines], [s.baseline, s.baselines]);
  const session = createSessionPersistence(createMemorySessionBackend());
  await session.saveSchedule4d({ schedule: s, activeDate: '2026-01-05', visualPreset: 'status' });
  const saved = (await session.loadAll()).schedule4d.schedule;
  assert.deepEqual([saved.baseline, saved.baselines], [s.baseline, s.baselines]);
});

await test('MS Project: all of them go out and come back, the active one as number 0', () => {
  const s = patched(three(), K.selectBaseline(three(), 'B2'));
  const xml = X.exportMsProjectXml(s);
  assert.deepEqual([...xml.matchAll(/<Number>(\d+)<\/Number>/g)].map((m) => m[1]).join(), '0,1,2,0,1,2');
  const back = X.parseMsProjectXml(xml);
  assert.deepEqual(summary(back), ['B1', ['B1 Línea base', 'B2 Línea base 1', 'B3 Línea base 2']]);
  assert.deepEqual(back.baselines.map((b) => b.steps), ['B2', 'B1', 'B3'].map((id) => s.baselines.find((b) => b.id === id).steps));

  const one = plan([step('T1', 5)], { baseline: K.makeBaseline(plan([step('T1', 4)]), '2026-01-02') });
  const single = X.parseMsProjectXml(X.exportMsProjectXml(one));
  assert.deepEqual([single.baseline, single.baselines], [{ steps: one.baseline.steps }, undefined]);
});

await test('a file as another version: elements are compared only when the file knows them', async () => {
  const V = await import('../src/ui/components/gantt/planVersion.ts');
  const file = (name, text) => ({ name, arrayBuffer: async () => new TextEncoder().encode(text).buffer });
  const old = plan([step('T1', 5, { ifc_guids: ['g1'] }), step('T2', 1)]);
  const now = plan([step('T1', 5, { ifc_guids: ['g1', 'g2'] }), step('T2', 3)]);
  const json = await V.readPlanVersion(file('Old.JSON', X.serializeScheduleJson(old)));
  assert.equal(V.lacksElements(json), false);
  assert.deepEqual(V.compareWithVersion(json, now).changes.map((c) => [c.stepId, c.fields.join()]), [['T1', 'elements'], ['T2', 'finish,duration']]);
  assert.deepEqual(V.compareWithVersion(json, old), { changes: [], unchanged: 2, projectFinishDeltaDays: 0 });

  const unlinked = plan([step('T1', 5), step('T2', 1), step('GONE', 1)]);
  const before = await V.readPlanVersion(file('p.json', X.serializeScheduleJson(unlinked)));
  assert.ok(V.compareWithVersion(before, now).changes[0].fields.includes('elements'), 'linked since that version');
  const bare = await V.readPlanVersion(file('p.xml', X.exportMsProjectXml(unlinked)));
  assert.equal(V.lacksElements(bare), true);
  const res = V.compareWithVersion(bare, now);
  assert.deepEqual([res.changes.map((c) => [c.stepId, c.status]), res.unchanged], [[['T2', 'changed'], ['GONE', 'removed']], 1]);
  const xml = await V.readPlanVersion(file('p.xml', X.exportMsProjectXml(old)));
  assert.deepEqual(V.compareWithVersion(xml, old).changes, []);
  await assert.rejects(V.readPlanVersion(file('bad.json', 'no')));
});

console.log(`t207-baselines-test: ${passed} passed`);
