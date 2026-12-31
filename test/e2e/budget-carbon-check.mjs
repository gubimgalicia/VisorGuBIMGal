// Browser E2E check for C3 (Carbon Footprint & Environmental Impacts: BC3 ~X breakdown rollup,
// CSV EPD import, opt-in indicative reference disclaimer, BIM element tab, PDF report preview,
// Tab focus trap, Escape, 800x600 layout, gl/en locales, zero errors).
// Usage: node budget-carbon-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const GUID_A = '2O2Fr$t4X7Zf8NOew3FLOH';
const BC3_PATH = path.join(outDir, 'obra-c3.bc3');
const CSV_PATH = path.join(outDir, 'dap-c3.csv');

writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C3|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Estructura y albañilería|0|',
    '~D|C01#|P01\\1\\10\\P02\\1\\40\\|',
    '~C|P01|m3|Hormigón armado en zapatas|140.00|',
    `~M|C01#\\P01|1\\1\\|10|\\Zapata 1#${GUID_A}\\1\\5\\2\\1\\\\|`,
    '~C|P02|m2|Fábrica de ladrillo|35.00|',
    '~X||CO2\\Huella carbono\\kg\\EE\\Energía\\MJ\\|',
    '~X|P01|CO2\\300\\EE\\1900\\|'
  ].join('\r\n'),
  'utf8'
);

writeFileSync(
  CSV_PATH,
  ['codigo;unidad;gwp;energy;water;reference', 'P02;m2;34,5;410;0,06;DAP-CERAM-2026'].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9820 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-carbon-${mode}`)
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

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3_PATH);
  await waitFor(has('carbon-open'));

  // C3-1: Open Carbon dialog -> reads ~X from P01 (3.000 t CO2e), then import EPD CSV for P02 -> 2/2 covered
  await click(q('carbon-open'));
  await waitFor(has('carbon-dialog'));
  const gwp1 = await text('carbon-kpi-gwp');
  const cov1 = await text('carbon-kpi-coverage');
  await setFile(q('carbon-import-file'), CSV_PATH);
  await waitFor(`document.querySelector('${q('carbon-kpi-coverage')}')?.textContent?.includes('2 / 2')`);
  const gwp2 = await text('carbon-kpi-gwp');
  check('C3-1-x-and-csv-import', gwp1 !== gwp2 && /1 \/ 2/.test(cov1 ?? ''), { gwp1, cov1, gwp2 });

  // C3-2: Elements tab shows attributed GUID_A, and reference preset shows disclaimer when applied
  await click(q('carbon-tab-elements'));
  await waitFor(has(`carbon-elem-${GUID_A}`));
  const hasElem = await ev(has(`carbon-elem-${GUID_A}`));
  await click(q('carbon-tab-summary'));
  await click(q('carbon-clear'));
  await click(q('carbon-reference-btn'));
  await waitFor(has('carbon-reference-disclaimer'));
  const hasDisclaimer = await ev(has('carbon-reference-disclaimer'));
  check('C3-2-elements-and-reference', hasElem && hasDisclaimer, { hasElem, hasDisclaimer });

  // C3-3: 800x600 viewport, Tab focus trap, gl/en locales, Escape close
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 18; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('carbon-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="carbon-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="carbon-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="carbon-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('carbon-dialog')}`);
  check(
    'C3-3-800x600-i18n',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Pegada de carbono/i.test(glTitle) && /Carbon footprint/i.test(enTitle),
    { ...fit, outside, glTitle, enTitle }
  );

  // C3-4: BudgetReportDialog previews Carbon Footprint PDF
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  await ev(`(() => {
    const sel = document.querySelector('${q('report-kind')}');
    sel.value = 'carbon';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  const hasCarbonSvg = await ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes('CO2e') ?? false`);
  check('C3-4-report-dialog', hasCarbonSvg && errors.length === 0, { hasCarbonSvg, errors });
} catch (err) {
  check('C3-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
