// Suppliers and price requests: what each one asks, who is cheapest, and the chosen prices as costs (`purchases.ts`).
// Run: node --experimental-strip-types test/t268-price-requests-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const { cleanRequest, cleanSupplier } = await import('../src/domain/cost/purchaseData.ts');
const { readExtras, writeExtras, openingExtras } = await import('../src/domain/cost/extrasFile.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { readXlsxTable } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// P and Q are works of A; P is in B too. W is a wall of bricks and labour, with an auxiliary mortar of sand.
const FILE =
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||Obra||~D|R##|A#\\1\\1\\B#\\1\\1\\|~C|A#||a||~C|B#||b||' +
  '~D|A#|P\\1\\10\\Q\\1\\6\\W\\1\\20\\%C\\1\\0.1\\|~D|B#|P\\1\\3\\|' +
  '~C|P|m2|p|10|~C|Q|m|q|4|~C|W|m2|Muro||~C|%C|%|c||~T|Q|Texto largo de q|' +
  '~D|W|BR\\1\\30\\MO\\1\\0.5\\MX\\1\\0.02\\|~D|MX|SA\\1\\2\\|~C|MX|m3|mortero||~C|BR|ud|Ladrillo|0.2||3|~C|MO|h|Oficial|20||1|~C|SA|t|Arena|15||3|';
const open = async () => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([latin(FILE)], 'a.bc3'));
  return store;
};
const read = (s) => s.getState().read;
const TODAY = '2026-12-31';
const work = (s, id, line, fields = {}) => ({ ...P.workLine(read(s).budget, P.workOf(read(s).budget, id), line), ...fields });
const material = (s, code, line) => P.materialLine(P.resourcesOf(read(s)).find((r) => r.code === code), line);
const quote = (supplier, prices, fields = {}) => ({ ...P.newQuote(supplier), prices, ...fields });
const request = (lines, quotes = [], fields = {}) => ({ number: '1', title: '', date: TODAY, due: '', note: '', lines, quotes, chosen: {}, ...fields });
const put = (s, table, key, value) => s.edit({ do: 'extras', rows: [[table, key, value]] });
const get = (s, table, key) => read(s).budget.extras?.[table]?.[key];
const supplier = (name, taxId = '') => cleanSupplier({ name, taxId });

await test('works come with their quantity, and materials with all that the budget needs of them', async () => {
  const s = await open();
  assert.deepEqual(work(s, 'A/P', 'l1'), { id: 'l1', kind: 'work', ref: 'A/P', code: 'P', unit: 'm2', summary: 'p', quantity: 10 });
  // 20 m2 of wall, with 30 bricks each; and 0.02 m3 of mortar with 2 t of sand.
  assert.deepEqual([material(s, 'BR', 'l1').quantity, material(s, 'SA', 'l2').quantity], [600, 0.8]);
  assert.equal(P.resourcesOf(read(s)), P.resourcesOf(read(s)), 'once for each budget');
  assert.equal(s.edit({ do: 'quantity', id: 'A/W', quantity: 10 }), null);
  assert.equal(material(s, 'BR', 'l1').quantity, 300, 'and again when it changes');
});

await test('each quote adds up what it has, and only whole ones are ranked', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2')];
  const r = request(lines, [quote('s1', { l1: 9, l2: 5 }), quote('s2', { l1: 8 }), quote('s3', { l1: 9.005, l2: 3 }), quote('s4', {})]);
  const c = P.compareQuotes(read(s), r, TODAY);
  // 90 + 30; 80; 90.05 + 18.
  assert.deepEqual(c.quotes.map((q) => [q.total, q.missing, q.rank]), [[120, 0, 2], [80, 1, null], [108.05, 0, 1], [0, 2, null]]);
  assert.deepEqual([...c.lowest], [['l1', ['s2']], ['l2', ['s3']]]);
  assert.deepEqual(c.best, { total: 98, missing: 0 });
  // The budget says 100 and 24.
  assert.deepEqual(c.quotes.map((q) => q.difference), [-4, -20, -15.95, null]);
});

await test('nothing is no price, and a price of nothing does not win', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2')];
  const c = P.compareQuotes(read(s), request(lines, [quote('s1', { l1: 0, l2: 0 }), quote('s2', { l1: 9, l2: 0 })]), TODAY);
  assert.deepEqual(c.lowest.get('l1'), ['s2']);
  assert.deepEqual(c.lowest.get('l2'), ['s1', 's2']);
  assert.deepEqual(c.quotes.map((q) => q.zeros), [2, 1]);
  assert.deepEqual(P.compareQuotes(read(s), request([]), TODAY).quotes, []);
  const old = P.compareQuotes(read(s), request(lines, [quote('s1', {}, { until: '2026-12-30' }), quote('s2', {}, { until: TODAY }), quote('s3', {})]), TODAY);
  assert.deepEqual(old.quotes.map((q) => q.expired), [true, false, false]);
});

await test('what is expected is the cost, or the price of the budget, and never that of another unit', async () => {
  const s = await open();
  assert.equal(put(s, 'costs', 'P', 7), null);
  const now = read(s);
  assert.deepEqual(P.expectedOf(now, work(s, 'A/P', 'l')), { price: 7, from: 'cost' });
  assert.deepEqual(P.expectedOf(now, work(s, 'A/Q', 'l')), { price: 4, from: 'budget' });
  assert.deepEqual(P.expectedOf(now, material(s, 'BR', 'l')), { price: 0.2, from: 'budget' });
  assert.equal(P.expectedOf(now, work(s, 'A/Q', 'l', { unit: 'kg' })), null);
  assert.deepEqual(P.expectedOf(now, work(s, 'A/P', 'l', { unit: 'M²' })), { price: 7, from: 'cost' });
  assert.equal(P.expectedOf(now, P.otherLine('l')), null);
});

await test('each line may be of another supplier, and what goes away takes its choice', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2'), P.otherLine('l3')];
  let r = request(lines, [quote('s1', { l1: 9, l2: 5 }), quote('s2', { l1: 8 })]);
  const total = () => P.compareQuotes(read(s), r, TODAY).chosen;
  r = P.choosingAll(r, 's1');
  assert.deepEqual(total(), { total: 120, left: 1 });
  r = P.choosingLowest(r, P.compareQuotes(read(s), r, TODAY));
  assert.deepEqual(r.chosen, { l1: 's2', l2: 's1' });
  assert.deepEqual(total(), { total: 110, left: 1 });
  assert.deepEqual(P.withQuote(r, 's2', null).chosen, { l2: 's1' });
  assert.deepEqual(P.withQuote(r, 's1', quote('s1', { l1: 1 })).chosen, { l1: 's2' });
  const less = P.withLines(r, lines.slice(1));
  assert.deepEqual([less.chosen, less.quotes.map((q) => q.prices)], [{ l2: 's1' }, [{ l2: 5 }, {}]]);
});

await test('the chosen prices become costs in one step, and what has no place is counted', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2'), work(s, 'B/P', 'l3'), material(s, 'BR', 'l4'), work(s, 'A/W', 'l5', { unit: 'h' })];
  const prices = { l1: 8, l2: 3.456, l3: 8, l4: 0.1, l5: 2 };
  const r = P.choosingAll(request(lines, [quote('s1', prices)]), 's1');
  const found = P.costsOfRequest(read(s), r);
  assert.deepEqual([found.count, found.left, found.twice], [2, 2, 0]);
  const { pem } = read(s).amounts;
  assert.equal(s.edit(found.change), null);
  assert.deepEqual(read(s).budget.extras.costs, { P: 8, Q: 3.46 });
  assert.equal(read(s).amounts.pem, pem, 'what is sold is the same');
  assert.equal(P.costsOfRequest(read(s), r), null, 'nothing new to write');
  const two = P.costsOfRequest(read(s), P.choosingAll(request(lines, [quote('s1', { ...prices, l2: 1, l3: 9 })]), 's1'));
  assert.deepEqual([two.count, two.twice, two.change.rows], [1, 1, [['costs', 'Q', 1]]]);
});

await test('the lines follow what they name; the request never goes away', async () => {
  const s = await open();
  assert.equal(put(s, 'requests', 'q1', request([work(s, 'A/Q', 'l1'), material(s, 'BR', 'l2')])), null);
  s.edit({ do: 'code', key: 'Q', code: 'Q2' });
  s.edit({ do: 'code', key: 'BR', code: 'BR2' });
  assert.deepEqual(get(s, 'requests', 'q1').lines.map((l) => [l.ref, l.code]), [['A/Q2', 'Q'], ['BR2', 'BR']]);
  s.edit({ do: 'delete', ids: ['A/Q2'] });
  assert.deepEqual(get(s, 'requests', 'q1').lines.map((l) => l.ref), [null, 'BR2']);
  s.undoEdit();
  assert.equal(get(s, 'requests', 'q1').lines[0].ref, 'A/Q2');
});

await test('suppliers: the same one twice, and who still names them', async () => {
  const s = await open();
  put(s, 'suppliers', 's1', supplier('Áridos  Sur', 'B-12.345.678'));
  put(s, 'suppliers', 's2', supplier('Otro'));
  const { budget } = read(s);
  assert.equal(P.sameSupplier(budget, supplier('X', 'b12345678')), 's1');
  assert.equal(P.sameSupplier(budget, supplier('áridos sur')), 's1');
  assert.equal(P.sameSupplier(budget, supplier('Áridos Sur', 'B99999999')), null, 'two companies may be called the same');
  assert.equal(P.sameSupplier(budget, supplier('Otro'), 's2'), null);
  assert.equal(P.sameSupplier(budget, supplier('')), null);
  put(s, 'requests', 'q1', request([], [quote('s2', {})]));
  assert.deepEqual([P.namedBy(read(s).budget, 'suppliers', 's1'), P.namedBy(read(s).budget, 'suppliers', 's2')], [0, 1]);
  assert.equal(P.nextKey(read(s).budget, 'suppliers'), 's3');
});

await test('keys and numbers go on, past the tenth and with names among them', async () => {
  const s = await open();
  for (const n of [1, 2, 10]) put(s, 'requests', `q${n}`, request([], [], { number: n === 10 ? 'A-7' : String(n) }));
  assert.deepEqual(P.papersOf(read(s).budget, 'requests').map(([key]) => key), ['q1', 'q2', 'q10']);
  assert.equal(P.nextKey(read(s).budget, 'requests'), 'q11');
  assert.equal(P.nextNumber(['1', '2', 'A-7', '']), '3');
  assert.equal(P.nextLineId([{ id: 'l2' }, { id: 'l9' }, { id: 'l10' }]), 'l11');
});

await test('what is not a request is refused, and a choice without a price is not one', async () => {
  const s = await open();
  const line = work(s, 'A/P', 'l1');
  for (const bad of [null, {}, request([{ ...line, kind: 'x' }]), request([line, line]), request([{ ...line, quantity: NaN }]), request([line], [quote('s1', { l1: 'a' })]), request([line], [quote('s1', {}), quote('s1', {})])]) {
    assert.equal(cleanRequest(bad), null);
  }
  const clean = cleanRequest(request([line], [quote('s1', { l1: 2, l9: 3 })], { chosen: { l1: 's2', l9: 's1' } }));
  assert.deepEqual([clean.quotes[0].prices, clean.chosen], [{ l1: 2 }, {}]);
  assert.equal(cleanSupplier({ taxId: 'x' }), null);
});

await test('they are kept in the file of the data, and the BC3 does not change', async () => {
  const s = await open();
  put(s, 'suppliers', 's1', supplier('Uno', 'B1'));
  const r = P.choosingAll(request([work(s, 'A/P', 'l1'), material(s, 'SA', 'l2')], [quote('s1', { l1: 1, l2: 0 })]), 's1');
  assert.equal(put(s, 'requests', 'q1', r), null);
  const { budget } = read(s);
  const data = await readExtras(await writeExtras(budget));
  assert.equal(data.unread, 0);
  assert.deepEqual([data.extras.suppliers, data.extras.requests], [budget.extras.suppliers, budget.extras.requests]);
  assert.equal(openingExtras(budget, data).rows.length, 0);
  const file = saveBudget(latin(FILE), null, s.draft().patch);
  assert.equal(readBudget(file.bytes).value.budget.extras, undefined);
});

await test('the sheet for the supplier has the lines and their text, and nothing of what is expected', async () => {
  const s = await open();
  put(s, 'costs', 'Q', 3.21);
  const labels = { sheet: 'S', code: 'C', summary: 'R', text: 'T', unit: 'U', quantity: 'Q', price: 'P', amount: 'I', total: 'Total' };
  const bytes = await P.requestSheet(read(s).budget, request([work(s, 'A/Q', 'l1'), work(s, 'A/P', 'l2')], [quote('s1', { l1: 7.77 })]), labels);
  const text = JSON.stringify(await readXlsxTable(bytes, 'S'));
  assert.ok(text.includes('Texto largo de q'));
  for (const secret of ['3.21', '7.77', '"4"']) assert.ok(!text.includes(secret), secret);
});

await test('with 20,000 lines and five suppliers it does not stop the screen', async () => {
  const n = 20_000;
  const items = Array.from({ length: n }, (_, i) => `I${i}`);
  const big = latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||O||~D|R##|A#\\1\\1\\|~C|A#||a||~D|A#|${items.map((c) => `${c}\\1\\2\\`).join('')}|` + items.map((c) => `~C|${c}|ud|x|3|`).join(''));
  const now = readBudget(big).value;
  const lines = items.map((c, i) => P.workLine(now.budget, P.workOf(now.budget, `A/${c}`), `l${i + 1}`));
  const r = request(lines, [1, 2, 3, 4, 5].map((k) => quote(`s${k}`, Object.fromEntries(lines.map((l, i) => [l.id, 1 + ((i + k) % 5)])))));
  const t0 = performance.now();
  const c = P.compareQuotes(now, r, TODAY);
  const ms = performance.now() - t0;
  assert.equal(c.best.total, 2 * n);
  assert.ok(ms < 1500, `${ms} ms`);
  console.log(`      ${ms.toFixed(0)} ms`);
});

console.log(`t268: ${passed} passed`);
