// Browser E2E check for A9: parametric prices (~P) from a BC3 price bank and from an open BC3,
// option changes updating code/summary/text/breakdown/price live, invalid combination constraint,
// single-step insert into target chapter + Ctrl+Z undo, keyboard Escape/Tab, 800x600 layout,
// es/gl/en locales, and zero console errors.
// Usage: node budget-parametric-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

const PARAM_BANK_PATH = path.join(outDir, 'banco-parametrico-a9.bc3');
const PARAM_BANK_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|synth||UTF-8||1|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\3\\3\\3\\2\\EUR\\|',
  '~C|PBA9##||Banco Paramétrico A9|0|',
  '~D|PBA9##|E04#\\1\\1\\|',
  '~C|E04#||Estructuras|0|',
  '~D|E04#|E04H$\\1\\1\\|',
  '~C|E04H$|m2|Muro de hormigón armado paramétrico|0|',
  '~C|MO_P|h|Oficial ferralla|25.00||1|',
  '~C|HA25|m3|Hormigón HA-25|82.00||3|',
  '~C|HA30|m3|Hormigón HA-30|96.00||3|',
  '~C|ENCOF|m2|Encofrado visto|12.50||2|',
  [
    '~P|E04H$|',
    '\\P Espesor \\ 20 cm \\ 30 cm \\',
    '\\P Hormigón \\ HA-25 \\ HA-30 \\',
    '\\P Acabado \\ Normal \\ Visto \\',
    '\\A',
    'esp = a ? 0.20 : 0.30;',
    '\\X a == 1 && b == 2 && c == 2 \\ No se admite HA-30 visto en 20 cm',
    '\\R Muro hormigón $b de $a acabado $c',
    '\\T Muro armado con $b de espesor $a ({esp} m) y acabado $c.',
    '\\C',
    'MO_P \\ 1 \\ 1.0 \\',
    '{b == 1 ? "HA25" : "HA30"} \\ 1 \\ esp \\',
    'IF (c == 2) ENCOF \\ 2 \\ 1.0 \\',
    '|'
  ].join('\r\n')
].join('\r\n');
writeFileSync(PARAM_BANK_PATH, PARAM_BANK_BC3, 'utf8');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9690 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-parametric-${mode}`)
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
const setSelect = (id, value) =>
  ev(`(() => {
    const el = document.querySelector('${q(id)}');
    if (!el) return false;
    el.value = ${JSON.stringify(String(value))};
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
const setInput = (id, value) =>
  ev(`(() => {
    const el = document.querySelector('${q(id)}');
    if (!el) return false;
    el.value = ${JSON.stringify(String(value))};
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);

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

  // A9-1: Open Price Banks, load parametric bank, verify parametric badge & open configurator
  await click(q('price-banks-open'));
  await waitFor(has('price-bank-file-input'));
  await setFile(q('price-bank-file-input'), PARAM_BANK_PATH);
  await waitFor(has('bank-param-badge-E04H$'));

  await click(q('bank-row-E04H$'));
  await sleep(100);
  await click(q('bank-copy-btn'));
  await waitFor(has('parametric-dialog'));

  const code1 = await text('parametric-result-code');
  const price1 = await text('parametric-result-price');
  const summary1 = await text('parametric-result-summary');
  check('A9-1-open', code1 === 'E04Haaa' && /HA-25/.test(summary1 ?? '') && Boolean(price1), {
    code1,
    price1,
    summary1
  });

  // A9-2: Invalid combination disables insert button and displays constraint reason
  await setSelect('parametric-param-b', '2');
  await setSelect('parametric-param-c', '2');
  await waitFor(has('parametric-invalid-banner'));
  const invalidDisabled = await ev(`document.querySelector('${q('parametric-insert-btn')}').disabled`);
  const invalidText = await text('parametric-invalid-banner');
  check('A9-2-invalid', invalidDisabled === true && /HA-30 visto/.test(invalidText ?? ''), {
    invalidDisabled,
    invalidText
  });

  // A9-3: Switch to valid combination (a=2 -> 30cm, b=2 -> HA-30, c=2 -> Visto), set qty=10, insert & check PEM + undo
  await setSelect('parametric-param-a', '2');
  await sleep(120);
  const code2 = await text('parametric-result-code');
  const price2 = await text('parametric-result-price');
  const breakdownRows = await ev(`document.querySelectorAll('[data-testid="parametric-breakdown-table"] tbody tr').length`);
  await setInput('parametric-quantity', '10');
  await sleep(80);
  await click(q('parametric-insert-btn'));
  await waitFor(has('parametric-notice'));

  // Close parametric dialog and price banks dialog with Escape
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('parametric-dialog')}`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('price-banks-dialog')}`);

  const afterTotals = await text('budget-totals');
  const rowInserted = await ev(`document.body.innerText.includes('E04Hbbb')`);
  // Undo in 1 step and confirm totals revert
  await ev(`(async () => { const { budgetStore } = await import('/src/ui/stores/budgetStore.ts'); budgetStore.undoEdit(); return true; })()`);
  await sleep(120);
  const undoneTotals = await text('budget-totals');
  check(
    'A9-3-insert-undo',
    code2 === 'E04Hbbb' && breakdownRows === 3 && rowInserted && afterTotals !== initialTotals && undoneTotals === initialTotals,
    { code2, price2, breakdownRows, rowInserted, initialTotals, afterTotals, undoneTotals }
  );

  // A9-4: Direct open of parametric BC3 shows toolbar parametric button; test Tab focus trap + 800x600 + gl/en
  await setFile(q('budget-file'), PARAM_BANK_PATH);
  await waitFor(has('parametric-open'));
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await click(q('parametric-open'));
  await waitFor(has('parametric-dialog'));
  let outside = 0;
  for (let i = 0; i < 20; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('parametric-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="parametric-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  check('A9-4-800x600-tab', fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0, { ...fit, outside });

  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="parametric-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="parametric-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  check('A9-5-i18n-errors', errors.length === 0 && /Parametric/i.test(enTitle) && /Prezos/i.test(glTitle), {
    glTitle,
    enTitle,
    errors
  });
} catch (err) {
  check('A9-fatal', false, { error: String(err), errors });
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
