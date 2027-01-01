// Unit tests for C3: Carbon Footprint & Environmental Impacts (EN 15804 / EN 15978),
// FIEBDC-3/2020 `~X` environmental indicators, recursive breakdown rollup, BIM element GUID attribution,
// CSV/JSON EPD catalog import/export, opt-in indicative reference preset, and PDF/Excel reports.
// Run: node --experimental-strip-types test/t309-carbon-footprint-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { carbonIndicatorsForConcept } = await import('../src/domain/cost/bc3Environmental.ts');
const { cleanEnvironmentalFactor, cleanCarbonStudy, defaultCarbonStudyMeta } = await import('../src/domain/cost/carbonData.ts');
const {
  computeCarbonSummary,
  importEnvironmentalCatalog,
  serializeEnvironmentalCatalogJson,
  suggestReferenceCarbonFactors,
  carbonSummaryToExcelBytes
} = await import('../src/domain/cost/carbonFootprint.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const { inspectPdf } = await import('../src/ui/viewer/svgToPdf.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { listWorkbookSheets } = await import('../src/domain/spreadsheet/xlsxReader.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const enc = (text) => new TextEncoder().encode(text);

const GUID_A = '2O2Fr$t4X7Zf8NOew3FLOH';
const GUID_B = '3O2Fr$t4X7Zf8NOew3FL99';

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C3|0|',
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|',
  '~C|C01#||Estructura|0|',
  '~D|C01#|P01\\1\\10\\P02\\1\\50\\|',
  '~C|P01|m3|Hormigón armado en pilares|180.00|',
  '~D|P01|M_HOR\\1\\1.05\\M_ACE\\1\\80\\|',
  '~C|M_HOR|m3|Hormigón HA-25 planta|95.00|',
  '~C|M_ACE|kg|Acero corrugado B500S|1.10|',
  `~M|C01#\\P01|1\\1\\|10|\\Pilar 1#${GUID_A}\\1\\2\\1\\3\\\\Pilar 2#${GUID_B}\\1\\2\\1\\2\\\\|`,
  '~C|P02|m2|Fábrica de ladrillo cerámico|42.00|',
  '~C|C02#||Acabados|0|',
  '~D|C02#|P03\\1\\100\\%MED\\1\\2\\|',
  '~C|P03|m2|Trasdosado de cartón-yeso|28.00|',
  '~C|%MED|%|Medios auxiliares|0|',
  '~X||GWP_A1A3\\GWP producto\\kg\\GWP_A4\\GWP transporte\\kg\\EE\\Energía\\MJ\\AGUA\\Agua\\L\\SO2\\Acidificación\\kg\\|',
  '~X|M_HOR|GWP_A1A3\\260\\GWP_A4\\20\\EE\\1800\\AGUA\\400\\SO2\\0.6\\|',
  '~X|M_ACE|GWP_A1A3\\1.5\\EE\\20\\|'
].join('\r\n');

await test('reads ~X environmental indicators, rolls up breakdown resources, and attributes impact to BIM GUIDs', async () => {
  const res = readBudget(enc(SAMPLE_BC3), 'UTF-8');
  assert.ok(res.ok);
  const { budget } = res.value;
  assert.equal(res.value.warnings.some((w) => w.kind === 'unusedRecords'), false);

  const indHor = carbonIndicatorsForConcept(budget, 'M_HOR');
  assert.ok(indHor);
  assert.equal(indHor.gwpKgCo2e, 280);
  assert.equal(indHor.a1a3KgCo2e, 260);
  assert.equal(indHor.a4KgCo2e, 20);
  assert.equal(indHor.energyMj, 1800);
  assert.equal(indHor.waterM3, 0.4, '400 L converted to 0.4 m3');

  const summary = computeCarbonSummary(res.value);
  // P01 = 10 m3 * (1.05 * 280 + 80 * 1.5) = 10 * (294 + 120) = 4140 kg CO2e
  const p01 = summary.items.find((i) => i.code === 'P01');
  assert.ok(p01);
  assert.equal(p01.source, 'breakdown');
  assert.equal(p01.unitGwpKgCo2e, 414);
  assert.equal(p01.gwpKgCo2e, 4140);
  assert.equal(summary.totals.a1a3KgCo2e, 10 * (1.05 * 260 + 80 * 1.5));
  assert.equal(summary.totals.a4KgCo2e, 10 * (1.05 * 20));
  assert.equal(summary.totals.coveredItems, 1);
  assert.equal(summary.totals.totalItems, 3, 'percent item excluded');

  // Resource hotspots: M_HOR (2940 kg) > M_ACE (1200 kg)
  assert.equal(summary.byResource.length, 2);
  assert.equal(summary.byResource[0].code, 'M_HOR');
  assert.equal(summary.byResource[0].gwpKgCo2e, 2940);
  assert.equal(summary.byResource[1].code, 'M_ACE');
  assert.equal(summary.byResource[1].gwpKgCo2e, 1200);

  // BIM element attribution: GUID_A has 6 m3 (6*414 = 2484 kg), GUID_B has 4 m3 (4*414 = 1656 kg)
  assert.equal(summary.byElement.length, 2);
  assert.equal(summary.byElement[0].guid, GUID_A);
  assert.equal(summary.byElement[0].gwpKgCo2e, 2484);
  assert.equal(summary.byElement[1].guid, GUID_B);
  assert.equal(summary.byElement[1].gwpKgCo2e, 1656);
});

await test('CSV & JSON EPD catalog import/export handles European decimals, unit mismatches, and extras validators', async () => {
  assert.equal(cleanEnvironmentalFactor({ gwpKgCo2e: NaN, energyMj: 0, waterM3: 0, acidificationKgSo2e: 0, source: 'manual' }), null);
  assert.equal(cleanEnvironmentalFactor({ gwpKgCo2e: 10, energyMj: -5, waterM3: 0, acidificationKgSo2e: 0, source: 'manual' }), null);
  assert.ok(cleanEnvironmentalFactor({ gwpKgCo2e: -15, energyMj: 10, waterM3: 0, acidificationKgSo2e: 0, source: 'imported' }), 'negative biogenic GWP allowed');
  assert.deepEqual(cleanCarbonStudy(defaultCarbonStudyMeta()), defaultCarbonStudyMeta());
  assert.equal(cleanCarbonStudy({ areaM2: -1, lifespanYears: 50, methodologyNote: '' }), null);

  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));

  const csv = [
    'codigo;unidad;gwp;energy;water;reference',
    'P02;m2;32,5;400;0,05;DAP-LADRILLO-01',
    'P03;m3;8,0;90;0,02;DAP-YESO-BADUNIT',
    'UNKNOWN;ud;5;10;0;X',
    'BADROW;m2;notanumber;0;0;X'
  ].join('\r\n');

  const imported = importEnvironmentalCatalog(store.getState().read.budget, csv, 'dap.csv');
  assert.equal(imported.matched, 2);
  assert.deepEqual(imported.unmatched, ['UNKNOWN']);
  assert.equal(imported.unitMismatches.length, 1, 'P03 m3 vs m2 flagged');
  assert.equal(imported.invalidRows, 1);

  assert.equal(store.edit({ do: 'extras', rows: imported.rows }), null);
  const sum = computeCarbonSummary(store.getState().read);
  assert.equal(sum.totals.coveredItems, 3);
  assert.equal(sum.totals.unitMismatchCount, 1);
  assert.equal(sum.totals.hasIndicativeReference, false);

  // JSON export -> re-import roundtrip
  const json = serializeEnvironmentalCatalogJson(store.getState().read.budget);
  const reimport = importEnvironmentalCatalog(store.getState().read.budget, json);
  assert.equal(reimport.matched, 2);
});

await test('opt-in indicative reference preset flags disclaimer, supports rename/undo and .datos5d roundtrip', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));

  const { rows, matchedConcepts } = suggestReferenceCarbonFactors(store.getState().read);
  // P01 has the figures of the file in its materials: an average does not take their place.
  assert.deepEqual([rows.map(([, key]) => key), matchedConcepts], [['P02', 'P03'], 2]);
  assert.equal(store.edit({ do: 'extras', rows }), null);

  const study = { areaM2: 200, lifespanYears: 50, methodologyNote: 'Prueba EN 15978' };
  assert.equal(store.edit({ do: 'extras', rows: [['carbonStudy', 'study', study]] }), null);

  const sum = computeCarbonSummary(store.getState().read);
  assert.equal(sum.totals.hasIndicativeReference, true);
  assert.ok(sum.totals.gwpPerM2 !== null && sum.totals.gwpPerM2 > 0);
  assert.ok(sum.totals.gwpPerM2Year !== null && sum.totals.gwpPerM2Year > 0);

  // Rename follows concept key
  store.edit({ do: 'code', key: 'P02', code: 'P02_REN' });
  assert.ok(store.getState().read.budget.extras?.environmental?.P02_REN);

  // .datos5d roundtrip
  const zipBytes = await writeExtras(store.getState().read.budget);
  const loaded = await readExtras(zipBytes);
  assert.ok(!('refused' in loaded) && loaded.extras?.environmental?.P02_REN && loaded.extras?.carbonStudy?.study);

  // Undo back to clean state
  store.undoEdit();
  store.undoEdit();
  store.undoEdit();
  assert.equal(store.getState().read.budget.extras?.environmental, undefined);
});

await test('PDF and Excel carbon exports produce valid files with all expected sheets', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));
  const { rows } = suggestReferenceCarbonFactors(store.getState().read);
  store.edit({ do: 'extras', rows });

  const read = store.getState().read;
  const summary = computeCarbonSummary(read);

  const pdf = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'carbon',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    carbonSummary: summary
  });
  const info = inspectPdf(pdf.bytes);
  assert.ok(info.pageCount >= 1 && pdf.bytes.length > 500, 'valid carbon PDF');

  const standaloneXlsx = await carbonSummaryToExcelBytes(read, summary, 'es');
  const parsedStandalone = await listWorkbookSheets(standaloneXlsx);
  assert.equal(parsedStandalone.sheetNames.length, 4, '4 sheets: chapters, items, materials, BIM elements');

  const fullXlsx = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es' });
  const parsedFull = await listWorkbookSheets(fullXlsx);
  assert.ok(parsedFull.sheetNames.some((n) => /carbono/i.test(n)), 'full budget Excel includes carbon sheet');
});

console.log(`t309-carbon-footprint-test: ${passed} passed`);
