// Browser E2E check for C8 (Privacy-first Budget Assistant):
// defaults to localOnly (0 bytes external), runs local queries, previews & applies +5% price edit with 1-step undo,
// verifies Privacy tab payload redaction (structureOnly omits prices), 800x600, Tab focus trap, gl/en, Escape, zero errors.
// Usage: node budget-assistant-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const BC3_PATH = path.join(outDir, 'obra-c8.bc3');
writeFileSync(
  BC3_PATH,
  [
    '~V|VisorGuBIMGal Test|FIEBDC-3/2020|t||UTF-8||2|',
    '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|',
    '~C|OBRA##||Edificio C8|0|',
    '~D|OBRA##|C01#\\1\\1\\|',
    '~C|C01#||Estructura|0|',
    '~D|C01#|HOR01\\1\\100\\ACE01\\1\\500\\|',
    '~C|HOR01|m3|Hormigón armado HA-25|150.00|',
    '~C|ACE01|kg|Acero corrugado B500S|2.00|'
  ].join('\r\n'),
  'utf8'
);

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9900 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-assistant-${mode}`)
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
  await waitFor(has('assistant-open'));

  // C8-1: Open Assistant -> verify localOnly default -> run quick scale +5% -> apply -> verify PEM + undo
  await click(q('assistant-open'));
  await waitFor(has('assistant-dialog'));
  const pill = await text('assistant-privacy-pill');
  const pemBefore = await ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem)()`);
  await click(q('assistant-quick-scale'));
  await waitFor(has('assistant-apply-proposal'));
  await click(q('assistant-apply-proposal'));
  await sleep(120);
  const pemAfter = await ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem)()`);
  await click(q('assistant-undo'));
  await sleep(120);
  const pemUndone = await ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem)()`);
  check(
    'C8-1-local-propose-apply-undo',
    /Solo local/i.test(pill ?? '') && pemBefore === 16000 && pemAfter === 16800 && pemUndone === 16000,
    { pill, pemBefore, pemAfter, pemUndone }
  );

  // C8-2: Privacy tab — localOnly blocked, switching to structureOnly shows codes WITHOUT prices
  await click(q('assistant-tab-privacy'));
  await waitFor(has('assistant-payload-blocked'));
  await ev(`(() => {
    const sel = document.querySelector('${q('assistant-scope-select')}');
    sel.value = 'structureOnly';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  await waitFor(has('assistant-payload-preview'));
  const previewText = await text('assistant-payload-preview');
  // Restore localOnly so profile stays clean
  await ev(`(() => {
    const sel = document.querySelector('${q('assistant-scope-select')}');
    sel.value = 'localOnly';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);
  check(
    'C8-2-privacy-redaction-preview',
    Boolean(previewText?.includes('HOR01')) && !previewText?.includes('150'),
    { hasHor01: previewText?.includes('HOR01'), hasPrice150: previewText?.includes('150') }
  );

  // C8-3: 800x600 viewport, Tab focus trap, gl/en locales, Escape close, zero errors
  await click(q('assistant-tab-chat'));
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  let outside = 0;
  for (let i = 0; i < 18; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('assistant-dialog')}').contains(document.activeElement)`))) outside++;
  }
  const fit = await ev(`(() => {
    const d = document.querySelector('[data-testid="assistant-dialog"]');
    const r = d.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), overflowX: d.scrollWidth > d.clientWidth + 2 };
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('[data-testid="assistant-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('[data-testid="assistant-dialog"] h2')?.textContent?.trim() ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape' });
  await waitFor(`!${has('assistant-dialog')}`);
  check(
    'C8-3-800x600-i18n-keyboard',
    fit.w <= 800 && fit.h <= 600 && !fit.overflowX && outside === 0 && /Asistente de orzamento/i.test(glTitle) && /Budget assistant/i.test(enTitle) && errors.length === 0,
    { ...fit, outside, glTitle, enTitle, errors }
  );
} finally {
  try { await cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

const ok = results.length === 3 && results.every((r) => r.ok);
console.log(ok ? 'BUDGET ASSISTANT CHECK PASSED' : 'BUDGET ASSISTANT CHECK FAILED');
process.exit(ok ? 0 : 1);
