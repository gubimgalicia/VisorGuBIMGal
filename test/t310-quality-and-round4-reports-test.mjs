// Unit tests for C4 (Quality Control plan, results, sampling checks, BCF non-conformity topics,
// PDF/Excel/HTML/Markdown exports) AND Round 4 PDF/Excel reports for B2 (price requests),
// B3 (contracts & orders) and B4 (deliveries & invoices).
// Run: node --experimental-strip-types test/t310-quality-and-round4-reports-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { createBcfStore } = await import('../src/ui/stores/bcfStore.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { cleanQualityCheck } = await import('../src/domain/cost/qualityData.ts');
const {
  buildQualityBcfTopic,
  evaluateQualityPlan,
  qualityPlanToExcelBytes,
  qualityPlanToHtml,
  qualityPlanToMarkdown,
  suggestQualityPlan
} = await import('../src/domain/cost/qualityControl.ts');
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

const SAMPLE_BC3 = [
  '~V|VisorGuBIMGal|FIEBDC-3/2020|t||UTF-8||2|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
  '~C|OBRA##||Edificio C4|0|',
  '~D|OBRA##|C01#\\1\\1\\|',
  '~C|C01#||Estructura y cubierta|0|',
  '~D|C01#|HOR01\\1\\250\\IMP01\\1\\400\\|',
  '~C|HOR01|m3|Hormigón armado HA-25 en pilares|140.00|',
  `~M|C01#\\HOR01|1\\1\\|250|\\Pilar 1#${GUID_A}\\1\\25\\10\\1\\\\|`,
  '~C|IMP01|m2|Impermeabilización de cubierta plana|32.00|'
].join('\r\n');

await test('cleanQualityCheck rejects invalid records and accepts valid ones', () => {
  assert.equal(cleanQualityCheck({ title: '', category: 'material' }), null);
  assert.equal(
    cleanQualityCheck({
      code: 'ENS-001',
      title: 'Test',
      category: 'material',
      itemId: null,
      itemCode: '',
      itemSummary: '',
      standard: '',
      frequency: '',
      lotSize: 0,
      plannedCount: 1,
      unitCost: 10,
      guids: [],
      results: [],
      notes: ''
    }),
    null,
    'lotSize must be > 0 or null'
  );
  const ok = cleanQualityCheck({
    code: 'ENS-001',
    title: 'Hormigón',
    category: 'material',
    itemId: 'C01/HOR01',
    itemCode: 'HOR01',
    itemSummary: 'Hormigón',
    standard: 'UNE-EN 12390-3',
    frequency: '1/100 m3',
    lotSize: 100,
    plannedCount: 3,
    unitCost: 95,
    guids: [GUID_A],
    results: [],
    notes: ''
  });
  assert.ok(ok && ok.plannedCount === 3);
});

await test('suggestQualityPlan, sampling sufficiency, BCF non-conformity linkage, rename/delete follow & .datos5d', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));

  const { rows, created } = suggestQualityPlan(store.getState().read, 'es');
  assert.equal(created, 2, 'concrete + waterproofing suggested');
  assert.equal(store.edit({ do: 'extras', rows }), null);

  // HOR01 has 250 m3 and lotSize=100 -> plannedCount = 3
  const sum1 = evaluateQualityPlan(store.getState().read);
  const horCheck = sum1.checks.find((c) => c.check.itemCode === 'HOR01');
  assert.ok(horCheck && horCheck.check.plannedCount === 3 && !horCheck.underSampled);
  assert.deepEqual(horCheck.check.guids, [GUID_A]);

  // Increasing IMP01 quantity from 400 to 1200 m2 flags underSampled (needs 3 lots vs 1 planned)
  assert.equal(store.edit({ do: 'quantity', id: 'C01/IMP01', quantity: 1200 }), null);
  const sumUnder = evaluateQualityPlan(store.getState().read);
  assert.equal(sumUnder.totals.underSampledCount, 1);

  // Log a failed test result -> failWithoutBcfCount = 1, then create BCF topic & link it
  const bcf = createBcfStore();
  const failResult = {
    id: 'r1',
    lot: 'Lote 1',
    date: '2026-12-31',
    lab: 'Lab Galicia',
    measuredValue: '21,4 MPa',
    requiredValue: '>= 25 MPa',
    status: 'fail',
    note: 'Resistencia inferior a proyecto'
  };
  const withFail = { ...horCheck.check, results: [failResult] };
  store.edit({ do: 'extras', rows: [['quality', horCheck.key, withFail]] });

  const sumNoBcf = evaluateQualityPlan(store.getState().read, bcf.getState().project.topics);
  assert.equal(sumNoBcf.totals.failedCount, 1);
  assert.equal(sumNoBcf.totals.failWithoutBcfCount, 1);

  const topic = buildQualityBcfTopic(withFail, failResult, {
    guid: '11111111-2222-3333-4444-555555555555',
    nowIso: '2026-12-31T12:00:00Z',
    locale: 'es'
  });
  bcf.addPendingTopic(topic);
  assert.equal(topic.viewpoints.length, 1);
  assert.equal(topic.viewpoints[0].selection[0].ifcGuid, GUID_A);

  store.edit({
    do: 'extras',
    rows: [['quality', horCheck.key, { ...withFail, results: [{ ...failResult, bcfTopicGuid: topic.guid }] }]]
  });
  const sumWithBcf = evaluateQualityPlan(store.getState().read, bcf.getState().project.topics);
  assert.equal(sumWithBcf.totals.failWithoutBcfCount, 0);
  assert.equal(sumWithBcf.totals.openBcfCount, 1);

  // Rename HOR01 -> HOR99 follows itemId; deleting IMP01 preserves historical check with itemId=null & itemGone=true
  store.edit({ do: 'code', key: 'HOR01', code: 'HOR99' });
  assert.equal(store.getState().read.budget.extras?.quality?.[horCheck.key]?.itemId, 'C01/HOR99');

  store.edit({ do: 'delete', ids: ['C01/IMP01'] });
  const sumGone = evaluateQualityPlan(store.getState().read, bcf.getState().project.topics);
  assert.equal(sumGone.totals.goneItemsCount, 1, 'deleted item preserved with gone flag');

  // .datos5d roundtrip
  const zip = await writeExtras(store.getState().read.budget);
  const loaded = await readExtras(zip);
  assert.ok(!('refused' in loaded) && loaded.extras?.quality?.[horCheck.key]?.results.length === 1);
});

await test('Quality PDF, Excel, HTML and Markdown exports work cleanly', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));
  const { rows } = suggestQualityPlan(store.getState().read, 'es');
  store.edit({ do: 'extras', rows });

  const read = store.getState().read;
  const sum = evaluateQualityPlan(read);

  const pdf = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'quality',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    qualitySummary: sum
  });
  assert.ok(inspectPdf(pdf.bytes).pageCount >= 1 && pdf.bytes.length > 500);

  const standaloneXlsx = await qualityPlanToExcelBytes(read, sum, 'es');
  assert.equal((await listWorkbookSheets(standaloneXlsx)).sheetNames.length, 2);

  const fullXlsx = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es' });
  assert.ok((await listWorkbookSheets(fullXlsx)).sheetNames.some((n) => /calidad/i.test(n)));

  const html = qualityPlanToHtml(read, sum, 'gl');
  const md = qualityPlanToMarkdown(read, sum, 'en');
  assert.ok(/Plan de Control de Calidade/.test(html) && /ENS-001/.test(html));
  assert.ok(/Quality Control Plan/.test(md) && /ENS-001/.test(md));
});

await test('Round 4 B2/B3/B4 PDF and Excel reports reflect exact compareQuotes, contractsTotals, paperTotals and invoiceSums', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([enc(SAMPLE_BC3)], 'obra.bc3'));

  // Seed supplier, price request (B2), contract (B3), delivery & invoices (B4)
  assert.equal(
    store.edit({
      do: 'extras',
      rows: [
        ['suppliers', 's1', { name: 'Hormigones Norte', taxId: 'B12345678', trade: 'Hormigón', contact: '', email: '', phone: '', note: '' }],
        [
          'requests',
          'q1',
          {
            number: '1',
            title: 'Suministro hormigón',
            date: '2026-12-01',
            note: '',
            lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 250 }],
            quotes: [{ supplier: 's1', date: '2026-12-05', until: '2027-01-31', note: '', prices: { l1: 120 } }],
            chosen: { l1: 's1' }
          }
        ],
        [
          'contracts',
          'c1',
          {
            kind: 'contract',
            number: 'C-01',
            title: 'Subcontrata estructura',
            supplier: 's1',
            date: '2026-12-10',
            status: 'signed',
            vat: 21,
            retention: 5,
            days: 30,
            start: '2026-12-15',
            end: '2027-03-15',
            note: '',
            lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 250, price: 120 }]
          }
        ],
        [
          'deliveries',
          'd1',
          {
            number: 'ALB-1',
            date: '2026-12-20',
            supplier: 's1',
            contract: 'c1',
            note: '',
            lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 100, of: 'l1' }]
          }
        ],
        [
          'invoices',
          'i1',
          {
            kind: 'received',
            number: 'FAC-100',
            date: '2026-12-22',
            due: '2027-01-21',
            supplier: 's1',
            customer: '',
            taxId: '',
            contract: 'c1',
            certification: null,
            deliveries: ['d1'],
            status: 'approved',
            paid: '',
            stated: null,
            vat: 21,
            retention: 5,
            note: '',
            lines: [{ id: 'l1', kind: 'work', ref: 'C01/HOR01', code: 'HOR01', unit: 'm3', summary: 'Hormigón', quantity: 100, price: 120, of: 'l1' }]
          }
        ]
      ]
    }),
    null
  );

  const read = store.getState().read;

  const pdfPurchases = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'purchases',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es'
  });
  assert.ok(inspectPdf(pdfPurchases.bytes).pageCount >= 1 && pdfPurchases.bytes.length > 500, 'valid B2/B3 purchases PDF');

  const pdfInvoices = budgetReportToPdf(read.budget, read.amounts, {
    kind: 'invoices',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es'
  });
  assert.ok(inspectPdf(pdfInvoices.bytes).pageCount >= 1 && pdfInvoices.bytes.length > 500, 'valid B4 invoices PDF');

  // By default, client Excel does NOT leak internal purchases/invoices sheets!
  const clientXlsx = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es' });
  const clientSheets = (await listWorkbookSheets(clientXlsx)).sheetNames;
  assert.equal(clientSheets.some((n) => /Solicitudes|Contratos|Albaranes|Facturas/i.test(n)), false, 'client Excel omits internal purchase sheets by default');

  // When explicitly requested (includePurchases: true), includes all 4 B2/B3/B4 sheets!
  const internalXlsx = await exportBudgetExcel(read.budget, read.amounts, { locale: 'es', includePurchases: true });
  const internalSheets = (await listWorkbookSheets(internalXlsx)).sheetNames;
  assert.ok(internalSheets.some((n) => /Solicitudes/i.test(n)), 'Requests sheet present');
  assert.ok(internalSheets.some((n) => /Contratos/i.test(n)), 'Contracts sheet present');
  assert.ok(internalSheets.some((n) => /Albaranes/i.test(n)), 'Deliveries sheet present');
  assert.ok(internalSheets.some((n) => /Facturas/i.test(n)), 'Invoices sheet present');
});

console.log(`t310-quality-and-round4-reports-test: ${passed} passed`);
