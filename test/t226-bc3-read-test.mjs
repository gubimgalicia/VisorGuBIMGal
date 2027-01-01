// BC3 reader (docs/21, B1): character sets, measurement formulas, records, broken files.
// Run: node --experimental-strip-types test/t226-bc3-read-test.mjs
// With real files in test/models/bc3/ (not in Git), it also reads those.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { decodeBc3, ansiByte } = await import('../src/domain/cost/charset.ts');
const { evaluateFormula, lineValue, roundTo } = await import('../src/domain/cost/measurement.ts');
const { NotBc3Error, parseBc3, splitElementIds } = await import('../src/domain/cost/bc3Read.ts');
const { conceptOf } = await import('../src/domain/cost/types.ts');

const TEST = path.dirname(fileURLToPath(import.meta.url));
const GENERATED = path.join(TEST, 'fixtures/generated');
const bytesOf = (file) => new Uint8Array(readFileSync(file));
const latin = (text) => Uint8Array.from(text, (c) => ansiByte(c) ?? 63);
const HEAD = '~V|x|FIEBDC-3/2024|t||ANSI|\r\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\r\n';
const parse = (body, head = HEAD) => parseBc3(latin(head + body));
const kinds = (r) => r.warnings.map((w) => w.kind);
const flat = (item) => [item, ...item.children.flatMap(flat)];
const GUID = '2Bc35DGubim00000000001';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('example building: tree, quantities, GUIDs, breakdown and unknown records', () => {
  const { budget, warnings, charset } = parseBc3(bytesOf(path.join(GENERATED, 'building-5d.bc3')));
  const expected = JSON.parse(readFileSync(path.join(GENERATED, 'building-5d.expected.json'), 'utf8'));
  assert.equal(charset, 'ANSI');
  assert.deepEqual(warnings.map((w) => w.kind), ['unusedRecords']);
  assert.equal(budget.kind, 'budget');
  assert.equal(budget.currency, 'EUR');
  assert.equal(budget.header.version, 'FIEBDC-3/2024');
  assert.deepEqual(budget.rates, { indirect: 0, overhead: 13, profit: 6, discount: 0, vat: 21 });
  assert.equal(budget.decimals.quantity, 3);
  assert.deepEqual(budget.bimFiles, ['building-5d.ifc']);
  assert.equal(budget.rawRecords.length, 1);
  assert.deepEqual(budget.root.children.map((c) => c.code), Object.keys(expected.chapters));
  const items = flat(budget.root).filter((i) => !i.chapter);
  assert.deepEqual(items.map((i) => i.code), Object.keys(expected.items));
  for (const item of items) {
    const want = expected.items[item.code];
    const concept = conceptOf(budget, item.concept);
    assert.equal(item.quantity, Number(want.quantity), item.code);
    assert.equal(concept.prices[0], Number(want.price), item.code);
    assert.equal(concept.unit, want.unit);
    assert.equal(item.lines.flatMap((l) => l.guids).length, want.guids, item.code);
  }
  assert.equal(items[0].id, '01/01.01');
  assert.equal(items[0].lines[0].comment, 'Zapata Z1');
  assert.equal(items[0].lines[0].guids[0], '2Bc3$5D_Gubim000000000');
  assert.match(conceptOf(budget, '01.01').text, /aisladas,\r?\nvertido/);
  assert.deepEqual(conceptOf(budget, '01.01').breakdown.at(-1), { code: '%CI', factor: 1, yield: 0.03 });
  assert.equal(conceptOf(budget, '01').summary, 'Cimentación');
});

test('character sets: the bytes decide, not the header', () => {
  const file = (set, text) => `~V|x|3|t||${set}|~C|A|m²|${text}|1|`;
  const cp850 = (text) => Uint8Array.from(text, (c) => ({ ó: 0xa2, ñ: 0xa4, '²': 0xfd, í: 0xa1, Á: 0xb5 })[c] ?? c.charCodeAt(0));
  const read = (bytes) => {
    const d = decodeBc3(bytes);
    return [d.text.split('|').at(-3), d.charset, d.corrected];
  };
  const word = 'Hormigón, caña y albañilería';
  assert.deepEqual(read(latin(file('ANSI', word))), [word, 'ANSI', false]);
  assert.deepEqual(read(cp850(file('850', word))), [word, '850', false]);
  assert.deepEqual(read(cp850(file('', word))), [word, '850', false], 'empty means 850');
  assert.deepEqual(read(new TextEncoder().encode(file('ANSI', word))), [word, 'UTF-8', true]);
  assert.deepEqual(read(cp850(file('ANSI', word))), [word, '850', true], 'DOS text that says ANSI');
  assert.deepEqual(read(latin(file('850', word))), [word, 'ANSI', true], 'Windows text that says 850');
  // UTF-8 taken for Windows and converted again.
  const twice = new TextDecoder('windows-1252').decode(new TextEncoder().encode(word));
  assert.deepEqual(read(new TextEncoder().encode(file('ANSI', twice))), [word, 'UTF-8', true]);
  assert.deepEqual(read(latin(file('850', 'Plain'))), ['Plain', 'ANSI', true], 'the ² of the unit is enough');
  assert.deepEqual(read(latin(file('850', 'Plain').replace('²', '2'))), ['Plain', 'ANSI', false], 'nothing to decide');
  assert.equal(decodeBc3(latin(file('ANSI', 'ó')), '437').charset, '437', 'the user decides over all');
  assert.equal(ansiByte('€'), 0x80);
  assert.equal(ansiByte('漢'), null);
  // Every byte of the two DOS tables gives one character.
  for (const set of ['850', '437']) {
    const { text } = decodeBc3(Uint8Array.from({ length: 256 }, (_, i) => i), set);
    assert.equal(text.length, 256);
    assert.equal(new Set(text).size, 256);
  }
  assert.equal(decodeBc3(Uint8Array.of(0x9e, 0x9f, 0xff), '437').text, '₧ƒ\u00a0');
});

test('formulas and rounding', () => {
  const d = [2, 3, 4, null];
  for (const [formula, value] of [
    ['a*b*c', 24], ['A+B*C', 14], ['(a+b)*c', 20], ['a^b', 8], ['-a^2', -4], ['2*-3', -6], ['a^-1', 0.5],
    ['d+1', 1], ['p*a^2', 4 * 3.1415926], ['SQRT(c)', 2], ['sin(90)', 1], ['INT(-1.7)', -1], ['ROUND(1.005,2)', 1.01],
    ['ABS(-a)', 2], ['.5*a', 1], ['10/a/b', 10 / 6], ['7-2-1', 4]
  ]) assert.ok(Math.abs(evaluateFormula(formula, d) - value) < 1e-9, `${formula} = ${evaluateFormula(formula, d)}`);
  for (const bad of ['', '2+', '(a', 'a)', '1/0', 'x', 'SQRT(-1)', 'ROUND(1)', 'ABS(1,2)', '2 3', 'constructor', 'a..b',
    'alert(1)', '('.repeat(5000), '-'.repeat(200000)]) {
    assert.equal(evaluateFormula(bad, d), null, bad.slice(0, 20));
  }
  for (const [value, decimals, want] of [
    [1.005, 2, 1.01], [-1.005, 2, -1.01], [2.5, 0, 3], [0.285, 2, 0.29], [1.0049999, 2, 1], [-0.001, 2, 0],
    [1234567.885, 2, 1234567.89], [1e300, 3, 1e300], [2.345, -2, 2.35]
  ]) assert.ok(Object.is(roundTo(value, decimals), want), `${value} -> ${roundTo(value, decimals)}`);
  const line = (dims) => lineValue({ kind: 'normal', comment: '', guids: [], dims });
  assert.equal(line([2, null, 3, null]), 6, 'an empty cell does not multiply');
  assert.equal(line([2, 0, 3, null]), 0, 'a zero does');
  assert.equal(line([null, null, null, null]), 0);
});

test('measurement lines: subtotals, formulas, GUIDs in the comment', () => {
  const { budget, warnings } = parse(
    `~C|R##||r|0|~D|R##|1#\\1\\1\\|~C|1#||c|0|~D|1#|A\\1\\25\\|~C|A|m2|a|2|` +
      `~M|1#\\A|1\\1\\|25.00|\\Muro #3#${GUID}\\1\\2\\5\\\\1\\Parcial\\\\\\\\\\3\\a*b+c\\1\\2\\3\\\\3\\\\2\\2\\6\\\\2\\Total\\\\\\\\\\|1.01|`
  );
  const [item] = budget.root.children[0].children;
  assert.deepEqual(warnings, []);
  assert.equal(item.quantity, 25);
  assert.equal(item.label, '1.01');
  assert.deepEqual(item.lines.map((l) => l.kind), ['normal', 'partial', 'formula', 'formula', 'cumulative']);
  assert.equal(item.lines[0].comment, 'Muro #3');
  assert.deepEqual(item.lines[0].guids, [GUID]);
  assert.equal(item.lines[3].formula, 'a*b+c', 'the formula before goes on');
  const revit = '60f91daf-3dd7-4283-a86d-24137b73f3da-0001fd0b';
  assert.deepEqual(splitElementIds(`x#${GUID}#${revit}`), { comment: 'x', guids: [GUID, revit] });
  assert.deepEqual(splitElementIds('Pilar #12'), { comment: 'Pilar #12', guids: [] });
});

test('quantities: total alone, zeros for blanks, and real differences', () => {
  const budget = (lines, total, inChapter = total) =>
    parse(`~C|R##||r|0|~D|R##|A\\1\\${inChapter}\\|~C|A|m|a|2|~M|R##\\A|1\\|${total}|${lines}|`);
  const quantity = (r) => r.budget.root.children[0].quantity;
  let r = budget('', '7.5');
  assert.deepEqual([quantity(r), kinds(r)], [7.5, []]);
  r = budget('\\only text\\\\\\\\\\', '7.5');
  assert.deepEqual([quantity(r), kinds(r)], [7.5, []]);
  r = budget('\\x\\3\\2\\0\\0\\', '6');
  assert.deepEqual([quantity(r), kinds(r)], [6, ['zerosAsEmpty']]);
  assert.deepEqual(r.budget.root.children[0].lines[0].dims, [3, 2, null, null]);
  r = budget('\\x\\3\\0\\2\\\\', '0');
  assert.deepEqual([quantity(r), kinds(r)], [0, []], 'zeros that are zeros stay');
  r = budget('\\x\\3\\2\\\\\\', '9');
  assert.deepEqual([quantity(r), kinds(r)], [6, ['quantityMismatch', 'yieldMismatch']], 'the lines count');
  r = budget('\\x\\1\\2\\\\\\', '2', '5');
  assert.deepEqual([quantity(r), kinds(r)], [2, ['yieldMismatch']]);
  r = budget('\\x\\1\\1,5\\\\\\', '1.5');
  assert.deepEqual([quantity(r), kinds(r)], [1.5, []], 'decimal comma');
  r = budget('\\x\\1\\abc\\\\\\', '1');
  assert.deepEqual([quantity(r), kinds(r)], [1, ['badNumber']]);
});

test('coefficients: new field, old field, places left out, and none', () => {
  const read = (k) => parseBc3(latin(`~V|x|3|t||ANSI|${k}~C|A##||a|1|`)).budget;
  const full = read('~K|3\\3\\4\\3\\4\\2\\2\\2\\EUR\\|4.5\\6\\13\\12\\0|3\\2\\\\2\\3\\\\2\\4\\5\\3\\3\\4\\4\\3\\EUR\\||');
  assert.deepEqual(full.decimals, {
    chapterYield: 3, amount: 2, factor: 2, yield: 3, itemPrice: 2, breakdownAmount: 4,
    simplePrice: 5, units: 3, dimensions: 3, quantity: 4, lineQuantity: 4, auxiliaryPrice: 3
  });
  assert.deepEqual(full.rates, { indirect: 4.5, overhead: 6, profit: 13, discount: 12, vat: 0 });
  assert.deepEqual(read('~K||0|3\\2\\2\\3\\2\\4\\5\\3\\3\\4\\4\\3\\EUR\\|').decimals, full.decimals);
  const old = read('~K|\\2\\3\\3\\2\\2\\2\\2\\EUR|3|');
  assert.deepEqual([old.currency, old.decimals.quantity, old.decimals.units, old.rates.indirect], ['EUR', 3, 2, 3]);
  assert.equal(read('').currency, '');
});

test('concepts: synonyms, second records, renames, deletions, the full breakdown', () => {
  const { budget, warnings } = parse(
    '~C|R##||r|0|~D|R##|1#\\1\\1\\|~C|1#||c|0|~D|1#|SYN\\1\\2\\OLD\\1\\1\\GONE\\1\\1\\|' +
      '~C|A\\SYN|m|a|1\\2|010120\\|0|~C|A||||||~T|A|long text|~M|1#\\A|1\\1\\|2|\\\\2\\\\\\\\|' +
      '~C|OLD|u|o|3|~B|OLD|NEW|~M|1#\\NEW|1\\2\\|1|\\n\\1\\\\\\\\|~C|GONE|u|g|1|~B|GONE||' +
      '~D|A|X\\1\\1\\|X\\1\\3\\%A;%B\\%A\\\\0.1\\\\|~C|X|h|x|1|~C|%A|%|p|0|~X|A|kept|'
  );
  assert.deepEqual(warnings.map((w) => w.kind), ['unusedRecords']);
  const items = budget.root.children[0].children;
  assert.deepEqual(items.map((i) => [i.code, i.quantity]), [['A', 2], ['NEW', 1]]);
  const a = conceptOf(budget, items[0].concept);
  assert.deepEqual([a.unit, a.summary, a.prices, a.aliases, a.text], ['m', 'a', [1, 2], ['SYN'], 'long text']);
  assert.deepEqual(a.breakdown, [
    { code: 'X', factor: 1, yield: 3, percentCodes: ['%A', '%B'] },
    { code: '%A', factor: 1, yield: 0.1 }
  ]);
  assert.deepEqual(budget.rawRecords, ['X|A|kept|']);
});

test('chapters: repeated codes, without a mark, measurements only, no root', () => {
  let r = parse(
    '~C|R##||r|0|~D|R##|1#\\1\\1\\1#\\1\\1\\|~C|1#||One|0|~D|1#|A\\1\\1\\|~M|1#\\A|1\\1\\|1||' +
      '~C|1#||Two|0|~D|1#|A\\1\\5\\|~M|1#\\A|2\\1\\|5||~C|A|m|a|1|'
  );
  assert.deepEqual(kinds(r), ['repeatedChapter']);
  assert.deepEqual(r.budget.root.children.map((c) => [c.id, r.budget.concepts[c.concept].summary, c.children[0].quantity]),
    [['1', 'One', 1], ['1#2', 'Two', 5]]);

  // The same chapter told twice: the new name counts, and its content stays.
  r = parse('~C|R##||r|0|~D|R##|1#\\1\\1\\|~C|1#||One|0|~D|1#|A\\1\\1\\|~M|1#\\A|1\\1\\|3||~C|1#||Better|0|~C|A|m|a|1|');
  assert.deepEqual(r.budget.root.children.map((c) => [r.budget.concepts[c.concept].summary, c.children[0].quantity]), [['Better', 3]]);

  r = parse('~C|R##||r|0|~D|R##|1\\1\\1\\|~C|1||c|0|~D|1|1_1\\1\\1\\|~C|1_1||s|0|~D|1_1|A\\1\\4\\|~M|1_1\\A|1\\1\\1\\|4||~C|A|m|a|1|');
  assert.deepEqual(kinds(r), []);
  assert.deepEqual(flat(r.budget.root).map((i) => [i.id, i.chapter]), [['', true], ['1', true], ['1/1_1', true], ['1/1_1/A', false]]);

  r = parse('~C|R##||r|0|~C|A|m|a|1|~C|B|m|b|1|~M|R##\\B|2\\|2||~M|R##\\A|1\\|1||');
  assert.deepEqual(r.budget.root.children.map((i) => [i.code, i.quantity]), [['A', 1], ['B', 2]]);
  assert.deepEqual(kinds(r), []);

  r = parse('~C|A|m|a|1|~M|A||4||');
  assert.deepEqual([kinds(r), r.budget.root.children[0].quantity], [['noRoot'], 4]);

  // `/` and `#` inside a code must not make two ids the same.
  r = parse('~C|R##||r|0|~D|R##|1#\\1\\1\\1/A\\1\\1\\1\\1\\1\\|~C|1#||c|0|~D|1#|A\\1\\1\\|~C|A|m|a|1|~C|1/A|m|a|1|');
  const ids = flat(r.budget.root).map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length, ids.join(' '));
});

test('factor without a measurement: rounded as with one', () => {
  const quantity = (more) => parse(`~C|R##||r|0|~D|R##|A\\1.02\\94.7332\\|~C|A|m3|a|61.26|${more}`).budget.root.children[0].quantity;
  const measured = quantity('~M|R##\\A|1\\|94.7332|\\\\1\\94.7332\\\\\\|');
  assert.equal(quantity(''), measured);
});

test('what the file is, when it does not say', () => {
  const kind = (quantity, more = '') => parse(`~C|R##||r|0|~D|R##|A\\1\\${quantity}\\|~C|A|m|a|2|${more}`).budget.kind;
  assert.deepEqual([kind(1), kind(3), kind(1, '~M|R##\\A|1\\|1||')], ['priceBank', 'budget', 'budget']);
});

test('broken files: warned about, never thrown, never for ever', () => {
  for (const bad of ['', 'hello', 'PK\x03\x04', '~', '~~~~', '~V|', 'ISO-10303-21;']) {
    assert.throws(() => parseBc3(latin(bad)), NotBc3Error, bad);
  }
  let r = parse('~C|R##||r|0|~D|R##|1#\\1\\1\\|~C|1#||c|0|~D|1#|1#\\1\\1\\R##\\1\\1\\Z\\1\\1\\|');
  assert.deepEqual(kinds(r).sort(), ['cycle', 'missingConcept']);
  assert.equal(r.budget.concepts.Z.missing, true);
  r = parse('~C|R##||r|0|~D|R##|A\\1\\1\\|~C|A|m|a|1|~D|A|B\\1\\1\\|~C|B|m|b|1|~D|B|A\\1\\1\\B\\1\\1\\N\\1\\1\\|');
  assert.deepEqual(r.budget.concepts.B.breakdown.map((l) => l.code), ['N'], 'prices cannot go round');
  assert.deepEqual(kinds(r).sort(), ['cycle', 'missingConcept']);
  // Codes that are names of parts of every object.
  r = parse('~C|R##||r|0|~D|R##|__proto__\\1\\2\\constructor\\1\\3\\|~C|__proto__|m|p|1|');
  assert.deepEqual(r.budget.root.children.map((i) => conceptOf(r.budget, i.concept).summary), ['p', '']);
  assert.equal(conceptOf(r.budget, 'toString'), undefined);
  // A price that nests very deep, and chapters that double at each level.
  let deep = '~C|R##||r|0|~D|R##|c0\\1\\1\\|';
  for (let i = 0; i < 20000; i++) deep += `~C|c${i}|m|x|1|~D|c${i}|c${i + 1}\\1\\1\\|`;
  assert.equal(parse(deep).budget.root.children.length, 1);
  let wide = '~C|R##||r|0|~D|R##|k0#\\1\\1\\|';
  for (let i = 0; i < 40; i++) wide += `~C|k${i}#||x|0|~D|k${i}#|k${i + 1}#\\1\\1\\k${i + 1}#\\1\\1\\|`;
  const start = performance.now();
  assert.ok(kinds(parse(wide)).includes('tooLarge'));
  // Items, records and lines repeated many times: quadratic work would take minutes.
  const n = 20000;
  const base = '~C|R##||r|0|~C|A|m|a|1|';
  const repeat = (text) => text.repeat(n);
  for (const [name, body] of Object.entries({
    items: `~D|R##|${repeat('A\\1\\1\\')}|${Array.from({ length: n }, (_, i) => `~M|R##\\A|${n - i + 7}\\|1||`).join('')}`,
    lines: `~D|R##|A\\1\\1\\|~M|R##\\A|1\\|${n}|${repeat('\\x\\1\\\\\\\\')}|`,
    y: repeat('~Y|R##|A\\1\\1\\|'),
    n: `~D|R##|A\\1\\1\\|${repeat('~N|R##\\A|1\\|1|\\x\\1\\\\\\\\|')}`
  })) assert.equal(flat(parse(base + body).budget.root).length, name === 'items' || name === 'y' ? n + 1 : 2, name);
  assert.ok(performance.now() - start < 20000, 'bounded');
});

const source = readFileSync(path.join(GENERATED, 'building-5d.bc3'));
test('damaged copies of the example never break the reader', () => {
  let seed = 42;
  const random = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const marks = [...'~|\\#%\n0-.A'].map((c) => c.charCodeAt(0));
  let read = 0;
  for (let round = 0; round < 1500; round++) {
    let bytes = Uint8Array.from(source);
    for (let i = random(12); i >= 0; i--) bytes[random(bytes.length)] = random(3) ? marks[random(marks.length)] : random(256);
    if (random(4) === 0) bytes = bytes.subarray(0, random(bytes.length));
    try {
      const { budget } = parseBc3(bytes);
      const all = flat(budget.root);
      assert.equal(new Set(all.map((i) => i.id)).size, all.length, 'ids are unique');
      for (const i of all) assert.ok(Number.isFinite(i.quantity) && conceptOf(budget, i.concept), i.id);
      read++;
    } catch (err) {
      if (!(err instanceof NotBc3Error)) throw err;
    }
  }
  assert.ok(read > 1000, `${read} read`);
});

const REAL = path.join(TEST, 'models/bc3');
if (existsSync(REAL)) {
  test('real files: every measurement line is read, and the sum explained', () => {
    // Largest difference between the items and the total of the file; null when the file has no use as a check.
    const totals = { 'first.bc3': 0.02, 'fjht018.bc3': 0.02, 'guadix.bc3': 50, 'murcia5.bc3': 5, 'planta.bc3': 10 };
    for (const name of readdirSync(REAL).filter((f) => f.endsWith('.bc3'))) {
      const { budget, warnings } = parseBc3(bytesOf(path.join(REAL, name)));
      const kindsHere = warnings.map((w) => w.kind);
      for (const k of ['orphanMeasurement', 'noRoot', 'cycle', 'tooLarge', 'badNumber', 'missingConcept', 'quantityMismatch']) {
        assert.ok(!kindsHere.includes(k), `${name}: ${k}`);
      }
      if (!(name in totals)) continue;
      const sum = flat(budget.root).filter((i) => !i.chapter)
        .reduce((s, i) => s + roundTo(i.quantity * (conceptOf(budget, i.concept).prices[0] ?? 0), 2), 0);
      const said = conceptOf(budget, budget.root.concept).prices[0];
      assert.ok(Math.abs(sum - said) <= totals[name], `${name}: ${sum} / ${said}`);
    }
  });
} else console.log('  --  real files: none in test/models/bc3, not checked');

console.log(`t226: ${passed} passed`);
