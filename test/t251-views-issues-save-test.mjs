// The saved views, BCF issues, selection sets and clash rules that the browser cannot store are told until a save works, as the plan is.
// Run: node --experimental-strip-types test/t251-views-issues-save-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createSelectionSetsStore } = await import('../src/ui/stores/selectionSetsStore.ts');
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
const view = (id) => ({
  id, name: id, camera: { target: [0, 0, 0], distance: 1, azimuth: 0, elevation: 0 }, hiddenModelIds: [], displayRule: {}, section: {}
});
const topic = (guid) => ({
  guid, title: guid, topicType: 'Issue', topicStatus: 'Open', creationDate: '2026-01-05T00:00:00Z', creationAuthor: 'a',
  referenceLinks: [], labels: [], documentReferences: [], relatedTopics: [], comments: [], files: [], viewpoints: []
});
const KINDS = {
  views: { add: (s, id) => s.views.addView(view(id)), empty: (s) => s.views.getState().savedViews.forEach((v) => s.views.deleteView(v.id)), count: (l) => l.views?.savedViews.length ?? 0 },
  bcf: {
    add: (s, id) => s.bcf.addPendingTopic(topic(id)),
    empty: (s) => s.bcf.updateProject((p) => ({ ...p, topics: [] })),
    count: (l) => l.bcf?.project.topics.length ?? 0
  },
  selectionSets: {
    add: (s, id) => s.selectionSets.addSet({ name: id, logic: 'all', criteria: [{ kind: 'class', value: 'IfcWall' }] }),
    empty: (s) => s.selectionSets.getState().sets.forEach((set) => s.selectionSets.removeSet(set.id)),
    count: (l) => l.selectionSets?.sets.length ?? 0
  },
  // The rules are always there: each "one more" is a change of them, and "empty" is as they come.
  clash: {
    add: (s) => s.clash.setRulePrefs({ classA: `${s.clash.getState().classA}x` }),
    empty: (s) => s.clash.setRulePrefs({ classA: '' }),
    count: (l) => l.clash?.classA.length ?? 0
  }
};
const start = (backend) => {
  const stores = { views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), selectionSets: createSelectionSetsStore(), workspace: createWorkspaceStore() };
  const persistence = createSessionPersistence(backend);
  return { stores, persistence, stop: startSessionSync(persistence, stores, 5, null), told: (key) => stores[key].getState().notSaved };
};
/** Memory without room for `key` while `full`. */
const limited = (key) => {
  const memory = createMemorySessionBackend();
  const room = { full: true, delays: [], saves: 0, last: null };
  const put = async (k, value) => {
    if (k !== key) return memory.put(k, value);
    room.saves++;
    room.last = value;
    const { full } = room;
    const delay = room.delays.shift();
    if (delay) await wait(delay);
    if (full) throw new DOMException('full', 'QuotaExceededError');
    return memory.put(k, value);
  };
  return { backend: { ...memory, available: true, put }, room };
};

for (const [key, { add, empty, count }] of Object.entries(KINDS)) {
  const others = Object.keys(KINDS).filter((k) => k !== key);

  await test(`${key}: told when there is no room, only there, and no longer once a save works`, async () => {
    const { backend, room } = limited(key);
    const s = start(backend);
    await wait(20);
    assert.equal(s.told(key), false);
    add(s.stores, 'a');
    await until(() => s.told(key), 'told');
    assert.deepEqual(others.filter(s.told), []);
    // The notice is no change: it must not start another save, and so for ever.
    const { saves } = room;
    await wait(60);
    assert.equal(room.saves, saves);
    assert.equal('notSaved' in room.last.data, false);
    // Still so while the next change is on its way.
    add(s.stores, 'b');
    assert.equal(s.told(key), true);
    room.full = false;
    add(s.stores, 'c');
    await until(() => !s.told(key), 'taken away');
    assert.equal(count(await s.persistence.loadAll()), 3);
    s.stop();
  });

  await test(`${key}: a slow save that ends late says nothing of the later one`, async () => {
    const { backend, room } = limited(key);
    const s = start(backend);
    await wait(20);
    room.delays = [80];
    add(s.stores, 'slow');
    await wait(20);
    room.full = false;
    add(s.stores, 'quick');
    await wait(120);
    assert.equal(s.told(key), false);
    room.delays = [80];
    add(s.stores, 'slow and good');
    await wait(20);
    room.full = true;
    add(s.stores, 'quick and bad');
    await wait(120);
    assert.equal(s.told(key), true);
    s.stop();
  });

  await test(`${key}: opening the session again brings them, writes nothing and tells nothing`, async () => {
    const { backend, room } = limited(key);
    room.full = false;
    const first = start(backend);
    await wait(20);
    add(first.stores, 'a');
    await until(async () => count(await first.persistence.loadAll()) === 1, 'stored');
    first.stop();
    await wait(20);
    const { saves } = room;
    const again = start(backend);
    await wait(60);
    assert.equal(count(await again.persistence.loadAll()), 1);
    assert.equal(room.saves, saves);
    assert.equal(again.told(key), false);
    again.stop();
  });

  await test(`${key}: clearing the session leaves no notice`, async () => {
    const { backend } = limited(key);
    const s = start(backend);
    await wait(20);
    add(s.stores, 'a');
    await until(() => s.told(key), 'told');
    await clearSessionAndReset(s.persistence, s.stores);
    await wait(30);
    assert.equal(s.told(key), false);
    s.stop();
  });

  await test(`${key}: a browser without storage tells it as soon as there is one, and not when there is none`, () => {
    const s = start(createMemorySessionBackend(false));
    assert.equal(s.told(key), false);
    add(s.stores, 'a');
    assert.equal(s.told(key), true);
    assert.deepEqual(others.filter(s.told), []);
    empty(s.stores);
    assert.equal(s.told(key), false);
    s.stop();
  });
}

await test('choosing another set, or a rule as it was, stores nothing', async () => {
  const { backend, room } = limited('selectionSets');
  room.full = false;
  const s = start(backend);
  await wait(20);
  KINDS.selectionSets.add(s.stores, 'a');
  KINDS.selectionSets.add(s.stores, 'b');
  await until(() => room.saves === 1, 'stored');
  s.stores.selectionSets.setActiveSetId(s.stores.selectionSets.getState().sets[0].id);
  s.stores.clash.setRulePrefs({ classA: '' });
  await wait(40);
  assert.equal(room.saves, 1);
  assert.equal((await s.persistence.loadAll()).clash, null);
  s.stop();
});

console.log(`t251: ${passed} passed`);
