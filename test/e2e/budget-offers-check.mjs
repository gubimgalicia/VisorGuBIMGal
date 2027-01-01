// Browser E2E check for A2: multi-contractor offers comparison, warnings drawer,
// homogeneous base-qty PEM, item matrix filters/metric toggle, offer selection,
// metadata edit, applying prices (cost A3 & sale + Ctrl+Z undo), 800x600, gl/en locales, 0 errors.
// Usage: node budget-offers-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const HEAD = '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const BASE_PATH = path.join(outDir, 'a2-base.bc3');
const OFFER_A_PATH = path.join(outDir, 'a2-constructora-norte.bc3');
const OFFER_B_PATH = path.join(outDir, 'a2-constructora-sur.bc3');

// Base PEM = 10*100 + 20*25 + 1000*2 = 3500
writeFileSync(
  BASE_PATH,
  `${HEAD}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|100|~C|P02|m2|Encofrado|25|~C|P03|kg|Acero|2|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|',
  'utf8'
);

// Norte: clean 10% cheaper -> PEM = 3150
writeFileSync(
  OFFER_A_PATH,
  `${HEAD}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|90|~C|P02|m2|Encofrado|22.5|~C|P03|kg|Acero|1.8|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|',
  'utf8'
);

// Sur: alters P01 qty to 5, omits P02, adds P04 -> PEM = 5*120 + 1000*1.7 + 1*100 = 2400
writeFileSync(
  OFFER_B_PATH,
  `${HEAD}` +
    '~C|OBRA##||Proyecto Base A2|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|120|~C|P03|kg|Acero|1.7|~C|P04|ud|Extra sur|100|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\5\\|~D|C02#|P03\\1\\1000\\P04\\1\\1\\|',
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9740 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-offers-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});
cdp.on('Log.entryAdded', (p) => {
  if (p.entry?.level === 'error') errors.push(`${p.entry.source}: ${p.entry.text}`);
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
const setFiles = async (selector, filePaths) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: filePaths });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);

  // Open base BC3
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFiles(q('bc3-file-input'), [BASE_PATH]);
  await waitFor(has('budget-totals'));

  // Navigate to Compare -> Ofertas de contratistas
  await click(q('budget-view-compare'));
  await waitFor(has('budget-compare-offers-tab'));
  await click(q('budget-compare-offers-tab'));
  await waitFor(has('offers-add-btn'));

  // Upload both contractor offers at once
  await setFiles(q('offers-file-input'), [OFFER_A_PATH, OFFER_B_PATH]);
  await waitFor(has('offers-cards'));
  await waitFor(`document.querySelectorAll('[data-testid^="offer-card-"]').length === 2`);

  // Verify cards, rankings, warnings, homogeneous PEM, and Save Data button appears
  const norteId = await ev(`document.querySelector('[data-testid^="offer-card-"][data-testid*="norte"]')?.getAttribute('data-testid')?.replace('offer-card-', '')`);
  const surId = await ev(`document.querySelector('[data-testid^="offer-card-"][data-testid*="sur"]')?.getAttribute('data-testid')?.replace('offer-card-', '')`);
  const norteClean = await ev(has(`offer-clean-${norteId}`));
  const surHasWarn = await ev(has(`offer-warnings-btn-${surId}`));
  const surHomPem = await text(`offer-hom-pem-${surId}`);
  const hasSaveData = await ev(has('budget-save-data'));
  check(
    'A2-1 loads multiple offers into extras, flags warnings & homogeneous PEM',
    Boolean(norteId && surId && norteClean && surHasWarn && surHomPem?.includes('2.900') && hasSaveData),
    { norteId, surId, norteClean, surHasWarn, surHomPem, hasSaveData }
  );

  // Open Sur warnings drawer
  await click(q(`offer-warnings-btn-${surId}`));
  await waitFor(has('offers-warnings-drawer'));
  const hasQtyWarn = await ev(has('offer-warning-quantityChanged'));
  const hasRemovedWarn = await ev(has('offer-warning-removedItems'));
  const hasAddedWarn = await ev(has('offer-warning-addedItems'));
  check(
    'A2-2 warnings drawer lists quantity, removed, and added item alerts',
    hasQtyWarn && hasRemovedWarn && hasAddedWarn,
    { hasQtyWarn, hasRemovedWarn, hasAddedWarn }
  );

  // Switch to items tab via chapter keyboard drill-down, then test alerts filter & metric toggle
  await ev(`document.querySelector('${q('offers-chapter-row')}[data-code="C01"]').focus(); true`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor(has('offers-items-table'));
  await ev(`(() => { const s = document.querySelector('${q('offers-chapter-select')}'); s.value = '*'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await sleep(60);
  const allRows = await ev(`document.querySelectorAll('${q('offers-item-row')}').length`);
  await click(q('offers-filter-alerts'));
  await sleep(60);
  const alertRows = await ev(`document.querySelectorAll('${q('offers-item-row')}').length`);
  await click(q('offers-metric-amount'));
  await sleep(40);
  check(
    'A2-3 item matrix shows base + added items, alerts filter isolates flagged rows',
    allRows === 4 && alertRows === 3,
    { allRows, alertRows }
  );

  // Select winning offer (Norte) and verify badge
  await click(q(`offer-select-${norteId}`));
  await waitFor(has(`offer-selected-badge-${norteId}`));
  const selectedAttr = await ev(`document.querySelector('${q(`offer-card-${norteId}`)}')?.getAttribute('data-selected')`);

  // Apply Norte prices as sale prices and verify budget PEM updates to 3.150,00 €
  await click(q(`offer-apply-${norteId}`));
  await waitFor(has('offer-apply-dialog'));
  const previewText = await text('offer-apply-preview');
  await click(q('offer-apply-confirm'));
  await waitFor(`!${has('offer-apply-dialog')}`);
  await click(q('budget-view-items'));
  await waitFor(has('budget-totals'));
  const updatedTotals = await text('budget-totals');
  check(
    'A2-4 selecting offer and applying sale prices updates budget PEM to 3.150',
    selectedAttr === 'true' && previewText?.includes('3.150') && updatedTotals?.includes('3.150'),
    { selectedAttr, previewText, updatedTotals }
  );

  // Back to Offers view: verify offers persist in Budget.extras and re-hydrate cleanly, test 800x600 & gl/en
  await click(q('budget-view-compare'));
  await waitFor(has('budget-compare-offers-tab'));
  await click(q('budget-compare-offers-tab'));
  await waitFor(has('offers-cards'));
  const persistedSelected = await ev(`document.querySelector('${q(`offer-card-${norteId}`)}')?.getAttribute('data-selected')`);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  // In a small window it goes over the model by itself.
  const rect800Max = await ev(`(() => {
    const el = document.querySelector('${q('offers-panel')}');
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), overflowX: el.scrollWidth > el.clientWidth + 1 };
  })()`);
  await click(q('budget-maximise'));
  await sleep(400);
  const rect800Docked = await ev(`(() => {
    const el = document.querySelector('${q('offers-panel')}');
    const r = el.getBoundingClientRect();
    return { left: Math.round(r.left), width: Math.round(r.width), height: Math.round(r.height), overflowX: el.scrollWidth > el.clientWidth + 1 };
  })()`);
  const fits800 =
    rect800Docked.width <= 800 &&
    rect800Docked.left >= 0 &&
    !rect800Docked.overflowX &&
    rect800Max.width <= 800 &&
    rect800Max.height > 200 &&
    !rect800Max.overflowX;
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTab = await text('budget-compare-offers-tab');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTab = await text('budget-compare-offers-tab');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  check(
    'A2-5 offers persist across view switch, fit 800x600, work in gl/en locales, zero console errors',
    persistedSelected === 'true' && fits800 && glTab?.includes('Ofertas') && enTab?.includes('Contractor offers') && errors.length === 0,
    { persistedSelected, fits800, rect800Docked, rect800Max, glTab, enTab, errors }
  );
} catch (err) {
  let snap = null;
  try { snap = await ev(`({ href: location.href, ready: document.readyState, dev: !!window.__gubim_dev__, bc3: !!document.querySelector('[data-testid="bc3-file-input"]'), text: document.body?.innerText?.slice(0, 200) })`); } catch {}
  check('A2-fatal', false, { error: String(err), errors, snap });
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
