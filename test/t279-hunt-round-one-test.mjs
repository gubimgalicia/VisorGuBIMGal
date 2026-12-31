// What the first round of the bug hunt found in prices, results, cash, invoices and books (R1-B01 to R1-B15).
// Run: node --experimental-strip-types test/t279-hunt-round-one-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget, priceIsWritten } = await import('../src/domain/cost/editBudget.ts');
const { adjustBudget } = await import('../src/domain/cost/adjustBudget.ts');
const { evaluateFormula } = await import('../src/domain/cost/measurement.ts');
const { closeCertification } = await import('../src/domain/cost/certification.ts');
const { computeFinalCostForecast } = await import('../src/domain/cost/costForecast.ts');
const { ordersTotals } = await import('../src/domain/cost/changeOrders.ts');
const P = await import('../src/domain/cost/purchases.ts');
const C = await import('../src/domain/cost/contracts.ts');
const I = await import('../src/domain/cost/invoices.ts');
const A = await import('../src/domain/cost/accounting.ts');
const R = await import('../src/domain/cost/priceRevision.ts');
const { NEW_TERMS } = await import('../src/domain/cost/revisionData.ts');
const { workResults } = await import('../src/domain/cost/workResults.ts');
const { cashFlow } = await import('../src/domain/cost/cashFlow.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

const failed = [];
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`  FAIL  ${name}\n${String(error.stack).slice(0, 700)}`);
  }
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const file = (records, rates = '0\\0\\0\\0\\21', amount = '2') => `~V|x|FIEBDC-3/2020|p||ANSI||2|~K|2\\2\\${amount}\\3\\2\\2\\2\\2\\EUR\\|${rates}|${records}`;
const parse = (text) => {
  const found = readBudget(typeof text === 'string' ? latin(text) : text);
  assert.ok(found.ok);
  return found.value;
};
const D1 = '2026-01-10', TODAY = '2026-01-20';
const read = (s) => s.getState().read;
const budget = (s) => read(s).budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
async function open(records, costs = {}, rates) {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(file(records, rates))], 'a.bc3'));
  run(s, ['suppliers', 's1', { name: 'Uno' }], ...Object.entries(costs).map(([k, v]) => ['costs', k, v]));
  return s;
}
const other = (id, price, more = {}) => ({ ...P.otherLine(id), summary: id, price, ...more });
const agree = (s, key, lines, fields = {}) => run(s, ['contracts', key, C.newContract(budget(s), 'contract', D1, { supplier: 's1', status: 'signed', lines, ...fields })]);
const bill = (s, key, lines, fields = {}) => run(s, ['invoices', key, { ...I.NO_INVOICE, number: key, date: D1, supplier: 's1', lines, ...fields }]);
const results = (s, ...certs) => workResults(read(s), certs);
const TWO = '~C|R##||O||~D|R##|01#\\1\\1\\|~C|01#||c||~D|01#|A\\1\\10\\B\\1\\10\\|~C|A|m|a|100|~C|B|m|b|100|';

// --- R1-B01 ---------------------------------------------------------------------------------------------------
const DESC = '~C|R##||O||~D|R##|A\\1\\10\\|~C|A|m|a|100|~D|A|M\\1\\2\\|~C|M|u|m|50|';
for (const basis of [{ from: 'breakdown', addIndirect: true }, { from: 'written', addIndirect: false }])
  await test(`a price of 0 in an item with a breakdown is 0, and it can have another one later (${basis.from})`, () => {
    const first = parse(file(DESC));
    let now = { budget: first.budget, amounts: budgetAmounts(first.budget, basis) };
    const price = (value) => {
      const next = editBudget(now, { do: 'price', id: 'A', price: value }).budget;
      now = { budget: next, amounts: budgetAmounts(next, basis) };
      return [now.amounts.items.get('A').price, now.amounts.pem];
    };
    assert.deepEqual(price(0), [0, 0]);
    assert.equal(budgetAmounts(parse(writeBc3(now.budget).bytes).budget, basis).pem, 0, 'saved and opened');
    if (basis.from === 'breakdown') assert.equal(priceIsWritten(now.budget, now.amounts, 'A'), false);
    assert.deepEqual(price(30), [30, 300]);
    assert.deepEqual(price(100), [100, 1000]);
  });
await test('a breakdown whose resources have no price still gives way to the written one', () => {
  assert.equal(parse(file('~C|R##||O||~D|R##|A\\1\\10\\|~C|A|m|a|100|~D|A|M\\1\\2\\|~C|M|u|m|0|')).amounts.pem, 1000);
});

// --- R1-B02, B03, B07, B11 -------------------------------------------------------------------------------------
await test('an order for an item is inside what it was going to cost, and what goes past it is not lost', async () => {
  const s = await open(TWO, { A: 80 });
  agree(s, 'c1', [other('l1', 500, { to: '01/A' })]);
  assert.equal(results(s).items.get('01/A').final, 800);
  agree(s, 'c1', [other('l1', 5000, { to: '01/A' })]);
  assert.equal(results(s).items.get('01/A').final, 5000);
  bill(s, 'i1', [other('l1', 5000, { of: 'l1', quantity: 0.2 })], { contract: 'c1' });
  assert.equal(results(s).items.get('01/A').final, 5000, 'charged little by little');
});
await test('an order for an item without a cost does not hide what others are still going to cost', async () => {
  const s = await open(TWO, { A: 100 });
  agree(s, 'c1', [other('l1', 1000, { to: '01/B' })], { vat: 0, end: '2026-02-20' });
  run(s, ['cash', 'terms', { opening: 0, clientDays: 30, supplierDays: 30, clientRetention: 0, costVat: 0, guarantee: 12, end: '2026-02-28' }]);
  const flow = cashFlow(read(s), [], { today: TODAY, plan: null, forecast: true });
  const out = (kind) => [...flow.months.flatMap((m) => m.movements), ...flow.undated].filter((m) => m.kind === kind).reduce((n, m) => n + m.amount, 0);
  assert.deepEqual([out('contract'), out('cost')], [-1000, -1000]);
});
await test('what is given back of a deduction is not counted twice', async () => {
  const s = await open('~C|R##||O||~D|R##|A\\1\\-10\\|~C|A|m|a|100|', { A: 100 });
  bill(s, 'i1', [other('l1', -400, { to: 'A' })]);
  assert.deepEqual(['spent', 'final'].map((f) => results(s).items.get('A')[f]), [-400, -1000]);
});
await test('what is left of a contract charged without lines adds up to the cent', async () => {
  const s = await open(TWO);
  agree(s, 'c1', [other('l1', 100), other('l2', 100), other('l3', 100)]);
  bill(s, 'i1', [other('x', 100)], { contract: 'c1' });
  const r = results(s);
  assert.deepEqual([r.ahead.get('c1').left, r.items.get('').final], [200, 300]);
});

// --- R1-B04 ---------------------------------------------------------------------------------------------------
const closed = (of, quantities) => closeCertification(of.budget, of.amounts, { number: 1, date: '2026-01-31', quantities });
await test('the final forecast keeps the prices of what is closed, and what is closed of items that are gone', () => {
  const first = parse(file(TWO));
  const cost = (of, quantities) => computeFinalCostForecast(of.budget, of.amounts, { certification: closed(first, quantities) });
  const after = (change) => {
    const next = editBudget(first, change).budget;
    return { budget: next, amounts: budgetAmounts(next, first.amounts.basis) };
  };
  const dearer = after({ do: 'price', id: '01/A', price: 200 });
  const half = cost(dearer, { '01/A': 5 });
  assert.deepEqual([half.certifiedPem, half.forecastPem, half.remainingPem], [500, 2500, 2000]);
  const whole = cost(dearer, { '01/A': 10 });
  assert.deepEqual([whole.rows[0].remainingQuantity, whole.rows[0].remainingAmount, whole.forecastPem], [0, 0, 2000]);
  const gone = cost(after({ do: 'delete', ids: ['01/A'] }), { '01/A': 10 });
  assert.deepEqual([gone.certifiedPem, gone.forecastPem, gone.remainingPem], [1000, 2000, 1000]);
  for (const f of [half, whole, gone]) assert.equal(f.rows.reduce((n, r) => n + r.forecastAmount, 0), f.forecastPem);
});

// --- R1-B05, B10 ----------------------------------------------------------------------------------------------
const HALF = { ...NEW_TERMS, weights: { S: 0.5 }, signed: '2030-01-15' };
const cert = (number, date, A) => ({ number, date, quantities: { '01/A': A } });
await test('a correction inside the first year lowers what is not revised', async () => {
  const s = await open(TWO);
  run(s, ['revision', 'terms', { ...HALF, contract: 1000 }], ['indices', '2030-01', { S: 100 }], ['indices', '2032-01', { S: 200 }]);
  const r = R.priceRevision(read(s), [cert(1, '2030-05-31', 3), cert(2, '2030-08-31', 2), cert(3, '2032-01-31', 3)]);
  assert.deepEqual(r.periods.map((p) => [p.net, p.revisable]), [[300, 0], [-100, 0], [100, 100]]);
});
await test('a revision charged without saying its certification does not ask for money back', async () => {
  const s = await open(TWO);
  run(s, ['revision', 'terms', { ...HALF, contract: 1000 }], ['indices', '2030-01', { S: 100 }], ['indices', '2032-01', { S: 200 }], ['indices', '2032-02', { S: 200 }]);
  const revision = () => R.priceRevision(read(s), [cert(1, '2032-01-31', 4), cert(2, '2032-02-28', 6)]);
  const [one, two] = revision().periods.map((p) => p.amount);
  assert.deepEqual([one, two], [100, 100]);
  bill(s, 'i1', [other('l1', 200, { revision: true })], { kind: 'issued', supplier: null, customer: 'x', certification: null });
  assert.deepEqual([1, 2].map((n) => R.revisionToInvoice(budget(s), revision(), n)), [0, 0]);
});

// --- R1-B06, B13 ----------------------------------------------------------------------------------------------
const LABELS = { concept: () => 'x', entry: Object.fromEntries(['number', 'date', 'account', 'concept', 'document', 'debit', 'credit'].map((k) => [k, k])) };
await test('the entries keep their cents when the budget writes its decimals with a minus', () => {
  const books = { entries: [{ number: 1, date: D1, document: '', lines: [{ account: '1', debit: 100.4, credit: 0 }, { account: '2', debit: 100.4, credit: 0 }, { account: '3', debit: 0, credit: 200.8 }] }] };
  assert.deepEqual(A.entriesCsv(books, LABELS, -2).match(/\d+,\d\d/g), ['100,40', '100,40', '200,80']);
});
await test('two invoices of ours with one number are said, whoever they are for', async () => {
  const s = await open(TWO);
  for (const [key, customer] of [['a', 'Uno'], ['b', 'Dos']]) bill(s, key, [other('l1', 10)], { kind: 'issued', supplier: null, customer, taxId: `B${key}`, number: 'F-1', status: 'approved' });
  const twice = () => A.booksOf(budget(s), '2026-01-01', '2026-12-31').problems.filter((p) => p.kind === 'twice').length;
  assert.equal(twice(), 1);
  run(s, ['suppliers', 's2', { name: 'Dos' }]);
  for (const [key, supplier] of [['a', 's1'], ['b', 's2']]) bill(s, key, [other('l1', 10)], { supplier, number: 'F-1', status: 'approved' });
  assert.equal(twice(), 0, 'two suppliers may use the same');
});

// --- R1-B08 ---------------------------------------------------------------------------------------------------
await test('a total that no price can reach is refused, not thrown', () => {
  const free = parse(file(TWO, '0\\13\\6\\100\\21'));
  for (const target of [500, 0]) assert.deepEqual(adjustBudget(free, { scope: '', figure: 'total', target, excluded: new Set() }), { refused: 'impossible' });
  const none = parse(file(TWO, '0\\-60\\-40\\0\\21'));
  assert.deepEqual(adjustBudget(none, { scope: '', figure: 'pec', target: 500, excluded: new Set() }), { refused: 'impossible' });
});

// --- R1-B09, B12 ----------------------------------------------------------------------------------------------
await test('charging more than has come is said, though only one of the invoices names its delivery', async () => {
  const s = await open(TWO);
  const line = { ...other('l1', 2), kind: 'material', unit: 'm', quantity: 100 };
  agree(s, 'c1', [line], { kind: 'order' });
  run(s, ['deliveries', 'd1', { ...I.newDelivery(budget(s), D1, 'c1'), number: 'd1', lines: [{ ...line, id: 'x', of: 'l1', quantity: 50 }] }]);
  const of = (id) => ({ ...line, id, of: 'l1', quantity: 50 });
  const kinds = (key) => [...I.invoiceProblems(budget(s), key, budget(s).extras.invoices[key], new Map()).lines.values()].flat().map((p) => p.kind);
  bill(s, 'f2', [of('b')], { contract: 'c1', date: '2026-01-12', deliveries: ['d1'] });
  assert.deepEqual(kinds('f2'), []);
  bill(s, 'f1', [of('a')], { contract: 'c1', date: '2026-01-11' });
  assert.deepEqual(kinds('f2'), ['overDelivered']);
});
await test('a material with a breakdown has the price that it gives', () => {
  const of = parse(file('~C|R##||O||~D|R##|A\\1\\10\\|~C|A|m|a|0|~D|A|X\\1\\1\\|~C|X|kg|mortar|0||3|~D|X|Y\\1\\10\\|~C|Y|kg|cement|5||3|'));
  assert.deepEqual(P.expectedOf(of, { kind: 'material', ref: 'X', unit: 'kg' }), { price: 50, from: 'budget' });
});

// --- R1-B14, B15 ----------------------------------------------------------------------------------------------
await test('ROUND takes the whole part of its decimals', () => {
  const none = [null, null, null, null];
  assert.deepEqual(['ROUND(10,2.5)', 'ROUND(1.239,2.9)', 'ROUND(1.239,2)'].map((f) => evaluateFormula(f, none)), [10, 1.24, 1.24]);
});
await test('what the applied orders add has no more decimals than the budget', async () => {
  const s = await open(TWO);
  const { root } = budget(s);
  const order = (now) => ({ lines: [], status: 'approved', applied: { before: 0, now } });
  const of = { budget: { ...budget(s), root: { ...root }, extras: { orders: { a: order(0.1), b: order(0.2) } } }, amounts: read(s).amounts };
  assert.equal(ordersTotals(of).applied, 0.3);
});

console.log(`\nt279: ${passed} passed, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
