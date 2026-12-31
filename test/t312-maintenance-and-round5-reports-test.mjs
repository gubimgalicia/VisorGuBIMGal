// T-312 (C6 + Round 5 reports for B5, B6, B7):
// Operation & Maintenance Manual linked to 3D BIM elements (C6) + PDF/Excel reports for
// B5 (Real Cost & Profit with mandatory `missing` warning), B6 (Cash Flow) and B7 (Accounting).
// Usage: node --experimental-strip-types test/t312-maintenance-and-round5-reports-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { editBudget } = await import('../src/domain/cost/editBudget.ts');
const { writeExtras, readExtras } = await import('../src/domain/cost/extrasFile.ts');
const {
  cleanMaintenanceManual,
  cleanMaintenanceTask,
  defaultMaintenanceManualMeta,
  MAINTENANCE_MANUAL_KEY
} = await import('../src/domain/cost/maintenanceData.ts');
const {
  evaluateMaintenancePlan,
  maintenanceManualToExcelBytes,
  maintenanceManualToHtml,
  maintenanceManualToMarkdown,
  suggestMaintenancePlan
} = await import('../src/domain/cost/maintenanceManual.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { listWorkbookSheets } = await import('../src/domain/spreadsheet/xlsxReader.ts');

const GUID_ROOF = '2O2Fr$t4X7Zf8NOew3FLOH';
const GUID_ELEC = '3P3Gs$u5Y8Ag9OPfx4GMPI';

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C6|0|',
  '~D|OBRA##|C01#\\1\\1\\|',
  '~C|C01#||Cubierta e instalaciones|0|',
  '~D|C01#|CUB01\\1\\200\\ELE01\\1\\1\\|',
  '~C|CUB01|m2|Impermeabilización de cubierta plana|45.00|',
  `~M|C01#\\CUB01|1\\1\\|200|\\Cubierta#${GUID_ROOF}\\1\\20\\10\\1\\\\|`,
  '~C|ELE01|ud|Cuadro eléctrico general y alumbrado|3500.00|',
  `~M|C01#\\ELE01|1\\1\\|1|\\Cuadro#${GUID_ELEC}\\1\\1\\1\\1\\\\|`
].join('\r\n');

function readFromText(text) {
  const res = readBudget(new TextEncoder().encode(text));
  assert.equal(res.ok, true);
  return { budget: res.value.budget, amounts: res.value.amounts };
}

// 1. Validators reject malformed rows
{
  assert.equal(cleanMaintenanceTask(null), null);
  assert.equal(cleanMaintenanceTask({ code: 'M1', title: '', system: 'roof', frequencyMonths: 12, firstDueYear: 1, responsible: 'user', unitCost: 10, serviceLifeYears: null, itemIds: [], guids: [], instructions: '', standard: '' }), null);
  assert.equal(cleanMaintenanceTask({ code: 'M1', title: 'Bad freq', system: 'roof', frequencyMonths: 0, firstDueYear: 1, responsible: 'user', unitCost: 10, serviceLifeYears: null, itemIds: [], guids: [], instructions: '', standard: '' }), null);
  assert.equal(cleanMaintenanceTask({ code: 'M1', title: 'Bad cost', system: 'roof', frequencyMonths: 12, firstDueYear: 1, responsible: 'user', unitCost: -5, serviceLifeYears: null, itemIds: [], guids: [], instructions: '', standard: '' }), null);
  assert.equal(cleanMaintenanceManual({ ...defaultMaintenanceManualMeta(), horizonYears: 0 }), null);
  console.log('PASS 1/5 Maintenance validators reject malformed rows');
}

// 2. Suggest plan extracts 3D GUIDs, is idempotent, follows rename/delete, and computes lifecycle costs
{
  const read = readFromText(SAMPLE_BC3);
  const prop1 = suggestMaintenancePlan(read, 'es');
  assert.ok(prop1.created >= 3, `expected >= 3 maintenance tasks, got ${prop1.created}`);

  const withMaint = editBudget(read, { do: 'extras', rows: prop1.rows }).budget;
  const readMaint = { budget: withMaint, amounts: budgetAmounts(withMaint) };

  // Idempotent on second call
  const prop2 = suggestMaintenancePlan(readMaint, 'es');
  assert.equal(prop2.created, 0);

  const summary = evaluateMaintenancePlan(readMaint);
  assert.ok(summary.coveredGuids.includes(GUID_ROOF), 'expected roof GUID linked');
  assert.ok(summary.coveredGuids.includes(GUID_ELEC), 'expected electrical GUID linked');
  assert.equal(summary.budgetGuidsCount, 2);
  assert.equal(summary.coveredBudgetGuidsCount, 2);
  assert.equal(summary.byYear.length, 10);
  assert.ok(summary.totalHorizonCost > 0);
  assert.ok(summary.annualAvgCost > 0);

  // Rename CUB01 -> CUB99 updates linked itemId
  const renamed = editBudget(readMaint, { do: 'code', key: 'CUB01', code: 'CUB99' }).budget;
  const roofTask = Object.values(renamed.extras?.maintenance ?? {}).find((t) => t.code === 'MNT-CUB');
  assert.ok(roofTask);
  assert.ok(roofTask.itemIds.includes('C01/CUB99'));

  // Delete CUB99 preserves task and its explicit 3D GUID
  const deleted = editBudget({ budget: renamed, amounts: budgetAmounts(renamed) }, { do: 'delete', ids: ['C01/CUB99'] }).budget;
  const roofAfterDel = Object.values(deleted.extras?.maintenance ?? {}).find((t) => t.code === 'MNT-CUB');
  assert.ok(roofAfterDel);
  assert.equal(roofAfterDel.itemIds.length, 0);
  assert.ok(roofAfterDel.guids.includes(GUID_ROOF));
  console.log('PASS 2/5 Proposal links 3D GUIDs, is idempotent, and follows rename/delete');
}

// 3. `.datos5d` round-trip
{
  const read = readFromText(SAMPLE_BC3);
  const prop = suggestMaintenancePlan(read, 'gl');
  const withMaint = editBudget(read, { do: 'extras', rows: prop.rows }).budget;
  const bytes = await writeExtras(withMaint);
  const back = await readExtras(bytes);
  assert.equal('refused' in back, false);
  assert.equal(back.unread, 0);
  assert.equal(Object.keys(back.extras?.maintenance ?? {}).length, prop.created);
  assert.ok(back.extras?.maintenanceManual?.[MAINTENANCE_MANUAL_KEY]);
  console.log('PASS 3/5 .datos5d round-trip preserves maintenance & maintenanceManual');
}

// 4. C6 PDF, Excel, HTML and Markdown exports in es/gl/en
{
  const read = readFromText(SAMPLE_BC3);
  const prop = suggestMaintenancePlan(read, 'en');
  const withMaint = editBudget(read, { do: 'extras', rows: prop.rows }).budget;
  const readMaint = { budget: withMaint, amounts: budgetAmounts(withMaint) };

  const pdfRep = budgetReportToSvgPages(withMaint, readMaint.amounts, {
    kind: 'maintenance',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'en'
  });
  assert.ok(pdfRep.pageCount >= 1);
  assert.ok(pdfRep.pages.join('\n').includes('MNT-CUB'));

  const standaloneXlsx = await maintenanceManualToExcelBytes(readMaint, 'es', 'Edificio C6');
  assert.equal((await listWorkbookSheets(standaloneXlsx)).sheetNames.length, 3);

  const generalXlsx = await exportBudgetExcel(withMaint, readMaint.amounts, { locale: 'gl' });
  assert.ok((await listWorkbookSheets(generalXlsx)).sheetNames.some((n) => /Mantemento/i.test(n)));

  const html = maintenanceManualToHtml(readMaint, 'gl', 'Edificio C6');
  assert.ok(html.includes('Manual de Uso e Mantemento'));
  const md = maintenanceManualToMarkdown(readMaint, 'en', 'Edificio C6');
  assert.ok(md.includes('Building Operation & Maintenance Manual'));
  console.log('PASS 4/5 C6 PDF, Excel, HTML and Markdown exports in es/gl/en');
}

// 5. Round 5 PDF & Excel reports for B5 (Real Cost & Profit with missing warning), B6 (Cash Flow), B7 (Accounting)
{
  const read = readFromText(SAMPLE_BC3);
  // Give cost only to CUB01 so ELE01 has `missing > 0`! Add supplier, received invoice and issued invoice.
  const seeded = editBudget(read, {
    do: 'extras',
    rows: [
      ['costs', 'CUB01', 35],
      ['suppliers', 's1', { name: 'Instaladora Galega SL', taxId: 'B15123456', trade: '', contact: '', email: '', phone: '', note: '' }],
      [
        'invoices',
        'i1',
        {
          kind: 'received',
          number: 'FAC-R-01',
          date: '2026-12-10',
          due: '2027-01-10',
          supplier: 's1',
          customer: '',
          taxId: '',
          contract: null,
          certification: null,
          deliveries: [],
          status: 'approved',
          paid: '',
          stated: null,
          vat: 21,
          retention: 5,
          note: '',
          lines: [{ id: 'l1', kind: 'work', ref: 'C01/CUB01', code: 'CUB01', unit: 'm2', summary: 'Cubierta', quantity: 100, price: 38 }]
        }
      ],
      [
        'invoices',
        'i2',
        {
          kind: 'issued',
          number: 'FAC-E-01',
          date: '2026-12-15',
          due: '2027-01-15',
          supplier: null,
          customer: 'Promotora Atlantico SA',
          taxId: 'A15987654',
          contract: null,
          certification: 1,
          deliveries: [],
          status: 'paid',
          paid: '2026-12-20',
          stated: null,
          vat: 21,
          retention: 5,
          note: '',
          lines: [{ id: 'l1', kind: 'work', ref: 'C01/CUB01', code: 'CUB01', unit: 'm2', summary: 'Cubierta', quantity: 100, price: 45 }]
        }
      ]
    ]
  }).budget;
  const seededAmounts = budgetAmounts(seeded);

  // B5 PDF must explicitly warn about missing final cost on ELE01!
  const b5Pdf = budgetReportToSvgPages(seeded, seededAmounts, {
    kind: 'results',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es'
  });
  const b5Svg = b5Pdf.pages.join('\n');
  assert.ok(b5Pdf.pageCount >= 1);
  assert.ok(b5Svg.includes('no tienen coste final conocido'), 'B5 report must warn when missing > 0');
  assert.ok(b5Svg.includes('CUB01'));

  // B6 PDF renders monthly cash flow
  const b6Pdf = budgetReportToSvgPages(seeded, seededAmounts, {
    kind: 'cashFlow',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    header: { date: '2026-12-31' }
  });
  assert.ok(b6Pdf.pageCount >= 1);
  assert.ok(b6Pdf.pages.join('\n').includes('2026-12'));

  // B7 PDF renders received/issued books and journal entries
  const b7Pdf = budgetReportToSvgPages(seeded, seededAmounts, {
    kind: 'accounting',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es'
  });
  const b7Svg = b7Pdf.pages.join('\n');
  assert.ok(b7Pdf.pageCount >= 1);
  assert.ok(b7Svg.includes('FAC-R-01') && b7Svg.includes('FAC-E-01'));

  // Client Excel omits internal B5/B6/B7 sheets by default
  const clientXlsx = await exportBudgetExcel(seeded, seededAmounts, { locale: 'es' });
  const clientSheets = (await listWorkbookSheets(clientXlsx)).sheetNames;
  assert.equal(clientSheets.some((n) => /Coste real|Flujo de caja|Asientos contables/i.test(n)), false);

  // Opt-in internal Excel (`includeResults: true`) includes all 3 B5/B6/B7 sheets
  const internalXlsx = await exportBudgetExcel(seeded, seededAmounts, { locale: 'es', includeResults: true, header: { date: '2026-12-31' } });
  const internalSheets = (await listWorkbookSheets(internalXlsx)).sheetNames;
  assert.ok(internalSheets.some((n) => /Coste real/i.test(n)));
  assert.ok(internalSheets.some((n) => /Flujo de caja/i.test(n)));
  assert.ok(internalSheets.some((n) => /Asientos contables/i.test(n)));
  console.log('PASS 5/5 Round 5 PDF & Excel reports for B5 (with missing warning), B6 and B7');
}

console.log('t312-maintenance-and-round5-reports-test: ALL PASSED');
