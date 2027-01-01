// Browser E2E check for A1: compare two budgets (added, removed, changed items,
// measurement/price/amount diffs by chapter and overall), swap A<->B, chapter drill-down,
// filters & search, keyboard navigation, gl/en locales, 800x600 viewport, and zero console errors.
// Usage: node budget-compare-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const HEAD = '~V|VisorGuBIMGal Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const BASE_PATH = path.join(outDir, 'a1-base.bc3');
const MOD_PATH = path.join(outDir, 'a1-modificado.bc3');

writeFileSync(
  BASE_PATH,
  `${HEAD}` +
    '~C|OBRA##||Proyecto Base A1|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|' +
    '~C|P01|m3|Hormigón limpieza|100|~C|P02|m2|Encofrado|25|~C|P03|kg|Acero|2|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|~D|C02#|P03\\1\\1000\\|',
  'utf8'
);

writeFileSync(
  MOD_PATH,
  `${HEAD}` +
    '~C|OBRA##||Proyecto Modificado A1|0|' +
    '~C|C01#||Cimentación|0|~C|C02#||Estructura|0|~C|C03#||Albañilería|0|' +
    '~C|P01|m3|Hormigón limpieza|110|~C|P03|kg|Acero|2|~C|P04|m2|Ladrillo|40|' +
    '~D|OBRA##|C01#\\1\\1\\C02#\\1\\1\\C03#\\1\\1\\|~D|C01#|P01\\1\\12\\|~D|C02#|P03\\1\\1000\\|~D|C03#|P04\\1\\15\\|',
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9600 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-bcompare-${mode}`)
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

  // Open base BC3
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-empty'));
  await setFile(q('bc3-file-input'), BASE_PATH);
  await waitFor(has('budget-totals'));

  // Go to Compare tab -> default model mode stays intact -> switch to budget comparison mode
  await click(q('budget-view-compare'));
  await waitFor(has('budget-compare-run'));
  await waitFor(has('budget-compare-budgets-tab'));
  await click(q('budget-compare-budgets-tab'));
  await waitFor(has('budget-compare-open'));

  // Load modified BC3
  await setFile(q('budget-compare-file'), MOD_PATH);
  await waitFor(has('budget-compare-pem'));

  const pemText = await text('budget-compare-pem');
  const addedText = await text('budget-compare-count-added');
  const removedText = await text('budget-compare-count-removed');
  const changedText = await text('budget-compare-count-changed');
  const chaptersCount = await ev(`document.querySelectorAll('${q('budget-compare-chapter-row')}').length`);
  check(
    'A1-1 compares two budgets with exact PEM delta, counts, and chapters',
    pemText?.includes('420') &&
      addedText?.includes('+1') &&
      removedText?.includes('1') &&
      changedText?.includes('1') &&
      chaptersCount === 3,
    { pemText, addedText, removedText, changedText, chaptersCount }
  );

  // Drill into chapter C01 using keyboard (focus + Enter)
  await ev(`document.querySelector('${q('budget-compare-chapter-row')}[data-code="C01"]').focus(); true`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor(has('budget-compare-items-table'));
  const c01Codes = await ev(
    `[...document.querySelectorAll('${q('budget-compare-item-row')}')].map((el) => el.dataset.code)`
  );
  check(
    'A1-2 chapter keyboard drill-down filters items to C01 (P01 changed, P02 removed)',
    c01Codes.includes('P01') && c01Codes.includes('P02') && !c01Codes.includes('P04'),
    { c01Codes }
  );

  // Switch back to all chapters + all filter, test swap A <-> B
  await ev(`(() => { const s = document.querySelector('${q('budget-compare-chapter-select')}'); s.value = '*'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await click(q('budget-compare-filter-all'));
  const allRows = await ev(`document.querySelectorAll('${q('budget-compare-item-row')}').length`);
  await click(q('budget-compare-swap'));
  await sleep(60);
  const swappedPem = await text('budget-compare-pem');
  check(
    'A1-3 all items filter and swap A<->B invert delta cleanly',
    allRows === 4 && (swappedPem?.includes('-420') || swappedPem?.includes('−420')),
    { allRows, swappedPem }
  );

  // 800x600 viewport + gl and en locales
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  // In a small window it goes over the model by itself, with room for many rows. Under the model there is for a few.
  const shown = () => ev(`(() => {
    const r = document.querySelector('${q('budget-compare-panel')}').getBoundingClientRect();
    return { inside: r.width <= 800 && r.left >= 0, height: Math.round(r.height) };
  })()`);
  const over = await shown();
  await click(q('budget-maximise'));
  await sleep(400);
  const under = await shown();
  const fits800 = over.inside && over.height > 200 && under.inside && under.height > 80;
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTab = await text('budget-compare-budgets-tab');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTab = await text('budget-compare-budgets-tab');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  check(
    'A1-4 fits 800x600, works in gl/en locales, zero console errors',
    fits800 && glTab?.includes('outro orzamento') && enTab?.includes('another budget') && errors.length === 0,
    { over, under, glTab, enTab, errors }
  );
} catch (err) {
  check('A1-fatal', false, String(err));
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
