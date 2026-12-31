// Unit tests for A7 (item images & files, BC3 ~G/~F records, orphan file cleanup, PDF & Excel output)
// and Round 2 reports for A3 (costs & margins PDF/Excel) and A4 (certified lines PDF/Excel).
// Run: node --experimental-strip-types test/t304-attachments-and-round2-reports-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { parseBc3 } = await import('../src/domain/cost/bc3Read.ts');
const { writeBc3 } = await import('../src/domain/cost/bc3Write.ts');
const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetAmounts } = await import('../src/domain/cost/amounts.ts');
const { readExtras, writeExtras } = await import('../src/domain/cost/extrasFile.ts');
const { certifyLines } = await import('../src/domain/cost/certifiedLines.ts');
const { exportBudgetExcel } = await import('../src/domain/cost/budgetExcel.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const { inspectPdf } = await import('../src/ui/viewer/svgToPdf.ts');
const { listWorkbookSheets, readXlsxRowsByColumnLetters } = await import('../src/domain/spreadsheet/xlsxReader.ts');
const { createBudgetStore } = await import('../src/ui/stores/budgetStore.ts');
const { parseBc3Attachments, bc3AttachmentsForConcept } = await import('../src/domain/cost/bc3Attachments.ts');
const A = await import('../src/domain/cost/itemAttachments.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

// Minimal valid 1x1 RGB JPEG (base64 decoded)
const TINY_JPEG = Uint8Array.from(
  Buffer.from(
    '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
    'base64'
  )
);

const enc = (text) => new TextEncoder().encode(text);
const BC3_WITH_REFS = enc(
  '~V|VisorGuBIMGal|FIEBDC-3/2020|p||UTF-8||2|||https://cdn.example.org/obra/|' +
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|' +
    '~C|OBRA##||Edificio A7|0|' +
    '~C|C01#||Estructura|0|' +
    '~C|P01|m3|Hormigón armado|120|~C|P02|m2|Encofrado losa|30|~C|P03|ud|Puerta cortafuegos|450|' +
    '~D|OBRA##|C01#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\P03\\1\\2\\|' +
    '~M|C01#\\P01|1\\1\\|10|\\Zapata Z1\\1\\2\\2\\1\\\\Zapata Z2\\1\\3\\2\\1\\\\|' +
    '~G|P01|fotos/zapata.jpg\\detalle.dxf\\|' +
    '~F|P03|4\\fichas/puerta-ei60.pdf\\Ficha técnica EI60\\|'
);

await test('reads BC3 ~G and ~F records without unusedRecords warnings and preserves them on writeBc3', () => {
  const first = parseBc3(BC3_WITH_REFS);
  assert.equal(first.warnings.some((w) => w.kind === 'unusedRecords'), false);
  const refs = parseBc3Attachments(first.budget.rawRecords, first.budget.header.baseUrl);
  assert.equal(refs.get('P01').length, 2);
  assert.equal(refs.get('P01')[0].kind, 'image');
  assert.equal(refs.get('P01')[0].url, 'https://cdn.example.org/obra/fotos/zapata.jpg');
  assert.equal(refs.get('P01')[1].kind, 'drawing');
  const p03Refs = bc3AttachmentsForConcept(first.budget, 'P03');
  assert.equal(p03Refs.length, 1);
  assert.equal(p03Refs[0].fileName, 'fichas/puerta-ei60.pdf');
  assert.equal(p03Refs[0].description, 'Ficha técnica EI60');
  assert.equal(p03Refs[0].kind, 'document');

  // Round-trip write preserves ~G and ~F losslessly
  const written = writeBc3(first.budget);
  const again = parseBc3(written.bytes);
  assert.equal(again.warnings.some((w) => w.kind === 'unusedRecords'), false);
  assert.equal(bc3AttachmentsForConcept(again.budget, 'P01').length, 2);
  assert.equal(bc3AttachmentsForConcept(again.budget, 'P03').length, 1);
});

await test('attaches images/files in Budget.extras, follows renames/duplicates, prunes orphan files, and round-trips .datos5d', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([BC3_WITH_REFS], 'a7.bc3'));

  // Rejects empty and >10 MB files
  assert.deepEqual(A.addAttachmentRows(store.getState().read.budget, 'P01', { name: 'vacio.jpg', blob: new Blob([]) }), {
    ok: false,
    reason: 'empty'
  });
  const fakeBig = { size: A.MAX_ATTACHMENT_BYTES + 1, type: 'application/pdf' };
  assert.deepEqual(A.addAttachmentRows(store.getState().read.budget, 'P01', { name: 'huge.pdf', blob: fakeBig }), {
    ok: false,
    reason: 'tooLarge'
  });

  // Attach JPEG image + PDF document to P01
  const addImg = A.addAttachmentRows(store.getState().read.budget, 'P01', {
    name: 'zapata.jpg',
    blob: new Blob([TINY_JPEG], { type: 'image/jpeg' }),
    caption: 'Hormigonado zapata Z1',
    bc3Ref: 'fotos/zapata.jpg'
  });
  assert.equal(addImg.ok, true);
  assert.equal(store.edit({ do: 'extras', rows: addImg.rows }), null);

  const addPdf = A.addAttachmentRows(store.getState().read.budget, 'P01', {
    name: 'ensayo.pdf',
    blob: new Blob([enc('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }),
    caption: 'Certificado probetas'
  });
  assert.equal(addPdf.ok, true);
  assert.equal(store.edit({ do: 'extras', rows: addPdf.rows }), null);

  assert.equal(A.attachmentsOf(store.getState().read.budget, 'P01').length, 2);
  assert.equal(A.orphanFileKeys(store.getState().read.budget).length, 0);
  // Linking matches BC3 ref `fotos/zapata.jpg`
  const matches = A.matchBc3Attachments(store.getState().read.budget, 'P01');
  assert.ok(matches.find((m) => m.ref.fileName === 'fotos/zapata.jpg')?.linked);
  assert.equal(matches.find((m) => m.ref.fileName === 'detalle.dxf')?.linked, null);

  // Rename concept P01 -> P01A: attachments follow the new code
  assert.equal(store.edit({ do: 'code', key: 'P01', code: 'P01A' }), null);
  assert.equal(A.attachmentsOf(store.getState().read.budget, 'P01A').length, 2);
  assert.equal(A.attachmentsOf(store.getState().read.budget, 'P01').length, 0);

  // Duplicate item P01A: copy shares fileKeys; deleting copy keeps files, deleting original prunes them!
  assert.equal(store.edit({ do: 'duplicate', ids: ['C01/P01A'] }), null);
  const copyItem = store.getState().read.budget.root.children[0].children[1];
  assert.equal(A.attachmentsOf(store.getState().read.budget, copyItem.concept).length, 2);
  assert.equal(store.edit({ do: 'delete', ids: [copyItem.id] }), null);
  assert.equal(Object.keys(store.getState().read.budget.extras.files).length, 2, 'files still referenced by P01A');

  // Round-trip through .datos5d ZIP
  const zipBytes = await writeExtras(store.getState().read.budget);
  const restored = await readExtras(zipBytes);
  assert.equal('refused' in restored, false);
  assert.equal(restored.unread, 0);
  assert.equal(restored.extras.attachments.P01A.length, 2);
  const imgKey = restored.extras.attachments.P01A[0].fileKey;
  assert.deepEqual(new Uint8Array(await restored.extras.files[imgKey].data.arrayBuffer()), TINY_JPEG);

  // Remove one attachment -> its fileKey is pruned immediately; undo brings both back!
  const pdfAtt = A.attachmentsOf(store.getState().read.budget, 'P01A')[1];
  assert.equal(store.edit({ do: 'extras', rows: A.removeAttachmentRows(store.getState().read.budget, 'P01A', pdfAtt.id) }), null);
  assert.equal(Object.keys(store.getState().read.budget.extras.files).length, 1);
  assert.equal(A.orphanFileKeys(store.getState().read.budget).length, 0);
  store.undoEdit();
  assert.equal(Object.keys(store.getState().read.budget.extras.files).length, 2);

  // Deleting P01A completely prunes all its referenced files automatically via followedExtras!
  assert.equal(store.edit({ do: 'delete', ids: ['C01/P01A'] }), null);
  assert.equal(store.getState().read.budget.extras?.files, undefined);
  assert.equal(store.getState().read.budget.extras?.attachments, undefined);
});

await test('A7 embeds item images & file notes in PDF reports and exports Adjuntos sheet in Excel', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([BC3_WITH_REFS], 'a7.bc3'));
  const r1 = A.addAttachmentRows(store.getState().read.budget, 'P01', {
    name: 'zapata.jpg',
    blob: new Blob([TINY_JPEG], { type: 'image/jpeg' }),
    caption: 'Foto zapata Z1',
    includeInReport: true
  });
  store.edit({ do: 'extras', rows: r1.rows });
  const r2 = A.addAttachmentRows(store.getState().read.budget, 'P01', {
    name: 'oculto.jpg',
    blob: new Blob([TINY_JPEG], { type: 'image/jpeg' }),
    caption: 'No imprimir',
    includeInReport: false
  });
  store.edit({ do: 'extras', rows: r2.rows });
  const r3 = A.addAttachmentRows(store.getState().read.budget, 'P02', {
    name: 'ficha-encofrado.pdf',
    blob: new Blob([enc('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }),
    caption: 'Sistema modular'
  });
  store.edit({ do: 'extras', rows: r3.rows });

  const { budget, amounts } = store.getState().read;
  const prepared = await A.prepareReportAttachments(budget);
  assert.equal(prepared.P01.images.length, 1, 'only includeInReport: true image included');
  assert.equal(prepared.P02.files.length, 1);
  assert.equal(prepared.P03.externalRefs.length, 1);

  const pdf = budgetReportToPdf(budget, amounts, {
    kind: 'budget',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es',
    includeAttachments: true,
    reportAttachments: prepared
  });
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.xrefValid, true);
  assert.equal(info.hasEof, true);
  const rawPdf = new TextDecoder('latin1').decode(pdf.bytes);
  assert.ok(rawPdf.includes('/Subtype /Image'), 'PDF contains image XObject');
  assert.ok(rawPdf.includes('/Filter /DCTDecode'), 'PDF embeds JPEG with DCTDecode');
  assert.ok(pdf.report.pages.some((p) => p.includes('Foto zapata Z1')), 'image caption rendered');
  assert.ok(pdf.report.pages.every((p) => !p.includes('No imprimir')), 'excluded attachment omitted');
  assert.ok(pdf.report.pages.some((p) => p.includes('ficha-encofrado.pdf')), 'attached PDF file listed');
  assert.ok(pdf.report.pages.some((p) => p.includes('fichas/puerta-ei60.pdf')), 'unlinked BC3 ref listed');

  // Excel includes Adjuntos sheet
  const xlsx = await exportBudgetExcel(budget, amounts, { locale: 'es' });
  const meta = await listWorkbookSheets(xlsx);
  assert.ok(meta.sheetNames.includes('Adjuntos'), `expected Adjuntos sheet in ${meta.sheetNames}`);
  const attSheet = await readXlsxRowsByColumnLetters(xlsx, { sheetName: 'Adjuntos' });
  assert.ok(attSheet.rows.length >= 4);
});

await test('Round 2 reports: A3 costs & margins PDF + Excel warn when missing items exist', async () => {
  const store = createBudgetStore(async (bytes, cs) => readBudget(bytes, cs));
  await store.open(new File([BC3_WITH_REFS], 'a7.bc3'));
  // Set costs on P01 (90 vs sale 120) and P02 (20 vs sale 30); leave P03 without cost!
  store.edit({ do: 'extras', rows: [['costs', 'P01', 90], ['costs', 'P02', 20]] });
  const { budget, amounts } = store.getState().read;

  const pdf = budgetReportToPdf(budget, amounts, {
    kind: 'costs',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es'
  });
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.xrefValid, true);
  assert.equal(pdf.report.marginsSummary.missing.length, 1);
  // Cost = 10*90 + 20*20 = 1300; Sale(costed) = 10*120 + 20*30 = 1800; Direct margin = 500
  assert.equal(pdf.report.marginsSummary.items.get('').cost, 1300);
  assert.equal(pdf.report.marginsSummary.items.get('').sale, 1800);
  assert.ok(pdf.report.pages.some((p) => p.includes('1 partida(s) con medici')), 'PDF warns about missing cost item');
  assert.ok(pdf.report.pages.some((p) => p.includes('Sin coste')), 'PDF marks uncosted item');

  const xlsx = await exportBudgetExcel(budget, amounts, { locale: 'es', includeCosts: true });
  const meta = await listWorkbookSheets(xlsx);
  assert.ok(meta.sheetNames.includes('Costes y márgenes'));
  const costSheet = await readXlsxRowsByColumnLetters(xlsx, { sheetName: 'Costes y márgenes' });
  const textBlob = JSON.stringify(costSheet.rows);
  assert.ok(textBlob.includes('1 partida(s) con medición no tienen precio de coste'));
});

await test('Round 2 reports: A4 certified lines appear in Certification PDF and Líneas certificadas Excel sheet', async () => {
  const { budget } = parseBc3(BC3_WITH_REFS);
  const amounts = budgetAmounts(budget);
  const p01 = budget.root.children[0].children[0];
  // Cert 1: Zapata Z1 (4 m3)
  const cert1 = certifyLines(budget, { number: 1, date: '2026-12-15', quantities: {} }, [
    { item: p01, rows: new Map([[0, 4]]) }
  ]);
  // Cert 2: Zapata Z1 (4 m3) + half of Zapata Z2 (3 m3) + unallocated rest (1 m3)
  const cert2 = certifyLines(budget, { ...cert1, number: 2, date: '2026-12-31' }, [
    { item: p01, rows: new Map([[1, 3]]), rest: 1 }
  ]);

  const pdf = budgetReportToPdf(budget, amounts, {
    kind: 'certification',
    paper: 'A4',
    orientation: 'landscape',
    locale: 'es',
    certification: cert2,
    previousCertification: cert1,
    includeMeasurementLines: true
  });
  const info = inspectPdf(pdf.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.xrefValid, true);
  assert.ok(pdf.report.pages.some((p) => p.includes('Zapata Z1')), 'Cert PDF includes certified line Z1');
  assert.ok(pdf.report.pages.some((p) => p.includes('Zapata Z2')), 'Cert PDF includes certified line Z2');
  assert.ok(pdf.report.pages.some((p) => p.includes('Sin detalle de l')), 'Cert PDF includes unallocated rest');

  const xlsx = await exportBudgetExcel(budget, amounts, {
    locale: 'es',
    certification: cert2,
    previousCertification: cert1
  });
  const meta = await listWorkbookSheets(xlsx);
  assert.ok(meta.sheetNames.includes('Líneas certificadas'));
  const linesSheet = await readXlsxRowsByColumnLetters(xlsx, { sheetName: 'Líneas certificadas' });
  const blob = JSON.stringify(linesSheet.rows);
  assert.ok(blob.includes('Zapata Z1') && blob.includes('Zapata Z2') && blob.includes('Sin detalle de línea'));
});

console.log(`t304: ${passed} passed`);
