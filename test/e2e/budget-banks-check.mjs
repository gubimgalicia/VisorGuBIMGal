// Browser E2E check for G4: read-only BC3 price banks beside the budget, tree & search,
// copy item & chapter by button / keyboard / drag-and-drop, conflict dialog with apply-to-all,
// price comparison & selective update with PEM preview, session persistence across reload,
// gl/en locales, 800x600 screen, Escape key, and zero console errors.
// Usage: node budget-banks-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

// Purely invented synthetic price bank written to E2E outDir (never a commercial bank)
const SYNTHETIC_BANK_PATH = path.join(outDir, 'banco-sintetico-g4.bc3');
const SYNTHETIC_BANK_BC3 = [
  '~V|VisorGuBIMGal Test|FIEBDC-3/2020|synth||UTF-8||0|',
  '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\3\\3\\3\\2\\EUR\\|',
  '~C|BSYN##||Banco Sintético G4|0|',
  '~D|BSYN##|B01#\\1\\1\\B02#\\1\\1\\|',
  '~C|B01#||Acabados y conflictos|0|',
  '~D|B01#|B01.01\\1\\1\\04.01\\1\\1\\01.02\\1\\1\\B01.02\\1\\1\\|',
  '~C|B01.01|m2|Pintura plástica lisa dos manos|0|',
  '~T|B01.01|Aplicación de pintura plástica mate lavable sobre paramentos interiores.|',
  '~D|B01.01|MO_B\\1\\0.25\\MAT_B\\1\\0.40\\%MED\\1\\0.02\\|',
  '~C|MO_B|h|Oficial pintor|22.00|',
  '~C|MAT_B|l|Pintura acrílica blanca|8.50|',
  '~C|%MED|%|Medios auxiliares|0|',
  '~C|04.01|u|Inodoro suspendido banco|210.00|',
  '~T|04.01|Inodoro porcelánico suspendido de banco sintético.|',
  '~C|01.02|kg|Acero B500S banco|1.60|',
  '~C|B01.02|u|Concepto sin precio||',
  '~C|B02#||Capítulo de prueba|0|',
  '~D|B02#|B02.01\\1\\1\\|',
  '~C|B02.01|m|Rodapié cerámico sintético|15.00|',
  '~T|B02.01|Rodapié recibido con adhesivo cementoso.|'
].join('\r\n');
writeFileSync(SYNTHETIC_BANK_PATH, SYNTHETIC_BANK_BC3, 'utf8');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9560 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-banks-${mode}`)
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

  // Open Price Banks dialog from budget toolbar
  await waitFor(has('price-banks-open'));
  await click(q('price-banks-open'));
  await waitFor(has('price-banks-dialog'));

  // Open synthetic BC3 bank (Worker parsed, read-only, without closing budget)
  // Something is looked for as soon as the bank can be read, while the browser is still storing it.
  await ev(`(async () => { const { priceBankStore: s } = await import('/src/ui/stores/priceBankStore.ts');
    const stop = s.subscribe(({ banks }) => {
      if (!banks.some((b) => b.status === 'ready')) return;
      stop();
      queueMicrotask(() => {
        window.__storedThen = s.getState().banks.some((b) => b.savedInSession);
        const el = document.querySelector('${q('bank-search')}');
        el.value = 'B01'; el.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }); return true; })()`);
  await setFile(q('price-bank-file-input'), SYNTHETIC_BANK_PATH);
  await waitFor(has('bank-row-B01.01'));
  await waitFor(`import('/src/ui/stores/priceBankStore.ts').then(({ priceBankStore: s }) => s.getState().banks.some((b) => b.savedInSession))`);
  await sleep(100);
  const stillThere = await ev(`[window.__storedThen, document.querySelector('${q('bank-search')}').value]`);
  check('G4-8 what is typed while a bank is being stored stays', stillThere[0] === false && stillThere[1] === 'B01', { stillThere });

  // Search by text & inspect long text + breakdown
  await ev(`(() => {
    const el = document.querySelector('${q('bank-search')}');
    el.value = 'pintura';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await waitFor(has('bank-row-B01.01'));
  await click(q('bank-row-B01.01'));
  await waitFor(`${has('bank-detail-text')} && ${has('bank-detail-breakdown')}`);
  const detailText = await text('bank-detail-text');
  const hasBreakdown = await ev(`document.querySelectorAll('${q('bank-detail-breakdown')} tbody tr').length === 3`);
  check('G4-1 bank loads in worker beside budget with search, long text and breakdown', detailText.includes('pintura plástica') && hasBreakdown, {
    detailText: detailText.slice(0, 40),
    hasBreakdown
  });

  // Clear search
  await ev(`(() => {
    const el = document.querySelector('${q('bank-search')}');
    el.value = '';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  })()`);
  await sleep(100);

  // Copy item B01.01 by button, copy B02.01 by keyboard Enter, and copy chapter B02 by drag-and-drop!
  await click(q('bank-row-B01.01'));
  await click(q('bank-copy-btn'));
  await waitFor(has('bank-notice'));
  const btnNotice = await text('bank-notice');

  // Keyboard Enter copy of B02.01
  await click(q('bank-row-B02.01'));
  await ev(`(() => {
    const tree = document.querySelector('${q('bank-tree')}');
    tree.focus();
    tree.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return true;
  })()`);
  await sleep(150);

  // Drag-and-drop chapter B02 onto target chapter 04
  await ev(`(() => {
    const row = document.querySelector('${q('bank-row-B02')}');
    const drop = document.querySelector('${q('bank-drop-04')}');
    const dt = new DataTransfer();
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    drop.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
    drop.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
    row.dispatchEvent(new DragEvent('dragend', { bubbles: true }));
    return true;
  })()`);
  await sleep(200);
  const dndNotice = await text('bank-notice');
  check(
    'G4-2 copy item/chapter works by button, keyboard Enter, and drag-and-drop',
    btnNotice.includes('Ctrl+Z') && dndNotice.includes('04'),
    { btnNotice, dndNotice }
  );

  // Conflict resolution: copy 04.01 (already exists in budget at 185 vs bank 210) -> conflict dialog -> Use bank's (all)
  await click(q('bank-row-04.01'));
  await click(q('bank-copy-btn'));
  await waitFor(has('bank-conflict-dialog'));
  await click(q('bank-conflict-all-replace'));
  await click(q('bank-conflict-apply'));
  await waitFor(`!${has('bank-conflict-dialog')}`);
  const conflictNotice = await text('bank-notice');
  check('G4-3 conflict dialog resolves with apply-to-all (use bank)', conflictNotice.includes('Ctrl+Z'), { conflictNotice });

  // Compare prices tab: 01.02 differs (1.35 -> 1.60), live PEM preview + apply update
  await click(q('price-bank-tab-compare'));
  await waitFor(has('bank-compare-view'));
  await waitFor(has('bank-compare-row-01.02'));
  const previewBefore = await text('bank-compare-preview');
  await click(q('bank-compare-apply'));
  await sleep(200);
  const compareNotice = await text('bank-notice');
  check(
    'G4-4 price comparison previews total delta and updates selected prices',
    previewBefore.includes('PEM:') && compareNotice.includes('Actualizados'),
    { previewBefore: previewBefore.slice(0, 60), compareNotice }
  );

  // The dialog has the colours of the viewer, keeps the focus inside, and the arrows never leave the row out of sight.
  const shot = async (name) => writeFileSync(path.join(outDir, `banks-${mode}-${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  await click('[data-testid="bank-compare-view"] input[type=checkbox]');
  await waitFor(has('bank-compare-row-01.02'));
  await shot('compare');
  await click(q('price-bank-tab-browse'));
  await waitFor(has('bank-tree'));
  await shot('browse');
  const looks = await ev(`(() => {
    const light = (c) => { const [r, g, b] = c.match(/[\\d.]+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
    const s = getComputedStyle(document.querySelector('${q('price-banks-dialog')}'));
    return Math.abs(light(s.color) - light(s.backgroundColor));
  })()`);
  let outside = 0;
  for (let i = 0; i < 60; i++) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    if (!(await ev(`document.querySelector('${q('price-banks-dialog')}').contains(document.activeElement)`))) outside++;
  }
  check('G4-7 it can be read, and the focus stays inside', looks > 0.5 && outside === 0, { looks, outside });

  // Session persistence: reload page, reopen budget dock, and confirm synthetic bank is restored automatically
  await ev(`window.__reloading_g4 = true; true`);
  await cdp.send('Page.reload');
  await waitFor(`!window.__reloading_g4 && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await click('.tab-s4d');
  await waitFor(has('s4d-open-budget'));
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-totals'));
  await click(q('price-banks-open'));
  await waitFor(has('price-banks-dialog'));
  await waitFor(has('bank-row-B01.01'));
  const restored = await ev(has('bank-row-B01.01'));
  check('G4-5 open price bank is remembered across reload when it fits in session', restored, { restored });

  // Test gl and en translations + 800x600 viewport + Escape key
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(100);
  const fits800 = await ev(`(() => {
    const r = document.querySelector('${q('price-banks-dialog')}').getBoundingClientRect();
    return r.width <= 800 && r.height <= 600 && r.left >= 0 && r.top >= 0;
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glTitle = await ev(`document.querySelector('${q('price-banks-dialog')} h2')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enTitle = await ev(`document.querySelector('${q('price-banks-dialog')} h2')?.textContent ?? ''`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); true`);
  await waitFor(`!${has('price-banks-dialog')}`);
  check(
    'G4-6 works in gl/en, fits 800x600, closes on Escape, zero console errors',
    fits800 && glTitle.includes('Bancos de prezos') && enTitle.includes('Price banks') && errors.length === 0,
    { fits800, glTitle, enTitle, errors }
  );
} catch (err) {
  check('G4-fatal', false, String(err));
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
