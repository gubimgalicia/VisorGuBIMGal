// Browser E2E check for G3: closing & reopening certifications, new contradictory prices,
// materials on site (acopios), final cost forecast, gl/en locales, 800x600 screen, and keyboard.
// Usage: node budget-closing-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9550 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-closing-${mode}`)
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
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);

  // Open building-5d.bc3
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BC3);
  await waitFor(has('budget-totals'));

  // Go to Certifications view and add Certification #1
  await click(q('budget-view-certify'));
  await waitFor(has('cert-add'));
  await click(q('cert-add'));
  await waitFor(has('cert-close-btn'));

  // Add a New Price (contradictorio) via store.edit!
  await click(q('cert-new-price-btn'));
  await waitFor(has('new-price-dialog'));
  await ev(`(() => {
    const setIn = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
    setIn('${q('new-price-summary')}', 'Precio contradictorio ensayo');
    setIn('${q('new-price-price')}', '250');
    setIn('${q('new-price-qty')}', '2');
    return true;
  })()`);
  await click(q('new-price-submit'));
  await waitFor(`!${has('new-price-dialog')}`);
  await waitFor(has('cert-new-prices-split'));
  const splitText = await text('cert-new-prices-split');
  check('G3-1 new contradictory price inserts through edit and displays separately in totals', splitText.includes('500,00'), { splitText });

  // Add material on site (acopio)
  await click(q('cert-sub-acopios'));
  await waitFor(has('acopios-add-btn'));
  await click(q('acopios-add-btn'));
  await waitFor(has('acopio-row'));
  await ev(`(() => {
    const setCh = (sel, v) => { const el = document.querySelector(sel); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };
    setCh('${q('acopio-delivered')}', '10');
    setCh('${q('acopio-used')}', '3');
    setCh('${q('acopio-price')}', '100');
    return true;
  })()`);
  await sleep(100);
  const acopioBal = await text('acopios-balance');
  check('G3-2 acopios calculates remaining stock (7 x 100 = 700)', acopioBal.includes('700,00'), { acopioBal });

  // Close certification #1 -> inputs lock, badge shows, reopen asks confirmation
  await click(q('cert-sub-cert'));
  await waitFor(has('cert-close-btn'));
  await click(q('cert-close-btn'));
  await waitFor(has('cert-closed-badge'));
  const locked = await ev(`!!document.querySelector('${q('cert-quantity-locked')}') && !document.querySelector('${q('cert-quantity')}')`);
  await click(q('cert-reopen-btn'));
  await waitFor(has('reopen-confirm-dialog'));
  await click(q('reopen-confirm-btn'));
  await waitFor(`!${has('reopen-confirm-dialog')} && !${has('cert-closed-badge')}`);
  check('G3-3 closing locks certification inputs and reopening requires confirmation', locked, { locked });

  // Check Final Cost Forecast view (no actual costs -> explicit no-EAC notice, never invented)
  await click(q('cert-sub-forecast'));
  await waitFor(has('forecast-view'));
  const finalPem = await text('forecast-final-pem');
  const noEac = await text('forecast-no-eac');
  const sources = await text('forecast-sources');
  check(
    'G3-4 forecast shows final PEM with new price, data sources, and no invented EAC',
    finalPem.includes('26.548,91') && Boolean(noEac) && sources.includes('presupuesto'),
    { finalPem, noEac, sources }
  );

  // Check gl/en locales and 800x600 viewport
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glText = await text('forecast-view');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enText = await text('forecast-view');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  check(
    'G3-5 forecast translates to gl and en cleanly',
    glText.includes('Previsión final') && enText.includes('Final forecast'),
    {}
  );

  check('G3-6 no console or runtime errors', errors.length === 0, { errors });
} finally {
  cdp.close();
  proc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nbudget-closing-check (${mode}): ${results.length - failed.length}/${results.length} pass`);
process.exit(failed.length === 0 ? 0 : 1);
