// Several prices for each concept, such as zones, dates or suppliers: choosing, editing, adding and saving them.
// Run: node --experimental-strip-types test/t264-price-sets-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { clipOf, conflictsOf } = await import('../src/domain/cost/editBudget.ts');
const { prepareBankCopy } = await import('../src/domain/cost/priceBank.ts');
const { priceSetCount, priceTable, totalsBySet, withoutPriceAt, withPriceAt } = await import('../src/domain/cost/priceSets.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { clipFromBc3, clipToBc3 } = await import('../src/ui/components/cost/editText.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// Two zones and a supplier. P is written, Q is made of M (which has three prices) and labour H (which has one).
const FILE =
  '~V|x|FIEBDC-3/2020|p|Obra\\Norte\\Sur\\Taller|ANSI||2|~K||0\\0\\0\\0\\0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|' +
  '~C|R##||Obra|1700\\1900\\2100|~D|R##|A#\\1\\1\\|~C|A#||a|1700\\1900\\2100|~D|A#|P\\1\\100\\Q\\1\\10\\|' +
  '~C|P|m2|Suelo|10\\11|010124\\\\010126|~C|Q|ud|Mueble|70\\80\\100|~D|Q|M\\1\\2\\H\\1\\1\\|~C|M|kg|Madera|20\\25\\35||3|~C|H|h|Mano|30||1|';
const open = async (text = FILE) => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([latin(text)], 'a.bc3'));
  return store;
};
const read = (s) => s.getState().read;
const pem = (s) => read(s).amounts.pem;
const concept = (s, key) => read(s).budget.concepts[key];
const names = (s) => read(s).budget.header.priceLabels;
/** Those of now, in another order, by name. */
const choose = (s, name) => {
  const all = names(s).map((n, from) => ({ from, name: n }));
  return s.edit({ do: 'price-sets', sets: [...all.filter((x) => x.name === name), ...all.filter((x) => x.name !== name)] });
};
/** What is saved and opened again. */
const saved = async (s) => {
  const { source } = s.getState();
  const file = saveBudget(new Uint8Array(await source.file.arrayBuffer()), null, s.draft().patch);
  assert.deepEqual([file.different, file.pem], [[], null], 'the file gives the same amounts');
  return readBudget(file.bytes).value;
};
const consistent = (s) => {
  const { budget, amounts } = read(s);
  assert.deepEqual([...amounts.items], [...budgetAmounts(budget, amounts.basis).items], 'as if it were worked out from nothing');
};

await test('the first price counts, and the total with each one is known before choosing', async () => {
  const s = await open();
  assert.equal(pem(s), 1700);
  assert.equal(priceSetCount(read(s).budget), 3);
  // Where a concept has fewer prices, the last one: P is 11 from the second on.
  assert.deepEqual(totalsBySet(read(s)).map((a) => a.pem), [1700, 1900, 2100]);
});

await test('a date that is missing leaves the others in their place', async () => {
  assert.deepEqual(concept(await open(), 'P').dates, ['010124', '', '010126']);
});

await test('choosing one takes it to the first place, and undo gives back the same file', async () => {
  const s = await open();
  const before = read(s);
  assert.equal(choose(s, 'Taller'), null);
  assert.equal(pem(s), 2100);
  assert.deepEqual(names(s), ['Taller', 'Norte', 'Sur']);
  assert.deepEqual(concept(s, 'M').prices, [35, 20, 25]);
  assert.deepEqual(concept(s, 'P').prices, [11, 10, 11], 'the price that went without saying is now said');
  assert.deepEqual(concept(s, 'P').dates, ['010126', '010124', '']);
  assert.deepEqual(concept(s, 'H').prices, [30]);
  consistent(s);
  s.undoEdit();
  assert.equal(read(s), before);
  s.redoEdit();
  assert.equal(pem(s), 2100);
});

await test('the file that is saved is read with the chosen one, and has all of them', async () => {
  const s = await open();
  choose(s, 'Sur');
  const again = await saved(s);
  assert.equal(again.amounts.pem, 1900);
  assert.equal(again.amounts.agrees, true);
  assert.deepEqual(again.budget.header.priceLabels, ['Sur', 'Norte', 'Taller']);
  assert.deepEqual(totalsBySet(again).map((a) => a.pem), [1900, 1700, 2100]);
  assert.deepEqual(again.budget.concepts.P.dates, ['', '010124', '010126']);
});

await test('each price is written in its place, and the others stay', async () => {
  const s = await open();
  assert.equal(s.edit({ do: 'set-prices', prices: [['H', 1, 40], ['P', 2, 13.456]] }), null);
  assert.deepEqual(concept(s, 'H').prices, [30, 40, 30], 'the third had the price of the first');
  assert.deepEqual(concept(s, 'P').prices, [10, 11, 13.46]);
  assert.equal(pem(s), 1700, 'the one that counts has not changed');
  assert.deepEqual(totalsBySet(read(s)).map((a) => a.pem), [1700, 2000, 2346]);
  const again = await saved(s);
  assert.deepEqual(totalsBySet(again).map((a) => a.pem), [1700, 2000, 2346]);
  assert.deepEqual(again.budget.concepts.Q.prices, [70, 90, 100], 'what its breakdown gives in that zone is written too');
});

await test('the price typed in the table is the one that counts, and only that one', async () => {
  const s = await open();
  assert.equal(s.edit({ do: 'unit-price', key: 'H', price: 31 }), null);
  assert.deepEqual(concept(s, 'H').prices, [31, 30]);
  assert.equal(s.edit({ do: 'price', id: 'A/P', price: 12 }), null);
  assert.deepEqual(concept(s, 'P').prices, [12, 11]);
  assert.deepEqual(totalsBySet(read(s)).map((a) => a.pem), [1910, 1900, 2100]);
  consistent(s);
});

await test('another one is a copy of one of them, with a percentage; one that is left out goes from every concept', async () => {
  const s = await open();
  const all = names(s).map((name, from) => ({ from, name }));
  assert.equal(s.edit({ do: 'price-sets', sets: [...all, { from: 0, name: 'Suministros Pérez', times: 1.1 }] }), null);
  assert.deepEqual(concept(s, 'M').prices, [20, 25, 35, 22]);
  assert.deepEqual(concept(s, 'H').prices, [30, 30, 30, 33]);
  assert.equal(totalsBySet(read(s))[3].pem, 1870);
  assert.equal(pem(s), 1700);
  const again = await saved(s);
  assert.deepEqual(totalsBySet(again).map((a) => a.pem), [1700, 1900, 2100, 1870]);
  const rest = names(s).map((name, from) => ({ from, name })).filter((x) => x.name !== 'Norte');
  assert.equal(s.edit({ do: 'price-sets', sets: rest }), null);
  assert.equal(pem(s), 1900, 'without the first, the second counts');
  assert.deepEqual(concept(s, 'M').prices, [25, 35, 22]);
  assert.equal(s.edit({ do: 'price-sets', sets: [{ from: 0, name: '' }] }), null);
  assert.deepEqual([names(s), concept(s, 'M').prices, priceSetCount(read(s).budget)], [[], [25], 1]);
  consistent(s);
});

await test('what cannot be is refused and changes nothing', async () => {
  const s = await open();
  const before = read(s);
  const no = (change, reason) => assert.equal(s.edit(change), reason);
  no({ do: 'price-sets', sets: [] }, 'badNumber');
  no({ do: 'price-sets', sets: [{ from: 3, name: 'x' }] }, 'badNumber');
  no({ do: 'price-sets', sets: [{ from: 0, name: 'x', times: 0 }] }, 'badNumber');
  no({ do: 'price-sets', sets: [{ from: 0, name: 'Norte' }, { from: 1, name: ' norte ' }] }, 'badLabel');
  no({ do: 'price-sets', sets: [{ from: 0, name: 'Norte' }, { from: 0, name: '', times: 1 }] }, 'badLabel');
  no({ do: 'set-prices', prices: [['Q', 1, 5]] }, 'noPrice');
  no({ do: 'set-prices', prices: [['P', 3, 5]] }, 'notFound');
  no({ do: 'set-prices', prices: [['P', 1, NaN]] }, 'badNumber');
  no({ do: 'set-prices', prices: [['nothing', 0, 5]] }, 'notFound');
  assert.equal(read(s), before);
});

await test('a name with the signs of the format is changed, and only renaming moves no price', async () => {
  const s = await open();
  assert.equal(s.edit({ do: 'price-sets', sets: [{ from: 0, name: 'A|B\\C~' }, { from: 1, name: 'Sur' }, { from: 2, name: 'Taller' }] }), null);
  assert.deepEqual(names(s), ['A/B/C-', 'Sur', 'Taller']);
  const again = await saved(s);
  assert.deepEqual(again.budget.header.priceLabels, names(s));
  assert.deepEqual(again.budget.concepts.Q.prices, [70, 80, 100]);
});

await test('where the written prices count, what is made of something moves with it in every zone', async () => {
  // The total only adds up with the prices that are written: 10 * 77 + 100 * 10.
  const s = await open(FILE.replace('Obra|1700\\1900\\2100', 'Obra|1770\\2000\\2300').replace('Mueble|70\\80\\100', 'Mueble|77\\90\\120'));
  assert.equal(read(s).amounts.basis.from, 'written');
  assert.deepEqual(totalsBySet(read(s)).map((a) => a.pem), [1770, 2000, 2300]);
  assert.equal(s.edit({ do: 'breakdown', key: 'Q', lines: [{ code: 'M', factor: 1, yield: 4 }, { code: 'H', factor: 1, yield: 1 }] }), null);
  // 70 to 110, 80 to 130 and 100 to 170.
  assert.deepEqual(concept(s, 'Q').prices, [121, 146.25, 204]);
  assert.equal(s.edit({ do: 'set-prices', prices: [['M', 2, 70]] }), null);
  assert.deepEqual(concept(s, 'Q').prices, [121, 146.25, 372], 'only the zone where it changes');
  assert.equal(choose(s, 'Taller'), null);
  assert.equal(pem(s), 100 * 11 + 10 * 372);
  consistent(s);
  assert.equal((await saved(s)).amounts.pem, pem(s));
});

await test('with indirect costs, the price of an item is the one on screen', async () => {
  const s = await open(FILE.replace('||0\\0', '||5\\0').replace('|1700\\1900\\2100|~D|R##', '||~D|R##'));
  const table = () => priceTable(read(s).budget, read(s).amounts.basis);
  assert.equal(table()('P', 0), read(s).amounts.items.get('A/P').price);
  assert.equal(table()('M', 2), 35, 'a material has none');
  assert.equal(s.edit({ do: 'set-prices', prices: [['P', 1, 20], ['P', 0, 15]] }), null);
  assert.deepEqual([table()('P', 0), table()('P', 1), read(s).amounts.items.get('A/P').price], [15, 20, 15]);
});

await test('items that come from another budget bring the price of the zones that have the same name', async () => {
  const from = await open();
  const clip = clipOf(read(from).budget, ['A/P', 'A/Q']);
  const to = await open(
    '~V|x|FIEBDC-3/2020|p|Otra\\taller\\Oeste|ANSI||2|~K||0\\0\\0\\0\\0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|~C|R##||Otra|0|~D|R##|B#\\1\\1\\|~C|B#||b|~D|B#|X\\1\\1\\|~C|X|ud|x|1\\2|'
  );
  assert.equal(to.edit({ do: 'insert', parent: 'B', at: 1, clip }), null);
  assert.deepEqual(concept(to, 'M').prices, [35, 20], '«Taller» is the first here; for «Oeste», the one that counted there');
  // In one without zones, only the one that counts: the others would be of nobody.
  const bare = await open('~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||Otra|0|~D|R##|B#\\1\\1\\|~C|B#||b|~D|B#|X\\1\\1\\|~C|X|ud|x|1|');
  assert.equal(bare.edit({ do: 'insert', parent: 'B', at: 1, clip }), null);
  assert.deepEqual(concept(bare, 'M').prices, [20]);
  assert.deepEqual(conflictsOf(read(bare).budget, clip), [], 'and it is no conflict that ours has fewer');
  // By the clipboard of the system they go as text.
  const text = clipFromBc3(clipToBc3(clip, read(from).budget));
  assert.deepEqual([text.priceLabels, text.concepts.M.prices], [['Norte', 'Sur', 'Taller'], [20, 25, 35]]);
});

await test('from a price bank comes the price that the bank shows', async () => {
  const bank = read(await open());
  const s = await open('~V|x|FIEBDC-3/2020|p|Otra\\Sur\\Taller|ANSI||2|~C|R##||Otra|0|~D|R##|B#\\1\\1\\|~C|B#||b|~D|B#|X\\1\\1\\|~C|X|ud|x|1\\2|');
  const { budget, amounts } = read(s);
  const copy = prepareBankCopy(budget, amounts, bank.budget, bank.amounts, ['A/P', 'A/Q']);
  assert.equal(s.edit(copy.buildChange('B', 1)), null);
  assert.deepEqual(concept(s, 'M').prices, [20, 35]);
  assert.equal(read(s).amounts.items.get('B/Q').price, 70);
});

await test('how many prices there are follows each change', async () => {
  // Only one concept has two, and no label says what for.
  const s = await open('~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||O|0|~D|R##|A#\\1\\1\\|~C|A#||a|~D|A#|P\\1\\1\\X\\1\\1\\|~C|P|ud|p|1\\2|~C|X|ud|x|3|');
  const count = () => priceSetCount(read(s).budget);
  assert.equal(count(), 2);
  s.edit({ do: 'unit-price', key: 'X', price: 4 });
  assert.deepEqual([count(), concept(s, 'X').prices], [2, [4, 3]]);
  s.edit({ do: 'delete', ids: ['A/P'] });
  assert.equal(count(), 2);
  s.edit({ do: 'delete', ids: ['A/X'] });
  s.edit({ do: 'add', parent: 'A', at: 0, chapter: false });
  assert.equal(count(), 1);
});

await test('a zone where something costs nothing is counted', async () => {
  const s = await open(FILE.replace('Madera|20\\25\\35', 'Madera|20\\\\35'));
  assert.equal(withoutPriceAt(read(s).budget, 1), 1);
  assert.equal(withoutPriceAt(read(s).budget, 2), 0);
  assert.deepEqual(withPriceAt([], 0, 5, 3), [5]);
});

await test('the session and the other tabs have the same', async () => {
  const s = await open();
  const other = await open();
  choose(s, 'Sur');
  assert.equal(other.receiveEdit(s.getState().move), true);
  assert.deepEqual([pem(other), names(other)], [1900, names(s)]);
  const back = createBudgetStore(async (b, c) => readBudget(b, c));
  await back.hydrate(s.getState().source, [], structuredClone(s.draft()));
  assert.deepEqual([pem(back), names(back), back.getState().editsLost], [1900, names(s), false]);
});

await test('with real files: a copy of the prices, chosen and saved, adds up to the same', async () => {
  const dir = new URL('./models/bc3/', import.meta.url);
  const files = [new URL('./fixtures/generated/building-5d.bc3', import.meta.url)];
  if (existsSync(dir)) for (const n of readdirSync(dir).filter((n) => n.endsWith('.bc3'))) files.push(new URL(n, dir));
  for (const file of files) {
    const s = createBudgetStore(async (b, c) => readBudget(b, c));
    await s.open(new File([readFileSync(file)], 'x.bc3'));
    const { budget } = read(s);
    const [before, count] = [pem(s), priceSetCount(budget)];
    const sets = Array.from({ length: count }, (_, from) => ({ from, name: budget.header.priceLabels[from] || `P${from}` }));
    assert.equal(s.edit({ do: 'price-sets', sets: [{ from: 0, name: 'Copia', times: 1 }, ...sets] }), null);
    assert.equal(pem(s), before, file.pathname);
    assert.equal(s.edit({ do: 'price-sets', sets: [{ from: 1, name: sets[0].name }, { from: 0, name: 'Copia' }, { from: 0, name: 'Cara', times: 2 }] }), null);
    assert.equal(pem(s), before);
    consistent(s);
    const table = totalsBySet(read(s));
    const { source } = s.getState();
    const written = saveBudget(new Uint8Array(await source.file.arrayBuffer()), null, s.draft().patch);
    const plain = saveBudget(new Uint8Array(await source.file.arrayBuffer()), null, { fields: {}, concepts: [], tree: null });
    assert.deepEqual([written.different.length, written.pem], [plain.different.length, plain.pem], 'as well as without them');
    console.log(`      ${file.pathname.split('/').at(-1)}: ${count} prices, ${table.map((a) => a.pem).join(' / ')}`);
  }
});

console.log(`t264: ${passed} passed`);
