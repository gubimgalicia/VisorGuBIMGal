// BC3 writer and round-trip (docs/21, B3): building-5d exact round-trip, charsets (ANSI/850/437/UTF-8),
// formulas, subtotals, GUIDs, percentCodes, aliases, repeated chapters, certifications, sanitization,
// large budgets, and optional real files in test/models/bc3/.
// Run: node --experimental-strip-types test/t228-bc3-write-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { ansiByte } = await import('../src/domain/cost/charset.ts');
const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { conceptOf, DEFAULT_DECIMALS } = await import('../src/domain/cost/types.ts');

const TEST = path.dirname(fileURLToPath(import.meta.url));
const GENERATED = path.join(TEST, 'fixtures/generated');
const bytesOf = (file) => new Uint8Array(readFileSync(file));
const latin = (text) => Uint8Array.from(text, (c) => ansiByte(c) ?? 63);
const flat = (item) => [item, ...item.children.flatMap(flat)];
const GUID1 = '2Bc3$5D_Gubim000000000';
const GUID2 = '2Bc35DGubim00000000001';
const REVIT_GUID = '60f91daf-3dd7-4283-a86d-24137b73f3da-0001fd0b';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

test('building-5d.bc3: read -> write -> read yields the exact same budget, including rawRecords and GUIDs', () => {
  const first = parseBc3(bytesOf(path.join(GENERATED, 'building-5d.bc3')));
  const written = writeBc3(first.budget);
  assert.deepEqual(written.warnings, []);

  const second = parseBc3(written.bytes);
  assert.equal(second.charset, 'ANSI');
  assert.deepEqual(second.warnings.map((w) => w.kind), ['unusedRecords']);
  assert.deepEqual(second.budget, first.budget);

  // Double round-trip is byte-for-byte identical.
  const writtenAgain = writeBc3(second.budget);
  assert.deepEqual(writtenAgain.warnings, []);
  assert.deepEqual(writtenAgain.bytes, written.bytes);
});

test('charsets: ANSI, 850, 437 and UTF-8 encode and round-trip Spanish/Galician text and units', () => {
  const first = parseBc3(bytesOf(path.join(GENERATED, 'building-5d.bc3'))).budget;
  // Spanish/Galician diacritics and m²/m³ exist in ANSI, 850 and UTF-8.
  const copy = structuredClone(first);
  copy.concepts['01.01'].unit = 'm³';
  copy.concepts['01.01'].summary = 'Hormigón, caña y albañilería: Acción nº 1';
  copy.concepts['02.02'].unit = 'm²';

  for (const charset of ['ANSI', '850', 'UTF-8']) {
    const out = writeBc3(copy, { charset });
    assert.deepEqual(out.warnings, [], `${charset} should encode without warnings`);
    const reRead = parseBc3(out.bytes);
    assert.equal(reRead.charset, charset);
    assert.deepEqual(reRead.budget, copy, `round-trip in ${charset}`);
  }

  // Em-dash and euro sign work in ANSI & UTF-8, while 850 & 437 warn and substitute '?'.
  const withEuro = structuredClone(copy);
  withEuro.concepts['01.01'].summary = 'Hormigón — 100 €';
  for (const charset of ['ANSI', 'UTF-8']) {
    const out = writeBc3(withEuro, { charset });
    assert.deepEqual(out.warnings, [], `${charset} should encode — and €`);
    assert.deepEqual(parseBc3(out.bytes).budget, withEuro);
  }
  const out850 = writeBc3(withEuro, { charset: '850' });
  assert.deepEqual(out850.warnings.map((w) => [w.kind, w.count]), [['charset', 2]]);

  // CP437 lacks '³', '—' and '€', so writing in 437 warns with 'charset' and substitutes '?'.
  const out437 = writeBc3(withEuro, { charset: '437' });
  assert.ok(out437.warnings.some((w) => w.kind === 'charset' && w.count >= 3));
  const reRead437 = parseBc3(out437.bytes, '437');
  assert.equal(reRead437.budget.concepts['01.01'].unit, 'm?');
  assert.ok(reRead437.budget.concepts['01.01'].summary.includes('Hormigón'));

  // Characters outside ANSI (e.g. CJK) warn and substitute '?'.
  const cjk = structuredClone(first);
  cjk.concepts['01'].summary = 'Cimentación 基礎';
  const outAnsi = writeBc3(cjk, { charset: 'ANSI' });
  assert.deepEqual(outAnsi.warnings.map((w) => [w.kind, w.count]), [['charset', 2]]);
  const reReadAnsi = parseBc3(outAnsi.bytes);
  assert.equal(reReadAnsi.budget.concepts['01'].summary, 'Cimentación ??');
});

test('complex features: formulas, subtotals, percentCodes, aliases, multi-prices, certifications and labels', () => {
  const budget = {
    kind: 'certification',
    header: {
      owner: 'GuBIMGal',
      version: 'FIEBDC-3/2024',
      date: '30122026',
      program: 'VisorGuBIMGal',
      title: 'Obra de prueba',
      priceLabels: ['Base', 'Revisión'],
      comment: 'Certificación número 3',
      baseUrl: 'https://example.invalid/bc3'
    },
    certification: { number: 3, date: '15012027' },
    currency: 'EUR',
    rates: { indirect: 3.5, overhead: 13, profit: 6, discount: 4.25, vat: 21 },
    decimals: {
      chapterYield: 3,
      amount: 2,
      factor: 4,
      yield: 3,
      itemPrice: 2,
      breakdownAmount: 4,
      simplePrice: 3,
      units: 2,
      dimensions: 3,
      quantity: 3,
      lineQuantity: 3,
      auxiliaryPrice: 2
    },
    bimFiles: ['estructura.ifc', 'arquitectura.ifc'],
    rawRecords: ['X|01.01|extra|', 'G|01.01|foto.jpg|'],
    root: {
      id: '',
      concept: 'OBRA',
      code: 'OBRA',
      chapter: true,
      quantity: 1,
      lines: [],
      children: [
        {
          id: '01',
          concept: '01',
          code: '01',
          chapter: true,
          quantity: 1,
          lines: [],
          label: '1',
          children: [
            {
              id: '01/01.01',
              concept: '01.01',
              code: '01.01',
              chapter: false,
              quantity: 25,
              label: '1.01',
              children: [],
              lines: [
                { kind: 'normal', comment: 'Muro norte', guids: [GUID1, REVIT_GUID], dims: [2, 2.5, 2, null] },
                { kind: 'partial', comment: 'Parcial', guids: [], dims: [null, null, null, null] },
                { kind: 'formula', comment: 'a*b+c', guids: [GUID2], dims: [1, 2, 3, null], formula: 'a*b+c' },
                { kind: 'formula', comment: '', guids: [], dims: [2, 2, 6, null], formula: 'a*b+c' },
                { kind: 'cumulative', comment: 'Total', guids: [], dims: [null, null, null, null] }
              ]
            },
            {
              id: '01/01.02',
              concept: '01.02',
              code: '01.02',
              chapter: false,
              quantity: 7.5,
              children: [],
              lines: []
            }
          ]
        },
        {
          id: '02',
          concept: '02',
          code: '02',
          chapter: true,
          quantity: 1,
          lines: [],
          children: []
        }
      ]
    },
    concepts: {
      OBRA: { code: 'OBRA', unit: '', summary: 'Obra de prueba', prices: [1000, 1050], chapter: true, breakdown: [] },
      '01': { code: '01', unit: '', summary: 'Capítulo 1', prices: [1000, 1050], chapter: true, breakdown: [] },
      '02': { code: '02', unit: '', summary: 'Capítulo vacío', prices: [0], chapter: true, breakdown: [] },
      '01.01': {
        code: '01.01',
        aliases: ['ALT01'],
        unit: 'm²',
        summary: 'Muro con fórmula',
        text: 'Línea 1\r\nLínea 2',
        prices: [30, 31.5],
        dates: ['30122026', '15012027'],
        type: '0',
        breakdown: [
          { code: 'M01', factor: 1, yield: 1.05, percentCodes: ['%A', '%B'] },
          { code: '%A', factor: 1, yield: 0.03 }
        ]
      },
      '01.02': {
        code: '01.02',
        unit: 'm',
        summary: 'Partida sin líneas de medición',
        prices: [12.345],
        breakdown: []
      },
      M01: { code: 'M01', unit: 'u', summary: 'Bloque', prices: [1.25], type: '3', breakdown: [] },
      '%A': { code: '%A', unit: '%', summary: 'Indirectos', prices: [0], type: '0', breakdown: [] }
    }
  };

  const out = writeBc3(budget);
  assert.deepEqual(out.warnings, []);
  const reRead = parseBc3(out.bytes);
  assert.deepEqual(reRead.warnings.map((w) => w.kind), ['unusedRecords']);
  assert.deepEqual(reRead.budget, budget);
});

test('repeated chapter codes, prototype-named codes, no-currency budgets and missing concepts round-trip cleanly', () => {
  const repeatedSrc =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\\\|\r\n' +
    '~C|R##||Root|0|\r\n' +
    '~D|R##|1#\\1\\1\\1#\\1\\1\\|\r\n' +
    '~C|1#||Chapter One|0|\r\n' +
    '~D|1#|A\\1\\1\\|\r\n' +
    '~M|1#\\A|1\\1\\|1|||\r\n' +
    '~C|1#||Chapter Two|0|\r\n' +
    '~D|1#|A\\1\\5\\|\r\n' +
    '~M|1#\\A|2\\1\\|5|||\r\n' +
    '~C|A|m|Partida A|10|\r\n';
  const rep1 = parseBc3(latin(repeatedSrc));
  assert.equal(rep1.budget.currency, '');
  const repOut = writeBc3(rep1.budget);
  assert.deepEqual(repOut.warnings, []);
  const rep2 = parseBc3(repOut.bytes);
  assert.deepEqual(rep2.budget, rep1.budget);

  // Prototype-polluting code names + missing concept stay safe and lossless.
  const protoSrc =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\r\n' +
    '~C|R##||Root|0|\r\n' +
    '~D|R##|__proto__\\1\\2\\constructor\\1\\3\\|\r\n' +
    '~C|__proto__|m|Proto item|4.5|\r\n';
  const proto1 = parseBc3(latin(protoSrc));
  const protoOut = writeBc3(proto1.budget);
  const proto2 = parseBc3(protoOut.bytes);
  assert.equal(conceptOf(proto2.budget, '__proto__').summary, 'Proto item');
  assert.equal(conceptOf(proto2.budget, 'constructor').missing, true);
  assert.deepEqual(proto2.budget.root.children.map((c) => [c.code, c.quantity]), [['__proto__', 2], ['constructor', 3]]);

  // Same item repeated in the same chapter and across chapters keeps separate measurements and GUIDs.
  const sameItemSrc =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\-2\\-3\\-3\\2\\EUR\\|\r\n' +
    '~C|R##||Root|0|\r\n' +
    '~D|R##|1#\\1\\1\\2#\\1\\1\\|\r\n' +
    '~C|1#||PB|0|\r\n' +
    '~D|1#|P1\\1\\2\\P1\\1\\3\\|\r\n' +
    `~M|1#\\P1|1\\1\\|2|\\Primero#${GUID1}\\1\\2\\\\\\||\r\n` +
    `~M|1#\\P1|1\\2\\|3|\\Segundo#${GUID2}\\1\\3\\\\\\||\r\n` +
    '~C|2#||P1|0|\r\n' +
    '~D|2#|P1\\1\\4\\|\r\n' +
    '~M|2#\\P1|2\\1\\|4|\\Tercero\\1\\4\\\\\\||\r\n' +
    '~C|P1|m|Partida repetida|10.0000001|\r\n';
  const same1 = parseBc3(latin(sameItemSrc));
  const sameOut = writeBc3(same1.budget);
  assert.deepEqual(sameOut.warnings, []);
  const same2 = parseBc3(sameOut.bytes);
  assert.deepEqual(same2.budget, same1.budget);

  // Synthetic no-root budget (root.code === '') writes a valid ## root and preserves all items.
  const loose1 = parseBc3(latin('~V|x|FIEBDC-3/2024|t||ANSI|\r\n~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|\r\n~C|A|m|Loose|5|\r\n~M|A||4|\\x\\1\\4\\\\\\|\r\n'));
  const looseOut = writeBc3(loose1.budget);
  assert.deepEqual(looseOut.warnings, []);
  const loose2 = parseBc3(looseOut.bytes);
  assert.deepEqual(loose2.budget, loose1.budget);
  assert.deepEqual(loose2.warnings, []);
});

test('items with non-unit factor (e.g. RegistroK_ejemplo 1.02 waste factor) round-trip with identical amounts', () => {
  const strips = [3.255, 4.75, 6.25, 4.555, 1.75];
  const line = (v, height = '') => `\\\\${v}\\1.1\\.9\\${height}\\`;
  const lines = [...strips.map((v) => line(v)), ...strips.map((v, i) => line(v, [4, 5, 3, 2, 6][i]))].join('');
  const src =
    '~V|x|FIEBDC-3/2024|t||ANSI|\r\n' +
    '~K||4.5\\6\\13\\12\\0|3\\2\\\\2\\3\\\\2\\4\\5\\3\\3\\4\\4\\3\\EUR\\|\r\n' +
    '~C|01##||Root|5919.43|\r\n' +
    '~D|01##|01.02#\\\\1.000\\|\r\n' +
    '~C|01.02#||Est|5919.43|\r\n' +
    '~D|01.02#|E305I020\\1.02\\94.7332\\|\r\n' +
    `~M|01.02#\\E305I020|1\\1\\|94.7332|${lines}||\r\n` +
    '~C|E305I020|M3|Hormigón|58.6179|\r\n';
  const first = parseBc3(latin(src));
  assert.deepEqual(first.warnings, []);
  const amt1 = budgetAmounts(first.budget);

  const written = writeBc3(first.budget);
  assert.deepEqual(written.warnings, []);
  const second = parseBc3(written.bytes);
  assert.deepEqual(second.warnings, []);
  assert.deepEqual(second.budget, first.budget);
  assert.deepEqual(budgetAmounts(second.budget), amt1);
});

test('sanitization replaces reserved delimiters (~, |, \\, # in comments) and warns on codes > 20 chars', () => {
  const budget = {
    kind: 'budget',
    header: { owner: 'A|B', version: 'FIEBDC-3/2024', date: '', program: 'Test~1', title: 'T\\1', priceLabels: [], comment: '', baseUrl: '' },
    currency: 'EUR',
    rates: { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 0 },
    decimals: { ...DEFAULT_DECIMALS },
    bimFiles: [],
    rawRecords: [],
    root: {
      id: '',
      concept: 'R',
      code: 'R',
      chapter: true,
      quantity: 1,
      lines: [],
      children: [
        {
          id: 'CODE_THAT_IS_OVER_20_CHARS',
          concept: 'CODE_THAT_IS_OVER_20_CHARS',
          code: 'CODE_THAT_IS_OVER_20_CHARS',
          chapter: false,
          quantity: 2,
          children: [],
          lines: [
            { kind: 'normal', comment: 'Muro #3 | fachada ~ norte\\sur', guids: [GUID1], dims: [1, 2, null, null] }
          ]
        }
      ]
    },
    concepts: {
      R: { code: 'R', unit: '', summary: 'Raíz', prices: [0], chapter: true, breakdown: [] },
      CODE_THAT_IS_OVER_20_CHARS: {
        code: 'CODE_THAT_IS_OVER_20_CHARS',
        unit: 'm²',
        summary: 'Resumen con | y ~ y \\',
        text: 'Texto con | barra\r\ny salto conservado',
        prices: [10],
        breakdown: []
      }
    }
  };

  const out = writeBc3(budget);
  const kinds = new Set(out.warnings.map((w) => w.kind));
  assert.ok(kinds.has('sanitizedText'));
  assert.ok(kinds.has('longCode'));

  // Written file still parses cleanly with GUID intact and multiline text preserved!
  const reRead = parseBc3(out.bytes);
  const [item] = reRead.budget.root.children;
  assert.equal(item.code, 'CODE_THAT_IS_OVER_20_CHARS');
  assert.equal(item.quantity, 2);
  assert.deepEqual(item.lines[0].guids, [GUID1]);
  assert.ok(!item.lines[0].comment.includes('#'));
  assert.ok(!item.lines[0].comment.includes('|'));
  assert.ok(!item.lines[0].comment.includes('~'));
  assert.ok(!item.lines[0].comment.includes('\\'));
  assert.match(conceptOf(reRead.budget, item.concept).text, /Texto con \/ barra\r?\ny salto conservado/);
});

test('large budget (10,000 items) writes and re-reads iteratively without stack overflow', () => {
  const n = 10_000;
  const concepts = {
    R: { code: 'R', unit: '', summary: 'Grande', prices: [n], chapter: true, breakdown: [] },
    C1: { code: 'C1', unit: '', summary: 'Capítulo', prices: [n], chapter: true, breakdown: [] }
  };
  const children = [];
  for (let i = 0; i < n; i++) {
    const code = `P${i}`;
    concepts[code] = { code, unit: 'u', summary: `Partida ${i}`, prices: [1], breakdown: [] };
    children.push({
      id: `C1/${code}`,
      concept: code,
      code,
      chapter: false,
      quantity: 1,
      children: [],
      lines: [{ kind: 'normal', comment: `Elem ${i}`, guids: [], dims: [1, null, null, null] }]
    });
  }
  const budget = {
    kind: 'budget',
    header: { owner: '', version: 'FIEBDC-3/2024', date: '', program: 't228', title: '', priceLabels: [], comment: '', baseUrl: '' },
    currency: 'EUR',
    rates: { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 0 },
    decimals: { ...DEFAULT_DECIMALS },
    bimFiles: [],
    rawRecords: [],
    root: {
      id: '',
      concept: 'R',
      code: 'R',
      chapter: true,
      quantity: 1,
      lines: [],
      children: [{ id: 'C1', concept: 'C1', code: 'C1', chapter: true, quantity: 1, lines: [], children }]
    },
    concepts
  };

  const t0 = performance.now();
  const out = writeBc3(budget);
  const reRead = parseBc3(out.bytes);
  const elapsed = performance.now() - t0;
  assert.equal(flat(reRead.budget.root).filter((i) => !i.chapter).length, n);
  assert.ok(elapsed < 10_000, `round-trip took ${elapsed.toFixed(0)} ms`);
});

const REAL = path.join(TEST, 'models/bc3');
if (existsSync(REAL)) {
  test('real files in test/models/bc3: read -> write -> read preserves tree, quantities, GUIDs and rawRecords', () => {
    for (const name of readdirSync(REAL).filter((f) => f.endsWith('.bc3'))) {
      const first = parseBc3(bytesOf(path.join(REAL, name)));
      const written = writeBc3(first.budget, { charset: first.charset });
      const second = parseBc3(written.bytes, first.charset);
      assert.equal(second.budget.rawRecords.length, first.budget.rawRecords.length, `${name}: rawRecords`);
      const items1 = flat(first.budget.root).filter((i) => !i.chapter);
      const items2 = flat(second.budget.root).filter((i) => !i.chapter);
      assert.equal(items2.length, items1.length, `${name}: item count`);
      for (let i = 0; i < items1.length; i++) {
        assert.equal(items2[i].id, items1[i].id, `${name}: item id`);
        assert.ok(Math.abs(items2[i].quantity - items1[i].quantity) <= 1e-6, `${name}: ${items1[i].id} qty`);
        assert.deepEqual(
          items2[i].lines.flatMap((l) => l.guids),
          items1[i].lines.flatMap((l) => l.guids),
          `${name}: ${items1[i].id} guids`
        );
      }
    }
  });
} else {
  console.log('  --  real files: none in test/models/bc3, not checked');
}

console.log(`t228: ${passed} passed`);
