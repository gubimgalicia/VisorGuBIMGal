// What round 0 of the bug hunt found (docs/25): certified quantities, copies of a model, and the part in the plan.
// Run: node --experimental-strip-types test/t278-hunt-round-zero-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { certifiedQuantity } = await import('../src/domain/cost/certifiedLines.ts');
const { evaluateCertification, proposeCertificationFromProgress } = await import('../src/domain/cost/certification.ts');
const { allocateCost } = await import('../src/domain/cost/costTasks.ts');
const { roundTo } = await import('../src/domain/cost/measurement.ts');
const { elementsOfItem } = await import('../src/ui/viewer/budgetElements.ts');

let passed = 0;
const failed = [];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failed.push(name);
    console.log(`FAIL  ${name}\n      ${String(error.message).slice(0, 400)}`);
  }
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const read = (records) => {
  const result = readBudget(latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|~K|\\2\\2\\3\\2\\2\\2\\2\\EUR\\|0\\0\\0\\0\\0|~C|R##||Obra||~D|R##|C1#\\1\\1\\|~C|C1#||Uno||${records}`));
  assert.ok(result.ok);
  return result.value;
};
const step = (id, links, fields = {}) => ({ id, kind: 'construct', cost_links: links.map(([item_id, share]) => ({ item_id, share })), ...fields });

await test('R0-B01 a part of a small item is not all of it', () => {
  const { budget, amounts } = read('~D|C1#|A\\1\\0.004\\|~C|A|ha|a|1000000|');
  assert.equal(amounts.pem, 4000);
  const steps = [step('T', [['C1/A', 1]], { percent_complete: 25 })];
  const propose = (percent) => {
    steps[0].percent_complete = percent;
    const cert = proposeCertificationFromProgress(budget, allocateCost(budget, amounts, steps), steps, { number: 1, date: '2027-01-31' });
    return evaluateCertification(budget, amounts, cert, null).cumulativePem;
  };
  assert.deepEqual([propose(25), propose(100)], [0, 4000]);
});

await test('R0-B01 more than there is goes up when it is rounded, not down to the whole', () => {
  const of = (quantity, whole, decimals) => certifiedQuantity(quantity, { quantity: whole }, decimals);
  assert.deepEqual([of(1.5, 1, 0), of(0.015, 0.01, 2), of(10.005, 10, 2), of(-1.5, -1, 0)], [2, 0.02, 10.01, -2]);
  // All of it, as it is or as it is written, keeps the decimals that it has.
  assert.deepEqual([of(4.3247, 4.3247, 2), of(4.32, 4.3247, 2), of(0.004, 0.004, 2), of(0, 0.004, 2)], [4.3247, 4.3247, 0.004, 0]);
});

await test('R0-B01 a quantity already rounded stays the same, whatever it is', () => {
  const seed = 278;
  let state = seed;
  const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 50000; n++) {
    const decimals = Math.floor(random() * 4);
    const item = { quantity: roundTo(random() * 10 * (random() < 0.2 ? -1 : 1), Math.floor(random() * 6)) };
    const once = certifiedQuantity(roundTo(item.quantity * random() * 1.3, 6), item, decimals);
    assert.equal(certifiedQuantity(once, item, decimals), once, `seed ${seed}, case ${n}: ${once} of ${item.quantity}, ${decimals} decimals`);
  }
});

await test('R0-B02 the BC3 property finds each element once, in the model that is seen', () => {
  const model = (elements) => ({ byGuid: new Map(elements.filter(([guid]) => guid)), byCode: new Map([['A', elements.map(([, id]) => id)]]) });
  const item = { id: 'C1/A', code: 'A', chapter: false, children: [], quantity: 1, lines: [] };
  const found = (models, hidden = []) => elementsOfItem(item, { guids: new Map() }, new Map(models), new Set(hidden));
  const one = model([['g1', 1], ['g2', 2]]);
  assert.deepEqual(found([['a', one], ['b', one]], ['b']).matches, { a: [1, 2] });
  assert.deepEqual(found([['a', one], ['b', one]]).matches, { b: [1, 2] }, 'the last one, as with the GUIDs');
  assert.equal(found([['a', one], ['b', model([['g2', 7], ['g3', 8]])]]).found, 3, 'what is only in one of them stays');
  assert.equal(found([['a', model([['', 1], ['', 2]])]]).found, 2, 'elements without a GUID are different ones');
});

await test('R0-A01 a chapter with a deduction left out is not all in the plan', () => {
  const { budget, amounts } = read('~D|C1#|A\\1\\1.24\\B\\1\\-5\\F\\1\\1\\|~C|A|m|a|1000|~C|B|m|b|100|~C|F|u|free|0|');
  const parts = (...links) => allocateCost(budget, amounts, [step('T', links)]).parts;
  const some = parts(['C1/A', 1]);
  assert.ok(Math.abs(some.get('C1') - 1240 / 1740) < 1e-12, String(some.get('C1')));
  assert.deepEqual([some.get('C1/A'), some.get('C1/B'), some.get('C1/F')], [1, 0, undefined]);
  assert.equal(parts(['C1/A', 1], ['C1/B', 1]).get('C1'), 1);
  assert.equal(parts(['C1/F', 0.5]).get('C1/F'), 0.5, 'an item that costs nothing yet may have its tasks');
});

console.log(`${passed} passed, ${failed.length} failed`);
if (failed.length > 0) process.exit(1);
