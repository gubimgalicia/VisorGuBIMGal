// The invoices and their entries for who keeps the books (`accounting.ts`).
// Run: node --experimental-strip-types test/t274-accounting-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const I = await import('../src/domain/cost/invoices.ts');
const A = await import('../src/domain/cost/accounting.ts');
const { cleanChart } = await import('../src/domain/cost/purchaseData.ts');
const { readXlsxRowsByColumnLetters, listWorkbookSheets } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const FILE = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||Obra||~D|R##|P\\1\\100\\|~C|P|m2|p|10|';
const budget = (s) => s.getState().read.budget;
const run = (s, ...rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
async function open() {
  const s = createBudgetStore(async (b, c) => readBudget(b, c));
  await s.open(new File([latin(FILE)], 'a.bc3'));
  run(s, ['suppliers', 's1', { name: 'Uno', taxId: 'B1' }], ['suppliers', 's2', { name: 'Dos', taxId: '' }]);
  return s;
}
const line = (id, price, kind = 'other') => ({ ...P.otherLine(id), summary: 'x', kind, price });
const bill = (s, key, price, fields = {}) => run(s, ['invoices', key, { ...I.NO_INVOICE, number: key, date: '2026-05-10', supplier: 's1', vat: 21, status: 'approved', lines: [line('l1', price)], ...fields }]);
const sale = { kind: 'issued', supplier: null, customer: 'Promotora', taxId: 'A-9' };
const books = (s, from = '2026-01-01', to = '2026-12-31') => A.booksOf(budget(s), from, to);
const say = (b) => b.entries.map((e) => [e.kind, e.date, ...e.lines.map((l) => `${l.account} ${l.debit || -l.credit}`)]);
/** Both sides of every entry are the same, and nothing is negative. */
function balanced(b) {
  for (const e of b.entries) {
    const cents = (side) => e.lines.reduce((n, l) => n + Math.round(l[side] * 100), 0);
    assert.equal(cents('debit'), cents('credit'), JSON.stringify(e));
    assert.ok(e.lines.every((l) => l.debit >= 0 && l.credit >= 0 && (l.debit === 0) !== (l.credit === 0)), JSON.stringify(e));
  }
  assert.equal(b.debit, b.credit);
  assert.deepEqual(b.entries.map((e) => e.number), b.entries.map((_, i) => i + 1));
}
const LABELS = {
  received: 'Recibidas', issued: 'Emitidas', entries: 'Asientos', sum: 'Total', concept: (e) => `${e.kind} ${e.document} ${e.name}`,
  book: Object.fromEntries(['date', 'number', 'name', 'taxId', 'account', 'base', 'vatPercent', 'vat', 'total', 'retention', 'due', 'dueDate', 'paid'].map((k) => [k, k])),
  entry: Object.fromEntries(['number', 'date', 'account', 'concept', 'document', 'debit', 'credit'].map((k) => [k, k]))
};

await test('one received: each kind of line in its account, the VAT, what is kept and what is owed', async () => {
  const s = await open();
  bill(s, 'i1', 0, { retention: 5, lines: [line('l1', 100, 'work'), line('l2', 50, 'material'), line('l3', 30), line('l4', 20, 'work')] });
  const b = books(s);
  assert.deepEqual(say(b), [['received', '2026-05-10', '607 120', '601 50', '629 30', '472 42', '40000001 -232', '560 -10']]);
  assert.deepEqual([b.received[0].base, b.received[0].vat, b.received[0].total, b.received[0].retention, b.received[0].due], [200, 42, 242, 10, 232]);
  assert.deepEqual([b.issued, b.problems], [[], []]);
  balanced(b);
});

await test('one issued, collected, with what the client kept given back', async () => {
  const s = await open();
  bill(s, 'i1', 1000, { ...sale, retention: 5, status: 'paid', paid: '2026-07-01', released: '2026-11-30' });
  const b = books(s);
  assert.deepEqual(say(b), [
    ['issued', '2026-05-10', '705 -1000', '477 -210', '43000001 1160', '565 50'],
    ['collection', '2026-07-01', '43000001 -1160', '572 1160'],
    ['keptCollected', '2026-11-30', '565 -50', '572 50']
  ]);
  balanced(b);
});

await test('one received, paid, with what was kept paid', async () => {
  const s = await open();
  bill(s, 'i1', 100, { retention: 10, status: 'paid', paid: '2026-06-01', released: '2026-08-01' });
  const b = books(s);
  assert.deepEqual(say(b).slice(1), [['payment', '2026-06-01', '40000001 111', '572 -111'], ['keptPaid', '2026-08-01', '560 10', '572 -10']]);
  balanced(b);
});

await test('a credit note is the entry the other way round, and a line that takes off stays on its side', async () => {
  const s = await open();
  bill(s, 'i1', -100);
  bill(s, 'i2', 0, { lines: [line('l1', 100, 'work'), line('l2', -30, 'work')] });
  const b = books(s);
  assert.deepEqual(say(b), [['received', '2026-05-10', '629 -100', '472 -21', '40000001 121'], ['received', '2026-05-10', '607 100', '607 -30', '472 14.7', '40000001 -84.7']]);
  balanced(b);
});

await test('the cents of the VAT and of what is kept never leave an entry open', async () => {
  const s = await open();
  const rows = Array.from({ length: 500 }, (_, i) => ['invoices', `i${i + 1}`, {
    ...I.NO_INVOICE, number: `${i}`, date: '2026-05-10', supplier: 's1', vat: [21, 10, 4, 0][i % 4], retention: [5, 0, 3.33][i % 3], status: 'approved',
    lines: Array.from({ length: (i % 5) + 1 }, (_, k) => ({ ...line(`l${k + 1}`, 0.37 * (i + 1) + k * 0.111, ['work', 'material', 'other'][k % 3]), quantity: 1.337 + k }))
  }]);
  run(s, ...rows);
  const b = books(s);
  assert.equal(b.entries.length, 500);
  balanced(b);
});

await test('only what is in those days, each thing in its own', async () => {
  const s = await open();
  bill(s, 'i1', 100, { status: 'paid', paid: '2026-06-30' });
  const kinds = (from, to) => books(s, from, to).entries.map((e) => e.kind);
  assert.deepEqual(kinds('2026-05-10', '2026-05-10'), ['received']);
  assert.deepEqual(kinds('2026-05-11', '2026-06-30'), ['payment']);
  assert.deepEqual(books(s, '2026-05-11', '2026-06-30').received, []);
  assert.deepEqual(kinds('', ''), ['received', 'payment']);
  assert.deepEqual(kinds('2026-07-01', ''), []);
});

await test('what cannot go is said, and what has to be looked at', async () => {
  const s = await open();
  bill(s, 'i1', 1, { status: 'pending' });
  bill(s, 'i2', 1, { date: '' });
  bill(s, 'i3', 1, { supplier: null });
  bill(s, 'i4', 1, { status: 'paid', paid: '' });
  bill(s, 'i5', 1, { number: '', supplier: 's2' });
  bill(s, 'i6', 1, { stated: 1.2 });
  bill(s, 'i7', 1, { number: ' I6 ' });
  bill(s, 'i8', 1, { status: 'rejected', date: '' });
  bill(s, 'i9', 1, { status: 'pending', date: '2025-01-01' });
  const b = books(s);
  assert.deepEqual(b.problems.map((p) => [p.key, p.kind]), [['i1', 'pending'], ['i2', 'noDate'], ['i3', 'noParty'], ['i4', 'paidNoDate'], ['i5', 'noNumber'], ['i5', 'noTaxId'], ['i6', 'stated'], ['i7', 'twice']]);
  assert.deepEqual(b.received.map((l) => l.key), ['i4', 'i5', 'i6', 'i7']);
  assert.ok(b.entries.every((e) => e.kind === 'received'), 'a payment without its day is not there');
});

await test('each supplier and each client has its account, that of the books when it is written', async () => {
  const s = await open();
  bill(s, 'i1', 1);
  bill(s, 'i2', 1, { supplier: 's2' });
  bill(s, 'i3', 1, sale);
  bill(s, 'i4', 1, { ...sale, taxId: 'a 9', customer: 'PROMOTORA SL' });
  bill(s, 'i5', 1, { ...sale, taxId: '', customer: 'Otro' });
  const accounts = () => [...A.partiesOf(budget(s)).values()].map((p) => `${p.name} ${p.account}`);
  assert.deepEqual(accounts(), ['Uno 40000001', 'Dos 40000002', 'Promotora 43000001', 'Otro 43000002']);
  const chart = A.accountChart(budget(s));
  run(s, ['accounts', 'chart', { ...chart, digits: 6, parties: { 'supplier:s2': '400001', 'client:A9': '4300077' } }]);
  assert.deepEqual(accounts(), ['Uno 400002', 'Dos 400001', 'Promotora 4300077', 'Otro 430002'], 'nobody gets one that is taken');
  const back = await readExtras(await writeExtras(budget(s)));
  assert.deepEqual((back.extras ?? back.value?.extras ?? back).accounts.chart, budget(s).extras.accounts.chart);
  for (const wrong of [null, {}, { ...chart, digits: 2 }, { ...chart, parties: { a: '4x' } }, { ...chart, accounts: { ...chart.accounts, bank: '' } }]) assert.equal(cleanChart(wrong), null);
});

await test('the workbook has the two books and the entries, with their sums', async () => {
  const s = await open();
  bill(s, 'i1', 100);
  bill(s, 'i2', 200, { ...sale });
  const bytes = await A.booksWorkbook(books(s), LABELS);
  const meta = await listWorkbookSheets(bytes);
  assert.deepEqual((meta.sheets ?? meta.sheetNames).map((x) => x.name ?? x), ['Recibidas', 'Emitidas', 'Asientos']);
  const text = JSON.stringify(await readXlsxRowsByColumnLetters(bytes, { sheetName: 'Asientos' }));
  assert.ok(text.includes('10/05/2026') && text.includes('40000001') && text.includes('363'), text);
  assert.ok((await A.booksWorkbook(books(s, '2030-01-01'), LABELS)).length > 0, 'and with nothing in it');
});

await test('the text file: comma for the decimals, and no name is a formula or breaks a row', async () => {
  const s = await open();
  run(s, ['suppliers', 's1', { name: '=2+2;"x"\ny', taxId: 'B1' }]);
  bill(s, 'i1', 1234.5, { number: '-7' });
  const csv = A.entriesCsv(books(s), { ...LABELS, concept: (e) => e.name }, 2);
  assert.ok(csv.startsWith('\uFEFFnumber;date;account;concept;document;debit;credit\r\n'));
  assert.ok(csv.includes(`1;10/05/2026;629;"'=2+2;""x""\ny";'-7;1234,50;\r\n`), csv);
  assert.ok(csv.includes(';;1493,75\r\n') || csv.includes(';1493,75\r\n'));
});

await test('ten thousand invoices are written in less than two seconds', async () => {
  const s = await open();
  run(s, ...Array.from({ length: 10_000 }, (_, i) => ['invoices', `i${i + 1}`, { ...I.NO_INVOICE, number: `${i}`, date: '2026-05-01', supplier: 's1', vat: 21, status: 'paid', paid: '2026-06-01', lines: [line('l1', 1.11)] }]));
  const start = performance.now();
  const b = books(s);
  A.entriesCsv(b, LABELS, 2);
  const ms = performance.now() - start;
  assert.equal(b.entries.length, 20_000);
  assert.ok(ms < 2000, `${Math.round(ms)} ms`);
});

console.log(`t274-accounting-test: ${passed} pass`);
