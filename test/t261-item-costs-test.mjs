// Cost next to the sale price: K and margin of items, chapters and the whole (`itemCosts.ts`).
// Run: node --experimental-strip-types test/t261-item-costs-test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { withRows } = await import('../src/domain/cost/budgetExtras.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { applyK, budgetMargins, kOf, marginOf } = await import('../src/domain/cost/itemCosts.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// Overhead 13, profit 6, discount 10, VAT 21.
const bytes = latin(
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0\\13\\6\\10\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||Obra|0|~D|R##|A#\\1\\1\\B#\\1\\1\\|' +
    '~C|A#||a|~D|A#|P\\1\\100\\Q\\1\\50\\Z\\1\\0\\%C\\1\\0.02\\|~C|B#||b|~D|B#|S\\1\\3\\Q\\1\\10\\|' +
    '~C|P|m2|Suelo|10|~C|Q|m|Rodapie|4|~C|S|ud|Puerta|200.55|~C|Z|ud|Nada|9|~C|%C|%|Control||'
);
const open = async (costs = {}) => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([bytes], 'a.bc3'));
  if (Object.keys(costs).length) assert.equal(store.edit({ do: 'extras', rows: Object.entries(costs).map(([k, v]) => ['costs', k, v]) }), null);
  return store;
};
const read = (store) => store.getState().read;
const of = (m, id) => m.items.get(id);

await test('without costs there is nothing to say', async () => {
  assert.equal(budgetMargins(read(await open())), null);
});

await test('cost, sale and margin of each item, chapter and the whole, to the cent', async () => {
  const s = await open({ P: 8, Q: 2.5, S: 150.33, Z: 1 });
  const { amounts, budget } = read(s);
  assert.equal(amounts.items.get('A/%25C').amount, 24, '2 % of 1200');
  const m = budgetMargins(read(s));
  assert.deepEqual(of(m, 'A/P'), { cost: 800, sale: 1000, missing: 0 });
  assert.deepEqual(of(m, 'A/Q'), { cost: 125, sale: 200, missing: 0 });
  assert.deepEqual(of(m, 'A/%25C'), { cost: 18.5, sale: 24, missing: 0 }, 'the percentage of what they cost');
  assert.deepEqual(of(m, 'A'), { cost: 943.5, sale: 1224, missing: 0 });
  assert.deepEqual(of(m, 'B/S'), { cost: 450.99, sale: 601.65, missing: 0 });
  assert.deepEqual(of(m, ''), { cost: 1419.49, sale: 1865.65, missing: 0 });
  assert.equal(of(m, '').sale, amounts.pem, 'with every cost, the sale is the PEM');
  // 1865.65 + 242.53 + 111.94 = 2220.12; less 222.01.
  assert.equal(m.contract, 1998.11);
  assert.equal(marginOf(of(m, ''), budget), 446.16);
});

await test('what has no cost is left out of both sides, and it is counted', async () => {
  const m = budgetMargins(read(await open({ P: 8 })));
  assert.deepEqual(of(m, 'A'), { cost: 816, sale: 1020, missing: 1 }, 'the percentage too, only of what has one');
  assert.deepEqual(of(m, 'B'), { cost: 0, sale: 0, missing: 2 });
  assert.deepEqual(m.missing, ['A/Q', 'B/S', 'B/Q'], 'not the one that has no quantity');
  assert.equal(of(m, '').missing, 3);
});

await test('nothing is a cost, and K says nothing when it cannot', async () => {
  const m = budgetMargins(read(await open({ P: 0, Q: 5 })));
  assert.deepEqual([of(m, 'A/P').missing, of(m, 'A/P').cost], [0, 0]);
  assert.equal(kOf(1000, 0), null);
  assert.equal(kOf(-5, 3), null);
  assert.equal(kOf(5, -3), null);
  assert.equal(kOf(0, 3), 0);
  assert.equal(kOf(12, 10), 1.2);
  assert.equal(marginOf(of(m, 'A/Q'), read(await open()).budget), -50, 'sold for less than it costs');
});

await test('the costs out of the prices: those that have none, or all of them', async () => {
  const s = await open({ P: 9 });
  const some = applyK(read(s), { write: 'costs', scope: '', k: 1.19, overwrite: false });
  assert.deepEqual([some.count, some.shared, some.without], [3, 0, 0], 'Q is one, though it is in two chapters');
  s.edit(some.change);
  assert.deepEqual({ ...read(s).budget.extras.costs }, { P: 9, Q: 3.36, S: 168.53, Z: 7.56 });
  const all = applyK(read(s), { write: 'costs', scope: '', k: 2, overwrite: true });
  s.edit(all.change);
  assert.deepEqual({ ...read(s).budget.extras.costs }, { P: 5, Q: 2, S: 100.28, Z: 4.5 });
  assert.equal(read(s).amounts.pem, 1865.65);
  s.undoEdit();
  assert.equal(read(s).budget.extras.costs.P, 9);
  // In a chapter, what is somewhere else too would change there.
  const part = applyK(read(s), { write: 'costs', scope: 'A', k: 3, overwrite: true });
  assert.deepEqual([part.count, part.shared], [2, 1]);
});

await test('the prices out of the costs, and what they come to', async () => {
  const s = await open({ P: 8, S: 100 });
  const found = applyK(read(s), { write: 'prices', scope: '', k: 1.25, overwrite: false });
  assert.deepEqual([found.count, found.without], [1, 3], 'P already is at that price');
  assert.deepEqual([found.before, found.now], [1865.65, 1639]);
  s.edit(found.change);
  assert.equal(read(s).amounts.pem, 1639);
  assert.equal(read(s).amounts.items.get('B/S').price, 125);
  s.undoEdit();
  assert.equal(read(s).amounts.pem, 1865.65);
});

await test('a K that is no K, or nothing to work with', async () => {
  const none = read(await open());
  for (const k of [0, -1, NaN, Infinity]) assert.deepEqual(applyK(none, { write: 'costs', scope: '', k, overwrite: true }), { refused: 'badNumber' });
  assert.deepEqual(applyK(none, { write: 'prices', scope: '', k: 1.2, overwrite: true }), { refused: 'nothing' });
});

const DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'models/bc3');
const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => /\.bc3$/i.test(f)) : [];
for (const name of files) {
  await test(`real file ${name}: at K 1 it costs the PEM, and with K back it is the same budget`, () => {
    const result = readBudget(readFileSync(path.join(DIR, name)));
    if (!result.ok || result.value.budget.kind === 'priceBank') return;
    const { budget, amounts } = result.value;
    const found = applyK({ budget, amounts }, { write: 'costs', scope: '', k: 1, overwrite: false });
    if ('refused' in found) return;
    const whole = { amounts, budget: { ...budget, extras: withRows(undefined, found.change.rows) } };
    const m = budgetMargins(whole);
    // What has no price has no cost either.
    const free = leavesOf(budget.root).filter((i) => i.quantity !== 0 && !amounts.percentItems.has(i.id) && !amounts.items.get(i.id).price);
    assert.equal(of(m, '').missing, free.length);
    assert.equal(of(m, '').sale, amounts.pem);
    assert.equal(of(m, '').cost, amounts.pem);
    const back = applyK(whole, { write: 'prices', scope: '', k: 1, overwrite: false });
    assert.equal(back.count, 0);
  });
}
console.log(`t261: ${passed} passed`);
