// Change orders: their list, what they add to the total, applying them and keeping them (`changeOrders.ts`).
// Run: node --experimental-strip-types test/t266-change-orders-test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { applyingOrder, lineOf, nextOrder, ordersOf, ordersTotals, tryOrder } = await import('../src/domain/cost/changeOrders.ts');
const { cleanOrder } = await import('../src/domain/cost/orderData.ts');
const { compareBudgets } = await import('../src/domain/cost/compareBudgets.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { readExtras, writeExtras, openingExtras } = await import('../src/domain/cost/extrasFile.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { findItem } = await import('../src/domain/cost/budgetRows.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const near = (a, b) => assert.ok(Math.abs(a - b) < 0.006, `${a} / ${b}`);
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// P by hand, Q with a line, F with a factor of 2, a percentage, and P again in B.
const FILE =
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||Obra||~D|R##|A#\\1\\1\\B#\\1\\1\\|~C|A#||a||~C|B#||b||' +
  '~D|A#|P\\1\\10\\Q\\1\\0\\F\\2\\5\\%C\\1\\0.1\\|~D|B#|P\\1\\3\\|' +
  '~C|P|m2|p|10|~C|Q|m|q|4|~C|F|ud|f|7|~C|%C|%|c||~M|A#\\Q|1\\2\\|6|\\a\\6\\\\\\\\|';
const openBytes = async (bytes) => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([bytes], 'a.bc3'));
  return store;
};
const open = () => openBytes(latin(FILE));
const read = (s) => s.getState().read;
const at = (s, id) => findItem(read(s).budget.root, id);
const more = (s, id, quantity, price = null) => ({ ...lineOf(read(s).budget, at(s, id)), quantity, price });
const added = (fields = {}) => ({ kind: 'new', chapter: 'B', code: '', unit: 'ud', summary: 'Nueva', quantity: 2, price: 50, ...fields });
const order = (lines, fields = {}) => ({ number: '1', title: 'Puerta', date: '2026-12-31', status: 'approved', note: '', lines, ...fields });
const put = (s, key, value) => assert.equal(s.edit({ do: 'extras', rows: [['orders', key, value]] }), null);
const get = (s, key) => read(s).budget.extras?.orders?.[key];
const consistent = (s) => {
  const { budget, amounts } = read(s);
  assert.deepEqual(Object.fromEntries(amounts.items), Object.fromEntries(budgetAmounts(budget, amounts.basis).items));
};
const apply = (s, key) => {
  const change = applyingOrder(read(s), key, get(s, key), '2026-12-31', 'Orden 1');
  assert.ok(change);
  assert.equal(s.edit(change), null);
};

await test('an order says what it adds, and changes nothing until it is applied', async () => {
  const s = await open();
  // A: 100 + 24 + 70 = 194 and 10 %, 213.4. B: 30.
  near(read(s).amounts.pem, 243.4);
  put(s, 'o1', order([more(s, 'A/P', 2), added()]));
  near(read(s).amounts.pem, 243.4);
  const t = tryOrder(read(s), get(s, 'o1'));
  assert.ok(t.fits);
  near(t.after.amounts.pem, 243.4 + 22 + 100);
  near(read(s).amounts.pem, 243.4);
});

await test('applied, it is in the budget as one step, with its mark, and undone as one', async () => {
  const s = await open();
  put(s, 'o1', order([more(s, 'A/P', 2), more(s, 'A/Q', -1.5), more(s, 'A/F', 4), added({ code: 'N1' })]));
  const before = read(s).budget;
  const { after } = tryOrder(read(s), get(s, 'o1'));
  const steps = s.getState().past.length;
  apply(s, 'o1');
  assert.equal(s.getState().past.length, steps + 1);
  assert.deepEqual([at(s, 'A/P').quantity, at(s, 'A/Q').quantity, at(s, 'A/F').quantity, at(s, 'B/N1').quantity], [12, 4.5, 14, 2]);
  assert.deepEqual(at(s, 'A/Q').lines.at(-1), { kind: 'normal', comment: 'Orden 1', guids: [], dims: [-1.5, null, null, null] });
  near(read(s).amounts.pem, after.amounts.pem);
  assert.deepEqual(get(s, 'o1').applied, { date: '2026-12-31', before: 243.4, now: read(s).amounts.pem });
  assert.equal(applyingOrder(read(s), 'o1', get(s, 'o1'), '', ''), null, 'never twice');
  consistent(s);
  s.undoEdit();
  assert.deepEqual(read(s).budget.root, before.root);
  assert.equal(get(s, 'o1').applied, undefined);
  s.redoEdit();
  assert.ok(get(s, 'o1').applied);
  consistent(s);
});

await test('a new price counts wherever the item is, and it says so', async () => {
  const s = await open();
  const t = tryOrder(read(s), order([more(s, 'A/P', 0, 11)]));
  assert.deepEqual(t.lines, [{ problem: null, below: false, shared: 1 }]);
  near(t.after.amounts.pem, 243.4 + 11 + 3);
});

await test('what cannot go in says why, and the rest of the figures leave it out', async () => {
  const s = await open();
  const lines = [
    more(s, 'A/P', -11), { ...more(s, 'A/P', 1), item: null }, more(s, 'A/%25C', 1), added({ code: 'P' }), added({ chapter: null }), added({ code: 'N' }), added({ code: 'N' })
  ];
  const t = tryOrder(read(s), order(lines));
  assert.deepEqual(t.lines.map((l) => [l.problem, l.below]), [[null, true], ['gone', false], ['percent', false], ['takenCode', false], ['gone', false], [null, false], ['takenCode', false]]);
  assert.equal(t.fits, false);
  assert.equal(applyingOrder(read(s), 'o1', order(lines), '', ''), null);
  assert.equal(tryOrder(read(s), order([])).fits, false);
  assert.equal(tryOrder(read(s), order([])).after, read(s));
});

await test('a line whose price is refused does not leave its quantity', async () => {
  const s = await openBytes(latin('~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||O||~D|R##|A#\\1\\1\\|~C|A#||a||~D|A#|S\\1\\10\\|~C|S|ud|s||~D|S|M\\1\\0\\|~C|M|kg|m|3|'));
  const t = tryOrder(read(s), order([more(s, 'A/S', 5, 1e13)]));
  if (t.lines[0].problem) assert.deepEqual([t.changes, t.after], [[], read(s)]);
  else assert.equal(t.changes.length, 2);
});

await test('the totals of all of them, one over another', async () => {
  const s = await open();
  put(s, 'o1', order([added()]));
  apply(s, 'o1');
  put(s, 'o2', order([more(s, 'A/P', 2)]));
  put(s, 'o3', order([more(s, 'A/P', 0, 20)], { status: 'sent' }));
  put(s, 'o4', order([more(s, 'A/P', 100)], { status: 'rejected' }));
  put(s, 'o5', order([added({ chapter: null })], { status: 'draft' }));
  const t = ordersTotals(read(s));
  near(t.applied, 100);
  near(t.now, 343.4);
  near(t.approved, 343.4 + 22);
  // 12 of A and 3 of B, 10 more each, with the percentage of A.
  near(t.pending, 343.4 + 22 + 132 + 30);
  assert.equal(t.unfit, 1);
  assert.deepEqual([...t.each.keys()], ['o2', 'o3', 'o4', 'o5']);
  near(t.each.get('o4').pem, 1100);
  assert.deepEqual(t.each.get('o5'), { pem: 0, fits: false });
});

await test('the totals are those of now after any other change', async () => {
  const s = await open();
  put(s, 'o1', order([more(s, 'A/P', 2), added()]));
  put(s, 'o2', order([more(s, 'A/P', 0, 20)], { status: 'sent' }));
  const fresh = () => {
    // Another tree is another budget: nothing is known of it.
    const now = read(s);
    return ordersTotals({ ...now, budget: { ...now.budget, root: { ...now.budget.root } } });
  };
  const check = () => assert.deepEqual(ordersTotals(read(s)), fresh());
  check();
  for (const change of [
    { do: 'extras', rows: [['orders', 'o1', { ...get(s, 'o1'), title: 'Otra' }]] },
    { do: 'extras', rows: [['orders', 'o1', order([more(s, 'A/P', 7)])]] },
    { do: 'extras', rows: [['orders', 'o2', { ...get(s, 'o2'), status: 'approved' }]] },
    { do: 'unit-price', key: 'P', price: 13 },
    { do: 'quantity', id: 'B/P', quantity: 9 },
    { do: 'decimals', decimals: { amount: 0 } }
  ]) {
    assert.equal(s.edit(change), null);
    check();
  }
  s.undoEdit();
  check();
});

await test('the lines follow their items, and the order never goes away', async () => {
  const s = await open();
  put(s, 'o1', order([more(s, 'A/Q', 1), added()]));
  s.edit({ do: 'code', key: 'Q', code: 'Q2' });
  s.edit({ do: 'code', key: 'B', code: 'B2' });
  assert.deepEqual([get(s, 'o1').lines[0].item, get(s, 'o1').lines[1].chapter], ['A/Q2', 'B2']);
  s.edit({ do: 'delete', ids: ['A/Q2', 'B2'] });
  assert.deepEqual([get(s, 'o1').lines[0].item, get(s, 'o1').lines[1].chapter, get(s, 'o1').lines[0].code], [null, null, 'Q']);
  s.undoEdit();
  assert.equal(get(s, 'o1').lines[0].item, 'A/Q2');
});

await test('numbers go on, and what is not an order is refused', async () => {
  const s = await open();
  assert.deepEqual(nextOrder(read(s).budget), { key: 'o1', number: '1' });
  for (const n of [1, 2, 10]) put(s, `o${n}`, order([], { number: n === 10 ? 'A-7' : String(n) }));
  assert.deepEqual(nextOrder(read(s).budget), { key: 'o11', number: '3' });
  assert.deepEqual(ordersOf(read(s).budget).map(([key]) => key), ['o1', 'o2', 'o10']);
  for (const bad of [null, {}, order([{ kind: 'item' }]), order([], { status: 'x' }), order([more(s, 'A/P', Infinity)]), order([], { applied: {} })]) assert.equal(cleanOrder(bad), null);
  assert.equal(s.edit({ do: 'extras', rows: [['orders', 'o1', { lines: 3 }]] }), 'badNumber');
});

await test('they are kept in the file of the data, and the BC3 says what they changed', async () => {
  const s = await open();
  put(s, 'o1', order([more(s, 'A/Q', 1), added({ code: 'N1' })]));
  put(s, 'o2', order([more(s, 'B/P', 1, 12)], { status: 'sent', note: 'x\ny' }));
  apply(s, 'o1');
  const { budget } = read(s);
  const data = await readExtras(await writeExtras(budget));
  assert.equal(data.unread, 0);
  assert.deepEqual(data.extras.orders, budget.extras.orders);
  const file = saveBudget(new Uint8Array(await s.getState().source.file.arrayBuffer()), null, s.draft().patch);
  assert.deepEqual([file.different, file.pem], [[], null]);
  const again = readBudget(file.bytes).value;
  assert.equal(findItem(again.budget.root, 'A/Q').lines.at(-1).comment, 'Orden 1');
  assert.equal(openingExtras(again.budget, data).left, 0);
});

await test('with real files, and with many items', async () => {
  const dir = new URL('./models/bc3/', import.meta.url);
  const files = [new URL('./fixtures/generated/building-5d.bc3', import.meta.url)];
  if (existsSync(dir)) for (const n of readdirSync(dir).filter((n) => n.endsWith('.bc3'))) files.push(new URL(n, dir));
  for (const file of files) {
    const s = await openBytes(readFileSync(file));
    const { budget, amounts } = read(s);
    const items = leavesOf(budget.root).filter((i) => !amounts.percentItems.has(i.id));
    const some = [0, 0.3, 0.6, 0.99].map((x) => items[Math.floor(items.length * x)]);
    const parent = some[0].id.split('/').slice(0, -1).join('/');
    const lines = [...new Set(some)].map((i, n) => ({ ...lineOf(budget, i), quantity: 3, price: n === 1 ? amounts.items.get(i.id).price + 1 : null }));
    put(s, 'o1', order([...lines, added({ chapter: parent, code: 'ZZ-NUEVA' })]));
    const t0 = performance.now();
    const t = tryOrder(read(s), get(s, 'o1'));
    const ms = performance.now() - t0;
    if (!t.fits) {
      console.log(`      ${file.pathname.split('/').at(-1)}: ${JSON.stringify(t.lines.map((l) => l.problem))}`);
      continue;
    }
    const diff = compareBudgets(read(s), t.after);
    near(diff.totals.pem.delta, t.after.amounts.pem - amounts.pem);
    apply(s, 'o1');
    near(read(s).amounts.pem, t.after.amounts.pem);
    consistent(s);
    const saved = saveBudget(new Uint8Array(readFileSync(file)), null, s.draft().patch);
    assert.deepEqual(saved.different, [], file.pathname);
    console.log(`      ${file.pathname.split('/').at(-1)}: ${items.length} items, ${amounts.pem} -> ${t.after.amounts.pem}, ${ms.toFixed(0)} ms`);
  }
});

console.log(`t266: ${passed} passed`);
