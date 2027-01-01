// What the prices of a public contract change with the official indices (`priceRevision.ts`).
// Run: node --experimental-strip-types test/t276-price-revision-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const I = await import('../src/domain/cost/invoices.ts');
const R = await import('../src/domain/cost/priceRevision.ts');
const { FORMULAS, formulaOf } = await import('../src/domain/cost/priceFormulas.ts');
const { cleanIndices, cleanRevision, NEW_TERMS, weightSum } = await import('../src/domain/cost/revisionData.ts');
const { cleanInvoice } = await import('../src/domain/cost/purchaseData.ts');
const { cashFlow } = await import('../src/domain/cost/cashFlow.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
/** 1000 m2 at 100: 100,000. With 13 % and 6 % and 10 % off it charges 107,100. */
const file = (rates = '0\\0\\0\\0\\21') => `~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|${rates}|~C|R##||Obra||~D|R##|P\\1\\1000\\|~C|P|m2|p|100|`;
const read = (s) => s.getState().read;
const budget = (s) => read(s).budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
async function open(rates) {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(file(rates))], 'a.bc3'));
  return s;
}
/** Half is steel. The rest does not change. */
const HALF = { ...NEW_TERMS, weights: { S: 0.5 }, signed: '2030-01-15' };
const terms = (s, fields = {}) => run(s, ['revision', 'terms', { ...HALF, ...fields }]);
const steel = (s, values) => run(s, ...Object.entries(values).map(([month, S]) => ['indices', month, { S }]));
const cert = (number, date, P) => ({ number, date, quantities: { P } });
const revise = (s, certs) => R.priceRevision(read(s), certs);
const say = (r) => r.periods.map((p) => [p.number, p.net, p.revisable, p.coefficient?.k ?? null, p.amount]);

await test('the 81 official formulas: each adds up to one with what does not change', () => {
  assert.equal(FORMULAS.length, 81);
  assert.equal(new Set(FORMULAS.map((f) => f.code)).size, 81);
  for (const f of FORMULAS) {
    const sum = weightSum(f.weights);
    assert.ok(sum > 0 && sum < 1, f.code);
    assert.ok(Object.values(f.weights).every((w) => w > 0 && w < 1), f.code);
  }
  // As in the BOE: what is fixed of some of them.
  const fixed = (code) => Math.round((1 - weightSum(formulaOf(code).weights)) * 100) / 100;
  assert.deepEqual(['111', '221', '264', '332', '721', '811', '832'].map(fixed), [0.35, 0.24, 0.56, 0.88, 0.66, 0.42, 0.52]);
  assert.equal(formulaOf('811').weights.S, 0.15);
});

await test('the official indices are those of the BOE order of December 2026', () => {
  const at = (m, month) => R.indexOf({}, m, month);
  assert.deepEqual(['A', 'B', 'C', 'E', 'S', 'X'].map((m) => at(m, '2026-04')), [161.31, 158.3, 159.068, 160.391, 131.64, 152.887]);
  assert.deepEqual(['A', 'Q', 'U', 'V'].map((m) => at(m, '2026-06')), [175.502, 139.936, 184.875, 143.706]);
  assert.deepEqual([at('S', '2011-12'), at('S', '2011-11'), at('S', '2040-01')], [100, undefined, undefined]);
});

await test('an official formula, worked out by hand', () => {
  const { k, parts, fixed, provisional } = R.coefficient({}, { ...NEW_TERMS, formula: '332', signed: '2026-04-10' }, '2026-06');
  // 0.12 · 149.755 / 160.391 + 0.88
  assert.deepEqual([k, fixed, provisional, parts], [0.992, 0.88, false, [{ material: 'E', weight: 0.12, from: 160.391, to: 149.755 }]]);
  assert.equal(R.coefficient({}, { ...NEW_TERMS, formula: '332', signed: '2026-04-10', decimals: 6 }, '2026-06').k, 0.992042);
});

await test('the month that prices are counted from', () => {
  const base = (signed, offers = '', own = '') => R.baseMonth({ signed, offers, base: own });
  assert.equal(base('2026-05-10'), '2026-05');
  assert.equal(base('2026-05-10', '2026-02-10'), '2026-05');
  // Three months after the offers were over, when it is signed later.
  assert.equal(base('2026-05-11', '2026-02-10'), '2026-05');
  assert.equal(base('2026-09-01', '2026-02-10'), '2026-05');
  assert.equal(base('2026-09-01', '2025-11-30'), '2026-02');
  assert.equal(base('2026-09-01', '2026-02-10', '2025-12'), '2025-12');
  assert.equal(base(''), '');
});

await test('neither the first 20 % nor the first year is revised', async () => {
  const s = await open();
  terms(s);
  steel(s, { '2030-01': 100, '2030-12': 120, '2031-01': 120, '2031-02': 120, '2031-03': 80, '2031-04': 110 });
  // The first year, 10 %: nothing. Then up to 30 %: only what goes past the 20 %.
  const r = revise(s, [cert(1, '2030-12-31', 100), cert(2, '2031-02-28', 300), cert(3, '2031-03-31', 400), cert(4, '2031-04-30', 500)]);
  assert.deepEqual([r.contract, r.exempt, r.since, r.base], [100000, 20000, '2031-01-15', '2030-01']);
  assert.deepEqual(say(r), [[1, 10000, 0, 1.1, 0], [2, 20000, 10000, 1.1, 1000], [3, 10000, 10000, 0.9, -1000], [4, 10000, 10000, 1.05, 500]]);
  assert.deepEqual([r.total, r.pending, r.provisional], [500, 500, 0]);
});

await test('what was done in the first year is never revised, though it went past the 20 %', async () => {
  const s = await open();
  terms(s);
  steel(s, { '2030-01': 100, '2030-12': 120, '2031-01': 120, '2031-02': 120, '2031-03': 120 });
  const r = revise(s, [cert(1, '2031-01-15', 500), cert(2, '2031-02-28', 600)]);
  assert.deepEqual(say(r).map((p) => p[2]), [0, 10000]);
  // What is taken off it afterwards was not revised: nor is that.
  assert.deepEqual(say(revise(s, [cert(1, '2031-01-15', 500), cert(2, '2031-02-28', 400), cert(3, '2031-03-31', 600)])).map((p) => p[2]), [0, 0, 10000]);
  // And what is taken off what was revised gives it back.
  assert.deepEqual(say(revise(s, [cert(1, '2031-01-15', 500), cert(2, '2031-02-28', 700), cert(3, '2031-03-31', 600)])).map((p) => [p[2], p[4]]), [[0, 0], [20000, 2000], [-10000, -1000]]);
});

await test('it goes over what is charged: with overhead and profit, less the discount', async () => {
  const s = await open('0\\13\\6\\10\\21');
  assert.equal(budget(s).rates.discount, 10);
  terms(s, { exempt: 0, exemptMonths: 0 });
  steel(s, { '2030-01': 100, '2030-02': 120 });
  const r = revise(s, [cert(1, '2030-02-28', 1000)]);
  assert.deepEqual([r.contract, ...say(r)[0]], [107100, 1, 107100, 107100, 1.1, 10710]);
  // Another amount of the contract moves the first part, and nothing else.
  terms(s, { exemptMonths: 0, contract: 200000 });
  assert.equal(revise(s, [cert(1, '2030-02-28', 1000)]).periods[0].revisable, 67100);
});

await test('without its index it takes the last one, says so, and is put right later', async () => {
  const s = await open();
  terms(s, { exempt: 0, exemptMonths: 0 });
  steel(s, { '2030-01': 100, '2030-02': 120 });
  const certs = [cert(1, '2030-02-28', 100), cert(2, '2030-04-30', 200)];
  const before = revise(s, certs);
  assert.deepEqual(before.periods.map((p) => [p.coefficient.to, p.coefficient.provisional, p.amount]), [['2030-02', false, 1000], ['2030-02', true, 1000]]);
  assert.equal(before.provisional, 1000);
  run(s, ['invoices', 'i1', { ...I.newIssued(budget(s), '2030-05-01', 2, 20000, 'c', 21, { amount: R.revisionToInvoice(budget(s), before, 2), summary: 'r' }), number: '1' }]);
  assert.deepEqual([revise(s, certs).invoiced, revise(s, certs).pending], [2000, 0]);
  steel(s, { '2030-04': 110 });
  const after = revise(s, certs);
  assert.deepEqual([after.total, after.provisional, after.pending], [1500, 0, -500]);
  // The next one charges its own and what changed of the others.
  const three = [...certs, cert(3, '2030-04-30', 300)];
  assert.equal(R.revisionToInvoice(budget(s), revise(s, three), 3), 0);
});

await test('the invoice of a certification charges its revision apart, and only once', async () => {
  const s = await open();
  terms(s, { exempt: 0, exemptMonths: 0 });
  steel(s, { '2030-01': 100, '2030-02': 120, '2030-03': 140 });
  const certs = [cert(1, '2030-02-28', 100), cert(2, '2030-03-31', 200)];
  const periods = I.certifiedPeriods(budget(s), read(s).amounts, certs);
  const bill = (key, number, own = key) => ({ ...I.newIssued(budget(s), '2030-04-01', number, I.leftToInvoice(budget(s), periods, number, own), 'c', 21, { amount: R.revisionToInvoice(budget(s), revise(s, certs), number, own), summary: 'r' }), number: key });
  const prices = (invoice) => invoice.lines.map((l) => [l.price, l.revision === true]);
  // The second first: it takes that of the one before too, which then has none.
  run(s, ['invoices', 'i1', bill('i1', 2)]);
  assert.deepEqual(prices(budget(s).extras.invoices.i1), [[10000, false], [3000, true]]);
  assert.deepEqual(prices(bill('i2', 1)), [[10000, false]]);
  // Its own does not count when its lines are looked for again.
  assert.deepEqual(prices(bill('i1', 2)), [[10000, false], [3000, true]]);
  // The revision is not more work than what is certified.
  assert.equal(I.invoiceProblems(budget(s), 'i1', budget(s).extras.invoices.i1, periods).count, 0);
  assert.equal(I.leftToInvoice(budget(s), periods, 2, ''), 0);
  // One with only the revision says nothing of the work.
  const only = { ...I.newIssued(budget(s), '2030-04-01', 1), number: '9', lines: [I.revisionLine('l1', 'r', 5)] };
  run(s, ['invoices', 'i3', only]);
  assert.equal(I.invoiceProblems(budget(s), 'i3', only, periods).count, 0);
  assert.equal(I.leftToInvoice(budget(s), periods, 1, ''), 10000);
  assert.equal(revise(s, certs).pending, -5);
  // Rejected, it charges nothing.
  run(s, ['invoices', 'i1', { ...bill('i1', 2), status: 'rejected' }], ['invoices', 'i3', null]);
  assert.equal(revise(s, certs).pending, 3000);
  assert.deepEqual(cleanInvoice(JSON.parse(JSON.stringify(bill('i1', 2)))), bill('i1', 2));
});

await test('the cash flow expects what is pending of it, and does not take it for work', async () => {
  const s = await open();
  const certs = [cert(1, '2030-02-28', 100)];
  const base = { opening: 0, clientDays: 0, supplierDays: 0, clientRetention: 0, costVat: 21, guarantee: 0, end: '' };
  run(s, ['cash', 'terms', base], ['costs', 'P', 50]);
  terms(s, { exempt: 0, exemptMonths: 0 });
  steel(s, { '2030-01': 100, '2030-02': 120 });
  const sums = () => {
    const f = cashFlow(read(s), certs, { today: '2030-03-01', plan: null, forecast: true });
    const by = {};
    for (const m of [...f.months.flatMap((x) => x.movements), ...f.undated]) if (m.amount > 0) by[m.kind] = (by[m.kind] ?? 0) + m.amount;
    return by;
  };
  assert.deepEqual(sums(), { certified: 12100, revision: 1210, sale: 108900 });
  run(s, ['invoices', 'i1', I.newIssued(budget(s), '2030-03-01', 1, 10000, 'c', 21, { amount: 1000, summary: 'r' })]);
  assert.deepEqual(sums(), { invoice: 13310, sale: 108900 });
});

await test('what somebody writes for a certification, and what it warns of', async () => {
  const s = await open();
  steel(s, { '2030-01': 100, '2030-12': 110, '2031-01': 120, '2031-02': 140 });
  const certs = [cert(1, '2030-12-31', 300), cert(2, '2031-01-31', 400), cert(3, '2031-04-30', 500)];
  terms(s);
  const r = revise(s, certs);
  // The second has fifteen days of the first year; the third, three months.
  assert.deepEqual(r.periods.map((p) => [p.straddles, p.long]), [[false, false], [true, false], [false, true]]);
  terms(s, { own: { 2: { amount: 5000 }, 3: { month: '2031-02' } } });
  const now = revise(s, certs);
  assert.deepEqual(say(now).slice(1), [[2, 10000, 5000, 1.1, 500], [3, 10000, 10000, 1.2, 2000]]);
  assert.deepEqual(now.periods.map((p) => [p.straddles, p.long]), [[false, false], [false, false], [false, false]]);
});

await test('without a formula, a date or an index there is no figure', async () => {
  const s = await open();
  const certs = [cert(1, '2030-12-31', 1000)];
  assert.equal(revise(s, certs), null);
  terms(s, { weights: {}, exempt: 0, exemptMonths: 0 });
  assert.deepEqual(say(revise(s, certs)), [[1, 100000, 100000, null, 0]]);
  terms(s, { signed: '', base: '2020-01', exempt: 0, exemptMonths: 0 });
  assert.equal(revise(s, certs).periods[0].revisable, 0);
  // Before there were any.
  assert.equal(R.coefficient({}, { ...HALF, signed: '2010-05-01' }, '2012-05'), null);
  assert.deepEqual(revise(s, []).periods, []);
});

await test('a closed certification keeps what it charged, and its revision goes over that', async () => {
  const s = await open();
  terms(s, { exempt: 0, exemptMonths: 0, contract: 100000 });
  steel(s, { '2030-01': 100, '2030-02': 120 });
  const { closeCertification } = await import('../src/domain/cost/certification.ts');
  const closed = closeCertification(budget(s), read(s).amounts, cert(1, '2030-02-28', 100));
  assert.equal(s.edit({ do: 'price', id: 'P', price: 200 }) ?? null, null);
  assert.equal(revise(s, [closed]).periods[0].net, 10000);
});

await test('the table of the BOE, from the page and from the PDF, and that of the INE', async () => {
  const page = 'Índice nacional de la mano de obra, base jul-80\nMes\tIPC, base 2025\tVariación mensual IPC\tÍndice\nAbr-26.\t102,883\t0,4\t490,19\nÍndices de materiales generales, base dic-11\n \tAbr-26\tMay-26\tJun-26\nA. Aluminio.\t161,310\t170,987\t175,502\nS. Materiales siderúrgicos.\t131,640\t133,822\t136,563\nÍndices de materiales específicos\n \tAbr-26\tMay-26\tJun-26\nW. Materiales compuestos.\t1,1\t2,2\t3,3\n';
  const found = R.pastedIndices({}, page);
  assert.deepEqual([found.months, found.wrong], [['2026-04', '2026-05', '2026-06'], []]);
  assert.deepEqual(found.rows[2], ['indices', '2026-06', { A: 175.502, S: 136.563 }]);
  assert.deepEqual(R.pastedIndices({}, 'Jul-26 Ago-26 Sep-26\nA. Aluminio. 161,310 170,987 1.175,502\nR. Áridos y rocas. 1 2 3').rows[2], ['indices', '2026-09', { A: 1175.502, R: 3 }]);
  assert.deepEqual(R.pastedIndices({}, '\t2026M07\t2026M08\nProductos quimicos\t140.1\t141.2').rows[1], ['indices', '2026-08', { Q: 141.2 }]);
  // The other way round.
  assert.deepEqual(R.pastedIndices({}, 'Mes\tCemento\tEnergía\nJulio 2026\t160\t150,5').rows, [['indices', '2026-07', { C: 160, E: 150.5 }]]);
  // Over what there is, only what it brings changes.
  assert.deepEqual(R.pastedIndices({ extras: { indices: { '2026-07': { A: 1, C: 2 } } } }, '\t2026M07\nCemento\t9').rows, [['indices', '2026-07', { A: 1, C: 9 }]]);
  // With one missing nobody knows which: nothing is taken.
  const bad = R.pastedIndices({}, '\tAbr-26\tMay-26\nA. Aluminio.\t161,310\nC. Cemento.\t1\t2');
  assert.deepEqual([bad.rows, bad.wrong.length], [[], 1]);
  assert.deepEqual(R.pastedIndices({}, 'nada que ver').rows, []);
});

await test('it is saved apart, comes back whole, is undone, and what is not right is left out', async () => {
  const s = await open();
  terms(s, { formula: '811', weights: {}, own: { 2: { month: '2030-02', amount: 7 } } });
  steel(s, { '2030-02': 120 });
  const { extras } = budget(s);
  const back = await readExtras(await writeExtras(budget(s)));
  assert.deepEqual([back.extras.revision, back.extras.indices], [extras.revision, extras.indices]);
  s.undoEdit();
  assert.equal(budget(s).extras.indices, undefined);
  assert.equal(cleanRevision({ ...HALF, weights: { S: 0.7, A: 0.4 } }), null);
  assert.equal(cleanRevision({ ...HALF, weights: { Z: 0.7 } }), null);
  assert.equal(cleanRevision({ ...HALF, exempt: 120 }), null);
  assert.deepEqual(cleanRevision({ ...HALF, own: { x: { amount: 1 }, 2: { amount: 'x' }, 3: { amount: 1 } } }).own, { 3: { amount: 1 } });
  assert.equal(cleanIndices({ S: 0 }), null);
  assert.equal(cleanIndices({ S: 'x' }), null);
});

console.log(`${passed} passed`);
