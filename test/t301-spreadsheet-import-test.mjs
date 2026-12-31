// Spreadsheet budget import (A5): .xlsx and .csv/.tsv parsing, header & column auto-detection,
// inline chapters & nested subchapters, flat-table chapter column, skipped subtotal/total rows,
// European/US numbers & accounting negatives, Windows-1252 & UTF-8 BOM & quoted multiline CSV,
// money/data warnings (bad numbers, amount mismatch, inferred price, duplicate codes, BC3 chars),
// BIM GUID preservation, BC3 write+read round-trip money fidelity, and 5,000-row performance.
// Run: node --experimental-strip-types test/t301-spreadsheet-import-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { writeXlsxWorkbook } = await import('../src/domain/spreadsheet/xlsxWriter.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const {
  buildBudgetFromSpreadsheet,
  defaultImportRates,
  detectHeaderAndMapping,
  parseSpreadsheetNumber,
  readSpreadsheetSource
} = await import('../src/domain/cost/spreadsheetBudget.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const utf8 = (text) => new TextEncoder().encode(text);

await test('XLSX multi-sheet import selects budget sheet, detects headers, skips totals, and round-trips through BC3', async () => {
  const xlsxBytes = await writeXlsxWorkbook([
    {
      name: 'Portada',
      headers: ['Proyecto', 'Fecha'],
      rows: [['Edificio Galicia', '2026-12-31']]
    },
    {
      name: 'Presupuesto',
      headers: ['PROYECTO DE EJECUCIÓN', '', '', '', '', '', ''],
      rows: [
        ['', '', '', '', '', '', ''],
        ['Código', 'Ud.', 'Resumen', 'Texto largo', 'Medición', 'Precio', 'Importe'],
        ['01', '', 'Cimentación', '', '', '', ''],
        ['01.01', '', 'Zapatas', '', '', '', ''],
        ['01.01.01', 'm3', 'Hormigón HA-25', 'Hormigón armado en zapatas.', 12.5, 110.2, 1377.5],
        ['01.01.02', 'kg', 'Acero B500S', 'Armadura corrugada.', 450, 1.85, 832.5],
        ['', '', 'Total capítulo 01', '', '', '', 2210],
        ['02', '', 'Albañilería', '', '', '', ''],
        ['02.01', 'm2', 'Tabique ladrillo', '', 80, 24.5, 1960],
        ['', '', 'Total PEM', '', '', '', 4170]
      ]
    }
  ]);

  const sheet = await readSpreadsheetSource(xlsxBytes, 'obra.xlsx');
  assert.equal(sheet.format, 'xlsx');
  assert.equal(sheet.sheetName, 'Presupuesto');
  assert.deepEqual(sheet.sheetNames, ['Portada', 'Presupuesto']);

  const detected = detectHeaderAndMapping(sheet);
  assert.equal(detected.headerRow, 3);
  assert.equal(detected.mapping[0], 'code');
  assert.equal(detected.mapping[1], 'unit');
  assert.equal(detected.mapping[2], 'summary');
  assert.equal(detected.mapping[3], 'text');
  assert.equal(detected.mapping[4], 'quantity');
  assert.equal(detected.mapping[5], 'price');
  assert.equal(detected.mapping[6], 'amount');

  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'auto',
    title: 'Edificio Galicia',
    currency: 'EUR',
    rates: defaultImportRates()
  });

  // 2 top-level chapters (01, 02) + 1 subchapter (01.01) = 3 chapters; 3 items; 2 skipped total rows
  assert.equal(preview.stats.chapters, 3);
  assert.equal(preview.stats.items, 3);
  assert.equal(preview.stats.skippedTotals, 2);
  assert.equal(preview.amounts.pem, 4170);
  // Check nested subchapter 01 -> 01.01
  assert.equal(preview.budget.root.children.length, 2);
  assert.equal(preview.budget.root.children[0].code, '01');
  assert.equal(preview.budget.root.children[0].children[0].code, '01.01');
  assert.equal(preview.budget.root.children[0].children[0].chapter, true);

  // Round-trip through writeBc3 -> readBudget: PEM and Total must match to the cent!
  const { bytes } = writeBc3(preview.budget, { charset: 'UTF-8' });
  const reread = readBudget(bytes);
  assert.ok(reread.ok, 'BC3 written from spreadsheet must parse cleanly');
  assert.equal(reread.value.amounts.pem, preview.amounts.pem);
  assert.equal(reread.value.amounts.total, preview.amounts.total);
  assert.equal(reread.value.budget.concepts['01.01.01']?.text, 'Hormigón armado en zapatas.');
});

await test('CSV with semicolon, UTF-8 BOM, quoted multiline text, and European numbers imports accurately', async () => {
  const csv =
    '\uFEFFCódigo;Ud.;Descripción;Texto largo;Cantidad;Precio unitario\r\n' +
    'C01;;Cimentación y saneamiento;;;\r\n' +
    'P01;m3;"Hormigón ""HA-25""";"Primera línea\r\nSegunda línea con; punto y coma";1.250,50;98,40 €\r\n' +
    'P02;u;Deducción partidas;;1;(150,00)\r\n';
  const sheet = await readSpreadsheetSource(utf8(csv), 'presupuesto.csv');
  assert.equal(sheet.format, 'csv');
  assert.equal(sheet.detectedDelimiter, ';');
  const detected = detectHeaderAndMapping(sheet);
  assert.equal(detected.headerRow, 1);

  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'comma',
    title: 'Obra CSV',
    currency: 'EUR',
    rates: { indirect: 0, overhead: 0, profit: 0, discount: 0, vat: 21 }
  });

  // 1250.5 * 98.4 = 123049.20; 1 * (-150) = -150; PEM = 122899.20
  assert.equal(preview.amounts.pem, 122899.2);
  assert.equal(preview.stats.negativeItems, 1);
  assert.equal(preview.budget.concepts['P01'].summary, 'Hormigón "HA-25"');
  assert.ok(preview.budget.concepts['P01'].text?.includes('Segunda línea con; punto y coma'));
});

await test('Windows-1252 CSV decodes accents without replacement characters', async () => {
  // Encode "Código;Ud.;Resumen;Medición;Precio\n01;;Albañilería;;\nP01;m2;Tabiquería;10;20\n" in Latin-1/Windows-1252
  const str = 'Código;Ud.;Resumen;Medición;Precio\n01;;Albañilería;;\nP01;m2;Tabiquería;10;20\n';
  const bytes = Uint8Array.from([...str].map((ch) => ch.charCodeAt(0)));
  const sheet = await readSpreadsheetSource(bytes, 'latin.csv');
  const detected = detectHeaderAndMapping(sheet);
  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'auto',
    title: 'Latin',
    currency: 'EUR',
    rates: defaultImportRates()
  });
  assert.equal(preview.budget.concepts['01'].summary, 'Albañilería');
  assert.equal(preview.budget.concepts['P01'].summary, 'Tabiquería');
  assert.equal(preview.amounts.pem, 200);
});

await test('flat-table CSV with Chapter column and BIM GUID preserves links through BC3 round-trip', async () => {
  const csv = [
    'Capítulo,Código,Ud.,Resumen,Medición,Precio,GUID',
    '01 Cimentación,P01,m3,Zapata,5,100,0123456789ABCDEFGHIJKL',
    '01 Cimentación,P02,m2,Encofrado,20,25,ABCDEFGHIJKLMNOPQRSTUV',
    '02 Estructura,P03,kg,Acero,100,2,ZZZZZZZZZZZZZZZZZZZZZZ'
  ].join('\n');
  const sheet = await readSpreadsheetSource(utf8(csv), 'flat.csv');
  assert.equal(sheet.detectedDelimiter, ',');
  const detected = detectHeaderAndMapping(sheet);
  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'dot',
    title: 'Flat BIM',
    currency: 'EUR',
    rates: defaultImportRates()
  });
  assert.equal(preview.stats.chapters, 2);
  assert.equal(preview.stats.items, 3);
  assert.equal(preview.amounts.pem, 1200);

  const { bytes } = writeBc3(preview.budget, { charset: 'UTF-8' });
  const reread = readBudget(bytes);
  assert.ok(reread.ok);
  assert.equal(reread.value.amounts.pem, 1200);
  const p01 = reread.value.budget.root.children[0].children[0];
  assert.deepEqual(p01.lines[0]?.guids, ['0123456789ABCDEFGHIJKL']);
});

await test('decimal mode disambiguates 1.250 and 1,250 and handles accounting negatives', () => {
  assert.equal(parseSpreadsheetNumber('1.250', 'comma'), 1250);
  assert.equal(parseSpreadsheetNumber('1.250', 'dot'), 1.25);
  assert.equal(parseSpreadsheetNumber('1,250', 'dot'), 1250);
  assert.equal(parseSpreadsheetNumber('1,250', 'comma'), 1.25);
  assert.equal(parseSpreadsheetNumber('1.234,56 €', 'auto'), 1234.56);
  assert.equal(parseSpreadsheetNumber('1,234.56 USD', 'auto'), 1234.56);
  assert.equal(parseSpreadsheetNumber('(45,25)', 'auto'), -45.25);
  assert.equal(parseSpreadsheetNumber('abc', 'auto'), null);
});

await test('money and data edge cases emit warnings without losing prices or producing NaN', () => {
  const csv = [
    'Código;Ud.;Resumen;Medición;Precio;Importe',
    '01;;Capítulo único;;;',
    'P01;m2;Misma partida;10;20;200',
    'P01;m2;Misma partida con otro precio;5;35;175', // duplicate code, different price -> must rename!
    '%BAD~|CODE#LONG1234567890;u;Código raro;2;50;999', // reserved chars + >20 chars + amount mismatch (100 vs 999)
    ';u;Sin código;4;;120', // missing code + missing price -> generatedCode + inferredPrice (30)
    'P_ERR;u;Números malos;N/A;??;0' // badQuantity + badPrice -> 0, no NaN
  ].join('\n');

  const sheet = {
    format: 'csv',
    sheetName: 'err.csv',
    sheetNames: ['err.csv'],
    detectedDelimiter: ';',
    columnCount: 6,
    columnLetters: ['A', 'B', 'C', 'D', 'E', 'F'],
    rows: csv.split('\n').map((line, i) => ({ rowNumber: i + 1, cells: line.split(';') }))
  };
  const detected = detectHeaderAndMapping(sheet);
  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'comma',
    title: 'Edge cases',
    currency: 'EUR',
    rates: defaultImportRates()
  });

  const warnKinds = new Set(preview.warnings.map((w) => w.kind));
  assert.ok(warnKinds.has('duplicateCodeRenamed'));
  assert.ok(warnKinds.has('codeAdjusted'));
  assert.ok(warnKinds.has('amountMismatch'));
  assert.ok(warnKinds.has('generatedCode'));
  assert.ok(warnKinds.has('inferredPrice'));
  assert.ok(warnKinds.has('badQuantity'));
  assert.ok(warnKinds.has('badPrice'));

  // Exact PEM: 200 + 175 + 100 + 120 + 0 = 595 (second P01 kept its price 35, not overwritten by 20!)
  assert.equal(preview.amounts.pem, 595);

  // Round-trip through writeBc3 -> readBudget preserves exact 595
  const { bytes } = writeBc3(preview.budget, { charset: 'UTF-8' });
  const reread = readBudget(bytes);
  assert.ok(reread.ok);
  assert.equal(reread.value.amounts.pem, 595);
});

await test('5,000-row spreadsheet imports fast and accurately', async () => {
  const lines = ['Capítulo;Código;Ud.;Resumen;Medición;Precio'];
  for (let i = 1; i <= 5000; i++) {
    const ch = `C${String(((i - 1) % 20) + 1).padStart(2, '0')} Capítulo ${((i - 1) % 20) + 1}`;
    lines.push(`${ch};P${i};u;Partida ${i};2;10`);
  }
  const sheet = await readSpreadsheetSource(utf8(lines.join('\n')), 'big.csv');
  const detected = detectHeaderAndMapping(sheet);
  const t0 = performance.now();
  const preview = buildBudgetFromSpreadsheet(sheet, {
    headerRow: detected.headerRow,
    mapping: detected.mapping,
    decimalMode: 'auto',
    title: 'Big',
    currency: 'EUR',
    rates: defaultImportRates()
  });
  const elapsed = performance.now() - t0;
  assert.equal(preview.stats.items, 5000);
  assert.equal(preview.amounts.pem, 100000);
  assert.ok(elapsed < 1000, `expected <1000ms for 5k rows, got ${elapsed.toFixed(1)}ms`);
});

console.log(`PASS t301-spreadsheet-import (${passed} tests)`);
