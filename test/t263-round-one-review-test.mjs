// What the review of A1, A5 and A6 found: money that a spreadsheet lost or multiplied, and report templates.
// Run: node --experimental-strip-types test/t263-round-one-review-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const S = await import('../src/domain/cost/spreadsheetBudget.ts');
const { writeXlsxWorkbook } = await import('../src/domain/spreadsheet/xlsxWriter.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { createDefaultReportTemplate } = await import('../src/domain/cost/reportTemplates.ts');
const T = await import('../src/infrastructure/cost/reportTemplateStorage.ts');

let [passed, failed] = [0, 0];
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`  FAIL  ${name}: ${err.message.split('\n').slice(0, 6).join(' ')}`);
  }
}

const build = (sheet, decimalMode = 'auto') => {
  const { headerRow, mapping } = S.detectHeaderAndMapping(sheet);
  return S.buildBudgetFromSpreadsheet(sheet, { headerRow, mapping, decimalMode, title: 'Obra', currency: 'EUR', rates: S.defaultImportRates() });
};
const csv = async (lines, mode) => build(await S.readSpreadsheetSource(new TextEncoder().encode(lines.join('\r\n')), 'a.csv'), mode);
const xlsx = async ([headers, ...rows], mode) => build(await S.readSpreadsheetSource(await writeXlsxWorkbook([{ name: 'P', headers, rows }]), 'a.xlsx'), mode);
const HEAD = 'Código;Ud.;Resumen;Medición;Precio;Importe';
const chapters = (r) => r.budget.root.children.map((c) => [r.budget.concepts[c.concept].summary, c.children.length]);
const kinds = (r) => r.warnings.map((w) => w.kind);

await test('chapters whose name begins like a total are chapters', async () => {
  const names = ['Baja tensión', 'Bajantes', 'Resumen de calidad', 'Ivatex', 'Sumideros', 'Gastos generales de obra'];
  const r = await csv([HEAD, ...names.flatMap((n, i) => [`0${i + 1};;${n};;;`, `0${i + 1}.01;u;Algo;1;10;10`])]);
  assert.deepEqual(chapters(r), names.map((n) => [n, 1]));
  assert.deepEqual(kinds(r), []);
});

await test('the totals of a sheet are still left out', async () => {
  const totals = ['Total capítulo 01', 'TOTAL', 'Subtotal', 'Suma y sigue', 'PEM', 'IVA 21%', '21 % IVA', 'Baja', 'Baja de licitación (5 %)', 'Gastos generales 13 %', 'Beneficio industrial (6%)', 'Presupuesto de ejecución material', 'Presupuesto de ejecución por contrata'];
  const r = await csv([HEAD, '01;;C;;;', '01.01;u;Algo;1;10;10', ...totals.map((n) => `;;${n};;;10`)]);
  assert.deepEqual(chapters(r), [['C', 1]]);
  assert.equal(r.stats.skippedTotals, totals.length);
  assert.equal(r.amounts.pem, 10);
});

await test('1,250 is what the rest of the file says', async () => {
  const one = async (cell, ...others) => (await csv(['Código;Ud.;Resumen;Medición;Precio', '01;;C;;', `01.01;m3;H;${cell};100`, ...others])).rows.find((r) => r.kind === 'item').quantity;
  assert.equal(await one('1,250'), 1.25);
  assert.equal(await one('1,250', '01.02;m;T;2,5;3,75'), 1.25);
  assert.equal(await one('1.250', '01.02;m;T;2,5;3,75'), 1250);
  assert.equal(await one('1.250', '01.02;m;T;2.5;3.75'), 1.25);
  assert.equal(await one('1,250', '01.02;m;T;2.5;3.75'), 1250);
  const english = await csv(['Code,Unit,Description,Quantity,Price', '01,,C,,', '01.01,m3,H,1.125,100']);
  assert.equal(english.amounts.pem, 112.5);
});

await test('a number of a workbook has a point for its decimals, whatever is chosen', async () => {
  const rows = [['Código', 'Ud.', 'Resumen', 'Medición', 'Precio'], ['01', '', 'C', '', ''], ['01.01', 'm3', 'H', 1.125, 100]];
  for (const mode of ['auto', 'comma', 'dot']) assert.equal((await xlsx(rows, mode)).amounts.pem, 112.5, mode);
});

await test('a lump sum with only its amount is one unit of that price, and says so', async () => {
  const r = await csv([HEAD, '01;;Varios;;;3.005,00', '01.01;;Partida alzada;;;3.000,00', '01.02;m;Tubo;1;5;5', '02;;Otros;;;700', '02.01;PA;Alzada;;;700']);
  assert.deepEqual(chapters(r), [['Varios', 2], ['Otros', 1]]);
  assert.equal(r.amounts.pem, 3705);
  assert.deepEqual(kinds(r), ['inferredPrice', 'inferredPrice']);
});

await test('a subchapter with its amount is still a chapter', async () => {
  const r = await csv([HEAD, '01;;C;;;30', '01.01;;Zapatas;;;10', '01.01.01;u;a;1;10;10', '01.02;;Vigas;;;20', 'E04AB;u;b;1;20;20']);
  assert.equal(r.amounts.pem, 30);
  assert.equal(r.stats.chapters, 3);
  assert.deepEqual(kinds(r), []);
});

await test('a chapter or a total of the sheet that does not come to the same is told', async () => {
  const wrong = await csv([HEAD, '01;;C;;;900', '01.01;u;a;1;10;10', ';;TOTAL PEM;;;5.000,00']);
  assert.deepEqual(wrong.warnings.filter((w) => w.kind === 'amountMismatch').map((w) => [w.rowNumber, w.expected, w.actual]), [[2, 10, 900], [4, 10, 5000]]);
  const right = await csv([HEAD, '01;;C;;;10', '01.01;u;a;1;10;10', ';;Total;;;10', '02;;D;;;5', '02.01;u;b;1;5;5', ';;Total;;;5', ';;Total presupuesto;;;15']);
  assert.equal(kinds(right).includes('amountMismatch'), false);
});

await test('20,000 items in one chapter do not take seconds', async () => {
  const lines = [HEAD, '01;;C;;;', ...Array.from({ length: 20000 }, (_, i) => `01.${i};u;x${i};1;2;2`)];
  const sheet = await S.readSpreadsheetSource(new TextEncoder().encode(lines.join('\n')), 'a.csv');
  // The best of three: the computer may be busy with something else.
  let ms = Infinity;
  for (let i = 0; i < 3 && ms >= 900; i++) {
    const start = performance.now();
    assert.equal(build(sheet).amounts.pem, 40000);
    ms = Math.min(ms, performance.now() - start);
  }
  assert.ok(ms < 900, `${ms} ms`);
});

const report = (template, title = 'Obra') => {
  const budget = { ...sheetBudget, header: { ...sheetBudget.header, title } };
  return budgetReportToSvgPages(budget, budgetAmounts(budget), { kind: 'budget', paper: 'A4', orientation: 'portrait', locale: 'es-ES', template: createDefaultReportTemplate(template) }).pages.join('');
};
const sheetBudget = (await csv([HEAD, '01;;C;;;', '01.01;u;a;1;10;10'])).budget;

await test('the footer has the name of the project as it is', () => {
  assert.ok(report({ footer: { left: 'x {project} y', right: '' } }, "Nave $& $' 3").includes('x Nave $&amp; $&apos; 3 y') || report({ footer: { left: 'x {project} y', right: '' } }, "Nave $& $' 3").includes("x Nave $&amp; $' 3 y") || report({ footer: { left: 'x {project} y', right: '' } }, "Nave $& $' 3").includes('x Nave $&amp; $&#39; 3 y'));
});

await test('the headings are read over a light colour', () => {
  const ink = (accentColor) => /<text[^>]*fill="([^"]+)"[^>]*>Cód/.exec(report({ accentColor }))?.[1];
  assert.equal(ink('#ffff66'), '#0f172a');
  assert.equal(ink('#1e3a8a'), '#ffffff');
});

await test('templates saved from another window are not lost', () => {
  const values = new Map();
  const storage = { getItem: (k) => values.get(k) ?? null, setItem: (k, v) => void values.set(k, v) };
  const tpl = (id) => createDefaultReportTemplate({ id, name: id });
  T.saveReportTemplates([tpl('a')], 'a', storage);
  // Both windows opened with `a`. One adds `b`, and then the other `c`.
  T.changeReportTemplates((list) => [...list, tpl('b')], 'b', [tpl('a')], storage);
  const last = T.changeReportTemplates((list) => [...list, tpl('c')], 'c', [tpl('a')], storage);
  assert.deepEqual(last.templates.map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(T.loadReportTemplates(storage).templates.map((x) => x.id), ['a', 'b', 'c']);
  // With nowhere to store them, the ones of this window go on.
  const none = T.changeReportTemplates((list) => [...list, tpl('c')], 'c', [tpl('a')], null);
  assert.deepEqual([none.templates.map((x) => x.id), none.result.ok], [['a', 'c'], false]);
});

console.log(`t263: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
