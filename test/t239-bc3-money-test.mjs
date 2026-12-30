// Money and data that a BC3 lost or changed on reading it or writing it: one case for each bug found.
// Run: node --experimental-strip-types test/t239-bc3-money-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { decodeBc3 } = await import('../src/domain/cost/charset.ts');
const { evaluateFormula } = await import('../src/domain/cost/measurement.ts');
const { leavesOf } = await import('../src/domain/cost/costLinks.ts');

const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const file = (body) => latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\n${body}`);
const open = (body) => readBudget(file(body)).value;
const pem = (body) => open(body).amounts.pem;
const again = (read) => readBudget(writeBc3(read.budget).bytes).value;
const kinds = (read) => read.warnings.map((w) => w.kind);
/** Opens it, checks the total, and checks that writing it and opening it again gives the same. */
const costs = (expected, body) => {
  const read = open(body);
  assert.equal(read.amounts.pem, expected);
  assert.equal(again(read).amounts.pem, expected, 'after writing it');
  return read;
};

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const root = '~C|R##||Obra|0|\n';

test('a chapter in two places: each has its own measurements, also when one has none', () => {
  const read = open(`${root}~D|R##|A#\\1\\1\\B#\\1\\1\\|\n~C|A#||a|\n~D|A#|S#\\1\\1\\|\n~C|B#||b|\n~D|B#|S#\\1\\1\\|\n~C|S#||s|\n~D|S#|P\\1\\2\\|\n~C|P|m|p|100|`);
  assert.equal(read.amounts.pem, 400);
  const [first, second] = leavesOf(read.budget.root);
  first.quantity = 2;
  second.quantity = 0;
  const back = again(read);
  assert.deepEqual(leavesOf(back.budget.root).map((i) => i.quantity), [2, 0]);
  assert.equal(back.amounts.pem, 200);
  assert.ok(!kinds(back).includes('yieldMismatch'), 'the second place is not a mistake of the file');
});

test('a factor does not change the measurement on writing it', () => {
  // 3.4 = 1.13 x 3.01: dividing again gives another number.
  costs(34, `${root}~D|R##|P\\1.13\\3.01\\|\n~C|P|m|p|10|`);
  const read = costs(1050, `${root}~D|R##|P\\1.05\\10\\|\n~M|R##\\P|1\\|10|\\a\\1\\3.333\\\\\\\\b\\1\\6.666\\\\\\|\n~C|P|m|p|100|`);
  assert.equal(read.budget.root.children[0].measured, 10);
});

test('concepts that the file breaks down without describing them keep their price', () => {
  costs(210, `${root}~D|R##|P\\1\\1\\|\n~D|P|M\\1\\21\\|\n~C|M|h|m|10|`);
  const read = costs(210, `${root}~D|R##|OLD\\1\\1\\|\n~D|OLD|M\\1\\21\\|\n~M|R##\\OLD|1\\|1||\n~C|M|h|m|10|\n~C|NEW\\OLD|m|n|`);
  assert.ok(!kinds(read).includes('missingConcept'));
  assert.equal(read.budget.root.children[0].code, 'NEW');
});

test('percentages that the file names, with any code', () => {
  const lines = 'A\\1\\1\\CI\\B\\1\\1\\\\CI\\1\\0.03\\\\';
  costs(309, `${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|\n~D|P||${lines.replace('\\B\\1\\1\\\\', '\\B\\1\\1\\CI\\')}|\n~C|A|m|a|100|\n~C|B|m|b|200|\n~C|CI||ci|`);
  // In a chapter: 5 % of the only item that names it.
  costs(310, `${root}~D|R##|A\\1\\1\\B\\1\\1\\%X\\1\\0.1\\|A\\1\\1\\%X\\B\\1\\1\\\\%X\\1\\0.1\\\\|\n~C|A|m|a|100|\n~C|B|m|b|200|\n~C|%X|%|x|`);
});

test('an auxiliary price with % in its code and a breakdown of its own', () => {
  costs(50, `${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|\n~D|P|A%\\1\\1\\|\n~C|A%|m|aux|\n~D|A%|M\\1\\5\\|\n~C|M|h|m|10|`);
});

test('two chapters with the same code, described alike, first or together', () => {
  const items = '~C|P|m|p|10|\n~C|Q|m|q|20|\n';
  const top = `${root}~D|R##|C#\\1\\1\\C#\\1\\1\\|\n${items}`;
  costs(70, `${top}~C|C#||Varios|\n~D|C#|P\\1\\5\\|\n~C|C#||Varios|\n~D|C#|Q\\1\\1\\|`);
  costs(20, `${top}~C|C#||Uno|\n~C|C#||Dos|\n~D|C#|Q\\1\\1\\|`);
  costs(70, `${top}~C|C#||Uno|\n~C|C#||Dos|\n~D|C#|P\\1\\5\\|\n~D|C#|Q\\1\\1\\|`);
  // Used once, the second is only newer data for the first.
  const read = costs(20, `${root}~D|R##|C#\\1\\1\\|\n${items}~C|C#||Uno|\n~D|C#|P\\1\\5\\|\n~C|C#||Uno|\n~D|C#|Q\\1\\1\\|`);
  assert.ok(!kinds(read).includes('repeatedChapter'));
});

test('measurements: added lines, subtotals alone, formulas we cannot work out, no position', () => {
  const one = `${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|10|\n`;
  costs(200, `${one}~M|R##\\P|1\\||3\\a*b\\2\\3\\\\\\|\n~N|R##\\P|1\\||3\\\\2\\7\\\\\\|`);
  costs(50, `${one}~M|R##\\P|1\\|5|1\\sum\\1\\2\\\\\\|`);
  const bad = open(`${one}~M|R##\\P|1\\|7|3\\WHAT(a)\\2\\\\\\\\|`);
  assert.equal(bad.amounts.pem, 70);
  assert.ok(kinds(bad).includes('badFormula'));
  const twice = open(`${root}~D|R##|P\\1\\1\\P\\1\\1\\|\n~C|P|m|p|10|\n~M|R##\\P||2|\\x\\2\\\\\\\\|\n~M|R##\\P||3|\\y\\3\\\\\\\\|`);
  assert.deepEqual(twice.budget.root.children.map((i) => i.quantity), [2, 3]);
  assert.equal(Math.round(evaluateFormula('ATAN2(1,1)', [null, null, null, null])), 45);
  assert.equal(evaluateFormula('1e-3*a', [2, null, null, null]), 0.002);
});

test('coefficients: twelve without a currency, a second record, decimals that are not whole', () => {
  const k = (body) => parseBc3(latin(`~V|x|v|p|\n${body}\n${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|1|`)).budget;
  assert.equal(k('~K||0|3\\2\\3\\3\\2\\4\\2\\2\\2\\5\\2\\2\\|').decimals.quantity, 5);
  const second = k('~K||10\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\4\\2\\2\\EUR\\|\n~K|||\\\\\\\\\\\\1\\|');
  assert.deepEqual([second.rates.indirect, second.rates.vat, second.decimals.quantity], [10, 21, 4]);
  const half = k('~K||0|3\\2.5\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\3\\0\\\\3\\3\\\\0\\0\\0\\2\\2\\2\\2\\0\\PTS\\|');
  assert.equal(half.decimals.amount, 2);
  assert.match(half.otherCurrencies, /PTS$/);
  assert.equal(parseBc3(writeBc3(half).bytes).budget.otherCurrencies, half.otherCurrencies);
});

test('what is outside the tree is told, and a list of prices opens', () => {
  const loose = open(`${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|10|\n~C|X#||lost|\n~D|X#|P\\1\\9\\|`);
  assert.equal(loose.amounts.pem, 10);
  assert.ok(kinds(loose).includes('looseChapter'));
  assert.ok(kinds(again(loose)).includes('looseChapter'), 'it goes back into the file');
  const bank = parseBc3(latin('~V|x|v|p|\n~C|P|m|p|10|\n~D|P|M\\1\\1\\|\n~C|M|h|m|10|')).budget;
  assert.deepEqual([bank.kind, bank.root.children.map((i) => i.code)], ['priceBank', ['P']]);
  // One of everything, with a total, is a budget.
  assert.equal(parseBc3(latin('~V|x|v|p|\n~C|R##||r|10|\n~D|R##|P\\1\\1\\|\n~C|P|u|p|10|')).budget.kind, 'budget');
  const round = open('~C|A#||a|\n~D|A#|B#\\1\\1\\|\n~C|B#||b|\n~D|B#|A#\\1\\1\\|');
  assert.ok(kinds(round).includes('cycle'));
  const gone = open(`${root}~D|R##|P\\1\\1\\S\\1\\1\\|\n~C|P\\S|m|p|10|\n~B|P||`);
  assert.equal(gone.budget.root.children.length, 0);
});

test('a written price that is not that of its breakdown is told', () => {
  const read = open(`${root}~D|R##|P\\1\\1\\|\n~C|P|m|p|50|\n~D|P|M\\1\\1\\|\n~C|M|h|m|10|`);
  assert.equal(read.warnings.find((w) => w.kind === 'priceMismatch')?.samples[0].about, 'P: 50 / 10');
});

test('letters: the word around them tells the set', () => {
  const cp850 = { 'Ó': 0xe0, 'Í': 0xd6, 'Ñ': 0xa5, 'ó': 0xa2, 'ñ': 0xa4 };
  const dos = Uint8Array.from('~V|x|v|p||ANSI|\n~C|A||HORMIGÓN CIMENTACIÓN ALBAÑILERÍA|', (c) => cp850[c] ?? c.charCodeAt(0));
  assert.match(decodeBc3(dos).text, /HORMIGÓN CIMENTACIÓN ALBAÑILERÍA/);
  assert.match(decodeBc3(latin('~V|x|v|p||ANSI|\n~C|A||Tubo \u00d8\u00bd y \u00d8\u00be, 3\u00d7\u00b2|')).text, /Ø½ y Ø¾, 3×²/);
  const utf8 = new TextEncoder().encode('~V|x|v|p||UTF-8|\n~C|A||Tubo Ø½ y Ø¾, 3×², Hormigón|');
  const read = decodeBc3(utf8);
  assert.match(read.text, /Ø½ y Ø¾, 3×², Hormigón/);
  assert.equal(read.corrected, false);
});

console.log(`t239: ${passed} passed`);
