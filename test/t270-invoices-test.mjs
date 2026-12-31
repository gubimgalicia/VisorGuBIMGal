// Delivery notes and invoices, against what was ordered and what was certified (`invoices.ts`).
// Run: node --experimental-strip-types test/t270-invoices-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const C = await import('../src/domain/cost/contracts.ts');
const I = await import('../src/domain/cost/invoices.ts');
const { cleanDelivery, cleanInvoice } = await import('../src/domain/cost/purchaseData.ts');
const { closeCertification, evaluateCertification } = await import('../src/domain/cost/certification.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const FILE =
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\13\\6\\10\\21|~C|R##||Obra||~D|R##|A#\\1\\1\\|~C|A#||a||' +
  '~D|A#|P\\1\\10\\Q\\1\\6\\|~C|P|m2|p|10|~C|Q|m|q|4.44|';
const D1 = '2026-11-01', D2 = '2026-11-10', D3 = '2026-12-01', TODAY = '2026-12-31';
const read = (s) => s.getState().read;
const budget = (s) => read(s).budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
const get = (s, table, key) => budget(s).extras?.[table]?.[key];
const NONE = new Map();
const kinds = (found) => [found.paper.map((p) => p.kind), Object.fromEntries([...found.lines].map(([id, l]) => [id, l.map((p) => p.kind)]))];
const of = (s, key, periods = NONE) => I.invoiceProblems(budget(s), key, get(s, 'invoices', key), periods);
const ofNote = (s, key) => I.deliveryProblems(budget(s), key, get(s, 'deliveries', key));
/** An order of 100 bricks at 0.35 and 3 sacks at 7, signed, at 60 days. */
async function open(kind = 'order', fields = {}) {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(FILE)], 'a.bc3'));
  const line = (id, code, unit, quantity, price) => ({ ...P.otherLine(id), kind: 'material', code, unit, summary: code, quantity, price });
  run(s, ['suppliers', 's1', { name: 'Uno' }], ['suppliers', 's2', { name: 'Dos' }]);
  run(s, ['contracts', 'c1', C.newContract(budget(s), kind, D1, { supplier: 's1', status: 'signed', days: 60, retention: 5, lines: [line('l1', 'LAD', 'ud', 100, 0.35), line('l2', 'CEM', 'saco', 3, 7)], ...fields })]);
  return s;
}
const note = (s, key, date, changes = {}, fields = {}) => {
  const all = I.newDelivery(budget(s), date, 'c1');
  run(s, ['deliveries', key, { ...all, number: key, lines: all.lines.flatMap((l) => (changes[l.of] === 0 ? [] : [{ ...l, quantity: changes[l.of] ?? l.quantity }])), ...fields }]);
};
const bill = (s, key, date, notes = [], fields = {}) => run(s, ['invoices', key, { ...I.newReceived(budget(s), date, 'c1', notes), number: key, ...fields }]);

await test('a note brings what is left of the order, and says when there is too much', async () => {
  const s = await open();
  note(s, 'd1', D1, { l1: 60 });
  assert.equal(ofNote(s, 'd1').count, 0);
  assert.deepEqual(I.newDelivery(budget(s), D2, 'c1').lines.map((l) => [l.of, l.quantity]), [['l1', 40]]);
  note(s, 'd2', D2, { l1: 41 });
  assert.deepEqual([...ofNote(s, 'd2').lines.values()], [[{ kind: 'overOrdered', ordered: 100, now: 101 }]]);
  assert.equal(ofNote(s, 'd1').count, 0, 'the first one was right');
  assert.deepEqual(I.newDelivery(budget(s), D3, 'c1').lines, []);
  // One that is written later with an earlier date moves the problem.
  note(s, 'd3', '2026-10-01', {}, { lines: [{ ...get(s, 'deliveries', 'd1').lines[0], quantity: 50 }] });
  assert.deepEqual([ofNote(s, 'd3').count, ofNote(s, 'd1').count], [0, 1]);
});

await test('0.1 three times is 0.3', async () => {
  const s = await open('order', { lines: [{ ...P.otherLine('l1'), kind: 'material', code: 'X', unit: 't', quantity: 0.3, price: 1 }] });
  for (const [key, date] of [['d1', D1], ['d2', D2], ['d3', D3]]) note(s, key, date, { l1: 0.1 });
  assert.equal(ofNote(s, 'd3').count, 0);
  assert.deepEqual(I.newDelivery(budget(s), TODAY, 'c1').lines, []);
});

await test('an invoice of its notes has what they brought, at the agreed price, and is right', async () => {
  const s = await open();
  note(s, 'd1', D1, { l1: 60, l2: 1 });
  note(s, 'd2', D2, { l1: 30, l2: 0 });
  note(s, 'd3', D3);
  bill(s, 'i1', D3, ['d1', 'd2']);
  const i1 = get(s, 'invoices', 'i1');
  assert.deepEqual([i1.supplier, i1.vat, i1.retention, i1.due, i1.lines.map((l) => [l.of, l.quantity, l.price])], ['s1', 21, 5, '2027-01-30', [['l1', 90, 0.35], ['l2', 1, 7]]]);
  assert.equal(of(s, 'i1').count, 0);
  // 31.5 + 7 = 38.5.
  assert.deepEqual(C.paperTotals(budget(s), i1), { base: 38.5, vat: 8.09, total: 46.59, retention: 1.93, due: 44.66 });
  assert.deepEqual(I.contractProgress(budget(s), 'c1', get(s, 'contracts', 'c1')).base, { ordered: 56, invoiced: 38.5, paid: 0, left: 17.5 });
  // Without choosing notes, what has come and has not been invoiced.
  assert.deepEqual(I.newReceived(budget(s), D3, 'c1').lines.map((l) => [l.of, l.quantity]), [['l1', 10], ['l2', 2]]);
});

await test('its lines can be brought again, without counting itself; and notes of no contract come without price', async () => {
  const s = await open('contract');
  bill(s, 'i1', D1);
  const again = I.newReceived(budget(s), D1, 'c1', [], 'i1');
  assert.deepEqual(again.lines, get(s, 'invoices', 'i1').lines);
  run(s, ['deliveries', 'd1', { ...I.newDelivery(budget(s), D1), number: 'A', supplier: 's2', lines: [{ ...P.otherLine('l4'), code: 'Z', quantity: 2, of: 'l1' }] }]);
  const loose = I.newReceived(budget(s), D1, null, ['d1']);
  assert.deepEqual([loose.supplier, loose.lines.map((l) => [l.id, l.code, l.quantity, l.price, Object.hasOwn(l, 'of')])], ['s2', [['l1', 'Z', 2, 0, false]]]);
  run(s, ['contracts', 'c1', { ...get(s, 'contracts', 'c1'), days: 0 }]);
  assert.equal(I.newReceived(budget(s), D1, 'c1').due, '', 'without days to pay it is never late by itself');
});

await test('more than what came, another price and what nobody ordered are said in their line', async () => {
  const s = await open();
  note(s, 'd1', D1, { l1: 60, l2: 1 });
  bill(s, 'i1', D2, ['d1']);
  const i1 = get(s, 'invoices', 'i1');
  const lines = [{ ...i1.lines[0], quantity: 61 }, { ...i1.lines[1], price: 7.01 }, { ...P.otherLine('l3'), price: 12 }];
  run(s, ['invoices', 'i1', { ...i1, lines }]);
  assert.deepEqual(kinds(of(s, 'i1')), [[], { l1: ['overDelivered'], l2: ['price'], l3: ['notOrdered'] }]);
  assert.deepEqual(of(s, 'i1').lines.get('l1'), [{ kind: 'overDelivered', delivered: 60, now: 61 }]);
  run(s, ['invoices', 'i1', { ...i1, lines: [{ ...i1.lines[0], unit: 'millar', quantity: 0.06 }] }]);
  assert.deepEqual(kinds(of(s, 'i1')), [[], { l1: ['unit'] }]);
});

await test('an order that has not come cannot be invoiced; a contract without notes can, up to what was agreed', async () => {
  const s = await open();
  assert.deepEqual(I.newReceived(budget(s), D1, 'c1').lines, []);
  const c = await open('contract');
  bill(c, 'i1', D1);
  assert.deepEqual([get(c, 'invoices', 'i1').lines.map((l) => l.quantity), of(c, 'i1').count], [[100, 3], 0]);
  assert.deepEqual(I.newReceived(budget(c), D2, 'c1').lines, []);
  run(c, ['invoices', 'i2', { ...get(c, 'invoices', 'i1'), number: 'i2', date: D2 }]);
  assert.deepEqual([kinds(of(c, 'i1')), kinds(of(c, 'i2'))], [[[], {}], [[], { l1: ['overOrdered'], l2: ['overOrdered'] }]]);
  // Rejected, it does not count for the rest. One that gives back leaves room.
  run(c, ['invoices', 'i1', { ...get(c, 'invoices', 'i1'), status: 'rejected' }]);
  assert.equal(of(c, 'i2').count, 0);
  const back = get(c, 'invoices', 'i2');
  run(c, ['invoices', 'i3', { ...back, number: 'i3', date: D3, lines: [{ ...back.lines[0], quantity: -10 }] }]);
  assert.equal(of(c, 'i3').count, 0);
  assert.deepEqual(I.newReceived(budget(c), TODAY, 'c1').lines.map((l) => [l.of, l.quantity]), [['l1', 10]]);
});

await test('a discount of the contract is taken off once', async () => {
  const s = await open('contract', { lines: [{ ...P.otherLine('l1'), summary: 'x', price: 100 }, { ...P.otherLine('l2'), summary: 'Baja', price: -10 }, { ...P.otherLine('l3'), summary: 'y', quantity: -1, price: 5 }] });
  bill(s, 'i1', D1);
  assert.deepEqual([C.paperTotals(budget(s), get(s, 'invoices', 'i1')).base, of(s, 'i1').count], [85, 0]);
  assert.deepEqual(I.newReceived(budget(s), D2, 'c1').lines, []);
  run(s, ['invoices', 'i2', { ...get(s, 'invoices', 'i1'), number: 'i2', date: D2 }]);
  assert.equal(of(s, 'i2').lines.size, 3);
});

await test('the same number, the same note twice, and those of another one', async () => {
  const s = await open();
  note(s, 'd1', D1);
  bill(s, 'i1', D1, ['d1'], { number: 'F-1' });
  run(s, ['invoices', 'i2', { ...get(s, 'invoices', 'i1'), number: ' f-1', date: D2, supplier: 's2' }]);
  assert.deepEqual(kinds(of(s, 'i2'))[0], ['otherSupplier', 'invoicedTwice', 'otherDelivery'], 'two suppliers may use the same number');
  run(s, ['invoices', 'i2', { ...get(s, 'invoices', 'i2'), supplier: 's1' }]);
  assert.deepEqual(kinds(of(s, 'i2'))[0], ['sameNumber', 'invoicedTwice']);
  run(s, ['deliveries', 'd2', { ...get(s, 'deliveries', 'd1'), lines: [] }]);
  assert.deepEqual(kinds(ofNote(s, 'd2')), [['sameNumber'], {}]);
});

await test('the contract has to be signed, and its VAT, its retention and the total of the paper have to agree', async () => {
  const s = await open('contract');
  bill(s, 'i1', D1, [], { vat: 10, retention: 0, stated: 61.61, due: '2026-10-01' });
  // 56 and 10 %: 61.6.
  assert.deepEqual(of(s, 'i1').paper, [{ kind: 'dueBefore' }, { kind: 'stated', stated: 61.61, total: 61.6 }, { kind: 'vat', agreed: 21 }, { kind: 'retention', agreed: 5 }]);
  run(s, ['contracts', 'c1', { ...get(s, 'contracts', 'c1'), status: 'draft' }], ['invoices', 'i1', { ...get(s, 'invoices', 'i1'), vat: 21, retention: 5, stated: 67.76, due: '' }]);
  assert.deepEqual(kinds(of(s, 'i1'))[0], ['notSigned']);
  run(s, ['contracts', 'c1', { ...get(s, 'contracts', 'c1'), status: 'cancelled' }], ['invoices', 'i2', { ...I.newReceived(budget(s), D1) }]);
  assert.deepEqual([kinds(of(s, 'i1'))[0], kinds(of(s, 'i2'))[0]], [['cancelled'], ['noSupplier']]);
});

await test('the periods of the certifications add up to what is charged, open or closed', async () => {
  const s = await open();
  const { budget: b, amounts } = read(s);
  const one = { number: 1, date: D1, quantities: { 'A/P': 3.33 } };
  const two = { number: 2, date: D2, quantities: { 'A/P': 10, 'A/Q': 6 } };
  const periods = I.certifiedPeriods(b, amounts, [two, one]);
  const whole = Math.round((amounts.pec - amounts.discount) * 100) / 100;
  assert.equal(Math.round((periods.get(1) + periods.get(2)) * 100) / 100, whole);
  // 33.3, 13 % is 4.33 and 6 % is 2: 39.63, less 3.96.
  assert.equal(periods.get(1), 35.67);
  assert.equal(evaluateCertification(b, amounts, one, null).cumulativePec, 39.63);
  const closed = closeCertification(b, amounts, one);
  s.edit({ do: 'unit-price', key: 'P', price: 20 });
  s.edit({ do: 'general', rates: { discount: 0, overhead: 20 } });
  const now = read(s);
  const after = I.certifiedPeriods(now.budget, now.amounts, [closed, two]);
  assert.equal(after.get(1), 35.67, 'what is closed is charged as it was');
  assert.equal(Math.round((after.get(1) + after.get(2)) * 100) / 100, Math.round((now.amounts.pec - now.amounts.discount) * 100) / 100);
});

await test('an invoice to the client is for what was certified, among all those of that certification', async () => {
  const s = await open();
  const periods = new Map([[1, 100], [2, 50]]);
  const issued = (certification, amount, fields = {}) => ({ ...I.newIssued(budget(s), D1, certification, amount, 'Certificación'), ...fields });
  run(s, ['invoices', 'i1', issued(1, 100, { number: '1' })], ['invoices', 'i2', issued(2, 30, { number: '2' })], ['invoices', 'i3', issued(3, 1, { number: '2' })]);
  assert.equal(of(s, 'i1', periods).count, 0);
  assert.deepEqual(of(s, 'i2', periods).paper, [{ kind: 'sameNumber' }, { kind: 'underCertified', certified: 50, invoiced: 30 }]);
  assert.deepEqual(kinds(of(s, 'i3', periods))[0], ['sameNumber', 'certificationGone']);
  run(s, ['invoices', 'i3', issued(2, 21, { number: '3' })]);
  assert.deepEqual(of(s, 'i3', periods).paper, [{ kind: 'overCertified', certified: 50, invoiced: 51 }]);
  assert.deepEqual([I.leftToInvoice(budget(s), periods, 2, 'i3'), I.leftToInvoice(budget(s), periods, 2, 'i9')], [20, -1]);
  run(s, ['invoices', 'i3', issued(2, 20, { number: '3' })]);
  assert.deepEqual([of(s, 'i2', periods).count, of(s, 'i3', periods).count], [0, 0]);
});

await test('what is to be paid, what is late and what is kept', async () => {
  const s = await open('contract');
  const one = (status, due, price) => ({ ...I.newReceived(budget(s), D1), supplier: 's1', status, due, vat: 21, retention: 5, lines: [{ ...P.otherLine('l1'), price }] });
  run(s, ['invoices', 'i1', one('pending', D2, 100)], ['invoices', 'i2', one('approved', '2027-01-01', 200)], ['invoices', 'i3', one('paid', D2, 1000)], ['invoices', 'i4', one('rejected', D2, 5000)], ['invoices', 'i5', { ...one('pending', D2, 7), kind: 'issued' }]);
  assert.deepEqual(I.invoiceSums(budget(s), 'received', TODAY), { base: 1300, unpaid: 348, overdue: 116, paid: 1160, kept: 65 });
  assert.equal(I.invoiceSums(budget(s), 'issued', TODAY).base, 7);
  assert.deepEqual([I.addDays('2026-12-31', 60), I.addDays('2028-02-28', 1), I.addDays('', 3)], ['2027-03-01', '2028-02-29', '']);
});

await test('with another contract, each line looks for its own again', async () => {
  const s = await open();
  note(s, 'd1', D1);
  const { lines } = get(s, 'deliveries', 'd1');
  const other = { ...get(s, 'contracts', 'c1'), lines: [{ ...get(s, 'contracts', 'c1').lines[1], id: 'l9' }] };
  assert.deepEqual(I.linkedLines(other, lines).map((l) => l.of), [undefined, 'l9']);
  assert.deepEqual(I.linkedLines(undefined, lines).map((l) => Object.hasOwn(l, 'of')), [false, false]);
});

await test('a line of a contract does not take the place of one that was delivered', async () => {
  const s = await open();
  note(s, 'd1', D1);
  assert.deepEqual([P.namedBy(budget(s), 'contracts', 'c1'), P.namedBy(budget(s), 'suppliers', 's1'), P.namedBy(budget(s), 'deliveries', 'd1')], [1, 2, 0]);
  const left = get(s, 'contracts', 'c1').lines.slice(0, 1);
  assert.equal(P.nextLineId(left, P.lineIdsNamed(budget(s), 'contracts', 'c1')), 'l3');
  run(s, ['contracts', 'c1', { ...get(s, 'contracts', 'c1'), lines: left }]);
  assert.deepEqual(kinds(ofNote(s, 'd1')), [[], { l2: ['notOrdered'] }]);
});

await test('what is not one is refused, and good ones are kept in the file of the data', async () => {
  const s = await open();
  note(s, 'd1', D1);
  bill(s, 'i1', D2, ['d1'], { stated: 10 });
  run(s, ['invoices', 'i2', I.newIssued(budget(s), D1, 1, 5, 'x')]);
  const { deliveries, invoices } = budget(s).extras;
  const data = await readExtras(await writeExtras(budget(s)));
  assert.deepEqual([data.unread, data.extras.deliveries, data.extras.invoices], [0, deliveries, invoices]);
  for (const bad of [null, {}, { ...invoices.i1, kind: 'x' }, { ...invoices.i1, status: '' }, { ...invoices.i1, vat: -1 }, { ...invoices.i1, stated: 'a' }, { ...invoices.i1, certification: 0 }, { ...invoices.i1, deliveries: [1] }, { ...invoices.i1, lines: deliveries.d1.lines }]) assert.equal(cleanInvoice(bad), null);
  assert.equal(cleanDelivery({ ...deliveries.d1, lines: [{}] }), null);
});

console.log(`t270: ${passed} passed`);
