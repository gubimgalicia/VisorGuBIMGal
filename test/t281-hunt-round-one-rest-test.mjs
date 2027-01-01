// What the first round of the bug hunt found in comparisons, offers, studies and reports.
// Run: node --experimental-strip-types test/t281-hunt-round-one-rest-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const load = (name) => import(`../src/domain/cost/${name}.ts`);
const { readBudget } = await load('readBudget');
const { budgetAmounts } = await load('amounts');
const { editBudget } = await load('editBudget');
const { compareBudgets } = await load('compareBudgets');
const { compareOffers } = await load('contractorOffers');
const safety = await load('safetyHealth');
const waste = await load('wasteManagement');
const quality = await load('qualityControl');
const maintenance = await load('maintenanceManual');
const { previewAssistantChange } = await load('budgetAssistant');
const { conceptPriceInfo } = await load('priceBank');
const { NO_INVOICE } = await load('invoices');
const { buildBudgetExcelSheets } = await load('budgetExcel');
const { budgetReportToSvgPages } = await load('budgetReport');

let passed = 0;
const failed = [];
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed.push(name);
    console.log(`  FAIL  ${name}\n${err.message}`);
  }
}
const latin = (text) => Uint8Array.from(text, (c) => c.charCodeAt(0));
const parse = (records, { decimals = 2, indirect = 0 } = {}) => {
  const d = decimals;
  const found = readBudget(latin(`~V|x|FIEBDC-3/2020|p||ANSI||2|~K|${d}\\${d}\\${d}\\3\\${d}\\${d}\\${d}\\${d}\\EUR\\|${indirect}\\0\\0\\0\\21|${records}`));
  assert.ok(found.ok);
  return found.value;
};
const withRows = (read, { rows }) => {
  const { budget } = editBudget(read, { do: 'extras', rows });
  return { budget, amounts: budgetAmounts(budget, read.amounts.basis) };
};
const WORKS = '~C|R##||O||~D|R##|C1#\\1\\1\\|~C|C1#||Uno||~D|C1#|P\\1\\10\\Q\\1\\2\\|~C|P|m3|hormigon zapata cubierta|100|~C|Q|m2|fachada ladrillo|50|';
/** The prices that are written, and not those of the breakdowns. */
const written = () => {
  const { budget } = parse('~C|R##||O|1230|~D|R##|P\\1\\10\\|~C|P|m3|hormigon|123|~D|P|M\\1\\1\\|~C|M|u|m|100|');
  const basis = { from: 'written', addIndirect: true };
  const read = { budget, amounts: budgetAmounts(budget, basis) };
  assert.equal(read.amounts.pem, 1230);
  return read;
};

test('R1-A01 an item that goes from a chapter to the root is in the list of chapters', () => {
  const moved = parse('~C|R##||O||~D|R##|C1#\\1\\1\\P\\1\\10\\|~C|C1#||Uno||~D|C1#|Q\\1\\2\\|~C|P|m3|hormigon zapata cubierta|100|~C|Q|m2|fachada ladrillo|50|');
  for (const [a, b] of [[parse(WORKS), moved], [moved, parse(WORKS)]]) {
    const { chapters } = compareBudgets(a, b);
    assert.equal(chapters.reduce((sum, c) => sum + c.baseAmount, 0), 1100);
    assert.equal(chapters.reduce((sum, c) => sum + c.otherAmount, 0), 1100);
  }
});

test('R1-A02 what a change is going to give is read as the budget is', () => {
  const read = written();
  assert.equal(previewAssistantChange(read, { do: 'price', id: 'P', price: 200 }).afterPem, 2000);
  const same = previewAssistantChange(read, { do: 'concept', key: 'P', fields: { summary: 'otro' } });
  assert.equal(same.afterPem, 1230);
  const study = withRows(read, safety.suggestSafetyStudy(read, 'es'));
  const { safetyPem } = safety.evaluateSafetyStudy(study);
  assert.equal(safety.previewSafetyChapterInsert(study, 'es').afterPem, 1230 + safetyPem);
});

test('R1-A03 negative decimals, that the format allows, do not stop a document', () => {
  let read = parse(WORKS, { decimals: -2 });
  for (const rows of [() => safety.suggestSafetyStudy(read, 'es'), () => waste.suggestWasteRules(read), () => quality.suggestQualityPlan(read, 'es'), () => maintenance.suggestMaintenancePlan(read, 'es')]) {
    const next = rows();
    read = withRows(read, { rows: next.rows ?? next });
  }
  const sum = waste.computeWasteSummary(read);
  const study = waste.wasteStudyOf(read.budget);
  const plan = quality.evaluateQualityPlan(read);
  assert.ok(sum.items.length > 0 && plan.checks.length > 0);
  for (const text of [
    safety.safetyStudyToHtml(read, 'es'),
    waste.wasteStudyToHtml(read, sum, study, 'es'),
    waste.wasteStudyToMarkdown(read, sum, study, 'es'),
    quality.qualityPlanToHtml(read, plan, 'es'),
    quality.qualityPlanToMarkdown(read, plan, 'es'),
    maintenance.maintenanceManualToHtml(read, 'es')
  ]) assert.ok(text.length > 500);

  // R1-A04: in a spreadsheet, rounding to -2 is rounding to hundreds.
  const { sheets } = buildBudgetExcelSheets(read.budget, read.amounts, { locale: 'es' });
  const formulas = sheets.flatMap((s) => s.rows.flat()).map((c) => c?.formula).filter(Boolean);
  assert.ok(formulas.length > 10);
  assert.deepEqual(formulas.filter((f) => /,-\d+\)/.test(f)), [], 'R1-A04');
});

test('R1-A05 an offer that leaves items without a price is not the best', () => {
  const offer = (id, records) => ({ id, offer: { name: id, fileName: `${id}.bc3`, date: '', notes: '' }, read: parse(records) });
  const rankOf = (...offers) => compareOffers(parse(WORKS), offers).offers.map((o) => [o.rankByPem, o.rankByTotal]);
  const whole = offer('whole', WORKS.replace('cubierta|100', 'cubierta|95'));
  const partial = offer('partial', '~C|R##||O||~D|R##|C1#\\1\\1\\|~C|C1#||Uno||~D|C1#|Q\\1\\2\\|~C|Q|m2|fachada ladrillo|70|');
  const zero = offer('zero', WORKS.replace('cubierta|100', 'cubierta|0'));
  assert.deepEqual(rankOf(partial, whole), [[2, 2], [1, 1]]);
  assert.deepEqual(rankOf(zero, whole), [[2, 2], [1, 1]], 'an item at 0');
  assert.deepEqual(rankOf(partial, zero, whole), [[3, 3], [2, 2], [1, 1]]);
});

test('R1-A06 the chapter of safety comes to what its study says, with indirect costs too', () => {
  for (const indirect of [0, 3, 6, 7.5]) {
    const read = parse(WORKS, { indirect });
    const study = withRows(read, safety.suggestSafetyStudy(read, 'es'));
    const { safetyPem } = safety.evaluateSafetyStudy(study);
    assert.ok(safetyPem > 0);
    assert.equal(safety.previewSafetyChapterInsert(study, 'es').deltaPem, safetyPem, `${indirect} %`);
  }
});

test('R1-A07 a month that has not come yet is not called actual', () => {
  const read = withRows(parse(WORKS), {
    rows: [
      ['invoices', 'f', { ...NO_INVOICE, number: '1', date: '2026-06-01', due: '2026-09-10', lines: [{ id: 'x', kind: 'other', ref: null, code: '', unit: '', summary: 'x', quantity: 1, price: 100 }] }]
    ]
  });
  const header = { date: '2026-06-15' };
  const svg = budgetReportToSvgPages(read.budget, read.amounts, { kind: 'cashFlow', paper: 'A4', orientation: 'portrait', locale: 'es', header }).pages.map((p) => p.svg ?? p).join('');
  assert.ok(svg.includes('2026-09'));
  assert.ok(svg.includes('Aún no ha vencido'));
  const { sheets } = buildBudgetExcelSheets(read.budget, read.amounts, { locale: 'es', header, includeResults: true });
  const row = sheets.find((s) => s.name === 'Flujo de caja')?.rows.find((r) => r[0] === '2026-09');
  assert.equal(row?.at(-1), 'Aún no ha vencido');
});

test('R1-A08 each kind of waste goes in containers of its own', () => {
  const read = parse(WORKS);
  const { byLer, totals } = waste.computeWasteSummary(withRows(read, { rows: waste.suggestWasteRules(read).rows ?? waste.suggestWasteRules(read) }));
  assert.ok(byLer.length > 1);
  assert.equal(totals.containers, byLer.reduce((sum, r) => sum + r.containers, 0));
});

test('R1-B01 a price set to 0 is 0 when it is copied or compared too', () => {
  const read = parse('~C|R##||O||~D|R##|P\\1\\10\\|~C|P|m3|hormigon|123|~D|P|M\\1\\1\\|~C|M|u|m|100|');
  const { budget } = editBudget(read, { do: 'price', id: 'P', price: 0 });
  const amounts = budgetAmounts(budget, read.amounts.basis);
  assert.equal(amounts.pem, 0);
  assert.deepEqual(conceptPriceInfo(budget, amounts, 'P'), { price: 0, hasPrice: true });
});

console.log(`\nt281: ${passed} passed, ${failed.length} failed`);
if (failed.length > 0) process.exit(1);
