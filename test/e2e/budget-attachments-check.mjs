// Browser E2E check for A7 (item images & files, BC3 ~G/~F external refs, lightbox preview,
// embedding images & files in PDF report preview) + Round 2 A3 costs report option,
// 800x600 viewport, gl/en locales, and zero console errors.
// Usage: node budget-attachments-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const TINY_JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64'
);
const BC3_PATH = path.join(outDir, 'a7-obra.bc3');
const IMG_PATH = path.join(outDir, 'zapata-foto.jpg');
const PDF_PATH = path.join(outDir, 'ficha-tecnica.pdf');

writeFileSync(
  BC3_PATH,
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|' +
    '~C|OBRA##||Obra A7|0|~C|C01#||Estructura|0|' +
    '~C|P01|m3|Hormigón zapata|120|~C|P02|m2|Encofrado|25|' +
    '~D|OBRA##|C01#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|' +
    '~G|P01|plano-zapata.dxf\\|~F|P01|4\\ficha-bc3.pdf\\Ficha oficial\\|',
  'utf8'
);
writeFileSync(IMG_PATH, TINY_JPEG);
writeFileSync(PDF_PATH, '%PDF-1.4\n%%EOF\n', 'utf8');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9670 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-attachments-${mode}`)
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
async function waitFor(expr, timeout = 60000) {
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
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const setFiles = async (selector, filePaths) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: filePaths });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  // Open BC3 with ~G and ~F records
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFiles(q('bc3-file-input'), [BC3_PATH]);
  await waitFor(has('budget-totals'));

  // Select P01 and open Adjuntos tab
  await ev(`document.querySelector('[data-testid="budget-row"][data-item-id="C01/P01"] button[aria-pressed]').click(); true`);
  await waitFor(has('budget-tab-attachments'));
  await click(q('budget-tab-attachments'));
  await waitFor(has('item-attachments-tab'));

  // Verify BC3 ~G / ~F references appear
  const bc3RefCount = await ev(`document.querySelectorAll('${q('attachment-bc3-ref-row')}').length`);
  check('A7-1 displays BC3 ~G/~F external file references in item detail', bc3RefCount === 2, { bc3RefCount });

  // Attach image + PDF file
  await setFiles(q('attachment-file-input'), [IMG_PATH, PDF_PATH]);
  await waitFor(`document.querySelectorAll('[data-testid^="attachment-row-"]').length === 2`);

  // Edit image caption
  await ev(`(() => { const el = document.querySelector('[data-testid="attachment-caption-att-1"]'); el.value = 'Detalle zapata'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(60);

  // Open lightbox preview and close with Escape
  await ev(`document.querySelector('[data-testid="attachment-row-att-1"] button').click(); true`);
  await waitFor(has('attachment-lightbox'));
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(`!${has('attachment-lightbox')}`);
  const hasSaveData = await ev(has('budget-save-data'));
  check(
    'A7-2 attaches image and PDF, edits caption, opens/closes lightbox with Escape, marks data unsaved',
    hasSaveData,
    { hasSaveData }
  );

  // Open Reports dialog -> verify image, caption, PDF file & BC3 ref render in live SVG preview
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  await waitFor(`document.querySelector('[data-testid="report-preview-stage"] svg')?.innerHTML?.includes('<image')`);
  const previewHasAll = await ev(`(() => {
    const html = document.querySelector('[data-testid="report-preview-stage"]')?.innerHTML ?? '';
    return {
      img: html.includes('<image'),
      caption: html.includes('Detalle zapata'),
      pdfFile: html.includes('ficha-tecnica.pdf'),
      bc3Ref: html.includes('plano-zapata.dxf')
    };
  })()`);
  check(
    'A7-3 report preview embeds attached image, caption, file list, and BC3 refs',
    previewHasAll.img && previewHasAll.caption && previewHasAll.pdfFile && previewHasAll.bc3Ref,
    previewHasAll
  );

  // Close report dialog with Escape
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(`!${has('budget-report-dialog')}`);

  // 800x600 viewport + gl/en locales + zero errors
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  const rect800 = await ev(`(() => {
    const el = document.querySelector('${q('item-attachments-tab')}');
    const r = el.getBoundingClientRect();
    return { width: Math.round(r.width), left: Math.round(r.left), overflowX: el.scrollWidth > el.clientWidth + 1 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTab = await text('budget-tab-attachments');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTab = await text('budget-tab-attachments');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  check(
    'A7-4 fits 800x600 without horizontal overflow, works in gl/en locales, zero console errors',
    rect800.width <= 800 && rect800.left >= 0 && !rect800.overflowX && glTab?.includes('Anexos') && enTab?.includes('Attachments') && errors.length === 0,
    { rect800, glTab, enTab, errors }
  );
} catch (err) {
  check('A7-fatal', false, { error: String(err), errors });
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
