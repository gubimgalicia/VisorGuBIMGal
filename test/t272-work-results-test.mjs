// What each item is costing, and what it will have cost in the end (`workResults.ts`).
// Run: node --experimental-strip-types test/t272-work-results-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const C = await import('../src/domain/cost/contracts.ts');
const I = await import('../src/domain/cost/invoices.ts');
const { workResults } = await import('../src/domain/cost/workResults.ts');
const { cleanExpense } = await import('../src/domain/cost/purchaseData.ts');
const { closeCertification } = await import('../src/domain/cost/certification.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// P: 10 m2 at 10, with 2 bricks at 1 each. Q: 5 m at 4, with 4 bricks. X: 1 % of what is before it. In A, and Z alone in B.
const FILE =
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\13\\6\\0\\21|~C|R##||Obra||~D|R##|A#\\1\\1\\B#\\1\\1\\|~C|A#||a||~C|B#||b||' +
  '~D|A#|P\\1\\10\\Q\\1\\5\\%X\\1\\0.01\\|~D|B#|Z\\1\\3\\|~C|P|m2|p|10|~C|Q|m|q|4|~C|Z|u|z|100|~C|%X|%|x|0|' +
  '~C|LAD|ud|brick|1||3|~C|MO|h|man|8||1|~D|P|LAD\\1\\2\\MO\\1\\1\\|~D|Q|LAD\\1\\4\\|';
const D1 = '2026-11-01', D2 = '2026-12-01';
const read = (s) => s.getState().read;
const budget = (s) => read(s).budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
async function open(costs = { P: 8, Q: 3, Z: 80 }) {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(FILE)], 'a.bc3'));
  run(s, ['suppliers', 's1', { name: 'Uno' }], ...Object.entries(costs).map(([k, v]) => ['costs', k, v]));
  return s;
}
const work = (s, id, ref, quantity, price, more = {}) => ({ ...P.workLine(budget(s), P.workOf(budget(s), ref), id), quantity, price, ...more });
const other = (id, price, more = {}) => ({ ...P.otherLine(id), summary: id, price, ...more });
const bricks = (id, quantity, price, more = {}) => ({ ...P.otherLine(id), kind: 'material', ref: 'LAD', code: 'LAD', unit: 'ud', quantity, price, ...more });
const bill = (s, key, lines, fields = {}) => run(s, ['invoices', key, { ...I.NO_INVOICE, date: D1, supplier: 's1', lines, ...fields }]);
const agree = (s, key, lines, fields = {}) => run(s, ['contracts', key, C.newContract(budget(s), 'contract', D1, { supplier: 's1', status: 'signed', lines, ...fields })]);
const cert = (quantities, number = 1) => ({ number, date: D2, quantities });
const results = (s, ...certs) => workResults(read(s), certs);
const pick = (r, id, ...fields) => fields.map((f) => r.items.get(id)[f]);
/** Every cent that is spent is in some item, in some chapter or in what is not assigned. */
function adds(s, r) {
  const items = [...r.costs.values()].flat().reduce((n, c) => n + c.amount, 0);
  assert.ok(Math.abs(items + r.unassigned.spent - r.items.get('').spent) < 1e-6, `${items} + ${r.unassigned.spent} = ${r.items.get('').spent}`);
}

await test('with nothing spent, it costs what it was going to, percentages included', async () => {
  const s = await open();
  const r = results(s);
  assert.deepEqual(pick(r, 'A/P', 'planned', 'spent', 'final', 'overEnd', 'sale', 'done'), [80, 0, 80, 0, 100, null]);
  assert.deepEqual(pick(r, 'A/%25X', 'planned', 'final'), [0.95, 0.95]);
  assert.deepEqual(pick(r, '', 'planned', 'final', 'sale', 'missing'), [335.95, 335.95, 421.2, 0]);
  assert.equal(r.charged.end, 501.23, 'with 13 % and 6 %');
  assert.equal(r.charged.now, 0);
});

await test('an item without a cost is said, and stays out of what is compared', async () => {
  const s = await open({ P: 8, Q: 3 });
  const r = results(s);
  assert.deepEqual(pick(r, 'B/Z', 'planned', 'final', 'overEnd', 'missing', 'knownSale'), [null, null, null, 1, 0]);
  assert.deepEqual(pick(r, '', 'final', 'sale', 'knownSale', 'missing'), [95.95, 421.2, 121.2, 1]);
  assert.equal(r.charged.end, 144.23);
  // All of it is done: nothing is left to know.
  bill(s, 'i1', [work(s, 'l1', 'B/Z', 3, 90)]);
  assert.deepEqual(pick(results(s, cert({ 'B/Z': 3 })), 'B/Z', 'final', 'overEnd', 'missing'), [270, null, 0]);
});

await test('a subcontracted item ends at what is agreed, charged little by little', async () => {
  const s = await open();
  agree(s, 'c1', [work(s, 'l1', 'A/P', 10, 9)]);
  assert.deepEqual(pick(results(s), 'A/P', 'spent', 'final', 'overEnd'), [0, 90, 10]);
  bill(s, 'i1', [work(s, 'l1', 'A/P', 4, 9, { of: 'l1' })], { contract: 'c1' });
  assert.deepEqual(pick(results(s, cert({ 'A/P': 4 })), 'A/P', 'spent', 'done', 'overNow', 'final'), [36, 32, 4, 90]);
  bill(s, 'i2', [work(s, 'l1', 'A/P', 7, 9, { of: 'l1' })], { contract: 'c1' });
  assert.deepEqual(pick(results(s), 'A/P', 'spent', 'final'), [99, 99], 'more than agreed');
  bill(s, 'i2', [work(s, 'l1', 'A/P', 7, 9, { of: 'l1' })], { contract: 'c1', status: 'rejected' });
  assert.deepEqual(pick(results(s), 'A/P', 'spent', 'final'), [36, 90], 'what is rejected is not spent');
  bill(s, 'i2', [work(s, 'l1', 'A/P', 7, 9)], { kind: 'issued', supplier: null });
  assert.deepEqual(pick(results(s), 'A/P', 'spent'), [36], 'nor is what is charged to the client');
});

await test('half of it agreed: the rest costs what it was going to; a draft agrees nothing', async () => {
  const s = await open();
  agree(s, 'c1', [work(s, 'l1', 'A/P', 6, 9)]);
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [54 + 32]);
  agree(s, 'c1', [work(s, 'l1', 'A/P', 6, 9)], { status: 'draft' });
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [80]);
  // Agreed as a whole: it is not 1 m2.
  agree(s, 'c1', [work(s, 'l1', 'A/P', 1, 85, { unit: 'PA' })]);
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [85]);
  // Without a contract, what is charged is done and the rest is to come.
  run(s, ['contracts', 'c1', null]);
  bill(s, 'i1', [work(s, 'l1', 'A/P', 4, 9)]);
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [36 + 48]);
});

await test('what has come and is not charged is spent once, before and after its invoice', async () => {
  const s = await open();
  agree(s, 'c1', [work(s, 'l1', 'B/Z', 3, 90)], { kind: 'order' });
  assert.deepEqual(pick(results(s), 'B/Z', 'spent', 'final'), [0, 270]);
  run(s, ['deliveries', 'd1', { ...I.newDelivery(budget(s), D1, 'c1'), lines: [work(s, 'l1', 'B/Z', 2, 0, { of: 'l1' })] }]);
  let r = results(s);
  assert.deepEqual(pick(r, 'B/Z', 'spent', 'final'), [180, 270]);
  assert.equal(r.costs.get('B/Z')[0].delivered, true);
  bill(s, 'i1', [work(s, 'l1', 'B/Z', 2, 90, { of: 'l1' })], { contract: 'c1', deliveries: ['d1'] });
  r = results(s);
  assert.deepEqual(pick(r, 'B/Z', 'spent', 'final'), [180, 270]);
  // A credit note alone is not something that comes.
  run(s, ['deliveries', 'd1', null]);
  bill(s, 'i1', [work(s, 'l1', 'B/Z', -1, 90, { of: 'l1' })], { contract: 'c1' });
  assert.deepEqual(pick(results(s), 'B/Z', 'spent'), [-90]);
  // Without an agreed price nobody knows what it costs.
  run(s, ['deliveries', 'd2', { number: '', date: D1, supplier: 's1', contract: null, note: '', lines: [work(s, 'l1', 'B/Z', 2, 0)] }]);
  assert.equal(results(s).unpriced, 1);
  bill(s, 'i2', [work(s, 'l1', 'B/Z', 2, 90)], { deliveries: ['d2'] });
  assert.equal(results(s).unpriced, 0);
});

await test('a material is shared by what each item needs, to the cent', async () => {
  const s = await open();
  // 20 for P and 20 for Q.
  bill(s, 'i1', [bricks('l1', 40, 1.0125)]);
  let r = results(s);
  assert.deepEqual([pick(r, 'A/P', 'spent'), pick(r, 'A/Q', 'spent')].flat(), [20.25, 20.25]);
  assert.deepEqual([r.loose.length, r.loose[0].among, r.loose[0].to], [1, 2, null]);
  bill(s, 'i1', [bricks('l1', 1, 0.01)]);
  r = results(s);
  assert.equal(pick(r, 'A/P', 'spent')[0] + pick(r, 'A/Q', 'spent')[0], 0.01);
  adds(s, r);
  // Said by hand, it is all of one.
  bill(s, 'i1', [bricks('l1', 40, 1, { to: 'A/Q' })]);
  r = results(s);
  assert.deepEqual([pick(r, 'A/P', 'spent')[0], pick(r, 'A/Q', 'spent')[0], r.loose[0].to], [0, 40, 'A/Q']);
  adds(s, r);
});

await test('bricks that wait for their work are not bought twice', async () => {
  const s = await open();
  bill(s, 'i1', [bricks('l1', 40, 1)]);
  // 1 of 10 m2 done: 8 of cost earned, 2 bricks used, 18 waiting.
  const r = results(s, cert({ 'A/P': 1 }));
  assert.deepEqual(pick(r, 'A/P', 'spent', 'stock', 'done', 'overNow'), [20, 18, 8, -6]);
  assert.deepEqual(pick(r, 'A/P', 'final'), [20 + 72 - 18]);
  // They were dearer than in the budget: that is what it costs of more, from now on.
  bill(s, 'i1', [bricks('l1', 40, 1.5)]);
  assert.deepEqual(pick(results(s, cert({ 'A/P': 1 })), 'A/P', 'final'), [30 + 72 - 18]);
  // With nothing certified it says nothing of the end until it is more than all.
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [80]);
});

await test('own costs, for an item, a chapter or nobody', async () => {
  const s = await open();
  const own = (key, price, to) => ['expenses', key, { date: D1, kind: 'labour', summary: key, quantity: 2, price, to }];
  run(s, own('e1', 10, 'A/P'), own('e2', 5, 'A'), own('e3', 1, null));
  const r = results(s, cert({ 'A/P': 5 }));
  assert.deepEqual(pick(r, 'A/P', 'spent', 'done', 'final'), [20, 40, 60]);
  assert.deepEqual(pick(r, 'A', 'spent', 'final', 'overEnd'), [30, 60 + 15 + 0.95 + 10, -10]);
  assert.deepEqual(pick(r, '', 'spent', 'overEnd'), [32, -8]);
  assert.deepEqual(r.unassigned, { spent: 2, left: 0 });
  adds(s, r);
  assert.equal(cleanExpense({ kind: 'x', quantity: 1, price: 1 }), null);
  assert.equal(cleanExpense({ kind: 'labour', quantity: Infinity, price: 1 }), null);
});

await test('what is agreed for nobody is still to come, and an invoice without lines of the contract is part of it', async () => {
  const s = await open();
  agree(s, 'c1', [work(s, 'l1', 'A/P', 10, 9), other('l2', 10)]);
  let r = results(s);
  assert.deepEqual([r.unassigned, pick(r, '', 'final')[0]], [{ spent: 0, left: 10 }, 90 + 15 + 0.95 + 240 + 10]);
  bill(s, 'i1', [other('l1', 50)], { contract: 'c1' });
  r = results(s);
  assert.equal(r.unassigned.spent, 50);
  assert.deepEqual([pick(r, 'A/P', 'final')[0], r.unassigned.left], [45, 5], 'half of the contract');
  assert.equal(pick(r, '', 'final')[0], 50 + 45 + 5 + 15 + 0.95 + 240);
  // Said whose it is, on the line of the contract: it is of all its invoices.
  agree(s, 'c1', [other('l1', 10, { to: 'B' })]);
  bill(s, 'i1', [other('l1', 4, { of: 'l1', quantity: 0.4, price: 10 })], { contract: 'c1' });
  r = results(s);
  assert.deepEqual([pick(r, 'B', 'spent', 'final'), r.unassigned], [[4, 250], { spent: 0, left: 0 }]);
});

await test('what somebody writes is what it will cost, but not less than what is spent', async () => {
  const s = await open();
  run(s, ['finals', 'A/P', 70]);
  assert.deepEqual(pick(results(s), 'A/P', 'final', 'written', 'overEnd'), [70, true, -10]);
  bill(s, 'i1', [work(s, 'l1', 'A/P', 9, 9)]);
  assert.deepEqual(pick(results(s), 'A/P', 'final'), [81]);
});

await test('what is sold: more than in the budget, and what is closed at its price', async () => {
  const s = await open();
  let r = results(s, cert({ 'A/P': 12 }));
  assert.deepEqual(pick(r, 'A/P', 'sale', 'sold', 'done', 'final'), [120, 120, 96, 96], 'nothing has been written of what it cost');
  assert.deepEqual(r.silent, ['A/P']);
  const closed = closeCertification(budget(s), read(s).amounts, cert({ 'A/P': 5 }));
  assert.equal(s.edit({ do: 'prices', prices: [['P', 20]] }), null);
  r = results(s, closed);
  assert.deepEqual(pick(r, 'A/P', 'sold', 'sale'), [50, 150]);
  assert.equal(r.charged.now, closed.closed.pec);
  // Certifications do not come in order.
  assert.equal(results(s, cert({ 'A/P': 2 }, 2), closed).certification, 2);
});

await test('it all follows the items, and goes with the data file', async () => {
  const s = await open();
  run(s, ['expenses', 'e1', { date: D1, kind: 'labour', summary: 'x', quantity: 1, price: 7, to: 'A/P' }], ['finals', 'A/P', 70]);
  bill(s, 'i1', [other('l1', 3, { to: 'A/P' })]);
  assert.equal(s.edit({ do: 'code', key: 'P', code: 'P2' }), null);
  assert.deepEqual(pick(results(s), 'A/P2', 'spent', 'final'), [10, 70]);
  const file = await readExtras(await writeExtras(budget(s)));
  assert.equal(JSON.stringify(file).split('"to":"A/P2"').length, 3);
  assert.equal(s.edit({ do: 'delete', ids: ['A/P2'] }), null);
  const r = results(s);
  assert.deepEqual([r.unassigned.spent, budget(s).extras.finals], [10, undefined], 'the money stays');
  adds(s, r);
  s.undoEdit();
  assert.deepEqual(pick(results(s), 'A/P2', 'spent'), [10]);
});

await test('60,000 items, with a material in all of them', async () => {
  const n = 60000, chapters = 60;
  let text = FILE.split('~C|R##')[0] + '~C|R##||Obra||~C|LAD|ud|brick|1||3|';
  const heads = [];
  for (let c = 0; c < chapters; c++) {
    heads.push(`C${c}#\\1\\1\\`);
    text += `~C|C${c}#||c||~D|C${c}#|${Array.from({ length: n / chapters }, (_, i) => `I${c}_${i}\\1\\2\\`).join('')}|`;
  }
  for (let c = 0; c < chapters; c++) for (let i = 0; i < n / chapters; i++) text += `~C|I${c}_${i}|m|i|2|~D|I${c}_${i}|LAD\\1\\2\\|`;
  text += `~D|R##|${heads.join('')}|`;
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(text)], 'b.bc3'));
  run(s, ['costs', 'I0_0', 1]);
  bill(s, 'i1', [bricks('l1', 240000, 1), bricks('l2', 7, 1.01)]);
  const t0 = performance.now();
  const r = results(s, cert({ 'C0/I0_0': 1 }));
  const ms = performance.now() - t0;
  assert.equal(r.items.get('').spent, 240007.07);
  adds(s, r);
  console.log(`      ${Math.round(ms)} ms`);
  assert.ok(ms < 5000, `${ms} ms`);
});

console.log(`t272: ${passed} passed`);
