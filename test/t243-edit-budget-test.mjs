// The budget editor: no change may alter money that it does not speak of, and what is written has to be read
// back the same. Run: node --experimental-strip-types test/t243-edit-budget-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { amountsAfter, budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { applyPatch, diffBudgets, inverseIds } = await import('../src/domain/cost/budgetPatch.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const E = await import('../src/domain/cost/editBudget.ts');
const { adjustBudget } = await import('../src/domain/cost/adjustBudget.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const open = (text) => {
  const result = readBudget(typeof text === 'string' ? latin(text) : text);
  assert.ok(result.ok);
  return result.value;
};
const HEAD = '~V|x|FIEBDC-3/2020|p||ANSI||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const GUID = '0123456789ABCDEFGHIJKL';
const SAMPLE =
  `${HEAD}~C|OBRA##||Obra|0|~D|OBRA##|C1#\\1\\1\\C2#\\1\\1\\|` +
  `~C|C1#||Uno|0|~D|C1#|A\\1\\10\\B\\1.05\\4\\%QC\\1\\0.015\\|~C|C2#||Dos|0|~D|C2#|A\\1\\3\\C\\1\\2\\S#\\1\\1\\|~C|S#||Sub|0|~D|S#|E\\1\\5\\|` +
  `~C|A|m2|Suelo|20|~T|A|Texto largo|~C|B|m3|Hormigon|100|~D|B|MO\\1\\0.5\\MT\\1\\2.5\\%CI\\1\\0.03\\|~C|C|ud|Puerta|250.5|~C|E|m|Tubo|7.25|` +
  `~C|MO|h|Oficial|20|~C|MT|kg|Cemento|31.11|~C|%CI|%|Medios|0|~C|%QC||Control|0|` +
  `~M|C1#\\A|1\\1\\|10|\\planta#${GUID}\\2\\5\\\\\\|~M|C1#\\B|1\\2\\|4|\\\\4\\\\\\\\|~M|C2#\\S#|2\\3\\|1||2.3|~L|A|pliego|~G|B|foto.jpg|~X|MO|algo|`;
const amountOf = (read, id) => read.amounts.items.get(id)?.amount;
const allIds = (root) => {
  const ids = [];
  const visit = (i) => (ids.push(i.id), i.children.forEach(visit));
  visit(root);
  return ids;
};
const freeze = (value, seen = new Set()) => {
  if (!value || typeof value !== 'object' || seen.has(value)) return value;
  seen.add(value);
  Object.values(value).forEach((v) => freeze(v, seen));
  return Object.freeze(value);
};

/** Every promise that each change makes, whatever it is. */
function edit(read, change) {
  const result = E.editBudget(read, change);
  const amounts = amountsAfter(read, result.budget, result.changed);
  const whole = budgetAmounts(result.budget, read.amounts.basis);
  assert.deepEqual([...amounts.items].sort(), [...whole.items].sort(), `amounts after ${change.do}`);
  assert.deepEqual([...amounts.percentItems].sort(), [...whole.percentItems].sort(), `percentages after ${change.do}`);
  for (const key of ['pem', 'pec', 'total', 'vat']) assert.equal(amounts[key], whole[key], key);
  // The names: those said to change do, and no others.
  const before = new Set(allIds(read.budget.root));
  const after = allIds(result.budget.root);
  assert.equal(new Set(after).size, after.length, 'every id is one item');
  const expected = new Set([...result.ids.added, ...[...before].map((id) => (result.ids.moved.has(id) ? result.ids.moved.get(id) : id)).filter((id) => id !== null)]);
  assert.deepEqual([...expected].sort(), [...after].sort(), `ids after ${change.do}`);
  // There and back, also through a message or the session.
  const patch = structuredClone(diffBudgets(read.budget, result.budget, result.changed));
  assert.deepEqual(applyPatch(read.budget, patch), result.budget);
  const back = applyPatch(result.budget, structuredClone(diffBudgets(result.budget, read.budget)));
  assert.deepEqual(back, read.budget);
  return { ...read, budget: result.budget, amounts, ids: result.ids, select: result.select, changed: result.changed };
}

/** What is saved and opened again is the same money, item by item. */
function savedAndRead(now, opened) {
  const { bytes } = writeBc3(E.budgetToSave(now, opened), { charset: 'UTF-8' });
  const read = open(bytes);
  assert.deepEqual(allIds(read.budget.root), allIds(now.budget.root), 'the same items');
  for (const [id, { amount }] of now.amounts.items) assert.equal(read.amounts.items.get(id)?.amount, amount, `amount of ${id || 'root'}`);
  const [a, b] = [leavesOf(read.budget.root), leavesOf(now.budget.root)];
  b.forEach((item, i) => {
    assert.equal(a[i].quantity, item.quantity, `quantity of ${item.id}`);
    assert.deepEqual(a[i].lines.map((l) => [l.kind, l.dims, l.guids]), item.lines.map((l) => [l.kind, l.dims, l.guids]), `lines of ${item.id}`);
  });
  assert.equal(read.amounts.total, now.amounts.total);
  assert.equal(read.budget.rawRecords.length, now.budget.rawRecords.length, 'the records that the viewer does not use');
  assert.ok(read.amounts.agrees);
  return read;
}
const refuses = (read, change, reason) => assert.throws(() => E.editBudget(read, change), (err) => err.reason === reason, `${change.do}: ${reason}`);
const sample = () => {
  const read = open(SAMPLE);
  freeze(read.budget);
  return read;
};

test('the price typed is the price shown, with a breakdown or without, and with indirect costs', () => {
  const opened = sample();
  assert.equal(amountOf(opened, 'C1/A'), 200);
  let now = edit(opened, { do: 'price', id: 'C1/A', price: 21.37 });
  assert.equal(amountOf(now, 'C1/A'), 213.7);
  assert.equal(amountOf(now, 'C2/A'), 64.11, 'the same item in another chapter');
  now = edit(now, { do: 'price', id: 'C1/B', price: 95 });
  assert.equal(now.amounts.items.get('C1/B').price, 95);
  const lines = now.budget.concepts.B.breakdown;
  assert.deepEqual(lines.slice(0, 3), opened.budget.concepts.B.breakdown, 'what it is made of stays');
  assert.equal(lines.at(-1).code, E.ADJUSTMENT);
  now = edit(now, { do: 'price', id: 'C1/B', price: 88.88 });
  assert.equal(now.budget.concepts.B.breakdown.length, 4, 'one line that makes up the difference, not one more each time');
  now = edit(now, { do: 'price', id: 'C1/B', price: opened.amounts.items.get('C1/B').price });
  assert.equal(now.budget.concepts.B.breakdown.length, 3);
  savedAndRead(edit(now, { do: 'price', id: 'C1/B', price: 91.03 }), opened);
  const indirect = edit(opened, { do: 'general', rates: { indirect: 7 } });
  for (const price of [0.01, 0.02, 1, 33.33, 99.99, 1234.56, 77777.77]) {
    for (const id of ['C1/A', 'C1/B']) assert.equal(edit(indirect, { do: 'price', id, price }).amounts.items.get(id).price, price, `${id} at ${price}`);
  }
  savedAndRead(edit(indirect, { do: 'price', id: 'C1/B', price: 33.33 }), opened);
});

test('a file whose written prices count goes on that way, and follows its materials', () => {
  // 100 is written and 99.76 is what the breakdown gives; only the first gives the total of the file.
  const text = `${HEAD}~C|R##||Obra|1000|~D|R##|C#\\1\\1\\|~C|C#||c|~D|C#|B\\1\\10\\|~C|B|m3|b|100|~D|B|M\\1\\2\\|~C|M|kg|m|40|`;
  const opened = open(text);
  assert.equal(opened.amounts.basis.from, 'written');
  assert.equal(opened.amounts.pem, 1000);
  let now = edit(opened, { do: 'concept', key: 'B', fields: { summary: 'otro' } });
  assert.equal(now.amounts.pem, 1000, 'a new name costs nothing');
  now = edit(now, { do: 'unit-price', key: 'M', price: 44 });
  assert.equal(now.amounts.items.get('C/B').price, 110, 'ten per cent more');
  savedAndRead(now, opened);
  now = edit(now, { do: 'price', id: 'C/B', price: 93.21 });
  assert.equal(now.amounts.pem, 932.1);
  savedAndRead(now, opened);
});

test('quantities: by hand, by lines, with a factor and in a percentage', () => {
  const opened = sample();
  refuses(opened, { do: 'quantity', id: 'C1/A', quantity: 3 }, 'hasLines');
  let now = edit(opened, { do: 'quantity', id: 'C2/A', quantity: 3.456 });
  assert.equal(now.budget.root.children[1].children[0].quantity, 3.46, 'as it is shown');
  now = edit(now, { do: 'quantity', id: 'C1/%25QC', quantity: 0.0125 });
  assert.equal(now.budget.root.children[0].children[2].quantity, 0.0125, '1.25 % is not 1 %');
  const line = (dims, more = {}) => ({ kind: 'normal', comment: 'x', guids: [], dims, ...more });
  now = edit(now, { do: 'lines', id: 'C1/B', lines: [line([2, 1.5, null, null]), line([1, 0.333, 0.333, null]), line([2, 3, null, null], { kind: 'formula', formula: 'a*b^2/3' })] });
  const item = now.budget.root.children[0].children[1];
  assert.equal(item.measured, 9.11);
  assert.equal(item.quantity, 9.57, 'and 5 % of waste');
  now = edit(now, { do: 'factor', id: 'C1/B', factor: 1 });
  assert.equal(now.budget.root.children[0].children[1].quantity, 9.11);
  now = edit(now, { do: 'factor', id: 'C1/B', factor: 1.1 });
  refuses(now, { do: 'lines', id: 'C1/B', lines: [line([1, null, null, null], { kind: 'formula', formula: 'a**' })] }, 'badFormula');
  refuses(now, { do: 'lines', id: 'C1/B', lines: [line([NaN, null, null, null])] }, 'badNumber');
  savedAndRead(now, opened);
  now = edit(now, { do: 'lines', id: 'C1/B', lines: [line([null, null, null, null], { comment: 'Nota | con ~ y #' })] });
  assert.equal(now.budget.root.children[0].children[1].quantity, 0, 'the lines are gone, and what they gave too');
  assert.equal(now.budget.root.children[0].children[1].lines[0].comment, 'Nota / con - y -');
  savedAndRead(edit(now, { do: 'quantity', id: 'C1/B', quantity: 6 }), opened);
});

test('a new code changes everything that names it, and no money', () => {
  const opened = sample();
  let now = edit(opened, { do: 'code', key: 'C1', code: '01' });
  assert.equal(now.ids.moved.get('C1/A'), '01/A');
  assert.equal(now.amounts.pem, opened.amounts.pem);
  now = edit(now, { do: 'code', key: 'MO', code: 'MO/1' });
  now = edit(now, { do: 'code', key: 'A', code: '01.01' });
  assert.equal(now.amounts.pem, opened.amounts.pem);
  assert.deepEqual(now.budget.rawRecords, ['L|01.01|pliego|', 'G|B|foto.jpg|', 'X|MO/1|algo|'], 'the records that speak of them');
  for (const code of ['', ' ', 'a b', 'x#', 'x|', 'x~', 'x\\', 'a;b', 'x'.repeat(21), 'NUL']) refuses(now, { do: 'code', key: 'B', code }, 'badCode');
  for (const code of ['MT', '01', '%CI', 'OBRA']) refuses(now, { do: 'code', key: 'B', code }, code === '%CI' ? 'percentCode' : 'takenCode');
  refuses(now, { do: 'code', key: 'B', code: '%B' }, 'percentCode');
  refuses(now, { do: 'code', key: '%QC', code: 'QC' }, 'percentCode');
  savedAndRead(now, opened);
});

test('percentages that name codes follow a new code', () => {
  const text = `${HEAD}~C|R##||Obra|0|~D|R##|C#\\1\\1\\|~C|C#||c|~D|C#||A\\1\\10\\%P;\\B\\1\\1\\\\%P\\1\\0.1\\\\|~C|A|u|a|10|~D|A||M\\1\\1\\%Z\\N\\1\\1\\\\%Z\\1\\0.5\\\\|~C|B|u|b|50|~C|M|u|m|8|~C|N|u|n|2|~C|%P||p|0|~C|%Z||z|0|`;
  const opened = open(text);
  assert.equal(opened.amounts.pem, 10 * 14 + 50 + 14);
  let now = edit(opened, { do: 'code', key: 'M', code: 'MAT' });
  now = edit(now, { do: 'code', key: 'A', code: 'AAA' });
  assert.equal(now.amounts.pem, opened.amounts.pem);
  savedAndRead(now, opened);
});

test('adding, copying, moving and deleting', () => {
  const opened = sample();
  let now = edit(opened, { do: 'add', parent: '', at: 1, chapter: true, summary: 'Nuevo' });
  assert.equal(now.select, 'C3');
  now = edit(now, { do: 'add', parent: 'C3', at: 0, chapter: false, summary: 'Una', unit: 'm', price: 12.5, quantity: 4 });
  assert.equal(now.select, 'C3/C3.01');
  assert.equal(amountOf(now, 'C3'), 50);
  assert.equal(now.amounts.pem, opened.amounts.pem + 50);
  now = edit(now, { do: 'duplicate', ids: ['C1'] });
  assert.equal(now.select, 'C1-2');
  assert.equal(amountOf(now, 'C1-2'), amountOf(opened, 'C1'));
  now = edit(now, { do: 'duplicate', ids: ['C2/C', 'C2/A'] });
  assert.ok(now.budget.concepts['C-2'] && now.budget.concepts['A-2'], 'in the same chapter, another item');
  now = edit(now, { do: 'price', id: 'C2/C-2', price: 1 });
  assert.equal(now.amounts.items.get('C2/C').price, 250.5, 'that is no longer the first one');
  const pem = now.amounts.pem;
  now = edit(now, { do: 'move', ids: ['C2/S', 'C2/C'], parent: 'C3', at: 0 });
  assert.equal(now.amounts.pem, pem);
  assert.equal(now.ids.moved.get('C2/S/E'), 'C3/S/E');
  assert.equal(now.budget.root.children.find((c) => c.id === 'C3').children[1].label, undefined, 'its old number says nothing here');
  now = edit(now, { do: 'move', ids: ['C3/C3.01'], parent: 'C3', at: 0 });
  assert.deepEqual(now.budget.root.children.find((c) => c.id === 'C3').children.map((c) => c.code), ['C3.01', 'C', 'S']);
  refuses(now, { do: 'move', ids: ['C3'], parent: 'C3/S', at: 0 }, 'cycle');
  refuses(now, { do: 'delete', ids: [''] }, 'root');
  savedAndRead(now, opened);
  now = edit(now, { do: 'delete', ids: ['C3', 'C3/S', 'C2/A'] });
  assert.equal(now.ids.moved.get('C3/S/E'), null);
  assert.ok(now.budget.concepts.A, 'it is still in the first chapter');
  assert.equal(now.budget.concepts.E, undefined);
  assert.ok(now.budget.concepts.MT, 'materials stay');
  savedAndRead(now, opened);
});

test('the second of two items with the same code takes the name of the first when it goes', () => {
  const opened = open(`${HEAD}~C|R##||Obra|0|~D|R##|C#\\1\\1\\|~C|C#||c|~D|C#|A\\1\\1\\B\\1\\1\\A\\1\\5\\|~C|A|u|a|10|~C|B|u|b|1|~M|C#\\A|1\\1\\|1||~M|C#\\A|1\\3\\|5||`);
  assert.equal(amountOf(opened, 'C/A#2'), 50);
  const now = edit(opened, { do: 'delete', ids: ['C/A'] });
  assert.deepEqual([...now.ids.moved], [['C/A#2', 'C/A'], ['C/A', null]]);
  assert.equal(amountOf(now, 'C/A'), 50);
  savedAndRead(now, opened);
});

test('two chapters with one code, of which one goes, or gets another code', () => {
  const opened = open(`${HEAD}~C|R##||Obra|0|~D|R##|X#\\1\\1\\X#\\1\\1\\|~C|X#||uno|~D|X#|A\\1\\2\\|~C|X#||dos|~D|X#|B\\1\\3\\|~C|A|u|a|10|~C|B|u|b|7|`);
  assert.deepEqual(allIds(opened.budget.root), ['', 'X', 'X/A', 'X#2', 'X#2/B']);
  savedAndRead(edit(opened, { do: 'delete', ids: ['X'] }), opened);
  savedAndRead(edit(opened, { do: 'delete', ids: ['X#2'] }), opened);
  for (const key of ['X', 'X@2']) savedAndRead(edit(opened, { do: 'code', key, code: 'Y' }), opened);
});

test('a chapter in several places is the same in all of them', () => {
  const opened = open(`${HEAD}~C|R##||Obra|0|~D|R##|P#\\1\\1\\Q#\\1\\1\\|~C|P#||p|~D|P#|S#\\1\\1\\|~C|Q#||q|~D|Q#|S#\\1\\1\\|~C|S#||s|~D|S#|A\\1\\2\\B\\1\\1\\|~C|A|u|a|10|~C|B|u|b|7|~M|S#\\A|1\\1\\1\\|2||~M|S#\\A|2\\1\\1\\|5||`);
  assert.equal(opened.amounts.pem, 20 + 7 + 50 + 7);
  let now = edit(opened, { do: 'add', parent: 'P/S', at: 2, chapter: false, price: 3, quantity: 1 });
  assert.equal(now.select, 'P/S/S.01'.replace('S.01', now.select.split('/').at(-1)));
  assert.equal(now.amounts.pem, opened.amounts.pem + 6);
  now = edit(now, { do: 'move', ids: ['P/S/B'], parent: 'P/S', at: 0 });
  assert.deepEqual(now.budget.root.children[1].children[0].children.map((c) => c.code)[0], 'B');
  now = edit(now, { do: 'quantity', id: 'Q/S/A', quantity: 9 });
  assert.equal(amountOf(now, 'P/S/A'), 20, 'but each place has its measurements');
  now = edit(now, { do: 'factor', id: 'Q/S/A', factor: 1.5 });
  assert.equal(amountOf(now, 'P/S/A'), 30, 'and the factor is of the chapter');
  refuses(now, { do: 'move', ids: ['P/S/A'], parent: 'P', at: 0 }, 'sharedChapter');
  savedAndRead(now, opened);
  now = edit(now, { do: 'delete', ids: ['Q/S/B'] });
  assert.equal(now.ids.moved.get('P/S/B'), null);
  savedAndRead(now, opened);
  refuses(now, { do: 'insert', parent: 'P/S', at: 0, clip: { ...E.clipOf(now.budget, ['P']), concepts: {} } }, 'cycle');
});

test('a breakdown: its lines, a new material, one that nobody describes, and none that contains itself', () => {
  const opened = sample();
  const lines = opened.budget.concepts.B.breakdown;
  const nuevo = { code: 'MAQ', unit: 'h', summary: 'Grúa', prices: [55.5], breakdown: [] };
  let now = edit(opened, { do: 'breakdown', key: 'B', lines: [...lines.slice(0, 2), { code: 'MAQ', factor: 1, yield: 0.1 }, lines[2]], created: [nuevo] });
  assert.equal(now.amounts.items.get('C1/B').price, 96.13);
  now = edit(now, { do: 'unit-price', key: 'MAQ', price: 60 });
  assert.equal(now.amounts.items.get('C1/B').price, 96.59);
  now = edit(now, { do: 'breakdown', key: 'C', lines: [{ code: 'B', factor: 1, yield: 2 }, { code: 'NADIE', factor: 1, yield: 1 }] });
  now = edit(now, { do: 'unit-price', key: 'NADIE', price: 0.72 });
  assert.equal(now.amounts.items.get('C2/C').price, 193.9);
  refuses(now, { do: 'breakdown', key: 'B', lines: [{ code: 'C', factor: 1, yield: 1 }] }, 'cycle');
  refuses(now, { do: 'breakdown', key: 'B', lines: [{ code: 'B', factor: 1, yield: 1 }] }, 'cycle');
  refuses(now, { do: 'breakdown', key: 'B', lines: [{ code: 'C1', factor: 1, yield: 1 }] }, 'cycle');
  refuses(now, { do: 'breakdown', key: 'B', lines: [], created: [{ ...nuevo, code: 'MO' }] }, 'takenCode');
  savedAndRead(now, opened);
});

test('from another budget: the same concepts are shared, and others with their code get a new one', () => {
  const here = sample();
  const there = open(SAMPLE.replace('~C|MT|kg|Cemento|31.11|', '~C|MT|kg|Cemento|40|').replace('|Obra|', '|Otra|'));
  const clip = E.clipOf(there.budget, ['C1/B', 'C1/A']);
  assert.deepEqual(E.conflictsOf(here.budget, clip), ['MT']);
  const price = there.amounts.items.get('C1/B').price;
  let now = edit(here, { do: 'insert', parent: 'C2/S', at: 0, clip });
  assert.equal(now.amounts.items.get('C1/B').price, here.amounts.items.get('C1/B').price, 'what was here costs the same');
  const [a, b] = now.budget.root.children[1].children[2].children;
  assert.equal(a.code, 'A', 'the same one');
  assert.equal(now.amounts.items.get(b.id).price, price, 'and it costs what it did there');
  savedAndRead(now, here);
  now = edit(here, { do: 'insert', parent: 'C2/S', at: 0, clip, conflict: 'keep' });
  assert.equal(now.amounts.items.get('C2/S/B').price, here.amounts.items.get('C1/B').price);
});

test('an empty budget, from nothing to a file and back', () => {
  const blank = E.emptyBudget('OBRA', 'Casa ~ nueva');
  const opened = open(writeBc3(blank).bytes);
  assert.equal(opened.budget.root.children.length, 0);
  let now = edit(opened, { do: 'add', parent: '', at: 0, chapter: true, summary: 'Cap' });
  assert.equal(now.select, '01');
  now = edit(now, { do: 'add', parent: '01', at: 0, chapter: false, price: 10, quantity: 2 });
  now = edit(now, { do: 'add', parent: '01', at: 1, chapter: false, price: 1, quantity: 1 });
  assert.equal(now.select, '01/01.02');
  assert.equal(now.amounts.pem, 21);
  now = edit(now, { do: 'breakdown', key: '01.01', lines: [{ code: 'M', factor: 1, yield: 3 }], created: [{ code: 'M', unit: 'kg', summary: 'm', prices: [4], breakdown: [] }] });
  savedAndRead(now, opened);
  now = edit(now, { do: 'delete', ids: ['01'] });
  savedAndRead(now, opened);
});

test('names of object members are codes like any other', () => {
  let now = open(writeBc3(E.emptyBudget('constructor', 'x')).bytes);
  const opened = now;
  for (const code of ['__proto__', 'toString', 'hasOwnProperty']) now = edit(now, { do: 'add', parent: '', at: 0, chapter: false, code, price: 2, quantity: 1 });
  assert.equal(now.amounts.pem, 6);
  now = edit(now, { do: 'code', key: '__proto__', code: 'valueOf' });
  savedAndRead(now, opened);
});

test('an adjustment says beforehand what it reaches, and leaves out what it is told to', () => {
  const opened = sample();
  const none = new Set();
  for (const target of [500, 1000, 1500.5, 2345.67]) {
    const plan = adjustBudget(opened, { scope: '', target, figure: 'pem', excluded: none });
    const now = edit(opened, plan.change);
    assert.equal(now.amounts.pem, plan.reached);
    assert.equal(plan.gap, Math.round((target - plan.reached) * 100) / 100);
    assert.ok(Math.abs(plan.gap) <= 0.06, `${target}: ${plan.gap}`);
    savedAndRead(now, opened);
  }
  const chapter = adjustBudget(opened, { scope: 'C1', target: 700, figure: 'pem', excluded: none });
  assert.equal(chapter.shared, 1, 'the floor is also in the second chapter');
  const now = edit(opened, chapter.change);
  assert.equal(amountOf(now, 'C2'), amountOf(opened, 'C2'), 'and nothing changes there');
  assert.equal(amountOf(now, 'C1/A'), 200);
  const some = adjustBudget(opened, { scope: '', target: 1500, figure: 'pem', excluded: new Set(['C1/B', 'C2/S']) });
  const after = edit(opened, some.change);
  for (const id of ['C1/B', 'C2/S/E']) assert.equal(amountOf(after, id), amountOf(opened, id));
  const total = adjustBudget(opened, { scope: '', target: 2000, figure: 'total', excluded: none });
  assert.equal(edit(opened, total.change).amounts.total, total.reached);
  assert.ok(Math.abs(total.gap) < 0.1);
  assert.equal(adjustBudget(opened, { scope: '', target: 10, figure: 'pem', excluded: new Set(['C1/B']) }).refused, 'impossible');
  assert.equal(adjustBudget(opened, { scope: '', target: 10, figure: 'pem', excluded: new Set(['']) }).refused, 'nothing');
  assert.equal(adjustBudget(opened, { scope: '', target: NaN, figure: 'pem', excluded: none }).refused, 'badNumber');
});

// --- At random ---------------------------------------------------------------

function random(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { next, int: (n) => Math.floor(next() * n), of: (list) => list[Math.floor(next() * list.length)] };
}
function anyChange(r, { budget, amounts }) {
  const items = [];
  const visit = (i) => (items.push(i), i.children.forEach(visit));
  visit(budget.root);
  const leaves = items.filter((i) => !i.chapter);
  const chapters = items.filter((i) => i.chapter);
  const item = r.of(items);
  const leaf = r.of(leaves) ?? item;
  const chapter = r.of(chapters);
  const num = () => Math.round(r.next() * 10 ** (1 + r.int(5))) / 100;
  const dims = () => [0, 1, 2, 3].map(() => (r.next() < 0.4 ? null : num()));
  const keys = Object.keys(budget.concepts);
  switch (r.int(16)) {
    case 0: return { do: 'concept', key: r.of(keys), fields: { summary: `s${r.int(99)}|~`, unit: r.of(['m', 'ud', 'm2']), text: r.of(['', 'a\nb', 'NUL', '~C|x']) } };
    case 1: return { do: 'code', key: r.of(keys), code: `K${r.int(999)}` };
    case 2: case 3: return { do: 'price', id: leaf.id, price: num() };
    case 4: return { do: 'unit-price', key: r.of(keys), price: num() };
    case 5: return { do: 'quantity', id: leaf.id, quantity: num() };
    case 6: return { do: 'factor', id: leaf.id, factor: r.of([1, 1.05, 2, 0.5]) };
    case 7: case 8:
      return { do: 'lines', id: leaf.id, lines: Array.from({ length: r.int(5) }, () => ({ kind: r.of(['normal', 'normal', 'partial', 'cumulative', 'formula']), comment: r.of(['', 'algo', 'a#b']), formula: r.of(['a*b', 'a+b*2', '3']), guids: r.next() < 0.3 ? [GUID] : [], dims: dims() })) };
    case 9: {
      const concept = budget.concepts[leaf.concept];
      const lines = concept.breakdown.filter(() => r.next() < 0.8);
      if (r.next() < 0.7) lines.push({ code: r.of(keys), factor: 1, yield: num() / 10 });
      return { do: 'breakdown', key: leaf.concept, lines };
    }
    case 10: return { do: 'add', parent: chapter.id, at: r.int(4), chapter: r.next() < 0.3, price: num(), quantity: num() };
    case 11: return { do: 'duplicate', ids: [item.id, r.of(items).id] };
    case 12: return items.length > 6 ? { do: 'delete', ids: [item.id] } : { do: 'add', parent: chapter.id, at: 0, chapter: false, price: num(), quantity: 1 };
    case 13: return { do: 'move', ids: [item.id, r.of(items).id], parent: chapter.id, at: r.int(5) };
    case 14: return { do: 'insert', parent: chapter.id, at: r.int(3), clip: E.clipOf(budget, [item.id]) };
    default: return r.next() < 0.5 ? { do: 'general', rates: { indirect: r.int(10), profit: r.int(9) } } : (adjustBudget({ budget, amounts }, { scope: '', target: num() + 1, figure: 'pem', excluded: new Set() }).change ?? { do: 'general', rates: { vat: 10 } });
  }
}
function wander(opened, seed, steps, keep) {
  const r = random(seed);
  let now = opened;
  let done = 0;
  const past = [];
  for (let i = 0; i < steps; i++) {
    const change = anyChange(r, now);
    let next;
    try {
      next = edit(now, change);
    } catch (err) {
      if (err instanceof E.EditError) continue;
      throw new Error(`seed ${seed}, step ${i}: ${JSON.stringify(change).slice(0, 300)}`, { cause: err });
    }
    past.push({ back: diffBudgets(next.budget, now.budget), was: now, ids: inverseIds(next.ids) });
    now = next;
    done++;
    if (i % keep === keep - 1) {
      try {
        savedAndRead(now, opened);
      } catch (err) {
        throw new Error(`seed ${seed}, saved at step ${i} after ${JSON.stringify(change).slice(0, 300)}`, { cause: err });
      }
    }
  }
  // All the way back.
  let { budget } = now;
  for (const { back, was } of past.reverse()) {
    budget = applyPatch(budget, back);
    assert.deepEqual(budget, was.budget);
  }
  assert.deepEqual(budget, opened.budget);
  return done;
}

test('any changes, saved and opened again, and all the way back', () => {
  let done = 0;
  for (let seed = 1; seed <= 120; seed++) done += wander(sample(), seed, 25, 5);
  assert.ok(done > 1200, `${done} changes`);
});

test('any changes in the example building and in real files', () => {
  const fixture = new URL('./fixtures/generated/building-5d.bc3', import.meta.url);
  for (let seed = 1; seed <= 10; seed++) wander(open(new Uint8Array(readFileSync(fixture))), seed, 25, 5);
  const dir = new URL('./models/bc3/', import.meta.url);
  if (!existsSync(dir)) return console.log('      (no real files here)');
  for (const name of readdirSync(dir).filter((n) => n.endsWith('.bc3'))) {
    const read = open(new Uint8Array(readFileSync(new URL(name, dir))));
    const size = read.amounts.items.size;
    console.log(`      ${name}: ${size} items, ${wander(read, 7, size > 2000 ? 4 : 15, size > 2000 ? 4 : 5)} changes`);
  }
});

console.log(`t243: ${passed} passed`);
