// The plan that the browser cannot store is told, in the state that both panels read, until a save works.
// Run: node --experimental-strip-types test/t241-plan-save-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, name) {
  for (let i = 0; i < 400; i++) {
    if (await what()) return;
    await wait(5);
  }
  assert.fail(`never: ${name}`);
}
const plan = (name) => ({
  version: '1.0', project_name: name, start_date: '2026-01-05',
  steps: [{ id: 'T1', name, phase: 'P', kind: 'construct', ifc_guids: [], start_date: '2026-01-05', end_date: '2026-01-06', duration_days: 1, depends_on: [], lag_days: 0 }]
});
const start = (backend) => {
  const stores = {
    views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: createWorkspaceStore(),
    schedule4d: createSchedule4dStore(), budget: createBudgetStore(async () => ({ ok: false, notBc3: false }))
  };
  const persistence = createSessionPersistence(backend);
  return { stores, persistence, stop: startSessionSync(persistence, stores, 5, null), notSaved: () => stores.schedule4d.getState().notSaved };
};
/** Memory, but with no room for the plan while `full`. */
const limited = () => {
  const memory = createMemorySessionBackend();
  const room = { full: true, delays: [] };
  const put = async (key, value) => {
    const delay = key === 'schedule4d' ? room.delays.shift() : undefined;
    const { full } = room;
    if (delay) await wait(delay);
    if (key === 'schedule4d' && full) throw new DOMException('full', 'QuotaExceededError');
    return memory.put(key, value);
  };
  return { backend: { ...memory, available: true, put }, room };
};

await test('saveSchedule4d says whether the plan was stored', async () => {
  const { backend, room } = limited();
  const persistence = createSessionPersistence(backend);
  assert.equal(await persistence.saveSchedule4d({ schedule: plan('a') }), false);
  room.full = false;
  assert.equal(await persistence.saveSchedule4d({ schedule: plan('a') }), true);
});

await test('a plan that is not stored is told, and no longer once a save works', async () => {
  const { backend, room } = limited();
  const s = start(backend);
  await wait(20);
  assert.equal(s.notSaved(), false);
  s.stores.schedule4d.setSchedule(plan('a'));
  await until(s.notSaved, 'told');
  // The notice is no change of the plan: it must not start another save, and so for ever.
  let saves = 0;
  const { put } = backend;
  backend.put = (key, value) => (key === 'schedule4d' && saves++, put(key, value));
  await wait(60);
  assert.equal(saves, 0);
  room.full = false;
  s.stores.schedule4d.setSchedule(plan('b'));
  await until(() => !s.notSaved(), 'taken away');
  s.stop();
});

await test('a slow save that fails late does not deny the later one that worked, nor the other way round', async () => {
  const { backend, room } = limited();
  const s = start(backend);
  await wait(20);
  room.delays = [80];
  s.stores.schedule4d.setSchedule(plan('slow'));
  await wait(20);
  room.full = false;
  s.stores.schedule4d.setSchedule(plan('quick'));
  await wait(120);
  assert.equal(s.notSaved(), false);
  room.delays = [80];
  s.stores.schedule4d.setSchedule(plan('slow and good'));
  await wait(20);
  room.full = true;
  s.stores.schedule4d.setSchedule(plan('quick and bad'));
  await wait(120);
  assert.equal(s.notSaved(), true);
  s.stop();
});

await test('taking the plan away does not hide that the old one is still stored', async () => {
  const { backend, room } = limited();
  room.full = false;
  const s = start(backend);
  await wait(20);
  s.stores.schedule4d.setSchedule(plan('a'));
  await until(async () => (await s.persistence.loadAll()).schedule4d?.schedule, 'stored');
  room.full = true;
  s.stores.schedule4d.setSchedule(null);
  await until(s.notSaved, 'told');
  s.stop();
});

await test('clearing the session leaves no notice', async () => {
  const { backend } = limited();
  const s = start(backend);
  await wait(20);
  s.stores.schedule4d.setSchedule(plan('a'));
  await until(s.notSaved, 'told');
  await clearSessionAndReset(s.persistence, s.stores);
  await wait(30);
  assert.equal(s.notSaved(), false);
  s.stop();
});

await test('a browser without storage tells it as soon as there is a plan', () => {
  const s = start(createMemorySessionBackend(false));
  assert.equal(s.notSaved(), false);
  s.stores.schedule4d.setSchedule(plan('a'));
  assert.equal(s.notSaved(), true);
  s.stop();
});

console.log(`t241: ${passed} passed`);
