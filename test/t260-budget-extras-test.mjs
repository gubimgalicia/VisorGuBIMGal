// What a BC3 has no place for (`budgetExtras.ts`): it follows its items, it is undone, and it is not lost on
// closing, reloading, in other tabs or in the window. Run: node --experimental-strip-types test/t260-budget-extras-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { applyPatch, diffBudgets } = await import('../src/domain/cost/budgetPatch.ts');
const { clipOf } = await import('../src/domain/cost/editBudget.ts');
const X = await import('../src/domain/cost/budgetExtras.ts');
const F = await import('../src/domain/cost/extrasFile.ts');
const { writeZip } = await import('../src/domain/archive/zipArchive.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createBudgetFiles } = await import('../src/ui/components/cost/budgetFiles.ts');
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');
const B = await import('../src/ui/components/cost/budgetBridge.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));
async function until(what, name) {
  for (let i = 0; i < 400; i++) {
    if (await what()) return;
    await wait(5);
  }
  assert.fail(`never: ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const bc3 = (title = 'Obra', items = 'P\\1\\100\\Q\\1\\50\\') =>
  latin(
    `~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||${title}|0|~D|R##|A#\\1\\1\\B#\\1\\1\\|` +
      `~C|A#||a|~D|A#|${items}|~C|B#||b|~D|B#|S\\1\\10\\|~C|S|ud|Puerta|200|` +
      ['~C|P|m2|Suelo|10|', '~C|Q|m|Rodapie|4|', '~C|X|m|Otra|4|'].filter((c) => items.includes(`${c[3]}\\`)).join('')
  );
const file = (...args) => new File([bc3(...args)], 'a.bc3');
const reader = async (bytes, charset) => readBudget(bytes, charset);
const opened = async (...args) => {
  const store = createBudgetStore(reader);
  await store.open(file(...args));
  return store;
};
const costs = (store) => ({ ...store.getState().read.budget.extras?.costs });
const set = (store, rows) => store.edit({ do: 'extras', rows: Object.entries(rows).map(([key, value]) => ['costs', key, value]) });

await test('a row is written, undone and done again, and the money of the budget is the same object', async () => {
  const s = await opened();
  const { amounts } = s.getState().read;
  assert.equal(set(s, { P: 7, Q: 3 }), null);
  assert.deepEqual(costs(s), { P: 7, Q: 3 });
  assert.equal(s.getState().read.amounts, amounts);
  assert.equal(set(s, { P: 7 }), null);
  assert.equal(s.getState().past.length, 1, 'the same cost is no change');
  set(s, { P: null });
  assert.deepEqual(costs(s), { Q: 3 });
  s.undoEdit();
  assert.deepEqual(costs(s), { P: 7, Q: 3 });
  s.undoEdit();
  assert.equal('extras' in s.getState().read.budget, false);
  s.redoEdit();
  assert.deepEqual(costs(s), { P: 7, Q: 3 });
});

await test('what is no cost, or is of nothing, is refused and changes nothing', async () => {
  const s = await opened();
  assert.equal(set(s, { P: NaN }), 'badNumber');
  assert.equal(set(s, { P: 'x' }), 'badNumber');
  assert.equal(set(s, { P: 5, NADA: 7 }), 'notFound');
  assert.equal(s.edit({ do: 'extras', rows: [['constructor', 'P', 1]] }), 'notFound');
  assert.equal(s.getState().revision, null);
});

await test('it follows a new code, goes with what is deleted and comes back on undoing', async () => {
  const s = await opened();
  set(s, { P: 7, Q: 3, S: 90 });
  s.edit({ do: 'code', key: 'P', code: 'NUEVA' });
  assert.deepEqual(costs(s), { NUEVA: 7, Q: 3, S: 90 });
  s.edit({ do: 'code', key: 'A', code: 'C01' });
  assert.deepEqual(costs(s), { NUEVA: 7, Q: 3, S: 90 }, 'the chapter is not the item');
  s.edit({ do: 'delete', ids: ['C01'] });
  assert.deepEqual(costs(s), { S: 90 });
  // Another item with the code of one that went away has nothing of it.
  s.edit({ do: 'add', parent: 'B', at: 0, chapter: false, code: 'Q', price: 1, quantity: 1 });
  assert.deepEqual(costs(s), { S: 90 });
  for (let i = 0; i < 4; i++) s.undoEdit();
  assert.deepEqual(costs(s), { P: 7, Q: 3, S: 90 });
  // One that is moved is the same.
  s.edit({ do: 'move', ids: ['A/P'], parent: 'B', at: 0 });
  assert.equal(costs(s).P, 7);
});

await test('a copy has the cost of its original, and one of another code has none', async () => {
  const s = await opened();
  set(s, { P: 7 });
  s.edit({ do: 'duplicate', ids: ['A/P'] });
  const copy = s.getState().read.budget.root.children[0].children[1];
  assert.equal(costs(s)[copy.concept], 7);
  assert.equal(s.getState().past.length, 2, 'a single step');
  const other = await opened('Otra', 'X\\1\\1\\');
  const { budget } = s.getState().read;
  other.edit({ do: 'insert', parent: 'B', at: 0, clip: clipOf(budget, ['A/P', 'A/Q']) });
  assert.deepEqual(costs(other), { P: 7 });
  // What is here already has its own, or none.
  const fourth = await opened();
  fourth.edit({ do: 'insert', parent: 'B', at: 0, clip: clipOf(budget, ['A/P']) });
  assert.deepEqual(costs(fourth), {});
  // Theirs does not take the place of ours.
  const third = await opened();
  set(third, { P: 5 });
  third.edit({ do: 'insert', parent: 'B', at: 0, clip: clipOf(budget, ['A/P']), conflict: 'keep' });
  assert.deepEqual(costs(third), { P: 5 });
});

await test('rows that name items inside, or are of an item, follow them too', () => {
  const extras = { costs: { P: 1, __proto__x: 2 } };
  assert.equal(X.followedExtras(extras, { item: (i) => i, concept: (k) => k }), extras, 'the same object');
  assert.deepEqual(X.followedExtras({ costs: { P: 1, Q: 2 } }, { item: (i) => i, concept: (k) => ({ P: 'Q', Q: 'P' })[k] }), { costs: { Q: 1, P: 2 } }, 'two that change places');
  const proto = X.withRows(undefined, [['costs', '__proto__', 4]]);
  assert.equal(X.extraOf({ extras: proto }, 'costs', '__proto__'), 4);
  assert.equal(X.extraOf({ extras: proto }, 'costs', 'constructor'), undefined);
  assert.equal(X.withRows(proto, [['costs', '__proto__', null]]), undefined);
});

await test('a cost is no reason to save the BC3 again, nor a price to save the costs', async () => {
  const s = await opened();
  const state = () => {
    const { revision, saved, dataSaved } = s.getState();
    return [revision === saved, revision === dataSaved];
  };
  set(s, { P: 7 });
  assert.deepEqual(state(), [true, false]);
  s.markDataSaved(s.getState().revision);
  s.edit({ do: 'price', id: 'A/P', price: 12 });
  assert.deepEqual(state(), [false, true]);
  s.markSaved(s.getState().revision);
  set(s, { P: 8 });
  assert.deepEqual(state(), [true, false]);
  s.undoEdit();
  assert.deepEqual(state(), [true, true]);
  s.undoEdit();
  assert.deepEqual(state(), [false, true]);
});

await test('the BC3 is the same file with costs or without them', async () => {
  const s = await opened();
  s.edit({ do: 'price', id: 'A/P', price: 12 });
  const without = saveBudget(bc3(), null, s.draft().patch);
  set(s, { P: 7 });
  const withThem = saveBudget(bc3(), null, structuredClone(s.draft().patch));
  assert.deepEqual(withThem.bytes, without.bytes);
  assert.deepEqual([withThem.different, withThem.pem], [[], null]);
});

await test('closing, or another file, does not take away costs that no file has', async () => {
  const s = await opened();
  set(s, { P: 7 });
  s.close();
  s.undo();
  assert.deepEqual(costs(s), { P: 7 });
  await s.open(file('Otra obra'));
  assert.deepEqual(costs(s), {});
  s.undo();
  assert.deepEqual(costs(s), { P: 7 });
  // Those that are in a file need no way back.
  s.markDataSaved(s.getState().revision);
  s.dismissUndo();
  s.close();
  assert.equal(s.getState().undo, null);
});

await test('another version of the same budget goes on with them, and says what does not fit', async () => {
  const s = await opened();
  set(s, { P: 7, Q: 3 });
  s.markDataSaved(s.getState().revision);
  await s.open(file('Obra', 'P\\1\\120\\'));
  assert.deepEqual(costs(s), { P: 7 });
  const { replaced, revision, saved, dataSaved } = s.getState();
  assert.deepEqual([replaced.kept, replaced.dataLeft], [true, 1]);
  assert.equal(revision, saved, 'the BC3 has nothing to be saved');
  assert.notEqual(revision, dataSaved, 'the file has one more than here');
  s.edit({ do: 'price', id: 'A/P', price: 11 });
  s.undoEdit();
  assert.deepEqual(costs(s), { P: 7 }, 'undoing goes back to that and no further');
  s.undo();
  assert.deepEqual(costs(s), { P: 7, Q: 3 });
});

function channels() {
  const tabs = new Set();
  return () => {
    const me = { hear: null };
    tabs.add(me);
    return {
      post(message) {
        const copy = structuredClone(message);
        for (const other of tabs) if (other !== me) setTimeout(() => tabs.has(other) && other.hear?.(copy), 0);
      },
      listen: (hear) => (me.hear = hear),
      close: () => tabs.delete(me)
    };
  };
}
async function tab(backend, channel) {
  const budget = createBudgetStore(reader);
  const persistence = createSessionPersistence(backend);
  const stop = startSessionSync(persistence, { views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: createWorkspaceStore(), budget }, 5, channel);
  await wait(20);
  return { budget, stop, persistence, now: budget.getState };
}

await test('the session brings them back, and still says whether some file has them', async () => {
  const backend = createMemorySessionBackend();
  const a = await tab(backend, null);
  await a.budget.open(file());
  set(a.budget, { P: 7 });
  a.budget.edit({ do: 'code', key: 'P', code: 'P2' });
  const stored = async () => (await a.persistence.loadBudget())?.draft;
  await until(async () => (await stored())?.revision === a.now().revision, 'stored');
  // Only that they are in a file: it has to be stored too.
  a.budget.markDataSaved(a.now().revision);
  await until(async () => (await stored())?.dataSaved === a.now().revision, 'that they are in a file');
  a.stop();
  const b = await tab(backend, null);
  await until(() => b.now().read, 'the budget of last time');
  assert.deepEqual(costs(b.budget), { P2: 7 });
  assert.equal(b.now().dataSaved, b.now().revision);
  assert.notEqual(b.now().saved, b.now().revision);
  b.stop();
});

await test('costs come back though this version adds up the budget in another way', async () => {
  const s = createBudgetStore(reader);
  const from = await opened();
  set(from, { P: 7 });
  await s.hydrate({ name: 'a.bc3', file: new Blob([bc3()]), charset: null }, [], { ...from.draft(), pem: 1 });
  assert.deepEqual(costs(s), { P: 7 });
  assert.equal(s.getState().editsLost, false);
});

await test('another budget opened before the session loads: those of last time wait', async () => {
  const from = await opened('Otra');
  set(from, { P: 7 });
  const s = await opened();
  s.remember({ name: 'b.bc3', file: new Blob([bc3('Otra')]), charset: null }, [], from.draft());
  assert.ok(s.getState().undo);
  s.undo();
  await until(() => s.getState().read && s.getState().source.name === 'b.bc3', 'back');
  assert.deepEqual(costs(s), { P: 7 });
});

await test('two tabs with the same budget have the same costs', async () => {
  const [backend, open] = [createMemorySessionBackend(), channels()];
  const a = await tab(backend, open());
  await a.budget.open(file());
  await wait(60);
  const b = await tab(backend, open());
  await until(() => b.now().read, 'the second tab');
  set(a.budget, { P: 7 });
  await until(() => costs(b.budget).P === 7, 'the cost in the other tab');
  a.budget.undoEdit();
  await until(() => costs(b.budget).P === undefined, 'and that it was undone');
  a.stop();
  b.stop();
});

await test('the window: what it writes is in the viewer, and the other way round', async () => {
  const sent = [];
  let tell;
  const store = await opened();
  let mirror;
  const host = B.createBudgetHost({
    transport: { send: (m) => sent.push(structuredClone(m)), onMessage: (hear) => ((tell = hear), () => {}), dispose() {} },
    collect: () => {
      const { source, read, base, undo, history, past, future, ...s } = store.getState();
      return { ...s, key: 'k', source, canGoBack: false, certificationSteps: 0, undoSteps: past.length, redoSteps: future.length };
    },
    act: (r) => r.do === 'edit' && store.edit(r.change, r.to),
    draft: () => store.draft()?.patch ?? null, onDock() {}, onOpen() {}
  });
  store.subscribe(host.changed);
  const flush = async () => {
    await wait(5);
    for (const m of sent.splice(0)) mirror.receive(m);
    await wait(5);
  };
  mirror = B.createBudgetMirror({ send: (m) => tell(structuredClone(m)), read: reader });
  tell({ kind: 'ready', from: mirror.from, last: 0 });
  await flush();
  await until(() => mirror.getState().read, 'read');
  mirror.panel.edit({ do: 'extras', rows: [['costs', 'P', 7]] });
  assert.equal(mirror.getState().saved, mirror.getState().revision, 'at once, without the BC3 saying that it is not saved');
  await flush();
  assert.deepEqual(costs(store), { P: 7 });
  set(store, { Q: 2 });
  await flush();
  assert.deepEqual({ ...mirror.getState().read.budget.extras.costs }, { P: 7, Q: 2 });
  assert.equal(mirror.getState().dataSaved, null);
});

const withFiles = (budget) => ({ ...budget, extras: { costs: { P: 7.25, Q: 3 }, files: { f1: { name: 'foto ñ.jpg', data: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/jpeg' }) } } } });

await test('their file gives back what it was given, with the files inside', async () => {
  const { budget } = readBudget(bc3()).value;
  const bytes = await F.writeExtras(withFiles(budget));
  const found = await F.readExtras(bytes);
  assert.deepEqual({ ...found.extras.costs }, { P: 7.25, Q: 3 });
  const { name, data } = found.extras.files.f1;
  assert.deepEqual([name, data.type, [...new Uint8Array(await data.arrayBuffer())]], ['foto ñ.jpg', 'image/jpeg', [1, 2, 3]]);
  assert.equal(found.unread, 0);
  const now = F.openingExtras(budget, found);
  assert.deepEqual([now.found, now.left, now.other], [3, 0, false]);
  // Opened on what already has them, but one: only that one changes.
  const { rows } = F.openingExtras({ ...budget, extras: { costs: { P: 7.25, S: 1 } } }, { ...found, extras: { costs: { P: 7.25 } } });
  assert.deepEqual(rows, [['costs', 'S', null]]);
});

await test('a file that is not one, of a later version, damaged or of another work', async () => {
  const zip = (json) => writeZip([{ name: 'data.json', data: new TextEncoder().encode(typeof json === 'string' ? json : JSON.stringify(json)) }]);
  assert.deepEqual(await F.readExtras(latin('hola')), { refused: 'notExtras' });
  assert.deepEqual(await F.readExtras(await zip('{')), { refused: 'notExtras' });
  assert.deepEqual(await F.readExtras(await zip('null')), { refused: 'notExtras' });
  const base = { format: 'gubim-budget-data', version: 1, budget: { code: 'R', title: 'Obra' }, rows: [] };
  assert.deepEqual(await F.readExtras(await zip({ ...base, version: 2 })), { refused: 'newer' });
  const rows = [['costs', 'P', 7], ['costs', 'Q', '9'], ['luna', 'P', 1], null, ['files', 'x', { name: 'a', data: { $file: 'files/9' } }]];
  const found = await F.readExtras(await zip({ ...base, rows }));
  assert.deepEqual([{ ...found.extras.costs }, found.unread], [{ P: 7 }, 4]);
  const { budget } = readBudget(bc3('Otra', 'X\\1\\1\\')).value;
  assert.deepEqual(F.openingExtras(budget, found), { rows: [], found: 0, left: 1, other: true });
});

await test('saving and opening from the panel: what it says, what it marks and what it does not touch', async () => {
  const store = await opened();
  const out = [];
  const files = createBudgetFiles({ store, filePort: { saveFile: async (f) => (out.push(f), true) }, picked: () => null });
  const said = async (what) => {
    files.dismissNotice();
    what();
    await until(() => files.notice(), 'an answer');
    await until(() => !files.saving(), 'the end');
    return files.notice();
  };
  set(store, { P: 7, S: 90 });
  const saved = await said(() => files.saveData());
  assert.equal(out[0].defaultName, 'a.datos5d');
  assert.equal(saved.failed, false);
  assert.equal(store.getState().dataSaved, store.getState().revision);
  const mine = () => new File([out[0].content], 'a.datos5d');
  set(store, { P: null, S: 1, Q: 5 });
  assert.equal((await said(() => files.openData(mine()))).failed, false);
  assert.deepEqual(costs(store), { P: 7, S: 90 });
  assert.equal(store.getState().dataSaved, store.getState().revision);
  store.undoEdit();
  assert.deepEqual(costs(store), { S: 1, Q: 5 }, 'opening is one step');
  assert.equal((await said(() => files.openData(new File(['x'], 'b.datos5d')))).failed, true);
  assert.deepEqual(costs(store), { S: 1, Q: 5 });
  store.forget();
  assert.equal((await said(() => files.openData(mine()))).failed, true);
});

await test('from one budget to any other, the difference is enough', () => {
  const { budget } = readBudget(bc3()).value;
  let seed = 7;
  const random = (n) => (seed = (seed * 16807) % 2147483647) % n;
  let now = budget;
  for (let i = 0; i < 300; i++) {
    const rows = Array.from({ length: random(4) }, () => ['costs', ['P', 'Q', 'S'][random(3)], random(3) === 0 ? null : random(5)]);
    const extras = X.withRows(now.extras, rows);
    const next = { ...now, extras };
    if (!extras) delete next.extras;
    const there = applyPatch(now, structuredClone(diffBudgets(now, next)));
    assert.deepEqual(there, next);
    assert.deepEqual(applyPatch(there, diffBudgets(next, now)), now);
    now = next;
  }
});

console.log(`t260: ${passed} passed`);
