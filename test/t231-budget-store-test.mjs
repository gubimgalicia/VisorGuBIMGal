// Budget panel without a browser (docs/21, B5): rows, search, breakdown, store and session.
// Run: node --experimental-strip-types test/t231-budget-store-test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetRows, findItem, firstExpanded, titleOf } = await import('../src/domain/cost/budgetRows.ts');
const { breakdownAmounts } = await import('../src/domain/cost/amounts.ts');
const { budgetJoiner, splitBudget } = await import('../src/domain/cost/budgetParts.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures/generated/building-5d.bc3');
const bytes = new Uint8Array(readFileSync(FILE));
const { value: read } = readBudget(bytes);
const { budget } = read;
const ids = (rows) => rows.map((r) => r.item.id);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

await test('rows: open and closed chapters, depth, what is open at first', () => {
  assert.deepEqual(ids(budgetRows(budget, new Set())), ['01', '02', '03', '04']);
  assert.deepEqual(ids(budgetRows(budget, new Set(['02']))), ['01', '02', '02/02.01', '02/02.02', '03', '04']);
  const all = budgetRows(budget, firstExpanded(budget.root));
  assert.equal(all.length, 12);
  assert.deepEqual([all[0].depth, all[1].depth, all[0].expanded, all[1].expanded], [0, 1, true, false]);
  assert.equal(firstExpanded(budget.root, 5).size, 0, 'a long budget starts closed');
});

await test('search: accents and capitals do not matter, chapters lead to the result', () => {
  const search = (q) => ids(budgetRows(budget, new Set(), q));
  assert.deepEqual(search('HORMIGON'), ['01', '01/01.01', '02', '02/02.01']);
  assert.deepEqual(search('hormigón pilares'), ['02', '02/02.01']);
  assert.deepEqual(search('03.02'), ['03', '03/03.02']);
  assert.deepEqual(search('albañ'), ['03', '03/03.01', '03/03.02'], 'a chapter comes whole');
  assert.deepEqual(search('nothing like it'), []);
});

await test('items: by id, title from the text when there is no summary', () => {
  assert.equal(findItem(budget.root, '02/02.02').code, '02.02');
  assert.equal(findItem(budget.root, '02/x'), null);
  const concepts = { A: { code: 'A', summary: '', text: '\nFirst line\r\nsecond', unit: '', prices: [], breakdown: [] } };
  assert.equal(titleOf({ concepts }, 'A'), 'First line');
  assert.equal(titleOf({ concepts }, 'B'), '');
});

await test('breakdown: its lines add up to the price', () => {
  const { lines, direct } = breakdownAmounts(budget, '01.01');
  assert.deepEqual(lines.map((l) => l.line.code), ['O01', 'P01', '%CI']);
  assert.ok(Math.abs(lines.reduce((s, l) => s + l.amount, 0) - direct) < 1e-9);
  assert.equal(direct, 86.88);
  assert.deepEqual(breakdownAmounts(budget, '02.01'), { lines: [], direct: 0 });
});

await test('parts: a budget split for the Worker comes back the same', () => {
  const join = (result) => {
    const add = budgetJoiner();
    let last = null;
    for (const part of splitBudget(result)) last = add(structuredClone(part));
    return last;
  };
  assert.deepEqual(join(readBudget(bytes)), readBudget(bytes));
  assert.deepEqual(join(readBudget(Uint8Array.of(1))), { ok: false, notBc3: true });
  let text = '~V|x|3|t||ANSI|~C|R##||r|0|~C|__proto__|m|p|1|';
  let chapters = '';
  for (let c = 0; c < 9; c++) {
    chapters += `c${c}#\\1\\1\\`;
    text += `~C|c${c}#||c|0|~D|c${c}#|${Array.from({ length: 700 }, (_, i) => `${c}.${i}\\1\\2\\`).join('')}__proto__\\1\\1\\|`;
  }
  const big = new Uint8Array(Buffer.from(`${text}~D|R##|${chapters}|`));
  assert.ok([...splitBudget(readBudget(big))].length > 8);
  assert.deepEqual(join(readBudget(big)), readBudget(big));
});

const inline = async (b, charset) => readBudget(b, charset);
const named = (name, content = bytes) => ({ name, arrayBuffer: async () => Uint8Array.from(content).buffer });

await test('store: opens, keeps the budget when another file fails, closes', async () => {
  const store = createBudgetStore(inline);
  await store.open(named('a.bc3'));
  assert.equal(store.getState().read.amounts.pem, read.amounts.pem);
  store.select('01/01.01');
  await store.open(named('photo.bc3', [1, 2, 3]));
  assert.deepEqual(store.getState().error, { name: 'photo.bc3', notBc3: true });
  assert.deepEqual([store.getState().source.name, store.getState().selectedId], ['a.bc3', '01/01.01']);
  await store.open({ name: 'gone.bc3', arrayBuffer: () => Promise.reject(new Error('gone')) });
  assert.deepEqual(store.getState().error, { name: 'gone.bc3', notBc3: false });
  await store.setCharset('850');
  assert.deepEqual([store.getState().read.charset, store.getState().source.charset, store.getState().error], ['850', '850', null]);
  store.close();
  assert.deepEqual([store.getState().source, store.getState().read], [null, null]);
});

await test('store: the last file asked for wins, and closing cancels', async () => {
  const slow = (b, _c, signal) => new Promise((resolve) => {
    signal.addEventListener('abort', () => resolve({ ok: false, notBc3: false }));
    setTimeout(() => resolve(readBudget(b)), b.length > 100 ? 40 : 5);
  });
  const store = createBudgetStore(slow);
  const first = store.open(named('first.bc3'));
  await wait(5);
  const second = store.open(named('second.bc3'));
  await Promise.all([first, second]);
  assert.equal(store.getState().source.name, 'second.bc3');
  const third = store.open(named('third.bc3'));
  await wait(5);
  store.close();
  await third;
  assert.deepEqual([store.getState().source, store.getState().reading, store.getState().error], [null, null, null]);
});

const session = (backend, budgetStore) => {
  const persistence = createSessionPersistence(backend);
  const stores = {
    views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: createWorkspaceStore(), budget: budgetStore
  };
  return { persistence, stores, stop: startSessionSync(persistence, stores, 5) };
};

await test('session: the file comes back, is not written twice, and clearing removes it', async () => {
  const memory = createMemorySessionBackend();
  let writes = 0;
  const backend = { ...memory, available: true, put: (key, value) => { if (key === 'budget') writes++; return memory.put(key, value); } };
  const a = session(backend, createBudgetStore(inline));
  await wait(20);
  await a.stores.budget.open(named('mine.bc3'));
  await wait(30);
  a.stop();
  assert.equal(writes, 1);
  const b = session(backend, createBudgetStore(inline));
  await wait(60);
  assert.deepEqual([b.stores.budget.getState().source.name, b.stores.budget.getState().read.amounts.pem], ['mine.bc3', read.amounts.pem]);
  assert.equal(writes, 1, 'opening the session writes nothing');
  await b.stores.budget.setCharset('437');
  await wait(30);
  assert.equal((await b.persistence.loadBudget()).charset, '437');
  await clearSessionAndReset(b.persistence, b.stores);
  await wait(20);
  assert.deepEqual([b.stores.budget.getState().source, await b.persistence.loadBudget()], [null, null]);
  b.stop();
});

await test('session: a file opened while it loads wins, removing it lasts, a full disk is told', async () => {
  const backend = createMemorySessionBackend();
  await createSessionPersistence(backend).saveBudget({ name: 'old.bc3', file: new Blob([bytes]), charset: null });
  const a = session(backend, createBudgetStore(inline));
  await a.stores.budget.open(named('new.bc3'));
  await wait(40);
  assert.equal(a.stores.budget.getState().source.name, 'new.bc3');
  assert.equal((await a.persistence.loadBudget()).name, 'new.bc3');
  a.stores.budget.close();
  await wait(30);
  assert.equal(await a.persistence.loadBudget(), null);
  a.stop();

  const memory = createMemorySessionBackend();
  const full = { ...memory, available: true, put: () => Promise.reject(new Error('full')) };
  const b = session(full, createBudgetStore(inline));
  await wait(20);
  await b.stores.budget.open(named('big.bc3'));
  await wait(30);
  assert.equal(b.stores.budget.getState().notSaved, true);
  b.stop();
  await memory.put('budget', { version: 1, updatedAt: 1, data: { name: 'x', file: 'not a file' } });
  assert.equal(await createSessionPersistence(memory).loadBudget(), null, 'a damaged record is no budget');
});

console.log(`t231: ${passed} passed`);
