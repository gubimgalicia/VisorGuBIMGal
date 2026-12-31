// Report templates (A6): logo JPEG parsing & PDF DCTDecode XObject embedding,
// custom header/footer/accent color, column visibility & custom headings across report kinds,
// custom intro/closing/signature texts, portable JSON export/import validation,
// and browser storage save/load + quota/unavailable error reporting.
// Run: node --experimental-strip-types test/t302-report-templates-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();

const { readBudget } = await import('../src/domain/cost/readBudget.ts');
const { budgetReportToSvgPages } = await import('../src/domain/cost/budgetReport.ts');
const { budgetReportToPdf } = await import('../src/ui/viewer/budgetPdf.ts');
const { inspectPdf } = await import('../src/ui/viewer/svgToPdf.ts');
const {
  createDefaultReportTemplate,
  decodeJpegDataUrl,
  encodeBase64,
  normalizeReportTemplate,
  parseJpegInfo,
  parseReportTemplateJson,
  serializeReportTemplate
} = await import('../src/domain/cost/reportTemplates.ts');
const {
  loadReportTemplates,
  REPORT_TEMPLATES_STORAGE_KEY,
  saveReportTemplates
} = await import('../src/infrastructure/cost/reportTemplateStorage.ts');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`  ok  ${name}`);
}

const utf8 = (text) => new TextEncoder().encode(text);
const HEAD = '~V|x|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const SAMPLE_BC3 =
  `${HEAD}` +
  '~C|OBRA##||Edificio Piloto|0|' +
  '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
  '~C|P01|m3|Hormigón limpieza|100|~C|P02|kg|Acero B500S|2|' +
  '~C|M01|kg|Acero|1.5|3|~C|MO1|h|Oficial|25|1|' +
  '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\|~D|C02#|P02\\1\\500\\|~D|P02|M01\\1\\1\\MO1\\1\\0.02\\|' +
  '~M|C01#\\P01||10|\\Zapata 1\\2\\2.5\\1\\2\\|' +
  '~T|P01|Hormigón HM-20 vertido directo.|';

const parsed = readBudget(utf8(SAMPLE_BC3));
assert.ok(parsed.ok);
const { budget, amounts } = parsed.value;

/** Minimal valid JPEG bitstream (SOI + SOF0 marker with exact W x H and channels + SOS + EOI). */
function makeMinimalJpeg(width, height, components = 3) {
  const bytes = [
    0xff, 0xd8, // SOI
    0xff, 0xc0, // SOF0
    0x00, 8 + components * 3, // length
    0x08, // 8-bit precision
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    components
  ];
  for (let c = 1; c <= components; c++) bytes.push(c, 0x11, 0x00);
  bytes.push(0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9);
  return new Uint8Array(bytes);
}

const LOGO_JPEG = makeMinimalJpeg(160, 80, 3);
const LOGO_DATA_URL = `data:image/jpeg;base64,${encodeBase64(LOGO_JPEG)}`;

await test('JPEG parser reads RGB and grayscale dimensions and rejects invalid/oversized data URLs', () => {
  const rgb = parseJpegInfo(LOGO_JPEG);
  assert.deepEqual(rgb, { width: 160, height: 80, components: 3 });

  const gray = parseJpegInfo(makeMinimalJpeg(64, 32, 1));
  assert.deepEqual(gray, { width: 64, height: 32, components: 1 });

  const decoded = decodeJpegDataUrl(LOGO_DATA_URL);
  assert.ok(decoded);
  assert.equal(decoded.width, 160);
  assert.equal(decoded.height, 80);

  assert.equal(decodeJpegDataUrl('data:image/png;base64,AAAA'), null);
  assert.equal(decodeJpegDataUrl('data:image/jpeg;base64,not-valid-jpeg'), null);
  assert.equal(parseJpegInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), null);
});

await test('logo, custom header, custom footer, accent color, and custom texts render in SVG and valid PDF with DCTDecode XObject', () => {
  const tpl = createDefaultReportTemplate({
    id: 'corp-1',
    name: 'Corporativa',
    accentColor: '#0f766e',
    logo: { dataUrl: LOGO_DATA_URL, width: 160, height: 80, position: 'left' },
    header: {
      subtitle: 'Constructora Atlántico S.L.',
      rightNote: 'Exp. 2026/042',
      showAuthor: true,
      showDate: true,
      showPageNumbers: true
    },
    footer: {
      left: 'Documento confidencial · {project}',
      right: 'Hoja {page} de {total}'
    },
    texts: {
      titleOverride: 'PRESUPUESTO DE LICITACIÓN',
      introText: 'Este presupuesto recoge las mediciones de obra civil del proyecto piloto.',
      closingText: 'En A Coruña, a 31 de diciembre de 2026.',
      signatureLeft: 'El técnico redactor',
      signatureRight: 'La propiedad'
    }
  });

  const pdfRes = budgetReportToPdf(budget, amounts, {
    kind: 'budget',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es-ES',
    header: { project: 'Edificio Piloto', author: 'A. Pérez', date: '2026-12-31' },
    template: tpl
  });

  // Money totals stay exact
  assert.equal(pdfRes.report.totals.pem, amounts.pem);
  assert.equal(pdfRes.report.totals.total, amounts.total);

  const svg = pdfRes.report.pages[0];
  assert.ok(svg.includes('<image '), 'SVG should contain logo image');
  assert.ok(svg.includes('#0f766e'), 'SVG should use custom accent color');
  assert.ok(svg.includes('Constructora Atlántico S.L.'));
  assert.ok(svg.includes('Exp. 2026/042'));
  assert.ok(svg.includes('PRESUPUESTO DE LICITACIÓN'));
  assert.ok(svg.includes('Documento confidencial · Edificio Piloto'));
  assert.ok(svg.includes('Hoja 1 de 1'));
  assert.ok(svg.includes('mediciones de obra civil'));
  assert.ok(svg.includes('En A Coruña, a 31 de diciembre de 2026.'));
  assert.ok(svg.includes('El técnico redactor'));
  assert.ok(svg.includes('La propiedad'));

  // PDF structural integrity + embedded JPEG image XObject
  const info = inspectPdf(pdfRes.bytes);
  assert.equal(info.hasPdfHeader, true);
  assert.equal(info.hasXref, true);
  assert.equal(info.xrefValid, true);
  assert.equal(info.hasEof, true);
  assert.equal(info.pageCount, 1);

  const rawPdf = new TextDecoder('latin1').decode(pdfRes.bytes);
  assert.ok(rawPdf.includes('/Subtype /Image'), 'PDF should embed logo image XObject');
  assert.ok(rawPdf.includes('/Filter /DCTDecode'), 'PDF logo XObject should use DCTDecode');
  assert.ok(rawPdf.includes('/Width 160 /Height 80'), 'PDF logo XObject should preserve exact JPEG dimensions');
  assert.ok(rawPdf.includes('/Im1 Do'), 'PDF page stream should draw /Im1');
});

await test('hiding columns and overriding column headings works cleanly across report kinds without changing totals', () => {
  const tpl = createDefaultReportTemplate({
    columns: {
      showCode: false,
      showUnit: false,
      showQuantity: true,
      showPrice: false,
      showAmount: true,
      showShare: false,
      showDims: false,
      showLongText: false,
      showMeasurementLines: true,
      showPriceInWords: false
    },
    columnLabels: {
      description: 'Concepto de obra',
      quantity: 'Cantidad',
      amount: 'Total línea'
    }
  });

  // Budget report: code/unit/price hidden, custom headings applied, long text hidden
  const bRes = budgetReportToSvgPages(budget, amounts, {
    kind: 'budget',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es-ES',
    template: tpl
  });
  assert.equal(bRes.totals.pem, amounts.pem);
  const bSvg = bRes.pages[0];
  assert.ok(bSvg.includes('Concepto de obra'));
  assert.ok(bSvg.includes('Cantidad'));
  assert.ok(bSvg.includes('Total línea'));
  assert.ok(!bSvg.includes('Hormigón HM-20 vertido directo.'), 'long text should be hidden');
  assert.ok(!bSvg.includes('>Código<'));

  // Price table 1: price in words hidden
  const pt1 = budgetReportToSvgPages(budget, amounts, {
    kind: 'priceTable1',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es-ES',
    template: tpl
  });
  assert.ok(!pt1.pages[0].includes('CIEN EUROS'), 'price in words should be hidden when showPriceInWords is false');

  // Measurements: dims hidden
  const meas = budgetReportToSvgPages(budget, amounts, {
    kind: 'measurements',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es-ES',
    template: tpl
  });
  assert.ok(!meas.pages[0].includes('>Largo<'), 'dimension columns should be hidden when showDims is false');

  // Summary: share hidden
  const sum = budgetReportToSvgPages(budget, amounts, {
    kind: 'summary',
    paper: 'A4',
    orientation: 'portrait',
    locale: 'es-ES',
    template: tpl
  });
  assert.equal(sum.totals.total, amounts.total);
  assert.ok(!sum.pages[0].includes('>%<'));
});

await test('portable JSON export/import round-trips templates and rejects invalid or tampered JSON', () => {
  const tpl = createDefaultReportTemplate({
    id: 'share-1',
    name: 'Plantilla Obra Pública',
    paper: 'A3',
    orientation: 'landscape',
    accentColor: '#b91c1c',
    logo: { dataUrl: LOGO_DATA_URL, width: 160, height: 80, position: 'right' },
    footer: { left: 'Ayuntamiento', right: '{page}/{total}' },
    columnLabels: { quantity: 'Medición real' }
  });

  const json = serializeReportTemplate(tpl);
  const back = parseReportTemplateJson(json);
  assert.ok(back);
  assert.equal(back.name, 'Plantilla Obra Pública');
  assert.equal(back.paper, 'A3');
  assert.equal(back.orientation, 'landscape');
  assert.equal(back.accentColor, '#b91c1c');
  assert.equal(back.logo?.position, 'right');
  assert.equal(back.logo?.width, 160);
  assert.equal(back.columnLabels.quantity, 'Medición real');

  // Reject invalid JSON, wrong version, arrays
  assert.equal(parseReportTemplateJson('{bad json'), null);
  assert.equal(parseReportTemplateJson('[]'), null);
  assert.equal(parseReportTemplateJson(JSON.stringify({ version: 99, name: 'Future' })), null);

  // Sanitize invalid accent color & invalid logo gracefully on normalize
  const sanitized = normalizeReportTemplate({
    version: 1,
    id: 'x',
    name: 'Clean',
    accentColor: 'javascript:alert(1)',
    logo: { dataUrl: 'data:text/html,<b>x</b>', width: 10, height: 10, position: 'left' }
  });
  assert.ok(sanitized);
  assert.equal(sanitized.accentColor, '#1e3a8a');
  assert.equal(sanitized.logo, null);
});

await test('storage saves/loads templates and reports quota & unavailable failures cleanly', () => {
  const mem = new Map();
  const fakeStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem: (k, v) => mem.set(k, v)
  };
  const tpl = createDefaultReportTemplate({ id: 't1', name: 'Estudio A', accentColor: '#15803d' });

  const resOk = saveReportTemplates([tpl], 't1', fakeStorage);
  assert.deepEqual(resOk, { ok: true });
  const loaded = loadReportTemplates(fakeStorage);
  assert.equal(loaded.templates.length, 1);
  assert.equal(loaded.templates[0].name, 'Estudio A');
  assert.equal(loaded.activeId, 't1');

  // QuotaExceededError is reported explicitly
  const fullStorage = {
    getItem: () => null,
    setItem: () => {
      const err = new Error('Quota exceeded');
      err.name = 'QuotaExceededError';
      throw err;
    }
  };
  assert.deepEqual(saveReportTemplates([tpl], 't1', fullStorage), { ok: false, reason: 'quota' });

  // Unavailable storage is reported explicitly
  assert.deepEqual(saveReportTemplates([tpl], 't1', null), { ok: false, reason: 'unavailable' });

  // Corrupt stored JSON does not crash load
  mem.set(REPORT_TEMPLATES_STORAGE_KEY, '{corrupt');
  assert.deepEqual(loadReportTemplates(fakeStorage), { templates: [], activeId: null });
});

console.log(`PASS t302-report-templates (${passed} tests)`);
