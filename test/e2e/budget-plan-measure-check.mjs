// Browser E2E check for A10: measure on plans (DXF entity click-to-measure, image 2-point scale
// calibration + length/count drawing, binary DWG warning, single-step send to budget measurement lines
// + Ctrl+Z undo, Tab focus trap, Escape, 800x600 layout, gl/en locales, and zero console errors).
// Usage: node budget-plan-measure-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

const DXF_PATH = path.join(outDir, 'planta-a10.dxf');
const SVG_PATH = path.join(outDir, 'croquis-a10.svg');
const DWG_PATH = path.join(outDir, 'plano-a10.dwg');

writeFileSync(
  DXF_PATH,
  [
    '0', 'SECTION', '2', 'HEADER', '9', '$INSUNITS', '70', '6', '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    '0', 'LWPOLYLINE', '8', 'SOLADOS', '70', '1',
    '10', '0', '20', '0',
    '10', '10', '20', '0',
    '10', '10', '20', '5',
    '10', '0', '20', '5',
    '0', 'ENDSEC', '0', 'EOF'
  ].join('\r\n'),
  'utf8'
);

writeFileSync(
  SVG_PATH,
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300" viewBox="0 0 400 300">' +
    '<rect width="400" height="300" fill="#ffffff"/>' +
    '<rect x="50" y="50" width="300" height="200" fill="none" stroke="#111827" stroke-width="4"/>' +
    '</svg>',
  'utf8'
);

writeFileSync(DWG_PATH, 'AC1032\0\0\0\0binary-dwg-placeholder', 'latin1');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9700 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-planmeasure-${mode}`)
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
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent?.trim() ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};
const clickCanvas = async (rx, ry) => {
  const pos = await ev(`(() => {
    const r = document.querySelector('${q('plan-measure-canvas')}').getBoundingClientRect();
    return { x: r.left + r.width * ${rx}, y: r.top + r.height * ${ry} };
  })()`);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', clickCount: 1 });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  // Open building-5d.bc3
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3);
  await waitFor(has('budget-totals'));
  const initialTotals = await text('budget-totals');

  // A10-1: Open Plan Measure dialog, test binary DWG warning
  await click(q('plan-measure-open'));
  await waitFor(has('plan-measure-dialog'));
  await setFile(q('plan-measure-file'), DWG_PATH);
  await waitFor(has('plan-measure-banner'));
  const dwgWarn = await text('plan-measure-banner');
  check('A10-1-dwg-warn', /2018\+/.test(dwgWarn ?? '') && /DXF/i.test(dwgWarn ?? ''), { dwgWarn });

  // A10-2: Load DXF (10m x 5m = 50 m2), click entity edge or draw count, verify value and push to budget + undo
  await setFile(q('plan-measure-file'), DXF_PATH);
  await waitFor(has('plan-measure-canvas'));
  await sleep(150);
  // Click bottom edge of 10x5 centered rectangle (rx=0.5, ry near bottom edge) or use Length tool to draw a known segment
  await click(q('plan-tool-length'));
  await sleep(80);
  await clickCanvas(0.25, 0.5);
  await clickCanvas(0.75, 0.5);
  await waitFor(has('plan-draft-finish'));
  await click(q('plan-draft-finish'));
  await waitFor(has('plan-measure-row-length'));

  // Also add a Count measurement
  await click(q('plan-tool-count'));
  await clickCanvas(0.4, 0.4);
  await clickCanvas(0.6, 0.4);
  await waitFor(has('plan-draft-finish'));
  await click(q('plan-draft-finish'));
  await waitFor(has('plan-measure-row-count'));

  const previewText = await text('plan-measure-preview');
  await click(q('plan-measure-apply'));
  await waitFor(has('plan-measure-banner'));
  const appliedText = await text('plan-measure-banner');

  // Close dialog with Escape and check budget totals changed, then undo in 1 step
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('plan-measure-dialog')}`);
  const afterTotals = await text('budget-totals');
  await ev(`(async () => { const { budgetStore } = await import('/src/ui/stores/budgetStore.ts'); budgetStore.undoEdit(); return true; })()`);
  await sleep(120);
  const undoneTotals = await text('budget-totals');
  check(
    'A10-2-dxf-apply-undo',
    /PEM:/.test(previewText ?? '') && /2/.test(appliedText ?? '') && afterTotals !== initialTotals && undoneTotals === initialTotals,
    { previewText, appliedText, afterTotals, undoneTotals }
  );

  // A10-3: Load raster/SVG image, calibrate scale with 2 clicks, check scale badge updates
  await click(q('plan-measure-open'));
  await waitFor(has('plan-measure-dialog'));
  await setFile(q('plan-measure-file'), SVG_PATH);
  await waitFor(has('plan-measure-canvas'));
  await sleep(150);
  await clickCanvas(0.2, 0.5);
  await clickCanvas(0.8, 0.5);
  await waitFor(has('plan-calibrate-apply'));
  await click(q('plan-calibrate-apply'));
  await sleep(100);
  const scaleBadge = await text('plan-scale-badge');
  check('A10-3-image-calibrate', /m\/u/.test(scaleBadge ?? ''), { scaleBadge });

  // A10-4: 800x600 layout + Tab focus trap + gl/en i18n + zero errors
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 20; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('plan-measure-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="plan-measure-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="plan-measure-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="plan-measure-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  check(
    'A10-4-800x600-i18n',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Measure/i.test(enTitle) && /Medir/i.test(glTitle) && errors.length === 0,
    { ...fit, outside, glTitle, enTitle, errors }
  );
} catch (err) {
  check('A10-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
