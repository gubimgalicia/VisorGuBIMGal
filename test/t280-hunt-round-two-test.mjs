// What the second round of the bug hunt found in what is read, edited and saved.
// Run: node --experimental-strip-types test/t280-hunt-round-two-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const parse = (from) => {
  const found = readBudget(typeof from === 'string' ? latin(from) : from);
  assert.ok(found.ok);
  return found.value;
};
const file = (line, more = '') => `~V|x|FIEBDC-3/2020|p||ANSI||2|~K|2\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\21|~C|R##||O||~D|R##|A\\1\\100\\${line}\\|~C|A|m|a|100|~C|%G|%|g|0|${more}`;

test('R2-A01 a percentage with a factor is not rounded as a measurement: 1.5 % by 1.5 is 2.25 %', () => {
  const read = parse(file('%G\\1.5\\0.015'));
  assert.equal(read.amounts.pem, 10225);
  assert.equal(parse(writeBc3(read.budget).bytes).amounts.pem, 10225, 'saved and opened');
  const plain = parse(file('%G\\1\\0.015'));
  const [id] = plain.amounts.percentItems;
  const { budget } = editBudget(plain, { do: 'factor', id, factor: 1.5 });
  const amounts = budgetAmounts(budget, plain.amounts.basis);
  assert.equal(amounts.pem, 10225, 'written here');
  const more = editBudget({ budget, amounts }, { do: 'quantity', id, quantity: 0.025 }).budget;
  assert.equal(budgetAmounts(more, plain.amounts.basis).pem, 10375);
  const fewer = editBudget({ budget, amounts }, { do: 'decimals', decimals: { quantity: 1 } }).budget;
  assert.equal(parse(writeBc3(fewer).bytes).amounts.pem, 10225, 'with other decimals');
});
test('R2-A01 a measurement with a factor is still rounded', () => {
  assert.equal(parse(file('A\\1.05\\0.55')).budget.root.children[1].quantity, 0.58);
});

console.log(`\nt280: ${passed} passed`);
