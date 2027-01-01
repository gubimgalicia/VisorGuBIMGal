// Edits in the open budget: undo, certifications, tasks of the plan, session, other tabs and the saved file.
// Run: node --experimental-strip-types test/t244-budget-edits-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { diffBudgets } = await import('../src/domain/cost/budgetPatch.ts');
const { certifiedPem, exportCertificationBc3 } = await import('../src/domain/cost/certification.ts');
const { allocateCost } = await import('../src/domain/cost/costTasks.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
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
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const bc3 = (title = 'Obra', price = 10) =>
  latin(
    `~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||${title}|0|~D|R##|A#\\1\\1\\B#\\1\\1\\|` +
      `~C|A#||a|~D|A#|P\\1\\100\\Q\\1\\50\\|~C|B#||b|~D|B#|S\\1\\10\\|~C|P|m2|Suelo|${price}|~C|Q|m|Rodapie|4|~C|S|ud|Puerta|200|~L|P|pliego|`
  );
const cert = (number, quantities, date = '2026-03-31') => ({ number, date, quantities });
const reader = async (bytes, charset) => readBudget(bytes, charset);
const step = (id, links) => ({ id, name: id, phase: 'F', depends_on: [], duration_days: 5, start_date: '2027-01-04', end_date: '2027-01-08', ifc_guids: [], kind: 'construct', ...(links ? { cost_links: links.map(([item_id, share]) => ({ item_id, share })) } : {}) });

/** The budget and the plan of a viewer, tied as `App.tsx` ties them. */
async function viewer(title, price) {
  const budget = createBudgetStore(reader);
  const schedule4d = createSchedule4dStore();
  budget.onRename((move, token, restore) => schedule4d.renameCostItems(move.ids, token, restore));
  if (title !== null) await budget.open(new File([bc3(title, price)], 'a.bc3'));
  return { budget, schedule4d, now: budget.getState, links: () => schedule4d.getState().schedule?.steps.flatMap((s) => (s.cost_links ?? []).map((l) => [s.id, l.item_id, l.share])) };
}
const plan = { version: '1.0', project_name: 'x', start_date: '2027-01-04', steps: [step('T1', [['A/P', 0.6], ['A/Q', 1]]), step('T2', [['A/P', 0.4]]), step('T3')] };

await test('a new code takes its certifications and its tasks along, and undoing it brings all back at once', async () => {
  const v = await viewer();
  v.schedule4d.setSchedule(plan);
  v.budget.putCertification(cert(1, { 'A/P': 40, 'B/S': 2 }));
  v.budget.select('A/P');
  const before = v.now();
  const links = v.links();
  assert.equal(v.budget.edit({ do: 'code', key: 'A', code: 'C01' }), null);
  assert.deepEqual(v.now().certifications[0].quantities, { 'C01/P': 40, 'B/S': 2 });
  assert.deepEqual(v.links().map((l) => l[1]), ['C01/P', 'C01/Q', 'C01/P']);
  assert.equal(v.now().selectedId, 'C01/P');
  assert.equal(v.now().effect.certified, null, 'it is worth the same');
  // The plan has its own undo, and it must not bring back names of before.
  v.schedule4d.upsertStep(step('T4'));
  v.schedule4d.undo();
  assert.deepEqual(v.links().map((l) => l[1]), ['C01/P', 'C01/Q', 'C01/P']);
  v.budget.undoEdit();
  assert.equal(v.now().certifications[0], before.certifications[0], 'the same one');
  assert.deepEqual(v.links(), links);
  assert.equal(v.now().read.budget, before.read.budget);
  assert.equal(v.now().revision, null);
  v.budget.redoEdit();
  assert.deepEqual(v.links().map((l) => l[1]), ['C01/P', 'C01/Q', 'C01/P']);
});

await test('what goes with a deleted item comes back with it, though other things changed meanwhile', async () => {
  const v = await viewer();
  v.schedule4d.setSchedule(plan);
  v.budget.putCertification(cert(1, { 'A/P': 40, 'A/Q': 5 }));
  v.budget.putCertification(cert(2, { 'A/P': 60, 'A/Q': 9 }));
  v.budget.edit({ do: 'delete', ids: ['A/P'] });
  assert.deepEqual(v.now().certifications.map((c) => c.quantities), [{ 'A/Q': 5 }, { 'A/Q': 9 }]);
  assert.deepEqual(v.links(), [['T1', 'A/Q', 1]]);
  assert.ok(v.now().effect.certified, 'and it is said what the certification loses');
  // An item with the same code is another item: it has nothing of the first.
  v.budget.edit({ do: 'add', parent: 'A', at: 0, chapter: false, code: 'P', price: 1, quantity: 1 });
  assert.equal(allocateCost(v.now().read.budget, v.now().read.amounts, v.schedule4d.getState().schedule.steps).byItem.has('A/P'), false);
  v.budget.undoEdit();
  // Somebody certifies something else before undoing.
  v.budget.putCertification({ ...v.now().certifications[1], quantities: { 'A/Q': 12 } }, 2);
  v.schedule4d.upsertStep({ ...v.schedule4d.getState().schedule.steps[2], name: 'otra' });
  v.budget.undoEdit();
  assert.deepEqual(v.now().certifications.map((c) => c.quantities), [{ 'A/P': 40, 'A/Q': 5 }, { 'A/P': 60, 'A/Q': 12 }]);
  assert.deepEqual(v.links().sort(), [['T1', 'A/P', 0.6], ['T1', 'A/Q', 1], ['T2', 'A/P', 0.4]]);
  // The undo of the certifications has them too.
  v.budget.undoCertification();
  assert.deepEqual(v.now().certifications[1].quantities, { 'A/P': 60, 'A/Q': 9 });
});

await test('what is certified of a new item goes and comes with it', async () => {
  const v = await viewer();
  v.budget.edit({ do: 'add', parent: 'B', at: 1, chapter: false, code: 'N', price: 3, quantity: 5 });
  v.budget.putCertification(cert(1, { 'B/N': 5 }));
  assert.equal(certifiedPem(v.now().read.budget, v.now().read.amounts, v.now().certifications[0]), 15);
  v.budget.undoEdit();
  assert.deepEqual(v.now().certifications[0].quantities, {});
  v.budget.redoEdit();
  assert.deepEqual(v.now().certifications[0].quantities, { 'B/N': 5 });
});

await test('a price with something certified: it says what the certification is worth now', async () => {
  const v = await viewer();
  v.budget.putCertification(cert(1, { 'A/P': 40 }));
  v.budget.edit({ do: 'price', id: 'A/P', price: 12 });
  assert.deepEqual(v.now().effect, { before: 3200, now: 3400, certified: { number: 1, before: 400, now: 480 } });
  assert.equal(v.budget.edit({ do: 'price', id: 'A/P', price: 12 }), null);
  assert.equal(v.now().past.length, 1, 'the same price is no change');
  assert.equal(v.budget.edit({ do: 'code', key: 'P', code: 'Q' }), 'takenCode');
  assert.equal(v.now().past.length, 1);
});

await test('another file does not take away changes that no file has', async () => {
  const v = await viewer();
  v.budget.edit({ do: 'price', id: 'A/P', price: 12 });
  await v.budget.open(new File([bc3('Otra')], 'b.bc3'));
  assert.equal(v.now().revision, null);
  assert.equal(v.now().past.length, 0);
  v.budget.undo();
  assert.equal(v.now().read.amounts.pem, 3400);
  v.budget.undoEdit();
  assert.equal(v.now().read.amounts.pem, 3200, 'with its own steps');
  v.budget.redoEdit();
  v.budget.markSaved(v.now().revision);
  await v.budget.open(new File([bc3('Otra')], 'b.bc3'));
  assert.equal(v.now().undo, null, 'one that is saved needs no way back');
  // And closing it.
  v.budget.edit({ do: 'price', id: 'A/P', price: 1 });
  v.budget.close();
  v.budget.undo();
  assert.equal(v.now().read.amounts.items.get('A/P').price, 1);
});

/** The channel of the browser, between the tabs of a test. */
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
async function tab(backend, channel, title = null) {
  const v = await viewer(title);
  const persistence = createSessionPersistence(backend);
  const stores = { views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: createWorkspaceStore(), budget: v.budget, schedule4d: v.schedule4d };
  const stop = startSessionSync(persistence, stores, 5, channel);
  await wait(20);
  return { ...v, stop, persistence };
}
const settle = () => wait(80);

await test('the session brings the changes back, and what is certified of a new item', async () => {
  const backend = createMemorySessionBackend();
  const a = await tab(backend, null);
  await a.budget.open(new File([bc3()], 'a.bc3'));
  a.budget.edit({ do: 'code', key: 'A', code: '01' });
  a.budget.edit({ do: 'add', parent: '01', at: 0, chapter: false, code: 'N', price: 3, quantity: 5 });
  a.budget.putCertification(cert(1, { '01/N': 2, '01/P': 7 }));
  const { read, revision } = a.now();
  // However long a busy computer takes to store it.
  await until(async () => (await a.persistence.loadBudget())?.draft?.revision === revision, 'stored');
  a.stop();
  const b = await tab(backend, null);
  await until(() => b.now().read, 'the budget of last time');
  assert.equal(b.now().revision, revision);
  assert.notEqual(b.now().revision, b.now().saved, 'and it still says that no file has it');
  assert.deepEqual(b.now().read.budget, read.budget);
  assert.equal(b.now().read.amounts.pem, read.amounts.pem);
  assert.deepEqual(b.now().certifications[0].quantities, { '01/N': 2, '01/P': 7 });
  // It goes on from there.
  b.budget.edit({ do: 'price', id: '01/P', price: 11 });
  b.budget.undoEdit();
  assert.deepEqual(b.now().read.budget, read.budget);
  b.stop();
});

await test('changes that cannot be put back are not put back halfway, and it is said', async () => {
  const v = await viewer();
  v.budget.edit({ do: 'delete', ids: ['A/P'] });
  const draft = structuredClone(v.budget.draft());
  const { source } = v.now();
  for (const bad of [{ ...draft, pem: draft.pem + 1 }, { ...draft, patch: { ...draft.patch, tree: { same: 'nobody' } } }, { ...draft, patch: { fields: {}, concepts: [['P', { code: 3 }]], tree: null } }]) {
    const w = await viewer(null);
    await w.budget.hydrate(source, [cert(1, { 'A/P': 4 })], bad);
    assert.equal(w.now().read.amounts.pem, 3200, 'the file as it was');
    assert.equal(w.now().editsLost, true);
    assert.equal(w.now().certifications[0].quantities['A/P'], 4);
  }
});

await test('two tabs with the same budget: a change in one is a change in both', async () => {
  const backend = createMemorySessionBackend();
  const open = channels();
  const a = await tab(backend, open());
  await a.budget.open(new File([bc3()], 'a.bc3'));
  a.schedule4d.setSchedule(plan);
  await settle();
  const b = await tab(backend, open());
  await until(() => b.now().read, 'the budget of last time');
  a.budget.putCertification(cert(1, { 'A/P': 40 }));
  await settle();
  a.budget.edit({ do: 'code', key: 'A', code: '01' });
  // At the same time, on the names of before.
  b.budget.putCertification({ ...b.now().certifications[0], quantities: { 'A/P': 40, 'A/Q': 3 } }, 1);
  await settle();
  for (const v of [a, b]) {
    assert.equal(v.now().read.budget.root.children[0].id, '01');
    assert.deepEqual(v.now().certifications[0].quantities, { '01/P': 40, '01/Q': 3 }, 'nothing of what both did is lost');
    assert.deepEqual(v.links().map((l) => l[1]), ['01/P', '01/Q', '01/P']);
    assert.equal(v.now().elsewhere, null);
  }
  assert.equal(a.now().revision, b.now().revision);
  b.budget.undoEdit();
  await settle();
  assert.equal(a.now().revision, null);
  assert.deepEqual(a.now().certifications[0].quantities, { 'A/P': 40, 'A/Q': 3 });
  // From the same budget to two others: each stays with its own, and the one that is not kept is told.
  a.budget.edit({ do: 'price', id: 'A/P', price: 1 });
  b.budget.edit({ do: 'price', id: 'A/P', price: 2 });
  await settle();
  assert.deepEqual([a, b].map((v) => v.now().read.amounts.items.get('A/P').price), [1, 2]);
  assert.ok([a, b].some((v) => v.now().elsewhere !== null));
  a.budget.putCertification(cert(2, { 'A/P': 1 }));
  await settle();
  assert.equal(b.now().certifications.length, 1, 'what is certified of one says nothing of the other');
  a.stop();
  b.stop();
});

await test('the file that is saved: the same money, and no letter lost', async () => {
  const v = await viewer();
  v.budget.edit({ do: 'concept', key: 'P', fields: { summary: 'Suelo de Ø25 × 日本 “bueno” €' } });
  v.budget.edit({ do: 'price', id: 'A/P', price: 12.34 });
  v.budget.edit({ do: 'general', rates: { indirect: 3, overhead: 13, profit: 6, vat: 21 } });
  const saved = saveBudget(bc3(), null, structuredClone(v.budget.draft().patch));
  assert.deepEqual([saved.different, saved.pem, saved.charset], [[], null, 'UTF-8']);
  const read = readBudget(saved.bytes).value;
  assert.equal(read.budget.concepts.P.summary, 'Suelo de Ø25 × 日本 “bueno” €');
  assert.equal(read.amounts.total, v.now().read.amounts.total);
  assert.deepEqual(read.budget.rawRecords, ['L|P|pliego|']);
  const plain = await viewer();
  plain.budget.edit({ do: 'concept', key: 'P', fields: { summary: 'Hormigón armado en zapatas, según niñería' } });
  const ansi = saveBudget(bc3(), null, plain.budget.draft().patch);
  assert.equal(readBudget(ansi.bytes).value.budget.concepts.P.summary, 'Hormigón armado en zapatas, según niñería');
  assert.equal(saveBudget(bc3('Otra').slice(0, 5), null, diffBudgets(v.now().base.budget, v.now().read.budget)), null);
});

await test('a certification of a changed budget goes out with the prices of now', async () => {
  const v = await viewer();
  v.budget.edit({ do: 'price', id: 'A/P', price: 12.34 });
  v.budget.edit({ do: 'breakdown', key: 'S', lines: [{ code: 'M', factor: 1, yield: 3 }], created: [{ code: 'M', unit: 'h', summary: 'm', prices: [55], breakdown: [] }] });
  const { budget, amounts } = v.now().read;
  const one = cert(1, { 'A/P': 40, 'B/S': 3 });
  const file = exportCertificationBc3(budget, amounts, one, { budgetName: 'x' });
  assert.equal(readBudget(file.bytes).value.amounts.pem, certifiedPem(budget, amounts, one));
});

await test('any changes: undoing them all leaves the certifications and the tasks as they were, and doing them again too', async () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let done = 0;
  for (let round = 0; round < 150; round++) {
    const v = await viewer();
    v.schedule4d.setSchedule(plan);
    v.schedule4d.upsertStep(step('T4', [['B/S', 1]]));
    v.budget.putCertification(cert(1, { 'A/P': 40, 'A/Q': 5, 'B/S': 1 }));
    v.budget.putCertification(cert(2, { 'A/P': 60, 'A/Q': 9, 'B/S': 1 }));
    const picture = () => {
      const { read, certifications, revision, history } = v.now();
      return structuredClone({ budget: read.budget, pem: read.amounts.pem, certifications, history, revision, steps: v.schedule4d.getState().schedule.steps });
    };
    const pictures = [picture()];
    for (let n = 0; n < 12; n++) {
      const all = [];
      const visit = (item) => (all.push(item), item.children.forEach(visit));
      visit(v.now().read.budget.root);
      const any = all[random(all.length)];
      const chapter = all.filter((i) => i.chapter)[random(all.filter((i) => i.chapter).length)];
      const at = random(3);
      const change = [
        () => ({ do: 'code', key: any.concept, code: `C${random(9)}` }),
        () => ({ do: 'delete', ids: [any.id] }),
        () => ({ do: 'move', ids: [any.id], parent: chapter.id, at }),
        () => ({ do: 'duplicate', ids: [any.id] }),
        () => ({ do: 'add', parent: chapter.id, at, chapter: random(4) === 0, price: random(99), quantity: random(9) }),
        () => ({ do: 'price', id: any.id, price: random(9999) / 100 })
      ][random(6)]();
      if (v.budget.edit(change) !== null || v.now().revision === pictures.at(-1).revision) continue;
      pictures.push(picture());
      done++;
      // No certification or task speaks of an item that is not there.
      const ids = new Set(v.now().read.amounts.items.keys());
      for (const id of [...v.now().certifications.flatMap((c) => Object.keys(c.quantities)), ...v.links().map((l) => l[1])]) assert.ok(ids.has(id), `${change.do}: ${id}`);
    }
    for (let i = pictures.length - 1; i > 0; i--) {
      v.budget.undoEdit();
      assert.deepEqual(picture(), pictures[i - 1]);
    }
    for (let i = 1; i < pictures.length; i++) {
      v.budget.redoEdit();
      assert.deepEqual(picture(), pictures[i]);
    }
  }
  assert.ok(done > 800, `${done} changes`);
});

console.log(`t244: ${passed} passed`);
