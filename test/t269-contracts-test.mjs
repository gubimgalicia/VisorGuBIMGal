// Contracts and orders: out of the chosen prices or of a whole offer, and against the budget (`contracts.ts`).
// Run: node --experimental-strip-types test/t269-contracts-test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const P = await import('../src/domain/cost/purchases.ts');
const C = await import('../src/domain/cost/contracts.ts');
const { cleanContract } = await import('../src/domain/cost/purchaseData.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// 13 % overhead, 6 % profit, 10 % off and 21 % VAT.
const FILE = (p = 10, more = '') =>
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\13\\6\\10\\21|~C|R##||Obra||~D|R##|A#\\1\\1\\B#\\1\\1\\|~C|A#||a||~C|B#||b||' +
  `~D|A#|P\\1\\10\\Q\\1\\6\\W\\1\\20\\%C\\1\\0.1\\${more}|~D|B#|P\\1\\3\\|` +
  `~C|P|m2|p|${p}|~C|Q|m|q|4|~C|W|m2|Muro||~C|%C|%|c||~C|Z|ud|z|7|` +
  '~D|W|BR\\1\\30\\MO\\1\\0.5\\|~C|BR|ud|Ladrillo|0.2||3|~C|MO|h|Oficial|20||1|';
const open = async (bytes = latin(FILE())) => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([bytes], 'a.bc3'));
  return store;
};
const read = (s) => s.getState().read;
const TODAY = '2026-12-31';
const NAMES = { overhead: 'GG', profit: 'BI', discount: 'Baja' };
const run = (s, rows) => assert.equal(s.edit({ do: 'extras', rows }), null);
const get = (s, table, key) => read(s).budget.extras?.[table]?.[key];
const work = (s, id, line, price) => ({ ...P.workLine(read(s).budget, P.workOf(read(s).budget, id), line), ...(price === undefined ? {} : { price }) });
const material = (s, code, line, price) => ({ ...P.materialLine(P.resourcesOf(read(s)).find((r) => r.code === code), line), ...(price === undefined ? {} : { price }) });
const contract = (s, lines, fields = {}) => C.newContract(read(s).budget, 'contract', TODAY, { lines, ...fields });
const quote = (supplier, prices) => ({ ...P.newQuote(supplier), prices });
const request = (lines, quotes, chosen) => ({ number: '1', title: 'Muros', date: TODAY, due: '', note: '', lines, quotes, chosen });

await test('the sums: VAT is added, and the guarantee is out of the base', async () => {
  const s = await open();
  const sums = C.paperTotals(read(s).budget, { lines: [{ quantity: 3, price: 33.335 }, { quantity: -1, price: 10 }], vat: 21, retention: 5 });
  // 100.005 is 100.01, less 10.
  assert.deepEqual(sums, { base: 90.01, vat: 18.9, total: 108.91, retention: 4.5, due: 104.41 });
  assert.deepEqual(C.paperTotals(read(s).budget, { lines: [], vat: 21, retention: 5 }), { base: 0, vat: 0, total: 0, retention: 0, due: 0 });
});

await test('the chosen prices make one paper for each supplier, and never twice', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2'), material(s, 'BR', 'l3'), P.otherLine('l4')];
  run(s, [['suppliers', 's1', { name: 'Uno' }], ['suppliers', 's2', { name: 'Dos' }]]);
  run(s, [['requests', 'q1', request(lines, [quote('s1', { l1: 9, l2: 3, l3: 1, l4: 5 }), quote('s2', { l3: 0.15 })], { l1: 's1', l2: 's1', l3: 's2' })]]);
  const q = () => get(s, 'requests', 'q1');
  assert.equal(C.linesToContract(read(s).budget, 'q1', q()), 3);
  const made = C.contractsOfRequest(read(s).budget, 'q1', q(), TODAY);
  assert.deepEqual(made.map(([key, c]) => [key, c.kind, c.number, c.supplier, c.vat, c.lines.map((l) => [l.price, l.from])]), [
    ['c1', 'contract', '1', 's1', 21, [[9, ['q1', 'l1']], [3, ['q1', 'l2']]]],
    ['c2', 'order', '1', 's2', 21, [[0.15, ['q1', 'l3']]]]
  ]);
  run(s, made.map(([key, c]) => ['contracts', key, c]));
  assert.equal(C.linesToContract(read(s).budget, 'q1', q()), 0);
  assert.deepEqual(C.contractsOfRequest(read(s).budget, 'q1', q(), TODAY), []);
  // One more line chosen gives only that one, and a cancelled contract gives its lines back.
  run(s, [['requests', 'q1', { ...q(), chosen: { ...q().chosen, l4: 's1' } }], ['contracts', 'c2', { ...get(s, 'contracts', 'c2'), status: 'cancelled' }]]);
  assert.deepEqual(C.contractsOfRequest(read(s).budget, 'q1', q(), TODAY).map(([key, c]) => [key, c.number, c.lines.map((l) => l.from[1])]), [['c3', '2', ['l3']], ['c4', '2', ['l4']]]);
});

await test('a new line of a request is not the one that was contracted and taken away', async () => {
  const s = await open();
  const lines = [work(s, 'A/P', 'l1'), work(s, 'A/Q', 'l2')];
  run(s, [['requests', 'q1', request(lines, [quote('s1', { l1: 9, l2: 3 })], { l1: 's1', l2: 's1' })]]);
  run(s, C.contractsOfRequest(read(s).budget, 'q1', get(s, 'requests', 'q1'), TODAY).map(([key, c]) => ['contracts', key, c]));
  // The last line goes, and another one comes.
  const id = P.nextLineId([lines[0]], P.lineIdsNamed(read(s).budget, 'requests', 'q1'));
  const next = request([lines[0], work(s, 'B/P', id)], [quote('s1', { l1: 9, [id]: 5 })], { l1: 's1', [id]: 's1' });
  run(s, [['requests', 'q1', next]]);
  assert.equal(C.linesToContract(read(s).budget, 'q1', next), 1);
});

await test('while a paper names them, the supplier and the request stay', async () => {
  const s = await open();
  run(s, [['suppliers', 's1', { name: 'Uno' }], ['requests', 'q1', request([], [], {})]]);
  const { budget } = read(s);
  assert.deepEqual([P.namedBy(budget, 'suppliers', 's1'), P.namedBy(budget, 'requests', 'q1')], [0, 0]);
  run(s, [['contracts', 'c1', contract(s, [{ ...work(s, 'A/P', 'l1', 1), from: ['q1', 'l1'] }], { supplier: 's1' })]]);
  assert.deepEqual([P.namedBy(read(s).budget, 'suppliers', 's1'), P.namedBy(read(s).budget, 'requests', 'q1')], [1, 1]);
});

await test('more than the budget has, among all the contracts, is said in each of them', async () => {
  const s = await open();
  const c1 = contract(s, [work(s, 'A/P', 'l1', 9), work(s, 'A/Q', 'l2', 3)]);
  run(s, [['contracts', 'c1', c1]]);
  assert.equal(C.contractProblems(read(s), c1).size, 0);
  run(s, [['contracts', 'c2', contract(s, [{ ...work(s, 'A/P', 'l1', 9), quantity: 0.5 }])]]);
  assert.deepEqual([...C.contractProblems(read(s), c1)], [['l1', { kind: 'over', bought: 10.5, budget: 10 }]]);
  run(s, [['contracts', 'c2', { ...get(s, 'contracts', 'c2'), status: 'cancelled' }]]);
  assert.equal(C.contractProblems(read(s), c1).size, 0);
  // The same item in another chapter is another one.
  run(s, [['contracts', 'c3', contract(s, [work(s, 'B/P', 'l1', 9)])]]);
  assert.equal(C.contractProblems(read(s), c1).size, 0);
});

await test('0.1 and 0.2 are 0.3, and materials count what all the works need', async () => {
  const s = await open();
  s.edit({ do: 'quantity', id: 'A/Q', quantity: 0.3 });
  const q = (quantity) => ({ ...work(s, 'A/Q', 'l1', 3), quantity });
  run(s, [['contracts', 'c1', contract(s, [q(0.1)])], ['contracts', 'c2', contract(s, [q(0.2)])]]);
  assert.equal(C.contractProblems(read(s), get(s, 'contracts', 'c2')).size, 0);
  // 20 m2 with 30 bricks each.
  const bricks = contract(s, [material(s, 'BR', 'l1', 0.1)]);
  assert.equal(bricks.lines[0].quantity, 600);
  run(s, [['contracts', 'c3', bricks]]);
  assert.equal(C.contractProblems(read(s), bricks).size, 0);
  s.edit({ do: 'quantity', id: 'A/W', quantity: 10 });
  assert.deepEqual([...C.contractProblems(read(s), bricks).values()], [{ kind: 'over', bought: 600, budget: 300 }]);
  s.edit({ do: 'delete', ids: ['A/W'] });
  assert.equal([...C.contractProblems(read(s), get(s, 'contracts', 'c3')).values()].length, 1, 'nothing needs it now');
});

await test('another unit, and what is gone, are said and not compared', async () => {
  const s = await open();
  const c1 = contract(s, [{ ...work(s, 'A/P', 'l1', 9), unit: 'h', quantity: 500 }, work(s, 'A/Q', 'l2', 3), { ...P.otherLine('l3'), price: 4 }]);
  run(s, [['contracts', 'c1', c1]]);
  s.edit({ do: 'delete', ids: ['A/Q'] });
  assert.deepEqual([...C.contractProblems(read(s), get(s, 'contracts', 'c1'))], [['l1', { kind: 'unit', unit: 'm2' }], ['l2', { kind: 'gone' }]]);
  s.edit({ do: 'code', key: 'P', code: 'P2' });
  assert.equal(get(s, 'contracts', 'c1').lines[0].ref, 'A/P2');
});

await test('against what was expected, only of the lines that the budget knows', async () => {
  const s = await open();
  run(s, [['costs', 'P', 8]]);
  const c1 = contract(s, [work(s, 'A/P', 'l1', 9), work(s, 'A/Q', 'l2', 3), { ...P.otherLine('l3'), price: 1000 }]);
  assert.deepEqual(C.expectedTotal(read(s), c1), { expected: 104, agreed: 108, unknown: 1, withoutCost: 1 });
});

await test('what is agreed, and what is still waiting', async () => {
  const s = await open();
  const of = (price, status) => contract(s, [work(s, 'A/P', 'l1', price)], { status });
  run(s, ['draft', 'sent', 'signed', 'finished', 'cancelled'].map((status, i) => ['contracts', `c${i + 1}`, of(10 ** i / 10, status)]));
  assert.deepEqual(C.contractsTotals(read(s).budget), { agreed: 1100, pending: 11 });
});

await test('a whole offer is a contract whose base is what it charges before VAT', async () => {
  const s = await open();
  const theirs = readBudget(latin(FILE(9.37, 'Z\\1\\2\\'))).value;
  const offer = { id: 'x', offer: { name: 'Constructora', fileName: 'x.bc3', date: TODAY, bc3: new Blob([]) }, read: theirs };
  const made = C.contractOfOffer(read(s), offer, TODAY, NAMES);
  assert.equal(made.difference, 0);
  run(s, made.rows);
  const c = get(s, 'contracts', made.key);
  const { pec, discount, vat, total } = theirs.amounts;
  const sums = C.paperTotals(read(s).budget, c);
  assert.deepEqual([sums.base, sums.vat, sums.total], [Math.round((pec - discount) * 100) / 100, vat, total]);
  assert.equal(get(s, 'suppliers', c.supplier).name, 'Constructora');
  // What it has added is no item of ours.
  assert.deepEqual(c.lines.filter((l) => l.ref === null).map((l) => l.code || l.summary), ['Z', 'GG', 'BI', 'Baja']);
  assert.equal(C.contractProblems(read(s), c).size, 0);
  // The supplier that is here is the one that is used.
  const again = C.contractOfOffer(read(s), offer, TODAY, NAMES);
  assert.equal(again.rows.length, 1);
  assert.equal(C.contractProblems({ ...read(s), budget: { ...read(s).budget, extras: { ...read(s).budget.extras, contracts: { c1: c, c2: again.rows[0][2] } } } }, c).size, 5, 'twice is too much');
  const dollars = { ...offer, read: { ...theirs, budget: { ...theirs.budget, currency: 'USD' } } };
  assert.deepEqual(C.contractOfOffer(read(s), dollars, TODAY, NAMES), { refused: 'currency' });
});

await test('with real files, the contract of an offer comes to its total', async () => {
  const dir = new URL('./models/bc3/', import.meta.url);
  const files = [new URL('./fixtures/generated/building-5d.bc3', import.meta.url)];
  if (existsSync(dir)) for (const n of readdirSync(dir).filter((n) => n.endsWith('.bc3'))) files.push(new URL(n, dir));
  for (const file of files) {
    const now = readBudget(new Uint8Array(readFileSync(file))).value;
    const t0 = performance.now();
    const made = C.contractOfOffer(now, { id: 'x', offer: { name: 'X' }, read: now }, TODAY, NAMES);
    const ms = performance.now() - t0;
    const name = file.pathname.split('/').at(-1);
    if (made.refused) {
      console.log(`      ${name}: ${made.refused}`);
      continue;
    }
    const c = made.rows.at(-1)[2];
    const t1 = performance.now();
    const problems = C.contractProblems({ ...now, budget: { ...now.budget, extras: { contracts: { c1: c } } } }, c);
    console.log(`      ${name}: ${c.lines.length} lines, difference ${made.difference}, ${problems.size} problems, ${ms.toFixed(0)} + ${(performance.now() - t1).toFixed(0)} ms`);
    assert.equal(made.difference, 0, name);
    assert.equal(problems.size, 0, name);
  }
});

await test('what is not a contract is refused, and a good one is kept in the file of the data', async () => {
  const s = await open();
  const good = contract(s, [{ ...work(s, 'A/P', 'l1', 9), from: ['q1', 'l1'] }], { start: TODAY, days: 60, retention: 5 });
  for (const bad of [null, { ...good, kind: 'x' }, { ...good, status: 'x' }, { ...good, vat: 101 }, { ...good, retention: -1 }, { ...good, days: 1.5 }, { ...good, lines: [work(s, 'A/P', 'l1')] }]) assert.equal(cleanContract(bad), null);
  assert.deepEqual(cleanContract(good), good);
  run(s, [['contracts', 'c1', good]]);
  const data = await readExtras(await writeExtras(read(s).budget));
  assert.deepEqual([data.unread, data.extras.contracts], [0, { c1: good }]);
  assert.ok(C.sameContractNumber(read(s).budget, 'c2', good));
  assert.ok(!C.sameContractNumber(read(s).budget, 'c1', good) && !C.sameContractNumber(read(s).budget, 'c2', { ...good, kind: 'order' }));
});

console.log(`t269: ${passed} passed`);
