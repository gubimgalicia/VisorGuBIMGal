// Browser E2E check for C1 (Technical Specifications / Pliego de condiciones: BC3 ~L/~Q/~J clauses,
// enrichment from an open price bank, chapter/search filtering, PDF/HTML/MD export, Specifications &
// Change Orders in BudgetReportDialog, Tab focus trap, Escape, 800x600 layout, gl/en locales, zero errors).
// Usage: node budget-specs-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const BC3_PATH = path.join(outDir, 'obra-c1.bc3');
const BANK_PATH = path.join(outDir, 'banco-c1.bc3');

writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C1|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Cimentación|0|',
    '~T|C01#|Condiciones generales de cimentación.|',
    '~D|C01#|P01\\1\\10\\P02\\1\\15\\|',
    '~C|P01|m3|Hormigón zapatas|140.00|',
    '~T|P01|Hormigón HA-25 vibrado mecánicamente.|',
    '~C|P02|m2|Encofrado sin texto local|25.00|',
    '~L||01\\Materiales\\02\\Ejecución\\|',
    '~L|P01|01\\Cemento CEM II 42,5 R.\\|',
    '~Q|P01\\|02\\PL_COMUN\\*;\\|',
    '~J|PL_COMUN|Curado mínimo de 7 días.|'
  ].join('\r\n'),
  'utf8'
);

writeFileSync(
  BANK_PATH,
  [
    '~V|VisorGuBIMGal Bank|FIEBDC-3/2020|b||UTF-8||1|',
    '~K||0|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|BC1##||Banco C1|0|',
    '~D|BC1##|P02\\1\\1\\|',
    '~C|P02|m2|Encofrado banco|28.00|',
    '~T|P02|Encofrado de tablero fenólico reutilizable con desencofrante.|'
  ].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9710 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-specs-${mode}`)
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
  await waitFor(has('specs-open'));

  // C1-1: Open Specifications dialog without banks -> sees ~L/~Q/~J clauses and flags P02 missing
  await click(q('specs-open'));
  await waitFor(has('specs-dialog'));
  const preview1 = await text('specs-preview');
  const missing1 = await text('specs-missing-banner');
  check(
    'C1-1-bc3-clauses',
    /Cemento CEM II/.test(preview1 ?? '') && /Curado mínimo/.test(preview1 ?? '') && /P02/.test(missing1 ?? ''),
    { hasMaterial: /Cemento CEM II/.test(preview1 ?? ''), hasLinked: /Curado mínimo/.test(preview1 ?? ''), missing1 }
  );
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('specs-dialog')}`);

  // C1-2: Open price bank with P02 text, reopen Specifications -> enriched badge appears and missing banner disappears!
  await click(q('price-banks-open'));
  await waitFor(has('price-bank-file-input'));
  await setFile(q('price-bank-file-input'), BANK_PATH);
  await waitFor(has('bank-row-P02'));
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('price-banks-dialog')}`);

  await click(q('specs-open'));
  await waitFor(has('specs-enriched-badge'));
  const enrichedBadge = await text('specs-enriched-badge');
  const preview2 = await text('specs-preview');
  const missingAfter = await ev(has('specs-missing-banner'));
  check(
    'C1-2-bank-enrich',
    /1/.test(enrichedBadge ?? '') && /tablero fenólico/.test(preview2 ?? '') && !missingAfter,
    { enrichedBadge, missingAfter }
  );

  // C1-3: 800x600 viewport, Tab focus trap, gl/en locales
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 20; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('specs-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="specs-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="specs-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="specs-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('specs-dialog')}`);
  check(
    'C1-3-800x600-i18n',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Prego/i.test(glTitle) && /Technical specifications/i.test(enTitle),
    { ...fit, outside, glTitle, enTitle }
  );

  // C1-4: Verify Specifications & Change Orders in BudgetReportDialog
  await ev(`(async () => {
    const { budgetStore } = await import('/src/ui/stores/budgetStore.ts');
    budgetStore.edit({
      do: 'extras',
      rows: [['orders', 'o1', { number: '1', title: 'Ampliación C1', date: '2026-12-31', status: 'approved', note: '', lines: [{ kind: 'item', item: 'C01/P01', code: 'P01', unit: 'm3', summary: 'Hormigón zapatas', quantity: 2, price: null }] }]]
    });
    return true;
  })()`);
  await click(q('budget-reports-open'));
  await waitFor(has('budget-report-dialog'));
  await ev(`(() => {
    const sel = document.querySelector('${q('report-kind')}');
    sel.value = 'specifications';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  const hasSpecSvg = await ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes('Cemento CEM II') ?? false`);
  await ev(`(() => {
    const sel = document.querySelector('${q('report-kind')}');
    sel.value = 'changeOrders';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await sleep(120);
  const hasOrderSvg = await ev(`document.querySelector('[data-testid="report-preview-stage"] svg')?.textContent?.includes('Ampliaci') ?? false`);
  check('C1-4-report-dialog', hasSpecSvg && hasOrderSvg && errors.length === 0, { hasSpecSvg, hasOrderSvg, errors });
} catch (err) {
  check('C1-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
