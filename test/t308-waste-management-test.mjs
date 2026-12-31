// Unit tests for C2: Construction & Demolition Waste Management (RD 105/2008 & European LER catalog),
// FIEBDC-3/2020 `~X` waste indicator reader, `Budget.extras.waste` / `wasteStudy` persistence,
// PDF/Excel/HTML/Markdown study exporters, and edge cases.
// Run: node --experimental-strip-types test/t308-waste-management-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { clipOf } = await import('../src/domain/cost/editBudget.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { parseBc3Environmental, wasteIndicatorsForConcept, normalizeLerCode } = await import('../src/domain/cost/bc3Environmental.ts');
const { cleanWasteRules, cleanWasteStudy, defaultWasteStudyConfig } = await import('../src/domain/cost/wasteData.ts');
const {
  computeWasteSummary,
  suggestWasteRules,
  packagingLinesForArea,
  wasteStudyToHtml,
  wasteStudyToMarkdown,
  wasteStudyToExcelBytes
} = await import('../src/domain/cost/wasteManagement.ts');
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

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C2|0|',
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|',
  '~C|C01#||Demolición y tierras|0|',
  '~D|C01#|DEM01\\1\\100\\EXC01\\1\\50\\AMI01\\1\\10\\|',
  '~C|DEM01|m3|Demolición de estructura de hormigón armado|45.00|',
  '~C|EXC01|m3|Excavación en zanjas en terreno consistente|18.00|',
  '~C|AMI01|m2|Retirada de placas de fibrocemento con amianto|32.00|',
  '~C|C02#||Albañilería y porcentajes|0|',
  '~D|C02#|HOR01\\1\\20\\NEG01\\1\\-5\\%MED\\1\\2\\|',
  '~C|HOR01|m3|Hormigón armado HA-25 en zapatas|135.00|',
  '~C|NEG01|m2|Deducción fábrica ladrillo|22.00|',
  '~C|%MED|%|Medios auxiliares|0|',
  '~X||RCD_170101\\Hormigón reciclado\\m3\\CO2\\Huella carbono\\kg\\|',
  '~X|HOR01|RCD_170101\\0.05\\CO2\\310\\|'
].join('\r\n');

await test('~X environmental records are read without unusedRecords warning and preserved verbatim on writeBc3', () => {
  const res = readBudget(enc(SAMPLE_BC3), 'UTF-8');
  assert.ok(res.ok);
  const read = res.value;
  assert.equal(read.warnings.some((w) => w.kind === 'unusedRecords'), false, 'no unusedRecords for ~X');
  assert.equal(normalizeLerCode('170101'), '17 01 01');
  assert.equal(normalizeLerCode('RCD_170605*'), '17 06 05*');

  const parsed = parseBc3Environmental(read.budget.rawRecords);
  assert.equal(parsed.definitions.get('RCD_170101')?.unit, 'm3');
  const wasteInd = wasteIndicatorsForConcept(read.budget, 'HOR01');
  assert.equal(wasteInd.length, 1);
  assert.equal(wasteInd[0].ler, '17 01 01');
  assert.equal(wasteInd[0].unit, 'm3');
  assert.equal(wasteInd[0].ratioPerUnit, 0.05);

  const written = writeBc3(read.budget, { charset: 'UTF-8' });
  const reread = readBudget(written.bytes, 'UTF-8');
  assert.ok(reread.ok);
  assert.equal(wasteIndicatorsForConcept(reread.value.budget, 'HOR01')[0].ratioPerUnit, 0.05);
});

await test('cleanWasteRules and cleanWasteStudy reject malformed rows and preserve valid ones', () => {
  assert.equal(cleanWasteRules([]), null);
  assert.equal(cleanWasteRules([{ id: 'w1', ler: '17 01 01', category: 'bad', hazardous: false, unit: 't', ratioPerUnit: 1, density: 1, treatment: 'recycling', unitCost: 10, costUnit: 't' }]), null);
  assert.equal(cleanWasteRules([{ id: 'w1', ler: '17 01 01', category: 'stony', hazardous: false, unit: 't', ratioPerUnit: -1, density: 1, treatment: 'recycling', unitCost: 10, costUnit: 't' }]), null);
  assert.equal(cleanWasteRules([{ id: 'w1', ler: '17 01 01', category: 'stony', hazardous: false, unit: 't', ratioPerUnit: 1, density: 0, treatment: 'recycling', unitCost: 10, costUnit: 't' }]), null);

  const valid = cleanWasteRules([{ id: 'w1', ler: '17 01 01', category: 'stony', hazardous: false, unit: 'm3', ratioPerUnit: 0.05, density: 1.4, treatment: 'recycling', unitCost: 12, costUnit: 't' }]);
  assert.equal(valid?.length, 1);

  const study = defaultWasteStudyConfig();
  assert.deepEqual(cleanWasteStudy(study), study);
  assert.equal(cleanWasteStudy({ ...study, containerM3: 0 }), null);
});

await test('suggestWasteRules, RD 105/2008 separation thresholds, hazardous totals, negative & percent items', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));

  // Before suggesting: HOR01 already gets waste from ~X
  const before = computeWasteSummary(store.getState().read, { locale: 'es' });
  assert.equal(before.totals.coveredItems, 1, 'HOR01 from ~X');
  assert.equal(before.totals.totalItems, 5, 'percent item %MED excluded');
  assert.equal(before.totals.negativeItems, 1, 'NEG01 flagged');

  // Suggest orientative rules in 1 undoable step
  const { rows, matchedConcepts } = suggestWasteRules(store.getState().read);
  assert.ok(matchedConcepts >= 4, 'matches demolition, excavation, asbestos, concrete');
  assert.equal(store.edit({ do: 'extras', rows }), null);

  const after = computeWasteSummary(store.getState().read, { locale: 'es' });
  // DEM01: 100 m3 * 1.25 m3/m3 = 125 m3 * 1.4 t/m3 = 175 t concrete -> exceeds 80 t RD 105/2008 threshold!
  const concreteCheck = after.separationChecks.find((c) => c.fraction === 'concrete');
  assert.ok(concreteCheck && concreteCheck.actualT > 80 && concreteCheck.mandatory, 'concrete exceeds 80 t mandatory threshold');
  // AMI01: 10 m2 * 16 kg/m2 = 0.16 t hazardous asbestos
  assert.ok(after.totals.hazardousT > 0.15, 'asbestos counted in hazardousT');
  assert.ok(after.totals.managementCost > 0, 'positive management cost');
  assert.ok(after.totals.pemSharePercent > 0, 'PEM share computed');
  // NEG01 negative quantity produces 0 waste
  const negRow = after.items.find((it) => it.code === 'NEG01');
  assert.equal(negRow?.weightT, 0);

  // Add area-based packaging manual lines into wasteStudy
  const pkgLines = packagingLinesForArea(500);
  assert.equal(pkgLines.length, 3);
  const studyCfg = { ...defaultWasteStudyConfig(), areaM2: 500, extraLines: pkgLines };
  assert.equal(store.edit({ do: 'extras', rows: [['wasteStudy', 'study', studyCfg]] }), null);
  const withPkg = computeWasteSummary(store.getState().read, { locale: 'es' });
  assert.equal(withPkg.totals.extraLinesCount, 3);
  assert.ok(withPkg.separationChecks.find((c) => c.fraction === 'paper')?.mandatory, '500 m2 * 1.2 kg = 0.6 t > 0.5 t');

  // Concept rename, duplicate, undo and .datos5d roundtrip
  store.edit({ do: 'code', key: 'DEM01', code: 'DEM99' });
  assert.ok(store.getState().read.budget.extras?.waste?.DEM99?.length === 1, 'waste follows renamed concept');
  assert.equal(store.getState().read.budget.extras?.waste?.DEM01, undefined);

  const clip = clipOf(store.getState().read.budget, ['C01/DEM99']);
  assert.ok(clip.extras.some(([t, k]) => t === 'waste' && k === 'DEM99'), 'waste copied with clipOf');

  const zipBytes = await writeExtras(store.getState().read.budget);
  const loaded = await readExtras(zipBytes);
  assert.ok(!('refused' in loaded) && loaded.extras?.waste?.DEM99 && loaded.extras?.wasteStudy?.study, '.datos5d roundtrips waste & wasteStudy');

  store.undoEdit(); // undo rename
  store.undoEdit(); // undo study
  store.undoEdit(); // undo suggest
  assert.equal(store.getState().read.budget.extras?.waste, undefined, 'fully undone');
});

await test('PDF, Excel, HTML and Markdown waste exports work cleanly', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));
  const { rows } = suggestWasteRules(store.getState().read);
  store.edit({ do: 'extras', rows });

  const read = store.getState().read;
  const summary = computeWasteSummary(read, { locale: 'es' });
  const study = defaultWasteStudyConfig();

  // PDF via budgetReportToPdf (kind: 'waste')
  const pdf = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'waste',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    wasteSummary: summary
  });
  const info = inspectPdf(pdf.bytes);
  assert.ok(info.pageCount >= 1 && pdf.bytes.length > 500, 'valid waste PDF generated');

  // Standalone Excel (3 sheets) & Budget Excel (includes waste sheet)
  const standaloneXlsx = await wasteStudyToExcelBytes(read, summary, study, 'es');
  const parsedStandalone = await listWorkbookSheets(standaloneXlsx);
  assert.equal(parsedStandalone.sheetNames.length, 3, '3 sheets in standalone waste workbook');

  const fullXlsx = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es' });
  const parsedFull = await listWorkbookSheets(fullXlsx);
  assert.ok(parsedFull.sheetNames.some((n) => /residuos/i.test(n)), 'full budget Excel includes waste sheet');

  // HTML and Markdown
  const html = wasteStudyToHtml(read, summary, study, 'gl');
  const md = wasteStudyToMarkdown(read, summary, study, 'en');
  assert.ok(html.includes('17 01 01') && /Estudo de Xestión de Residuos/.test(html));
  assert.ok(md.includes('17 01 01') && /Waste Management Study/.test(md));
});

console.log(`t308-waste-management-test: ${passed} passed`);
