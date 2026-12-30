// Amounts of a budget (docs/21, B2): prices, percentages, indirect costs, rounding, PEM and PEC.
// Run: node --experimental-strip-types test/t227-budget-amounts-test.mjs
// With real files in test/models/bc3/ (not in Git), it also checks their totals.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');

const TEST = path.dirname(fileURLToPath(import.meta.url));
const K = '3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\3\\3\\2\\EUR\\';
const read = (body, { rates = '0', k = K } = {}) =>
  parseBc3(Uint8Array.from(Buffer.from(`~V|x|3|t||ANSI|~K||${rates}|${k}|${body}`, 'latin1')));
const amounts = (body, options) => budgetAmounts(read(body, options).budget);
const amountOf = (r, id) => r.items.get(id)?.amount;

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('the worked example of the FIEBDC association, figure by figure', () => {
  // Quantities, decimals and results of RegistroK_ejemplo. Texts are ours.
  const strips = [3.255, 4.75, 6.25, 4.555, 1.75];
  const line = (v, height = '') => `\\\\${v}\\1.1\\.9\\${height}\\`;
  const lines = [...strips.map((v) => line(v)), ...strips.map((v, i) => line(v, [4, 5, 3, 2, 6][i]))].join('');
  const price = { A0122000: 16.68, A0124000: 16.68, A0134000: 14.81, A0140000: 14.97, B0652080: 50.37549, B0A14200: 0.72, B0B2A000: 0.5 };
  const { budget, warnings } = read(
    '~C|01##||r|30499.89|~D|01##|01.01#\\\\1.000\\01.02#\\\\1.000\\|~C|01.01#||c|24165.05|~D|01.01#|1305I010\\1\\235\\|' +
      '~M|01.01#\\1305I010|001\\|235||~C|01.02#||e|6334.84|~D|01.02#|E305I020\\1.02\\94.7332\\E30BI005\\1\\525.75\\B0652080\\1\\1\\|' +
      `~M|01.02#\\E305I020|001\\|94.7332|${lines}|~M|01.02#\\E30BI005|002\\|525.75||~M|01.02#\\B0652080|003\\|1||` +
      Object.entries(price).map(([c, p]) => `~C|${c}|u|x|${p}|`).join('') +
      '~C|A0140000%NAAA|U|g|1||%|~C|A0122000%NAAB|U|g|1||%|~C|D0B2A100|KG|a|.5637|~C|1305I010|M3|z|98.3980|' +
      '~C|E305I020|M3|h|58.6179|~C|E30BI005|KG|a|.6627|~D|D0B2A100|A0134000\\1\\.001\\B0A14200\\\\.01\\B0B2A000\\\\1.05\\A0124000\\1\\.001\\|' +
      '~D|1305I010|E305I020\\\\1\\E30BI005\\\\60\\|~D|E305I020|A0122000\\1.7\\.035\\A0140000\\\\.141\\B0652080\\\\1.1\\A0140000%NAAA\\\\.03\\A0122000%NAAB\\\\.03\\|' +
      '~D|E30BI005|A0124000\\1\\.003\\A0134000\\1\\.003\\B0A14200\\\\.006\\D0B2A100\\\\1\\|',
    { rates: '4.5\\6\\13\\12\\0', k: '3\\2\\\\2\\3\\\\2\\4\\5\\3\\3\\4\\4\\3\\EUR\\' }
  );
  assert.deepEqual(warnings, []);
  const r = budgetAmounts(budget);
  assert.deepEqual(r.basis, { from: 'breakdown', addIndirect: true });
  assert.deepEqual([...r.items], [
    ['01.01/1305I010', { price: 102.83, amount: 24165.05 }],
    ['01.01', { price: 24165.05, amount: 24165.05 }],
    ['01.02/E305I020', { price: 61.26, amount: 5919.43 }],
    ['01.02/E30BI005', { price: 0.69, amount: 362.77 }],
    ['01.02/B0652080', { price: 52.64, amount: 52.64 }],
    ['01.02', { price: 6334.84, amount: 6334.84 }],
    ['', { price: 30499.89, amount: 30499.89 }]
  ]);
  assert.equal(budget.root.children[1].children[0].quantity, 96.6279, 'the factor multiplies the measurement');
  assert.equal(budget.root.children[1].children[0].factor, 1.02);
  assert.equal(r.pem, r.stated);
  // 12 % less on 30499.89 + 1829.99 + 3964.99
  assert.deepEqual([r.overhead, r.profit, r.pec, r.discount, r.total], [1829.99, 3964.99, 36294.87, 4355.38, 31939.49]);
});

test('example building: exactly the expected amounts', () => {
  const file = (ext) => readFileSync(path.join(TEST, `fixtures/generated/building-5d.${ext}`));
  const want = JSON.parse(file('expected.json').toString('utf8'));
  const { budget } = parseBc3(new Uint8Array(file('bc3')));
  const r = budgetAmounts(budget);
  assert.equal(r.pem.toFixed(2), want.pem);
  assert.equal(r.pec.toFixed(2), want.pec);
  assert.equal(r.total.toFixed(2), want.withVat);
  assert.ok(r.agrees);
  for (const [code, amount] of Object.entries(want.chapters)) assert.equal(amountOf(r, code).toFixed(2), amount, code);
  for (const [code, item] of Object.entries(want.items)) {
    const got = r.items.get(`${code.slice(0, 2)}/${code}`);
    assert.deepEqual([got.price.toFixed(2), got.amount.toFixed(2)], [item.price, item.amount], code);
  }
});

const ONE = '~C|R##||r|TOTAL|~D|R##|A\\1\\10\\|~C|A|m|a|PRICE|~C|X|h|x|10|~C|Y|h|y|20|';
const one = (breakdown, { price = 0, total = 0, ...options } = {}) =>
  amounts(`${ONE.replace('TOTAL', total).replace('PRICE', price)}~D|A|${breakdown}|`, options).items.get('A').price;

test('percentages: all before, by start of the code, by name, one on another', () => {
  assert.equal(one('X\\1\\1\\Y\\1\\1\\%\\1\\0.1\\'), 33);
  assert.equal(one('X\\1\\1\\%\\1\\0.1\\Y\\1\\1\\'), 31, 'only the lines before');
  assert.equal(one('X\\1\\1\\Y\\1\\1\\X%1\\1\\0.1\\'), 31, 'only codes that start with X');
  assert.equal(one('X\\1\\1\\Y\\1\\1\\%a\\1\\0.1\\%b\\1\\0.1\\'), 36.3, 'the second counts the first');
  assert.equal(one('X\\1\\1\\Y\\1\\1\\&\\2\\0.1\\'), 36, 'with factor');
  assert.equal(one('|X\\1\\1\\\\Y\\1\\1\\%a\\%a\\1\\0.1\\\\'), 32, 'the lines that name it');
  // 1 % of the items before, as an item.
  const r = amounts('~C|R##||r|0|~D|R##|A\\1\\3\\%PA\\1\\0.01\\B\\1\\1\\|~C|A|m|a|100|~C|B|m|b|50|~C|%PA|%|cultural|0|');
  assert.deepEqual([amountOf(r, '%25PA'), r.pem], [3, 353]);
});

test('a normal resource with % in its code keeps its price, a percentage does not', () => {
  const pem = (concept, lines) => {
    const text = `~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||r|0|~D|R##|A\\1\\1\\|~C|A|m|a|0|~D|A|${lines}|~C|B|kg|b|10|${concept}`;
    return budgetAmounts(parseBc3(new Uint8Array(Buffer.from(text, 'latin1'))).budget).pem;
  };
  assert.equal(pem('~C|M%1|kg|m|5|', 'M%1\\1\\2\\B\\1\\1\\'), 20, 'a unit, a price and nothing before');
  assert.equal(pem('~C|%CI||m|6|', '%CI\\1\\0.06\\B\\1\\1\\'), 10, 'no unit');
  assert.equal(pem('~C|%CI|%|m|6|', '%CI\\1\\0.06\\B\\1\\1\\'), 10, 'per cent');
  assert.equal(pem('~C|%CI|kg|m|6|', 'B\\1\\1\\%CI\\1\\0.1\\'), 11, 'there is something before');
});

test('yields: rounded as the file says, never below what it writes', () => {
  assert.equal(one('Y\\1.7\\0.035\\'), 1.2, '0.0595 is 0.060');
  assert.equal(one('Y\\1\\0.0019\\'), 0.04, 'and not 0.002, which only shows in dearer things:');
  const dear = amounts('~C|R##||r|0|~D|R##|A\\1\\1\\|~C|A|m|a|0|~D|A|X\\1\\0.0019\\|~C|X|u|x|10000|');
  assert.equal(dear.pem, 19);
});

test('which price: the reading that gives the total of the file', () => {
  const basis = (price, total, rates = '10') => {
    const r = amounts(`${ONE.replace('TOTAL', total).replace('PRICE', price)}~D|A|X\\1\\1\\|`, { rates });
    return [r.pem, r.basis.from, r.basis.addIndirect, r.agrees];
  };
  assert.deepEqual(basis(10, 110), [110, 'breakdown', true, true], 'as the standard says');
  assert.deepEqual(basis(20, 220), [220, 'written', true, true]);
  assert.deepEqual(basis(11, 100), [100, 'breakdown', false, true]);
  assert.deepEqual(basis(15, 150), [150, 'written', false, true]);
  assert.deepEqual(basis(15, 999), [110, 'breakdown', true, false], 'none: the standard, and it shows');
  assert.deepEqual(basis(15, 0), [110, 'breakdown', true, true], 'no total to compare with');
  assert.equal(one('X\\1\\0\\', { price: 7 }), 7, 'a breakdown that gives nothing does not erase the price');
  const { budget } = read(`${ONE.replace('TOTAL', 110).replace('PRICE', 20)}~D|A|X\\1\\1\\|`, { rates: '10' });
  assert.equal(budgetAmounts(budget, { from: 'written', addIndirect: false }).pem, 200, 'the caller may choose');
});

test('odd budgets: empty, missing prices, very deep breakdowns, credits', () => {
  assert.equal(amounts('~C|R##||r|0|').pem, 0);
  assert.equal(amounts('~C|R##||r|0|~D|R##|A\\1\\2\\|').pem, 0);
  assert.equal(amounts('~C|R##||r|0|~D|R##|A\\1\\-2\\B\\1\\1\\|~C|A|m|a|10.005|~C|B|m|b|5|').pem, -15.02);
  let deep = '~C|R##||r|0|~D|R##|c0\\1\\1\\|';
  for (let i = 0; i < 20000; i++) deep += `~C|c${i}|m|x|0|~D|c${i}|c${i + 1}\\1\\1\\|`;
  assert.equal(amounts(`${deep}~C|c20000|m|x|3|`).pem, 3);
  const many = 'X\\1\\1\\X%\\1\\0\\'.repeat(20000);
  assert.equal(one(many), 200000);
});

test('chapters always add up to the total', () => {
  let seed = 7;
  const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let round = 0; round < 200; round++) {
    let body = '~C|R##||r|0|';
    const chapters = Array.from({ length: 1 + random(5) }, (_, c) => `K${c}`);
    body += `~D|R##|${chapters.map((c) => `${c}#\\1\\1\\`).join('')}|`;
    for (const c of chapters) {
      const items = Array.from({ length: random(8) }, (_, i) => `${c}.${i}`);
      body += `~C|${c}#||c|0|~D|${c}#|${items.map((i) => `${i}\\1\\${random(99999) / 1000}\\`).join('')}|`;
      for (const i of items) body += `~C|${i}|m|x|${random(9999999) / 1000}|`;
    }
    const { budget } = read(body, { rates: '3' });
    const r = budgetAmounts(budget);
    let cents = 0;
    for (const chapter of budget.root.children) {
      const own = chapter.children.reduce((s, i) => s + Math.round(amountOf(r, i.id) * 100), 0);
      assert.equal(Math.round(amountOf(r, chapter.id) * 100), own);
      cents += own;
    }
    assert.equal(Math.round(r.pem * 100), cents);
  }
});

const REAL = path.join(TEST, 'models/bc3');
if (existsSync(REAL)) {
  test('real files: their own total, or a difference that is known', () => {
    const want = {
      first: ['breakdown', true], fjht018: ['breakdown', true], guadix: ['written', true],
      murcia5: ['written', true], planta: ['breakdown', true], corsam: ['breakdown', false]
    };
    for (const [name, [from, agrees]] of Object.entries(want)) {
      const { budget } = parseBc3(new Uint8Array(readFileSync(path.join(REAL, `${name}.bc3`))));
      const r = budgetAmounts(budget);
      console.log(`      ${name}: ${r.pem.toFixed(2)}, file ${r.stated}, ${r.basis.from}`);
      assert.deepEqual([r.basis.from, r.agrees], [from, agrees], name);
    }
    const vua1 = budgetAmounts(parseBc3(new Uint8Array(readFileSync(path.join(REAL, 'vua1.bc3')))).budget);
    console.log(`      vua1: ${vua1.pem.toFixed(2)}, from its breakdowns`);
    assert.ok(vua1.pem > 100000);
  });
} else console.log('  --  real files: none in test/models/bc3, not checked');

console.log(`t227: ${passed} passed`);
