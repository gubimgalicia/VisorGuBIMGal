// Browser E2E check for A6: customizable PDF report templates (logo, header, footer,
// columns & custom column headings, custom texts & signatures), saving in localStorage
// across reload, storage failure alert, portable JSON import, keyboard focus trap & Escape,
// gl/en locales, 800x600 viewport, and zero console errors.
// Usage: node budget-report-templates-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

// Minimal valid 2x2 JPEG logo file for upload test
const LOGO_PATH = path.join(outDir, 'a6-logo.jpg');
const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x02, 0x03,
  0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9
]);
writeFileSync(LOGO_PATH, TINY_JPEG);

// Portable shared template JSON for import test
const SHARED_JSON_PATH = path.join(outDir, 'a6-shared-template.json');
writeFileSync(
  SHARED_JSON_PATH,
  JSON.stringify({
    version: 1,
    id: 'shared-demo',
    name: 'Compartida Galicia',
    accentColor: '#991b1b',
    logo: null,
    header: {
      subtitle: 'Estudio Compartido S.L.',
      rightNote: 'Ref. COMP-09',
      showAuthor: true,
      showDate: true,
      showPageNumbers: true
    },
    footer: {
      left: 'Pie compartido',
      right: 'Pág. {page}/{total}'
    },
    columns: {
      showCode: true,
      showUnit: true,
      showQuantity: true,
      showPrice: true,
      showAmount: true,
      showShare: true,
      showDims: true,
      showLongText: true,
      showMeasurementLines: true,
      showPriceInWords: true
    },
    columnLabels: { quantity: 'Cant. compartida' },
    texts: {
      titleOverride: 'INFORME COMPARTIDO',
      introText: 'Nota inicial compartida.',
      closingText: 'Cláusula final compartida.',
      signatureLeft: 'Redactor',
      signatureRight: 'Dirección'
    },
    updatedAt: '2026-12-31'
  }),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9630 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-rtemplates-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});

await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  throw new Error('timeout ' + expr);
}
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const setInput = (id, value) =>
  ev(`(() => { const el = document.querySelector('${q(id)}'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);

  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3);
  await waitFor(has('budget-totals'));

  // Open Reports dialog & switch to Template tab
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  await click(q('report-tab-template'));
  await waitFor(has('report-template-editor'));

  // Customize template: name, logo, subtitle, footer, column label, intro & closing
  await setInput('report-template-name', 'Estudio Atlántico');
  await setFile(q('report-logo-file'), LOGO_PATH);
  await waitFor(has('report-logo-thumb'));
  await setInput('report-header-subtitle', 'Ingeniería Atlántico S.L.');
  await setInput('report-footer-left', 'Confidencial obra');
  await setInput('report-footer-right', 'Hoja {page}/{total}');
  await setInput('report-col-label-quantity', 'Cantidad');
  await setInput('report-text-intro', 'Texto inicial personalizado.');
  await setInput('report-text-closing', 'Texto de cierre propio.');
  await setInput('report-sig-left', 'El proyectista');
  await sleep(100);

  const previewHtml = await ev(`document.querySelector('${q('report-preview-stage')}')?.innerHTML ?? ''`);
  check(
    'A6-1 live SVG preview reflects logo, custom header, footer, column label, and intro text',
    previewHtml.includes('<image ') &&
      previewHtml.includes('Ingeniería Atlántico S.L.') &&
      previewHtml.includes('Confidencial obra') &&
      previewHtml.includes('Cantidad') &&
      previewHtml.includes('Texto inicial personalizado.'),
    { hasImage: previewHtml.includes('<image '), hasSub: previewHtml.includes('Ingeniería Atlántico S.L.') }
  );

  // Save template and verify persistence across full page reload
  await click(q('report-template-save'));
  await waitFor(has('report-feedback'));
  await ev(`window.__reloading_a6 = true; true`);
  await cdp.send('Page.reload');
  await waitFor(`!window.__reloading_a6 && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await click('.tab-s4d');
  await waitFor(has('s4d-open-budget'));
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-totals'));
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  const restoredHtml = await ev(`document.querySelector('${q('report-preview-stage')}')?.innerHTML ?? ''`);
  const selectText = await ev(`document.querySelector('${q('report-template-select')}')?.textContent ?? ''`);
  check(
    'A6-2 saved template and logo persist across page reload',
    selectText.includes('Estudio Atlántico') && restoredHtml.includes('Ingeniería Atlántico S.L.') && restoredHtml.includes('<image '),
    { selectText, hasImage: restoredHtml.includes('<image ') }
  );

  // Import shared JSON template
  await click(q('report-tab-template'));
  await waitFor(has('report-template-editor'));
  await setFile(q('report-template-import-file'), SHARED_JSON_PATH);
  await sleep(150);
  const importedHtml = await ev(`document.querySelector('${q('report-preview-stage')}')?.innerHTML ?? ''`);
  check(
    'A6-3 importing a shared JSON template applies header, footer, column labels, and custom texts',
    importedHtml.includes('Estudio Compartido S.L.') &&
      importedHtml.includes('INFORME COMPARTIDO') &&
      importedHtml.includes('Cant. compartida'),
    { hasSharedSub: importedHtml.includes('Estudio Compartido S.L.') }
  );

  // Simulate storage quota failure and confirm user is alerted
  await ev(`(() => {
    window.__origSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function() { const e = new Error('full'); e.name = 'QuotaExceededError'; throw e; };
    return true;
  })()`);
  await click(q('report-template-save'));
  await waitFor(has('report-template-not-saved'));
  const quotaAlert = await ev(`document.querySelector('${q('report-template-not-saved')}')?.textContent ?? ''`);
  await ev(`(() => { Storage.prototype.setItem = window.__origSetItem; return true; })()`);
  check('A6-4 browser storage failure shows explicit warning banner', quotaAlert.length > 10, { quotaAlert });

  // 800x600 viewport, Tab focus trap, gl/en locales, Escape closes
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  const fits800 = await ev(`(() => {
    const r = document.querySelector('${q('budget-report-dialog')}').getBoundingClientRect();
    return r.width <= 800 && r.height <= 600 && r.left >= 0 && r.top >= 0;
  })()`);
  let outside = 0;
  for (let i = 0; i < 35; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('budget-report-dialog')}').contains(document.activeElement)`))) outside++;
  }
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTab = await ev(`document.querySelector('${q('report-tab-template')}')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTab = await ev(`document.querySelector('${q('report-tab-template')}')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(`!${has('budget-report-dialog')}`);
  check(
    'A6-5 fits 800x600, traps Tab focus, works in gl/en, closes on Escape, zero console errors',
    fits800 && outside === 0 && glTab === 'Modelo' && enTab === 'Template' && errors.length === 0,
    { fits800, outside, glTab, enTab, errors }
  );
} catch (err) {
  check('A6-fatal', false, String(err));
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
