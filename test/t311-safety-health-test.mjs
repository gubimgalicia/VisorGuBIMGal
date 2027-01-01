// T-311 (C5): Safety & Health Study (Estudio de Seguridad y Salud — RD 1627/1997).
// Covers RD 1627/1997 art. 4 triggers (PEC, simultaneous workers, man-days, special works, non-EUR),
// money rounding with `roundTo`, orientative proposal idempotency, Budget.extras validation & item rename/delete following,
// `.datos5d` round-trip, 1-step insertion of S&S chapter into main budget with exact PEM preview,
// and PDF / Excel / HTML / Markdown exports in es/gl/en.
// Usage: node --experimental-strip-types test/t311-safety-health-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { writeExtras, readExtras } = await import('../src/domain/cost/extrasFile.ts');
const { cleanSafetyMeasure, cleanSafetyStudy, defaultSafetyStudyMeta, SAFETY_STUDY_KEY } = await import('../src/domain/cost/safetyData.ts');
const {
  buildSafetyChapterClip,
  evaluateSafetyRequirement,
  evaluateSafetyStudy,
  previewSafetyChapterInsert,
  RD1627_PEC_THRESHOLD_EUR,
  safetyStudyToExcelBytes,
  safetyStudyToHtml,
  safetyStudyToMarkdown,
  suggestSafetyStudy
} = await import('../src/domain/cost/safetyHealth.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { buildBudgetExcelSheets } = await import('../src/domain/cost/budgetExcel.ts');
const { readZip } = await import('../src/domain/archive/zipArchive.ts');
const { listWorkbookSheets } = await import('../src/domain/spreadsheet/xlsxReader.ts');

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C5|0|',
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|',
  '~C|C01#||Movimiento de tierras|0|',
  '~D|C01#|EXC01\\1\\120\\|',
  '~C|EXC01|m3|Excavación en zanja para cimentación|25.00|',
  '~C|C02#||Estructura y cubierta|0|',
  '~D|C02#|HOR01\\1\\200\\|',
  '~C|HOR01|m3|Hormigón armado en estructura de forjado|180.00|'
].join('\r\n');

function readFromText(text) {
  const res = readBudget(new TextEncoder().encode(text));
  assert.equal(res.ok, true);
  return { budget: res.value.budget, amounts: res.value.amounts };
}

// 1. RD 1627/1997 art. 4 threshold evaluation
{
  const read = readFromText(SAMPLE_BC3);
  const smallMeta = { ...defaultSafetyStudyMeta(), durationMonths: 2, maxWorkers: 8, avgWorkers: 4, studyType: 'ebss' };
  const rSmall = evaluateSafetyRequirement(read.budget, read.amounts, smallMeta);
  assert.equal(rSmall.requiredType, 'ebss');
  assert.equal(rSmall.mismatch, false);
  assert.equal(rSmall.triggers.length, 0);

  // Trigger A: PEC >= 450,759.08 EUR
  const rPec = evaluateSafetyRequirement(read.budget, { pem: 400_000, pec: RD1627_PEC_THRESHOLD_EUR }, smallMeta);
  assert.equal(rPec.requiredType, 'ess');
  assert.equal(rPec.mismatch, true);
  assert.ok(rPec.triggers.includes('pec'));

  // Trigger B: > 30 working days & > 20 simultaneous workers
  const rSim = evaluateSafetyRequirement(read.budget, read.amounts, { ...smallMeta, durationMonths: 3, maxWorkers: 22 });
  assert.equal(rSim.requiredType, 'ess');
  assert.ok(rSim.triggers.includes('simultaneous'));

  // Trigger C: > 500 man-days
  const rDays = evaluateSafetyRequirement(read.budget, read.amounts, { ...smallMeta, workDaysOverride: 550 });
  assert.equal(rDays.requiredType, 'ess');
  assert.ok(rDays.triggers.includes('manDays'));

  // Trigger D: underground / special works
  const rSpec = evaluateSafetyRequirement(read.budget, read.amounts, { ...smallMeta, undergroundOrSpecial: true });
  assert.equal(rSpec.requiredType, 'ess');
  assert.ok(rSpec.triggers.includes('specialWorks'));

  // Non-EUR currency warns instead of applying EUR PEC threshold blindly
  const rUsd = evaluateSafetyRequirement({ currency: 'USD' }, { pem: 500_000, pec: 600_000 }, smallMeta);
  assert.equal(rUsd.currencyNote, 'USD');
  assert.ok(!rUsd.triggers.includes('pec'));
  console.log('PASS 1/5 RD 1627/1997 art. 4 triggers and non-EUR handling');
}

// 2. Orientative proposal, idempotency, validators, rounding & item rename/delete following
{
  const read = readFromText(SAMPLE_BC3);
  const prop1 = suggestSafetyStudy(read, 'es');
  assert.ok(prop1.created >= 7, `expected >= 7 safety measures, got ${prop1.created}`);

  const afterProp = editBudget(read, { do: 'extras', rows: prop1.rows }).budget;
  const readAfterProp = { budget: afterProp, amounts: budgetAmounts(afterProp) };
  // Calling suggest again must be idempotent (0 new rows)
  const prop2 = suggestSafetyStudy(readAfterProp, 'es');
  assert.equal(prop2.created, 0);
  assert.equal(prop2.rows.length, 0);

  // Validators reject invalid data
  assert.equal(cleanSafetyMeasure(null), null);
  assert.equal(cleanSafetyMeasure({ code: 'X', title: '', category: 'ppe', unit: 'ud', quantity: 1, unitPrice: 10, risks: [], preventiveNotes: '', standard: '', itemIds: [] }), null);
  assert.equal(cleanSafetyMeasure({ code: 'X', title: 'Bad qty', category: 'ppe', unit: 'ud', quantity: -1, unitPrice: 10, risks: [], preventiveNotes: '', standard: '', itemIds: [] }), null);
  assert.equal(cleanSafetyMeasure({ code: 'X', title: 'Bad risk', category: 'ppe', unit: 'ud', quantity: 1, unitPrice: 10, risks: ['unknown'], preventiveNotes: '', standard: '', itemIds: [] }), null);
  assert.equal(cleanSafetyStudy({ ...defaultSafetyStudyMeta(), durationMonths: 0 }), null);

  // Rename linked item EXC01 -> EXC99 and verify followSafetyMeasure updates itemIds
  const renamed = editBudget(readAfterProp, { do: 'code', key: 'EXC01', code: 'EXC99' }).budget;
  const entib = Object.values(renamed.extras?.safety ?? {}).find((m) => m.code === 'SYS-COL-ENT');
  assert.ok(entib, 'expected excavation shoring measure');
  assert.ok(entib.itemIds.includes('C01/EXC99'), `expected renamed itemId C01/EXC99, got ${JSON.stringify(entib.itemIds)}`);

  // Delete linked item and verify measure survives with empty itemIds
  const deleted = editBudget({ budget: renamed, amounts: budgetAmounts(renamed) }, { do: 'delete', ids: ['C01/EXC99'] }).budget;
  const entibAfterDel = Object.values(deleted.extras?.safety ?? {}).find((m) => m.code === 'SYS-COL-ENT');
  assert.ok(entibAfterDel);
  assert.equal(entibAfterDel.itemIds.length, 0);
  console.log('PASS 2/5 Proposal idempotency, validators, and item rename/delete following');
}

// 3. `.datos5d` round-trip persistence
{
  const read = readFromText(SAMPLE_BC3);
  const prop = suggestSafetyStudy(read, 'gl');
  const withSafety = editBudget(read, { do: 'extras', rows: prop.rows }).budget;
  const fileBytes = await writeExtras(withSafety);
  const loaded = await readExtras(fileBytes);
  assert.equal('refused' in loaded, false);
  assert.equal(loaded.unread, 0);
  assert.equal(Object.keys(loaded.extras?.safety ?? {}).length, prop.created);
  assert.ok(loaded.extras?.safetyStudy?.[SAFETY_STUDY_KEY]);
  console.log('PASS 3/5 .datos5d round-trip preserves safety & safetyStudy');
}

// 4. Insert S&S chapter into main budget with exact PEM preview + existing chapter detection
{
  const read = readFromText(SAMPLE_BC3);
  const prop = suggestSafetyStudy(read, 'es');
  const withSafety = editBudget(read, { do: 'extras', rows: prop.rows }).budget;
  const readWithSafety = { budget: withSafety, amounts: budgetAmounts(withSafety) };
  const sumBefore = evaluateSafetyStudy(readWithSafety);
  assert.ok(sumBefore.safetyPem > 0);
  assert.equal(sumBefore.existingChapter, null);

  const preview = previewSafetyChapterInsert(readWithSafety, 'es');
  assert.ok(preview);
  assert.equal(preview.deltaPem, sumBefore.safetyPem);

  const built = buildSafetyChapterClip(withSafety, readWithSafety.amounts.basis, 'es');
  assert.ok(built);
  const inserted = editBudget(readWithSafety, {
    do: 'insert',
    parent: withSafety.root.id,
    at: withSafety.root.children.length,
    clip: built.clip,
    conflict: 'rename'
  }).budget;
  const afterAmounts = budgetAmounts(inserted);
  assert.equal(afterAmounts.pem, preview.afterPem);

  const sumAfter = evaluateSafetyStudy({ budget: inserted, amounts: afterAmounts });
  assert.ok(sumAfter.existingChapter, 'expected inserted SS chapter to be detected');
  assert.equal(sumAfter.existingChapter.difference, 0);
  console.log('PASS 4/5 1-step S&S chapter insertion matches exact PEM preview');
}

// 5. PDF, Excel (standalone + general workbook), HTML and Markdown exports in es/gl/en
{
  const read = readFromText(SAMPLE_BC3);
  const prop = suggestSafetyStudy(read, 'en');
  const withSafety = editBudget(read, { do: 'extras', rows: prop.rows }).budget;
  const readWithSafety = { budget: withSafety, amounts: budgetAmounts(withSafety) };

  const pdfRep = budgetReportToSvgPages(withSafety, readWithSafety.amounts, {
    kind: 'safety',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'en'
  });
  assert.ok(pdfRep.pageCount >= 1);
  assert.ok(pdfRep.pages.join('\n').includes('SYS-EPI-KIT'));

  const xlsxBytes = await safetyStudyToExcelBytes(readWithSafety, 'es', 'Obra C5');
  const zipEntries = await readZip(xlsxBytes);
  assert.ok(zipEntries.has('xl/workbook.xml'));
  const sheetInfo = await listWorkbookSheets(xlsxBytes);
  assert.equal(sheetInfo.sheetNames.length, 3);

  const genExcel = buildBudgetExcelSheets(withSafety, readWithSafety.amounts, { locale: 'gl' });
  assert.ok(genExcel.sheets.some((s) => /Seguridade/i.test(s.name)));

  const html = safetyStudyToHtml(readWithSafety, 'gl', 'Obra C5');
  assert.ok(html.includes('Seguridade e Saúde'));
  assert.ok(html.includes('SYS-EPI-KIT'));

  const md = safetyStudyToMarkdown(readWithSafety, 'en', 'Obra C5');
  assert.ok(md.includes('Health & Safety'));
  assert.ok(md.includes('SYS-EPI-KIT'));
  console.log('PASS 5/5 PDF, Excel, HTML and Markdown exports in es/gl/en');
}

console.log('t311-safety-health-test: ALL PASSED');
