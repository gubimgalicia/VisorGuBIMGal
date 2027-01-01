// When the money of the work comes in and goes out (`cashFlow.ts`).
// Run: node --experimental-strip-types test/t273-cash-flow-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const C = await import('../src/domain/cost/contracts.ts');
const I = await import('../src/domain/cost/invoices.ts');
const { cashFlow, cashTerms, addMonths } = await import('../src/domain/cost/cashFlow.ts');
const { cleanCashTerms, cleanInvoice } = await import('../src/domain/cost/purchaseData.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// Without overhead nor profit: P is 100 m2 at 10. Its cost is 8.
const FILE = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||Obra||~D|R##|P\\1\\100\\Z\\1\\1\\|~C|P|m2|p|10|~C|Z|u|z|500|';
const today = '2026-06-15';
const read = (s) => s.getState().read;
const budget = (s) => read(s).budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
const TERMS = { opening: 0, clientDays: 30, supplierDays: 30, clientRetention: 0, costVat: 21, guarantee: 12, end: '' };
const terms = (s, fields) => run(s, ['cash', 'terms', { ...TERMS, ...fields }]);
async function open(costs = { P: 8, Z: 400 }) {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(FILE)], 'a.bc3'));
  run(s, ['suppliers', 's1', { name: 'Uno' }], ...Object.entries(costs).map(([k, v]) => ['costs', k, v]));
  return s;
}
const line = (price, more = {}) => ({ ...P.otherLine('l1'), summary: 'x', price, ...more });
const bill = (s, key, price, fields = {}) => run(s, ['invoices', key, { ...I.NO_INVOICE, date: '2026-05-01', supplier: 's1', vat: 21, lines: [line(price)], ...fields }]);
const agree = (s, key, price, fields = {}) => run(s, ['contracts', key, C.newContract(budget(s), 'contract', '2026-05-01', { supplier: 's1', status: 'signed', lines: [line(price)], ...fields })]);
const flow = (s, { certs = [], plan = null, forecast = false, at = today } = {}) => cashFlow(read(s), certs, { today: at, plan, forecast });
const all = (f) => [...f.months.flatMap((m) => m.movements), ...f.undated];
const say = (list) => list.map((m) => [m.kind, m.state, m.date, m.amount]);
const cents = (n) => Math.round(n * 100) / 100;
/** Nothing is lost between the movements and the months. */
function adds(f) {
  assert.equal(cents(f.opening + f.months.flatMap((m) => m.movements).reduce((n, m) => n + m.amount, 0)), f.end);
  f.months.forEach((m, i) => assert.equal(cents((i ? f.months[i - 1].balance : f.opening) + m.in + m.out), m.balance, m.month));
}

await test('nothing written, nothing moves', async () => {
  const f = flow(await open());
  assert.deepEqual([f.months, f.undated, f.now, f.end, f.lowest], [[], [], 0, 0, { date: today, balance: 0 }]);
});

await test('invoices with VAT, paid on their day, owed on their due day, and late today', async () => {
  const s = await open();
  terms(s, { opening: 1000 });
  bill(s, 'i1', 100, { status: 'paid', paid: '2026-05-20' });
  bill(s, 'i2', 200, { due: '2026-07-10' });
  bill(s, 'i3', 300, { due: '2026-06-01', status: 'approved' });
  bill(s, 'i4', 999, { status: 'rejected' });
  bill(s, 'i5', 500, { kind: 'issued', supplier: null, due: '2026-08-31' });
  const f = flow(s);
  assert.deepEqual(say(all(f)), [['invoice', 'done', '2026-05-20', -121], ['invoice', 'late', today, -363], ['invoice', 'owed', '2026-07-10', -242], ['invoice', 'owed', '2026-08-31', 605]]);
  assert.deepEqual(f.months.map((m) => [m.month, m.in, m.out, m.balance]), [['2026-05', 0, -121, 879], ['2026-06', 0, -363, 516], ['2026-07', 0, -242, 274], ['2026-08', 605, 0, 879]]);
  assert.deepEqual([f.now, f.lowest, f.late], [879, { date: '2026-07-10', balance: 274 }, { in: 0, out: -363 }]);
  adds(f);
});

await test('due today is not late, and without a due day the terms say', async () => {
  const s = await open();
  bill(s, 'i1', 100, { due: today });
  bill(s, 'i2', 100, { date: '2026-06-01' });
  bill(s, 'i3', 100, { date: '' });
  bill(s, 'i4', 100, { status: 'paid', paid: '', due: '2026-05-31' });
  assert.deepEqual(say(all(flow(s))), [['invoice', 'done', '2026-05-31', -121], ['invoice', 'owed', today, -121], ['invoice', 'owed', '2026-07-01', -121], ['invoice', 'owed', '', -121]]);
});

await test('what is kept is paid apart: when it is given back, when it is written, or after the guarantee', async () => {
  const s = await open();
  agree(s, 'c1', 1000, { end: '2026-08-31', retention: 5 });
  const paid = { status: 'paid', paid: '2026-05-31', retention: 5 };
  bill(s, 'i1', 100, { ...paid, contract: 'c1' });
  bill(s, 'i2', 100, { ...paid, release: '2027-01-15' });
  bill(s, 'i3', 100, { ...paid, release: '2026-06-01', released: '2026-06-10' });
  bill(s, 'i4', 100, { ...paid, release: '2026-06-01' });
  bill(s, 'i5', 100, paid);
  const f = flow(s);
  assert.deepEqual(say(all(f)).filter(([kind]) => kind === 'retention'), [
    ['retention', 'done', '2026-06-10', -5], ['retention', 'late', today, -5], ['retention', 'owed', '2027-01-15', -5], ['retention', 'owed', '2027-08-31', -5], ['retention', 'owed', '', -5]
  ]);
  assert.equal(f.now, -585);
  assert.equal(I.invoiceSums(budget(s), 'received', today).kept, 20, 'what was given back is not kept');
  adds(f);
});

await test('a credit note gives money back, and own costs go out on their day', async () => {
  const s = await open();
  bill(s, 'i1', -100, { due: '2026-07-01' });
  const cost = { kind: 'labour', summary: 'x', quantity: 2, price: 10, to: null };
  run(s, ['expenses', 'e1', { ...cost, date: '2026-06-01' }], ['expenses', 'e2', { ...cost, date: '2026-07-02' }], ['expenses', 'e3', { ...cost, date: '' }]);
  const f = flow(s);
  assert.deepEqual(say(all(f)), [['expense', 'done', '2026-06-01', -20], ['invoice', 'owed', '2026-07-01', 121], ['expense', 'owed', '2026-07-02', -20], ['expense', 'owed', '', -20]]);
  adds(f);
});

await test('on one day what goes out counts first', async () => {
  const s = await open();
  bill(s, 'i1', 100, { kind: 'issued', due: '2026-07-01' });
  bill(s, 'i2', 100, { due: '2026-07-01' });
  const f = flow(s);
  assert.deepEqual([f.lowest, f.end], [{ date: '2026-07-01', balance: -121 }, 0]);
});

await test('the rest of the work goes by the months of the plan, and every cent of it is there', async () => {
  const s = await open();
  const plan = [{ month: '2026-05', amount: 900 }, { month: '2026-06', amount: 100 }, { month: '2026-08', amount: 200 }];
  const f = flow(s, { plan, forecast: true });
  // 1200 of cost and 1500 of sale, one and two thirds.
  assert.deepEqual(say(all(f)), [['cost', 'forecast', '2026-07-30', -484], ['sale', 'forecast', '2026-07-30', 605], ['cost', 'forecast', '2026-09-30', -968], ['sale', 'forecast', '2026-09-30', 1210]]);
  assert.equal(f.end, 363);
  assert.ok(f.months.every((m) => m.forecast === m.movements.length > 0));
  adds(f);
});

await test('an end that is written goes before the plan; without either, nobody knows when', async () => {
  const s = await open();
  terms(s, { end: '2026-07-31' });
  const plan = [{ month: '2027-01', amount: 1 }];
  assert.deepEqual([...new Set(all(flow(s, { plan, forecast: true })).map((m) => m.date))], ['2026-07-30', '2026-08-30']);
  for (const end of ['', '2026-01-31']) {
    terms(s, { end });
    const f = flow(s, { plan: null, forecast: true });
    assert.deepEqual(say(f.undated), [['cost', 'forecast', '', -1452], ['sale', 'forecast', '', 1815]]);
    assert.deepEqual(f.months, []);
  }
});

await test('a contract is paid in its own months and terms, and not twice', async () => {
  const s = await open();
  const P100 = { ...P.workLine(budget(s), P.workOf(budget(s), 'P'), 'l1'), quantity: 100, price: 9 };
  agree(s, 'c1', 0, { lines: [P100], start: '2026-07-01', end: '2026-08-31', days: 60, retention: 10, vat: 0 });
  terms(s, { end: '2026-06-30' });
  const f = flow(s, { forecast: true });
  const of = (kind) => say(all(f)).filter((m) => m[0] === kind);
  assert.deepEqual(of('contract'), [['contract', 'forecast', '2026-09-29', -405], ['contract', 'forecast', '2026-10-30', -405]]);
  assert.deepEqual(of('retention'), [['retention', 'forecast', '2027-08-31', -45], ['retention', 'forecast', '2027-08-31', -45]]);
  assert.deepEqual(of('cost'), [['cost', 'forecast', '2026-07-30', -484]], 'only Z: P is contracted');
  adds(f);
  // A part of it invoiced: the rest is what is left.
  bill(s, 'i1', 0, { contract: 'c1', vat: 0, lines: [{ ...P100, quantity: 40, of: 'l1' }] });
  const later = all(flow(s, { forecast: true })).filter((m) => m.key === 'c1' || m.key === 'i1').reduce((n, m) => n + m.amount, 0);
  assert.equal(cents(later), -900);
});

await test('what has come and is not charged is paid from today', async () => {
  const s = await open();
  const P100 = { ...P.workLine(budget(s), P.workOf(budget(s), 'P'), 'l1'), quantity: 100, price: 9 };
  agree(s, 'c1', 0, { lines: [P100], end: '2026-07-31', days: 10, vat: 0 });
  run(s, ['deliveries', 'd1', { number: '', date: today, supplier: 's1', contract: 'c1', note: '', lines: [{ ...P100, quantity: 30, of: 'l1' }] }]);
  const moves = say(all(flow(s, { forecast: true }))).filter((m) => m[0] === 'delivered' || m[0] === 'contract');
  assert.deepEqual(moves, [['delivered', 'forecast', '2026-06-25', -270], ['contract', 'forecast', '2026-07-10', -315], ['contract', 'forecast', '2026-08-10', -315]]);
});

await test('what is certified and not invoiced comes once, and an advance is taken off the rest', async () => {
  const s = await open();
  terms(s, { end: '2026-06-30', clientRetention: 5 });
  const certs = [{ number: 1, date: '2026-05-31', quantities: { P: 40 } }];
  const ins = (f) => say(all(f)).filter((m) => m[3] > 0 && m[1] === 'forecast');
  assert.deepEqual(ins(flow(s, { certs, forecast: true })), [
    ['certified', 'forecast', '2026-06-30', 464], ['sale', 'forecast', '2026-07-30', 1276], ['retention', 'forecast', '2027-06-30', 20], ['retention', 'forecast', '2027-06-30', 55]
  ]);
  bill(s, 'i1', 400, { kind: 'issued', certification: 1, retention: 5 });
  assert.deepEqual(ins(flow(s, { certs, forecast: true })).map((m) => m[0]), ['sale', 'retention']);
  bill(s, 'i2', 600, { kind: 'issued' });
  const f = flow(s, { certs, forecast: true });
  assert.equal(cents(all(f).filter((m) => m.amount > 0).reduce((n, m) => n + m.amount, 0)), 1815, 'the whole sale, with VAT, once');
});

await test('an item whose cost is not known brings only what is certified', async () => {
  const s = await open({ P: 8 });
  terms(s, { end: '2026-06-30' });
  const sale = (certs) => all(flow(s, { certs, forecast: true })).filter((m) => m.amount > 0).map((m) => [m.kind, m.amount]);
  assert.deepEqual(sale([]), [['sale', 1210]]);
  assert.deepEqual(sale([{ number: 1, date: '2026-06-01', quantities: { Z: 1 } }]), [['certified', 605], ['sale', 1210]]);
});

await test('a year written wrong does not make thousands of months', async () => {
  const s = await open();
  bill(s, 'i1', 100, { due: '9026-07-01' });
  bill(s, 'i2', 100, { status: 'paid', paid: '0206-07-01' });
  agree(s, 'c1', 100, { end: '9999-12-31' });
  terms(s, { end: '9999-12-31' });
  const f = flow(s, { forecast: true, plan: [{ month: '9999-01', amount: 1 }] });
  assert.ok(f.months.length < 10, `${f.months.length}`);
  assert.equal(f.undated.filter((m) => m.kind === 'invoice').length, 2);
});

await test('months of any length', () => {
  assert.deepEqual([addMonths('2026-01-31', 1), addMonths('2027-08-31', 6), addMonths('2026-12-15', 1), addMonths('2026-05-10', 0), addMonths('', 3)], ['2026-02-28', '2028-02-29', '2027-01-15', '2026-05-10', '']);
});

await test('the terms and the dates of what is kept go to the file and back, and nothing wrong comes in', async () => {
  const s = await open();
  assert.equal(cashTerms(budget(s)).costVat, 21);
  terms(s, { opening: -50.5, end: '2027-01-01' });
  bill(s, 'i1', 100, { release: '2027-01-15', released: '2027-02-01' });
  const back = await readExtras(await writeExtras(budget(s)));
  const extras = back.extras ?? back.value?.extras ?? back;
  assert.deepEqual(extras.cash.terms, budget(s).extras.cash.terms);
  assert.equal(extras.invoices.i1.released, '2027-02-01');
  for (const wrong of [null, {}, { ...TERMS, opening: 'a' }, { ...TERMS, clientDays: -1 }, { ...TERMS, supplierDays: 1.5 }, { ...TERMS, costVat: 101 }, { ...TERMS, guarantee: 601 }]) assert.equal(cleanCashTerms(wrong), null, JSON.stringify(wrong));
  assert.equal(cleanCashTerms({ ...TERMS, end: 'mañana' }).end, '');
  assert.equal('release' in cleanInvoice({ ...I.NO_INVOICE, release: 'x' }), false);
});

await test('ten thousand invoices are counted at once', async () => {
  const s = await open();
  run(s, ...Array.from({ length: 10_000 }, (_, i) => ['invoices', `i${i + 1}`, { ...I.NO_INVOICE, date: '2026-05-01', due: `2026-0${(i % 9) + 1}-10`, supplier: 's1', vat: 21, lines: [line(1.11)] }]));
  const start = performance.now();
  const f = flow(s, { forecast: true });
  const ms = performance.now() - start;
  adds(f);
  assert.ok(ms < 1500, `${Math.round(ms)} ms`);
});

console.log(`t273-cash-flow-test: ${passed} pass`);
