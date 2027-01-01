// Budget from rules: what is typed is what it costs, and updating touches only what the rules measure.
// Run: node --experimental-strip-types test/t250-rules-review-test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const domain = await import('../src/domain/cost/budgetRules.ts');
const { evaluateBudgetRules } = domain;
const { planRuleUpdate } = await import('../src/domain/cost/ruleUpdate.ts').catch(() => ({}));

const guid = (n) => `0${String(n).padStart(21, 'A')}`;
const el = (n, over = {}) => ({
  modelId: 'm1', modelName: 'a.ifc', expressId: n, globalId: guid(n), ifcClass: 'IfcWall', name: `Muro ${n}`, storey: 'Planta 1',
  elementType: 'Muro 20', material: 'Ladrillo', properties: {}, volume: 2, qaStatus: 'ok', usableArea: 10, ...over
});
const rule = (over = {}) => ({
  id: `r${JSON.stringify(over)}`, enabled: true, filter: { ifcClass: 'IfcWall' }, chapterCode: '01', chapterName: 'Uno', itemCode: 'A', unit: 'm2', summary: 'Muros', price: 100, measure: 'area', ...over
});
const parse = (text) => {
  const res = readBudget(new TextEncoder().encode(text));
  assert.ok(res.ok);
  return res.value;
};
const HEAD = '~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||6\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const SOURCE = `${HEAD}~C|OBRA##||Obra|0|~D|OBRA##|01#\\1\\1\\|~C|01#||Uno|0|~D|01#|A\\1\\1\\|~C|A|m2|Muros|50|~D|A|R\\1\\2\\|~C|R|h|Oficial|25|`;
const reopen = (budget) => readBudget(writeBc3(budget, { charset: 'UTF-8' }).bytes).value;
const itemOf = (budget, code) => leavesOf(budget.root).find((i) => i.code === code);
const update = (read, evaluation, options) =>
  planRuleUpdate ? planRuleUpdate(read.budget, read.amounts, evaluation, options) : (() => {
    const budget = domain.applyRuleUpdate(read.budget, evaluation);
    return { ...domain.diffBudgetWithRules(read.budget, read.amounts, evaluation), budget, amounts: budgetAmounts(budget, read.amounts.basis) };
  })();
const evaluate = (elements, rules, read) =>
  evaluateBudgetRules(elements, rules, read ? { sourceBudget: read.budget, sourceAmounts: read.amounts, decimals: read.budget.decimals } : {});

test('what is typed is what one unit costs, also with indirect costs', () => {
  const source = parse(SOURCE);
  const res = evaluate([el(1)], [rule({ itemCode: 'B' })], source);
  const back = reopen(res.budget);
  assert.equal(back.amounts.items.get('01/B').price, 100);
  assert.equal(res.perRule[0].amount, 1000);
});

test('an item taken from the open budget costs the same in the new one', () => {
  const source = parse(SOURCE);
  assert.equal(source.amounts.items.get('01/A').price, 53);
  const res = evaluate([el(1)], [rule({ fromBc3Concept: 'A', price: 1 })], source);
  assert.equal(reopen(res.budget).amounts.items.get('01/A').price, 53);
  assert.equal(res.perRule[0].amount, 530);
  const written = { budget: { ...source.budget, concepts: { ...source.budget.concepts, A: { ...source.budget.concepts.A, prices: [80] } } } };
  written.amounts = budgetAmounts(written.budget, { from: 'written', addIndirect: false });
  const other = evaluate([el(1)], [rule({ fromBc3Concept: 'A', price: 1 })], written);
  assert.equal(reopen(other.budget).amounts.items.get('01/A').price, 80);
});

test('two rules for one item: each with its factor, and no element counted twice', () => {
  const rules = [rule({ filter: { material: 'ladrillo' } }), rule({ filter: { storey: 'cubierta' }, factor: 2 }), rule({ filter: { ifcClass: 'IfcWall' } })];
  const res = evaluate([el(1), el(2, { storey: 'Cubierta', material: 'Bloque' })], rules);
  assert.equal(itemOf(res.budget, 'A').quantity, 30);
  assert.equal(res.perRule.reduce((sum, r) => sum + r.amount, 0), 3000);
  assert.equal(reopen(res.budget).amounts.pem, 3000);
});

test('a code that is taken, or means something else in the format, gives another one', () => {
  const rules = [
    rule({ itemCode: '01' }), rule({ itemCode: 'OBRA', filter: { storey: 'Planta 1' } }), rule({ itemCode: '5%', summary: 'Merma' }), rule({ itemCode: 'a;b#c' })
  ];
  const res = evaluate([el(1)], rules);
  const back = reopen(res.budget);
  assert.equal(leavesOf(back.budget.root).length, 4);
  assert.equal(back.amounts.pem, 4000);
  assert.ok(back.budget.concepts['01'].chapter);
});

test('an item with the code of a material of another one does not take its place', () => {
  const source = parse(SOURCE);
  const res = evaluate([el(1)], [rule({ fromBc3Concept: 'A' }), rule({ itemCode: 'R', price: 7 })], source);
  const back = reopen(res.budget);
  assert.equal(back.amounts.items.get('01/A').price, 53);
  assert.equal(back.amounts.items.get('01/R').price, 7);
});

test('a name that is one of them means that one, and not those that start the same', () => {
  const elements = [el(1), el(2, { storey: 'Planta 10' }), el(3, { ifcClass: 'IfcWallStandardCase', storey: 'Planta 11' })];
  assert.equal(evaluate(elements, [rule({ filter: { storey: 'planta 1' } })]).perRule[0].measuredCount, 1);
  assert.equal(evaluate(elements, [rule({ filter: { storey: 'planta' } })]).perRule[0].measuredCount, 3);
  assert.equal(evaluate(elements, [rule()]).perRule[0].measuredCount, 3);
});

// --- Updating ---------------------------------------------------------------

const line = (n, area, comment = `Muro ${n}`) => `\\${comment}#${guid(n)}\\1\\${area}\\\\\\`;
const WORK = `${HEAD}~I|a.ifc\\|~C|OBRA##||Obra|0|~D|OBRA##|01#\\1\\1\\02#\\1\\1\\|~C|01#||Uno|0|~C|02#||Dos|0|` +
  `~D|01#|A\\1\\25\\P\\1\\30\\%M\\1\\0.1\\|~D|02#|Z\\1\\5\\|~C|A|m2|Muros|100|~C|P|m2|Pintura|10|~C|Z|m2|A mano|10|~C|%M|%|Medios|0|` +
  `~M|01#\\A|1\\1\\|25|${line(1, 10, 'El del patio')}\\Remate\\1\\5\\\\\\${line(2, 10)}|~M|01#\\P|1\\2\\|30|${line(1, 10)}${line(2, 20)}|~M|02#\\Z|2\\1\\|5|\\A mano\\1\\5\\\\\\|`;

test('what no rule measures stays, though it has elements', () => {
  const read = parse(WORK);
  const plan = update(read, evaluate([el(1), el(2)], [rule()], read));
  assert.equal(itemOf(plan.budget, 'P').quantity, 30);
  assert.equal(plan.removedCount, 0);
});

test('the lines keep their place and their comment, and the hand-written ones too', () => {
  const read = parse(WORK);
  const plan = update(read, evaluate([el(1), el(2, { usableArea: 12 }), el(3)], [rule()], read));
  assert.deepEqual(itemOf(plan.budget, 'A').lines.map((l) => [l.comment, l.dims[1]]), [['El del patio', 10], ['Remate', 5], ['Muro 2', 12], ['Muro 3', 10]]);
});

test('the preview gives the money that there will be, percentages and all', () => {
  const read = parse(WORK);
  const plan = update(read, evaluate([el(1), el(2, { usableArea: 20 })], [rule()], read));
  assert.equal(plan.newPem, reopen(plan.budget).amounts.pem);
  assert.equal(plan.pemDelta, 1166);
});

test('an item that has another code now is still the same one', () => {
  const read = parse(WORK.replaceAll('\\A|', '\\MURO|').replaceAll('|A|', '|MURO|').replaceAll('|A\\1\\25', '|MURO\\1\\25'));
  const plan = update(read, evaluate([el(1), el(2)], [rule()], read));
  assert.equal(itemOf(plan.budget, 'A'), undefined);
  assert.equal(itemOf(plan.budget, 'MURO').quantity, 25);
});

test('one item in two chapters: each keeps its elements', () => {
  const text = WORK.replace('~D|02#|Z\\1\\5\\|', '~D|02#|Z\\1\\5\\A\\1\\10\\|').replace(`Remate\\1\\5\\\\\\${line(2, 10)}`, 'Remate\\1\\5\\\\\\').replace('A\\1\\25', 'A\\1\\15').replace('|25|', '|15|') +
    `~M|02#\\A|2\\2\\|10|${line(2, 10)}|`;
  const read = parse(text);
  const plan = update(read, evaluate([el(1), el(2)], [rule()], read));
  assert.deepEqual(leavesOf(plan.budget.root).filter((i) => i.code === 'A').map((i) => i.quantity), [15, 10]);
  assert.equal(plan.pemDelta, 0);
});

test('what cannot be measured now keeps what it had', () => {
  const read = parse(WORK);
  const plan = update(read, evaluate([el(1), el(2, { usableArea: undefined })], [rule()], read));
  assert.equal(itemOf(plan.budget, 'A').quantity, 25);
});

test('with a file of the budget not open, nothing of it goes away', () => {
  const read = parse(WORK.replace('a.ifc\\|', 'a.ifc\\b.ifc\\|'));
  assert.deepEqual(read.budget.bimFiles, ['a.ifc', 'b.ifc']);
  const evaluation = evaluate([el(1)], [rule()], read);
  const plan = update(read, evaluation);
  assert.equal(itemOf(plan.budget, 'A').quantity, 25);
  assert.deepEqual(plan.missingFiles, ['b.ifc']);
  assert.equal(itemOf(update(read, evaluation, { dropMissing: true }).budget, 'A').quantity, 15);
});

test('a new chapter and a new item, and one whose code is a material here', () => {
  const read = parse(`${WORK}~C|R|h|Oficial|25|~D|Z|R\\1\\0.4\\|`);
  const plan = update(read, evaluate([el(1), el(2)], [rule(), rule({ itemCode: 'N', chapterCode: '09', chapterName: 'Nuevo' }), rule({ itemCode: 'R', chapterCode: '02', price: 3 })], read));
  assert.equal(plan.amounts.items.get('09/N').price, 100);
  assert.equal(plan.addedCount, 2);
  assert.equal(plan.budget.concepts.R.prices[0], 25);
  assert.equal(leavesOf(plan.budget.root).find((i) => i.code.startsWith('R')).quantity, 20);
  assert.equal(reopen(plan.budget).amounts.pem, plan.newPem);
  // A second time there is nothing to do.
  const again = update(plan, evaluate([el(1), el(2)], [rule(), rule({ itemCode: 'N', chapterCode: '09', chapterName: 'Nuevo' }), rule({ itemCode: 'R', chapterCode: '02', price: 3 })], plan));
  assert.deepEqual([again.changedCount, again.addedCount, again.removedCount], [0, 0, 0]);
});

test('it is one step to undo, and certifications go with it', async () => {
  const store = createBudgetStore(async (bytes, charset) => readBudget(bytes, charset));
  await store.open(new File([new TextEncoder().encode(WORK)], 'obra.bc3'));
  const { read } = store.getState();
  const plan = update(read, evaluate([el(1)], [rule()], read));
  assert.equal(store.edit(plan.change), null);
  assert.equal(store.getState().read.amounts.pem, plan.newPem);
  assert.equal(store.getState().past.length, 1);
  store.undoEdit();
  assert.equal(store.getState().read.amounts.pem, read.amounts.pem);
});

test('a chapter in two places is measured once, and is the same in both', () => {
  const read = parse(WORK.replace('01#\\1\\1\\02#\\1\\1\\|~C|01#', '01#\\1\\1\\03#\\1\\1\\02#\\1\\1\\|~C|03#||Tres|0|~D|03#|01#\\1\\1\\|~C|01#'));
  const all = (budget) => leavesOf(budget.root).filter((i) => i.code === 'A').map((i) => i.quantity);
  assert.deepEqual(all(read.budget), [25, 25]);
  const plan = update(read, evaluate([el(1), el(2, { usableArea: 12 })], [rule()], read));
  assert.deepEqual(all(plan.budget), [27, 27]);
  assert.equal(reopen(plan.budget).amounts.pem, plan.newPem);
});
