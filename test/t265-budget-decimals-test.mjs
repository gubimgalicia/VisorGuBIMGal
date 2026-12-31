// The decimals of a budget: what the total would be, changing them, saving and undoing (`budgetDecimals.ts`).
// Run: node --experimental-strip-types test/t265-budget-decimals-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { DECIMAL_FIELDS, previewDecimals } = await import('../src/domain/cost/budgetDecimals.ts');
const { closeCertification } = await import('../src/domain/cost/certification.ts');
const { saveBudget } = await import('../src/domain/cost/saveBudget.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
// P by hand, Q with lines, F with a factor, S with a breakdown and a percentage of all of them.
const FILE =
  '~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\3\\2\\3\\2\\2\\2\\EUR\\|~C|R##||Obra||~D|R##|A#\\1\\1\\|~C|A#||a||' +
  '~D|A#|P\\1\\12.35\\Q\\1\\0\\F\\1.1\\10.25\\S\\1\\3\\%C\\1\\0.015\\|' +
  '~C|P|m2|p|10.126|~C|Q|m|q|4|~C|F|ud|f|7.77|~C|S|ud|s||~D|S|M\\1\\1.234\\|~C|M|kg|m|3.337|~C|%C|%|c||' +
  '~M|A#\\Q|1\\2\\|3.7|\\a\\1\\1.234\\\\\\\\b\\2\\1.234\\\\\\|';
const openBytes = async (bytes) => {
  const store = createBudgetStore(async (b, c) => readBudget(b, c));
  await store.open(new File([bytes], 'a.bc3'));
  return store;
};
const open = () => openBytes(latin(FILE));
const read = (s) => s.getState().read;
const item = (s, code) => read(s).budget.root.children[0].children.find((i) => i.code === code);
const consistent = (s) => {
  const { budget, amounts } = read(s);
  assert.deepEqual([...amounts.items], [...budgetAmounts(budget, amounts.basis).items]);
};
const save = async (s) => saveBudget(new Uint8Array(await s.getState().source.file.arrayBuffer()), null, s.draft().patch);

await test('the preview says what the change then does, and changes nothing', async () => {
  const s = await open();
  const before = read(s);
  const p = previewDecimals(before, { itemPrice: 1, quantity: 1 });
  assert.equal(read(s), before);
  assert.equal(s.edit(p.change), null);
  assert.deepEqual([p.after.pem, p.after.pec, p.after.total], [read(s).amounts.pem, read(s).amounts.pec, read(s).amounts.total]);
  assert.notEqual(p.after.pem, p.before.pem);
  consistent(s);
});

await test('each figure is rounded where it has to be', async () => {
  const s = await open();
  const price = (id) => read(s).amounts.items.get(id).price;
  assert.deepEqual([price('A/P'), price('A/S')], [10.13, 4.12]);
  assert.equal(s.edit({ do: 'decimals', decimals: { itemPrice: 3 } }), null);
  assert.equal(price('A/P'), 10.126, 'the price that was written is still whole');
  // 1.234 * 3.337 = 4.117858.
  assert.equal(s.edit({ do: 'decimals', decimals: { breakdownAmount: 4 } }), null);
  assert.equal(price('A/S'), 4.118);
  assert.equal(s.edit({ do: 'decimals', decimals: { simplePrice: 1 } }), null);
  assert.equal(price('A/S'), 4.072, '3.3 by 1.234');
  consistent(s);
});

await test('lines are added up again with the new decimals, and by hand it is rounded', async () => {
  const s = await open();
  assert.deepEqual([item(s, 'Q').quantity, item(s, 'P').quantity], [3.7, 12.35]);
  s.edit({ do: 'decimals', decimals: { quantity: 3, lineQuantity: 3 } });
  assert.equal(item(s, 'Q').quantity, 3.702);
  assert.equal(item(s, 'P').quantity, 12.35);
  s.edit({ do: 'decimals', decimals: { quantity: 1 } });
  assert.deepEqual([item(s, 'Q').quantity, item(s, 'P').quantity], [3.7, 12.4]);
  assert.deepEqual([item(s, 'F').measured, item(s, 'F').quantity], [10.3, 11.3]);
  assert.equal(item(s, '%C').quantity, 0.015, 'a percentage is a part');
  assert.deepEqual(item(s, 'Q').lines[0].dims, [1, 1.234, null, null], 'the dimensions stay');
  consistent(s);
});

await test('it counts what loses decimals, and undoing gives them back', async () => {
  const s = await open();
  const before = read(s);
  const p = previewDecimals(before, { quantity: 1 });
  assert.equal(p.cut, 2, 'P and F');
  s.edit(p.change);
  s.undoEdit();
  assert.equal(read(s), before);
  assert.equal(previewDecimals(before, {}), null);
  assert.equal(previewDecimals(before, { quantity: 2 }), null, 'the ones that it has');
  assert.equal(s.edit({ do: 'decimals', decimals: { quantity: 2 } }), null);
  assert.equal(read(s), before, 'and it is no change');
});

await test('what cannot be is refused', async () => {
  const s = await open();
  for (const decimals of [{ quantity: 1.5 }, { quantity: NaN }, { quantity: 11 }, { nothing: 2 }]) assert.equal(s.edit({ do: 'decimals', decimals }), 'badNumber');
});

await test('an open certification may change and says so; a closed one never does', async () => {
  const s = await open();
  const quantities = { 'A/P': 12.35, 'A/Q': 1.85 };
  const cert = { number: 1, date: '2026-12-31', quantities };
  s.putCertification(cert);
  const p = previewDecimals(read(s), { itemPrice: 0 }, [cert]);
  // 12.35 * 10.13 + 1.85 * 4 = 125.11 + 7.4, and 12.35 * 10 + 7.4.
  assert.deepEqual(p.certified, { number: 1, before: 132.51, now: 130.9 });
  s.edit(p.change);
  assert.deepEqual(s.getState().effect.certified, p.certified);
  s.undoEdit();
  const closed = closeCertification(read(s).budget, read(s).amounts, cert);
  assert.ok(closed.closed);
  assert.equal(previewDecimals(read(s), { itemPrice: 0 }, [closed]).certified, null);
});

await test('the file that is saved has the new decimals and the same amounts', async () => {
  const s = await open();
  for (const decimals of [{ quantity: 1, lineQuantity: 1 }, { amount: 0, itemPrice: 4 }, { quantity: 4, lineQuantity: 4, breakdownAmount: 5, yield: 5 }]) {
    s.edit({ do: 'decimals', decimals });
    const file = await save(s);
    assert.deepEqual([file.different, file.pem], [[], null]);
    const again = readBudget(file.bytes).value;
    assert.deepEqual(again.budget.decimals, read(s).budget.decimals);
    assert.equal(again.amounts.total, read(s).amounts.total);
  }
});

await test('a total with more decimals than the file says is not rounded twice', async () => {
  // 3 * 6.15 * 5.15 * 3.7 = 351.56475, written as 351.565: with two decimals it is 351.56, not 351.57.
  const s = await openBytes(latin('~V|x|FIEBDC-3/2020|p||ANSI||2|~C|R##||O|0|~D|R##|A#\\1\\1\\|~C|A#||a|~D|A#|P\\1\\351.565\\|~C|P|m3|p|10|~M|A#\\P|1\\1\\|351.565|\\a\\3\\6.15\\5.15\\3.7\\|'));
  assert.equal(item(s, 'P').quantity, 351.565);
  s.edit({ do: 'decimals', decimals: { itemPrice: 3 } });
  assert.equal(item(s, 'P').quantity, 351.565, 'the decimals of the quantities are the same');
  s.edit({ do: 'decimals', decimals: { quantity: 1 } });
  s.edit({ do: 'decimals', decimals: { quantity: 2 } });
  assert.equal(item(s, 'P').quantity, 351.56);
  assert.deepEqual((await save(s)).different, []);
});

await test('with real files, whatever is chosen is what is saved', async () => {
  const dir = new URL('./models/bc3/', import.meta.url);
  const files = [new URL('./fixtures/generated/building-5d.bc3', import.meta.url)];
  if (existsSync(dir)) for (const n of readdirSync(dir).filter((n) => n.endsWith('.bc3'))) files.push(new URL(n, dir));
  let seed = 7;
  const random = (n) => ((seed = (seed * 48271) % 2147483647) % n);
  for (const file of files) {
    const s = await openBytes(readFileSync(file));
    const plain = saveBudget(new Uint8Array(readFileSync(file)), null, { fields: {}, concepts: [], tree: null });
    const seen = [];
    for (let i = 0; i < 4; i++) {
      const decimals = Object.fromEntries(DECIMAL_FIELDS.filter(() => random(3) === 0).map((f) => [f, random(5)]));
      const before = read(s);
      const p = previewDecimals(before, decimals);
      if (!p) continue;
      assert.equal(s.edit(p.change), null);
      assert.equal(read(s).amounts.pem, p.after.pem);
      consistent(s);
      const saved = await save(s);
      assert.ok(saved.different.length <= plain.different.length, `${file.pathname} ${JSON.stringify(decimals)}: ${saved.different.length} different, ${saved.different.slice(0, 3)}`);
      seen.push(p.after.pem);
      s.undoEdit();
      assert.equal(read(s).amounts.pem, before.amounts.pem);
    }
    console.log(`      ${file.pathname.split('/').at(-1)}: ${read(s).amounts.pem} -> ${seen.join(' / ')}`);
  }
});

console.log(`t265: ${passed} passed`);
