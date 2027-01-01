// Price banks: what a copy costs here, what "keep" keeps, and what is not a real difference.
// Run: node --experimental-strip-types test/t249-price-banks-review-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { compareBudgetWithBank, prepareBankCopy, previewBankPriceUpdate } = await import('../src/domain/cost/priceBank.ts');

const parse = (text) => {
  const res = readBudget(new TextEncoder().encode(text));
  assert.ok(res.ok);
  return res.value;
};
const head = (indirect, currency = 'EUR') =>
  `~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||${indirect}\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\${currency}\\|`;
const budget = (indirect, items, concepts, currency) =>
  parse(`${head(indirect, currency)}~C|OBRA##||Obra|0|~D|OBRA##|C1#\\1\\1\\C2#\\1\\1\\|~C|C1#||Uno|0|~D|C1#|${items}|~C|C2#||Dos|0|${concepts}`);
const as = (read, basis) => ({ budget: read.budget, amounts: budgetAmounts(read.budget, basis) });
const prepared = (mine, bank, ...ids) => prepareBankCopy(mine.budget, mine.amounts, bank.budget, bank.amounts, ids);
const apply = (mine, change) => {
  const { budget: next } = editBudget(mine, change);
  return { budget: next, amounts: budgetAmounts(next, mine.amounts.basis) };
};
const compare = (mine, bank) => compareBudgetWithBank(mine.budget, mine.amounts, bank.budget, bank.amounts);

test('the same direct cost is no difference when only the indirect costs differ', () => {
  const mine = budget(6, 'A\\1\\10\\', '~C|A|m2|Solera|20|');
  const bank = budget(0, 'A\\1\\1\\', '~C|A|m2|Solera|20|');
  assert.equal(mine.amounts.items.get('C1/A').price, 21.2);
  const { rows, differingCount } = compare(mine, bank);
  assert.equal(rows[0].bankPrice, 21.2);
  assert.equal(differingCount, 0);
});

test('what is copied costs what the comparison says, and updating leaves it there', () => {
  const mine = budget(6, 'A\\1\\10\\', '~C|A|m2|Solera|20|');
  const bank = budget(3, 'A\\1\\1\\N\\1\\1\\', '~C|A|m2|Solera|30|~C|N|m2|Nueva|100|');
  const copied = apply(mine, prepared(mine, bank, 'C1/N').buildChange('C2', 0));
  assert.equal(copied.amounts.items.get('C2/N').price, 106);
  const { rows } = compare(copied, bank);
  assert.equal(rows.find((r) => r.targetCode === 'N').differs, false);
  const preview = previewBankPriceUpdate(copied.budget, copied.amounts, compare(copied, bank), new Set(['A']));
  const updated = apply(copied, preview.change);
  assert.equal(updated.amounts.items.get('C1/A').price, 31.8);
  assert.equal(compare(updated, bank).differingCount, 0);
});

test('a bank whose written price is the one that counts keeps it in a budget that adds up the breakdown', () => {
  const mine = budget(0, 'A\\1\\10\\', '~C|A|m2|Solera|20|');
  const text = '~C|N|m2|Nueva|100|~D|N|R\\1\\3\\|~C|R|h|Oficial|30|';
  const bank = as(budget(0, 'N\\1\\1\\', text), { from: 'written', addIndirect: false });
  assert.equal(bank.amounts.items.get('C1/N').price, 100);
  const copied = apply(mine, prepared(mine, bank, 'C1/N').buildChange('C2', 0));
  assert.equal(copied.amounts.items.get('C2/N').price, 100);
  assert.equal(compare(copied, bank).differingCount, 0);
});

test('a bank that adds up its breakdown keeps its price in a budget where the written one counts', () => {
  const mine = as(budget(0, 'A\\1\\10\\', '~C|A|m2|Solera|20|'), { from: 'written', addIndirect: false });
  const bank = budget(0, 'N\\1\\1\\', '~C|N|m2|Nueva|70|~D|N|R\\1\\3\\|~C|R|h|Oficial|30|');
  assert.equal(bank.amounts.items.get('C1/N').price, 90);
  const copied = apply(mine, prepared(mine, bank, 'C1/N').buildChange('C2', 0));
  assert.equal(copied.amounts.items.get('C2/N').price, 90);
});

test('an item that is kept stays ours, whatever is said of its resources, and brings nothing with it', () => {
  const mine = budget(0, 'B\\1\\4\\', '~C|B|m3|Hormigón|100|~D|B|MO\\1\\1\\MT\\1\\2\\|~C|MO|h|Oficial|20|~C|MT|kg|Cemento|40|');
  const bank = budget(0, 'B\\1\\1\\', '~C|B|m3|Hormigón banco|0|~D|B|MO\\1\\1\\MT\\1\\2\\X\\1\\1\\|~C|MO|h|Oficial|22|~C|MT|kg|Cemento|34|~C|X|u|Solo del banco|5|');
  const p = prepared(mine, bank, 'C1/B');
  const next = apply(mine, p.buildChange('C2', 0, { B: 'keep', MO: 'rename', MT: 'rename' }));
  assert.equal(next.budget.root.children[1].children[0].concept, 'B');
  assert.equal(next.amounts.items.get('C2/B').price, 100);
  assert.deepEqual(Object.keys(next.budget.concepts).sort(), Object.keys(mine.budget.concepts).sort());
});

test('what cannot be seen is not asked about', () => {
  const mine = budget(0, 'A\\1\\10\\', '~C|A|m2|Solera|20||1|');
  const bank = budget(0, 'A\\1\\1\\', '~C|A|m2|Solera|20||3|');
  assert.deepEqual(prepared(mine, bank, 'C1/A').conflicts, []);
});

test('a price for another unit is told, and is not one that differs', () => {
  const mine = budget(0, 'A\\1\\10\\B\\1\\1\\', '~C|A|m2|Solera|20|~C|B|M2|Otra|20|');
  const bank = budget(0, 'A\\1\\1\\B\\1\\1\\', '~C|A|m3|Solera|200|~C|B|m2|Otra|25|');
  const { rows, differingCount } = compare(mine, bank);
  assert.equal(rows.find((r) => r.targetCode === 'A').otherUnit, 'm3');
  assert.equal(rows.find((r) => r.targetCode === 'B').otherUnit, null);
  assert.equal(differingCount, 1);
});

test('an item with the code of one of our chapters never replaces it', () => {
  const mine = budget(0, 'A\\1\\10\\', '~C|A|m2|Solera|20|');
  const bank = budget(0, 'C2\\1\\1\\', '~C|C2|m2|Partida|50|');
  const id = bank.budget.root.children[0].children[0]?.id;
  if (!id) return; // The file itself takes it as the chapter.
  const next = apply(mine, prepared(mine, bank, id).buildChange('C1', 0, 'replace'));
  assert.ok(next.budget.root.children[1].chapter);
  assert.equal(next.budget.root.children.length, 2);
});
