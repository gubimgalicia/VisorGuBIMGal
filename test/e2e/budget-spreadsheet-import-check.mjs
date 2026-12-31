// Browser E2E check for A5: import budget from .xlsx and .csv with column mapping,
// live preview & warnings, opening as a normal BC3 budget in BudgetPanel, keyboard focus trap & Escape,
// gl/en locales, 800x600 viewport, and zero console errors.
// Usage: node budget-spreadsheet-import-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';
import { registerTsResolve } from '../../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { writeXlsxWorkbook } = await import('../../src/domain/spreadsheet/xlsxWriter.ts');

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const CSV_PATH = path.join(outDir, 'a5-presupuesto.csv');
writeFileSync(
  CSV_PATH,
  [
    'Código;Ud.;Resumen;Medición;Precio;Importe',
    '01;;Cimentación;;;',
    '01.01;m3;Hormigón limpieza;10;100;1000',
    '01.02;m2;Encofrado losa;20;25;500',
    ';;Total capítulo 01;;;1500',
    '02;;Albañilería;;;',
    '02.01;m2;Fábrica ladrillo;15;40;650' // mismatch 600 vs 650 to trigger warning
  ].join('\r\n'),
  'utf8'
);

const XLSX_PATH = path.join(outDir, 'a5-presupuesto.xlsx');
const xlsxBytes = await writeXlsxWorkbook([
  {
    name: 'Presupuesto',
    headers: ['Código', 'Ud.', 'Resumen', 'Medición', 'Precio'],
    rows: [
      ['C01', '', 'Estructura', '', ''],
      ['C01.01', 'm3', 'Pilares HA-25', 8, 150],
      ['C01.02', 'kg', 'Acero B500S', 200, 2]
    ]
  }
]);
writeFileSync(XLSX_PATH, xlsxBytes);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9610 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-sheet-import-${mode}`)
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
  await waitFor(`!!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);

  // Open empty budget panel and click "Importar hoja…"
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-import-sheet-empty'));
  await click(q('budget-import-sheet-empty'));
  await waitFor(has('spreadsheet-import-dialog'));

  // Load CSV and verify auto-detected mapping, preview PEM (1000 + 500 + 600 = 2100), and warnings (skipped total + amountMismatch)
  await setFile(q('spreadsheet-import-file'), CSV_PATH);
  await waitFor(has('spreadsheet-import-preview'));
  const csvTotals = await text('spreadsheet-import-totals');
  const warnTabText = await text('spreadsheet-import-tab-warnings');
  await click(q('spreadsheet-import-tab-warnings'));
  await waitFor(has('spreadsheet-import-warnings-list'));
  const hasMismatchWarn = await ev(`!!document.querySelector('[data-warning-kind="amountMismatch"]')`);
  check(
    'A5-1 CSV auto-detects columns, skips total row, computes PEM 2.100 €, and flags amount mismatch',
    csvTotals?.includes('2.100,00') && warnTabText?.includes('2') && hasMismatchWarn,
    { csvTotals, warnTabText, hasMismatchWarn }
  );

  // Import CSV into BudgetPanel
  await click(q('spreadsheet-import-apply'));
  await waitFor(`!${has('spreadsheet-import-dialog')}`);
  await waitFor(has('budget-pem'));
  const openedPem = await text('budget-pem');
  check('A5-2 imported CSV opens as full BC3 budget with matching PEM', openedPem?.includes('2.100,00'), { openedPem });

  // Open again from toolbar, load XLSX, check 800x600 + focus trap + gl/en + import XLSX (1200 + 400 = 1600)
  await click(q('budget-import-sheet'));
  await waitFor(has('spreadsheet-import-dialog'));
  await setFile(q('spreadsheet-import-file'), XLSX_PATH);
  await waitFor(has('spreadsheet-import-preview'));
  const xlsxTotals = await text('spreadsheet-import-totals');
  check('A5-3 XLSX loads cleanly with auto-detected columns and exact PEM 1.600 €', xlsxTotals?.includes('1.600,00'), {
    xlsxTotals
  });

  // 800x600 viewport + focus stays inside + gl/en + Escape closes
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  const fits800 = await ev(`(() => {
    const r = document.querySelector('${q('spreadsheet-import-dialog')}').getBoundingClientRect();
    return r.width <= 800 && r.height <= 600 && r.left >= 0 && r.top >= 0;
  })()`);
  let outside = 0;
  for (let i = 0; i < 35; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('spreadsheet-import-dialog')}').contains(document.activeElement)`))) outside++;
  }
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('${q('spreadsheet-import-dialog')} h2')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('${q('spreadsheet-import-dialog')} h2')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await waitFor(`!${has('spreadsheet-import-dialog')}`);
  check(
    'A5-4 fits 800x600, traps Tab focus, works in gl/en, closes on Escape, zero console errors',
    fits800 &&
      outside === 0 &&
      glTitle.includes('folla de cálculo') &&
      enTitle.includes('spreadsheet') &&
      errors.length === 0,
    { fits800, outside, glTitle, enTitle, errors }
  );
} catch (err) {
  check('A5-fatal', false, String(err));
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
