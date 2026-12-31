// Unit tests for C1 (Technical Specifications / Pliego de condiciones: BC3 ~L/~Q/~J records,
// chapter/item/resource/bank assembly, PDF/HTML/Markdown export) and Round 3 B1 Change Orders reports (PDF & Excel).
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { isBc3SpecRecord, parseBc3Specs, specsForConcept } = await import('../src/domain/cost/bc3Specs.ts');
const {
  buildSpecifications,
  specificationsToHtml,
  specificationsToMarkdown
} = await import('../src/domain/cost/specifications.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const { inspectPdf } = await import('../src/ui/viewer/svgToPdf.ts');
const { listWorkbookSheets, readXlsxRowsByColumnLetters } = await import('../src/domain/spreadsheet/xlsxReader.ts');

const enc = new TextEncoder();
const mustRead = (text) => {
  const r = readBudget(typeof text === 'string' ? enc.encode(text) : text);
  assert.equal(r.ok, true);
  return r.value;
};

const BUDGET_WITH_SPECS_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C1|0|',
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|',
  '~C|C01#||Cimentación|0|',
  '~T|C01#|Condiciones generales del capítulo de cimentación según Código Estructural.|',
  '~D|C01#|P01\\1\\10\\P02\\1\\20\\|',
  '~C|P01|m3|Hormigón armado en zapatas|140.00|',
  '~T|P01|Hormigón HA-25/B/20/IIa vertido con cubilote y vibrado mecánico.|',
  '~D|P01|MAT_H\\1\\1.05\\MO_H\\1\\0.60\\|',
  '~C|MAT_H|m3|Hormigón preparado HA-25|85.00||3|',
  '~T|MAT_H|Suministro de hormigón en central con distintivo de calidad.|',
  '~C|MO_H|h|Oficial albañilería|24.00||1|',
  '~C|P02|m2|Encofrado perdido|28.00|',
  '~C|C02#||Acabados|0|',
  '~D|C02#|P03\\1\\15\\|',
  '~C|P03|m2|Pintura sin texto local|12.00|',
  '~L||01\\Materiales\\02\\Ejecución\\03\\Medición y abono\\|',
  '~L|P01|01\\Cemento CEM II/A-L 42,5 R.\\02\\Curado mínimo de 7 días.\\|',
  '~Q|P01\\P02\\|03\\PL_HORM\\*;\\|',
  '~J|PL_HORM|Se medirá el volumen teórico según planos de proyecto.||'
].join('\r\n');

const BANK_WITH_SPECS_BC3 = [
  '~V|VisorGuBIMGal Bank|FIEBDC-3/2020|b||UTF-8||1|',
  '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|B##||Banco C1|0|',
  '~D|B##|P02\\1\\1\\P03\\1\\1\\|',
  '~C|P02|m2|Encofrado perdido banco|30.00|',
  '~T|P02|Encofrado perdido de ladrillo cerámico hueco doble recibido con mortero M-5.|',
  '~C|P03|m2|Pintura plástica banco|14.00|',
  '~L||02\\Ejecución\\|',
  '~L|P03|02\\Aplicación en dos manos sobre paramento seco e imprimado.\\|'
].join('\r\n');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

console.log('t307 specifications (C1) & change orders reports (B1)');

await test('reads BC3 ~L, ~Q and ~J specification records without unusedRecords warning and preserves them on writeBc3', () => {
  assert.equal(isBc3SpecRecord('L'), true);
  assert.equal(isBc3SpecRecord('Q'), true);
  assert.equal(isBc3SpecRecord('J'), true);
  assert.equal(isBc3SpecRecord('X'), false);

  const first = parseBc3(enc.encode(BUDGET_WITH_SPECS_BC3));
  assert.equal(first.warnings.some((w) => w.kind === 'unusedRecords'), false);

  const parsed = parseBc3Specs(first.budget.rawRecords);
  assert.equal(parsed.sectionTitles.get('01'), 'Materiales');
  assert.equal(parsed.sectionTitles.get('03'), 'Medición y abono');

  const p01Clauses = specsForConcept(first.budget, 'P01');
  assert.equal(p01Clauses.length, 3); // 2 direct ~L + 1 linked via ~Q -> ~J
  assert.equal(p01Clauses[0].sectionTitle, 'Materiales');
  assert.equal(p01Clauses[2].sectionTitle, 'Medición y abono');

  const p02Clauses = specsForConcept(first.budget, 'P02');
  assert.equal(p02Clauses.length, 1);

  // Round-trip through writeBc3 preserves rawRecords verbatim
  const written = writeBc3(first.budget);
  const second = parseBc3(written.bytes);
  assert.equal(second.warnings.some((w) => w.kind === 'unusedRecords'), false);
  assert.deepEqual(second.budget.rawRecords, first.budget.rawRecords);
});

await test('assembles Pliego de Condiciones from chapters, items, ~L/~Q/~J, breakdown resources and open price banks', () => {
  const read = mustRead(BUDGET_WITH_SPECS_BC3);
  const bankRead = mustRead(BANK_WITH_SPECS_BC3);

  // Without banks: P03 has no text and no clauses -> missingSpecs === 1
  const withoutBank = buildSpecifications(read.budget, { includeResources: true, locale: 'es' });
  assert.equal(withoutBank.stats.chapterCount, 2);
  assert.equal(withoutBank.stats.itemCount, 3);
  assert.equal(withoutBank.stats.itemsMissingSpecs, 1);
  assert.deepEqual(withoutBank.missingCodes, ['P03']);
  assert.equal(withoutBank.resources.length, 1); // MAT_H has long text

  // With open price bank: P02 gets missing longText from bank, P03 gets ~L clause from bank -> 0 missing!
  const withBank = buildSpecifications(read.budget, {
    banks: [{ name: 'banco-c1.bc3', budget: bankRead.budget }],
    includeResources: true,
    locale: 'es'
  });
  assert.equal(withBank.stats.itemsMissingSpecs, 0);
  assert.equal(withBank.stats.enrichedFromBanks, 2);

  const c01 = withBank.chapters[0];
  assert.match(c01.longText, /Código Estructural/);
  const p02 = c01.items.find((i) => i.code === 'P02');
  assert.equal(p02?.longTextSource, 'bank');
  assert.equal(p02?.longTextBankName, 'banco-c1.bc3');

  const p03 = withBank.chapters[1].items.find((i) => i.code === 'P03');
  assert.equal(p03?.clauses.length, 1);
  assert.equal(p03?.clauses[0].source, 'bank-bc3');

  // Markdown & HTML exports include general conditions, chapters, items, clauses and resources
  const md = specificationsToMarkdown(withBank, 'es');
  assert.match(md, /# Pliego de Condiciones Técnicas Particulares: Edificio C1/);
  assert.match(md, /Cemento CEM II/);
  assert.match(md, /banco-c1\.bc3/);
  assert.match(md, /MAT_H/);

  const html = specificationsToHtml(withBank, 'gl');
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /Prego de Condicións Técnicas Particulares/);
  assert.match(html, /Aplicación en dos manos/);
});

await test('renders C1 Pliego de Condiciones to valid PDF via budgetReportToPdf', () => {
  const read = mustRead(BUDGET_WITH_SPECS_BC3);
  const bankRead = mustRead(BANK_WITH_SPECS_BC3);
  const specDoc = buildSpecifications(read.budget, {
    banks: [{ name: 'banco-c1.bc3', budget: bankRead.budget }],
    includeResources: true,
    locale: 'es'
  });

  const pdf = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'specifications',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    specificationsDoc: specDoc
  });
  assert.ok(pdf.pageCount >= 1);
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.xrefValid, true);
  assert.equal(info.hasEof, true);
});

await test('Round 3 B1 reports: Change Orders PDF and Excel sheet reflect exact ordersTotals and line problems', async () => {
  const read = mustRead(BUDGET_WITH_SPECS_BC3);
  // Add two change orders via Budget.extras (1 approved adding +5 m3 to P01, 1 draft adding new item in C02)
  const order1 = {
    number: '1',
    title: 'Ampliación zapatas norte',
    date: '2026-12-31',
    status: 'approved',
    note: 'Recalce por geotécnico',
    lines: [
      { kind: 'item', item: 'C01/P01', code: 'P01', unit: 'm3', summary: 'Hormigón armado en zapatas', quantity: 5, price: null }
    ]
  };
  const order2 = {
    number: '2',
    title: 'Partida adicional fachada',
    date: '2026-12-31',
    status: 'draft',
    note: '',
    lines: [
      { kind: 'new', chapter: 'C02', code: 'P04', unit: 'm2', summary: 'Revestimiento mortero', quantity: 10, price: 35 }
    ]
  };
  const edited = editBudget(read, {
    do: 'extras',
    rows: [
      ['orders', 'o1', order1],
      ['orders', 'o2', order2]
    ]
  });
  const budgetWithOrders = edited.budget;

  // PDF report
  const svgRes = budgetReportToSvgPages(budgetWithOrders, read.amounts, {
    kind: 'changeOrders',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es'
  });
  assert.equal(svgRes.itemCount, 2);
  // P01 breakdown price = 1.05 * 85 + 0.60 * 24 = 103.65 €/m3 -> +5 m3 = +518,25 €
  assert.ok(svgRes.pages.some((p) => p.includes('Ampliaci') && p.includes('518,25')));

  const pdf = budgetReportToPdf(budgetWithOrders, read.amounts, {
    kind: 'changeOrders',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'en'
  });
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.xrefValid, true);

  // Excel workbook includes Órdenes de cambio sheet automatically when orders exist
  const xlsxBytes = await exportBudgetExcel(budgetWithOrders, read.amounts, { locale: 'es' });
  const { sheetNames } = await listWorkbookSheets(xlsxBytes);
  assert.ok(sheetNames.includes('Órdenes de cambio'), `expected sheet in ${sheetNames.join(', ')}`);
  const orderSheet = await readXlsxRowsByColumnLetters(xlsxBytes, { sheetName: 'Órdenes de cambio' });
  const allText = JSON.stringify(orderSheet.rows);
  assert.match(allText, /Ampliación zapatas norte/);
  assert.match(allText, /Partida adicional fachada/);

  // Without change orders, the sheet is omitted
  const xlsxNoOrders = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es' });
  const noOrderSheets = await listWorkbookSheets(xlsxNoOrders);
  assert.equal(noOrderSheets.sheetNames.includes('Órdenes de cambio'), false);
});

console.log(`t307: ${passed} passed`);
