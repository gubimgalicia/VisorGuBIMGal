// Browser E2E check of the decimals of the budget: what the total would be before changing it, applying, undoing,
// saving, in the budget window, with the keyboard, on a small screen and in the three languages.
// Usage: node budget-decimals-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `decimals-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9660 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-decimals-${mode}`) });
const errors = [];
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;

async function page(url) {
  const cdp = await connect(url);
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  cdp.on('Runtime.consoleAPICalled', (p) => p.type === 'error' && errors.push(p.args.map((a) => a.value ?? a.description).join(' ')));
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  const ev = cdp.evaluate;
  return {
    cdp, ev,
    async waitFor(expr, timeout = 30000) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        try {
          const v = await ev(expr);
          if (v) return v;
        } catch {}
        await sleep(100);
      }
      throw new Error('timeout ' + expr);
    },
    click: (id) => ev(`document.querySelector('${q(id)}').click(); true`),
    clickItem: (id) => ev(`document.querySelector('${q('budget-row')}[data-item-id="${id}"] button[aria-pressed]').click(); true`),
    /** As a click of the user: without it the browser opens no window. */
    press: (id) => cdp.send('Runtime.evaluate', { expression: `document.querySelector('${q(id)}').click()`, userGesture: true }),
    text: (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`),
    async setFile(selector, file) {
      const { root } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    },
    set: (selector, value) =>
      ev(`(() => { const el = document.querySelector('${selector}'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    /** As a person at the keyboard. */
    async key(name, { ctrl, shift, alt } = {}) {
      const codes = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, Insert: 45, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, F2: 113, ' ': 32 };
      const modifiers = (alt ? 1 : 0) + (ctrl ? 2 : 0) + (shift ? 8 : 0);
      const text = name === 'Enter' ? '\r' : name.length === 1 && !ctrl && !alt ? name : undefined;
      const code = codes[name] ?? name.toUpperCase().charCodeAt(0);
      const commands = { c: ['copy'], x: ['cut'], v: ['paste'] }[ctrl ? name : ''];
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, windowsVirtualKeyCode: code, modifiers, ...(text ? { text } : {}), ...(commands ? { commands } : {}) });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, windowsVirtualKeyCode: code, modifiers });
    },
    async type(text) {
      for (const char of text) await this.key(char);
    },
    /** Presses a cell with the mouse, where it is. */
    async cell(row, column, { ctrl, shift, times = 1 } = {}) {
      const at = await ev(`(() => { const c = document.querySelector('${row} [data-col="${column}"]'); c.scrollIntoView({ block: 'nearest' }); const r = c.getBoundingClientRect(); return [r.right - 5, r.y + r.height / 2]; })()`);
      for (let i = 1; i <= times; i++) for (const type of ['mousePressed', 'mouseReleased']) {
        await cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: i, modifiers: (ctrl ? 2 : 0) + (shift ? 8 : 0) });
      }
    },
    async shot(name) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(outDir, `decimals-${mode}-${name}.png`), Buffer.from(data, 'base64'));
    }
  };
}
const targets = async () => (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
/** The window that the viewer has just opened. */
async function popup(view) {
  for (let i = 0; i < 100; i++) {
    const found = (await targets()).find((t) => t.type === 'page' && t.url.includes(`view=${view}`));
    if (found) return page(found.webSocketDebuggerUrl);
    await sleep(100);
  }
  throw new Error(`no ${view} window`);
}
const row = (id) => `[data-testid="budget-row"][data-item-id="${id}"]`;
const near = (a, b) => Math.abs(a - b) < 0.005;

let main;
try {
  main = await page(wsUrl);
  await applyMode(main.cdp.send, mode);
  const store = (expr) => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const s = b.getState(); return ${expr}; })()`);
  const isOpen = () => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => !!b.getState().read)`);
  const downloaded = async (end) => {
    for (let i = 0; i < 100; i++) {
      const found = readdirSync(DOWNLOADS).find((f) => f.endsWith(end));
      if (found) return path.join(DOWNLOADS, found);
      await sleep(100);
    }
    return null;
  };
  await main.cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }).catch(() => main.cdp.send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS }));
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
  await main.click('budget-maximise');

  await main.click('budget-edit');
  await main.waitFor(has('budget-edit-bar'));
  const now = () => store(`({ pem: s.read.amounts.pem, decimals: s.read.budget.decimals, past: s.past.length })`);
  const first = await now();
  const choose = (p, field, value) => p.ev(`(() => { const el = document.querySelector('${q('budget-decimals-FIELD')}'.replace('FIELD', '${field}')); el.focus(); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const cells = (p) => p.waitFor(`(() => { const row = document.querySelector('${q('budget-decimals-pem')}'); return row && [...row.children].map((c) => c.textContent); })()`);

  await main.click('budget-decimals');
  await main.waitFor(has('budget-decimals-dialog'));
  const start = await main.ev(`({ focus: document.activeElement.dataset.testid, off: document.querySelector('${q('budget-decimals-apply')}').disabled })`);
  // The keyboard is on the first one: up twice, no decimals.
  await main.key('ArrowUp');
  await main.key('ArrowUp');
  const shown = await cells(main);
  await main.shot('dialog');
  const still = await now();
  check('DE1 with the keyboard, it says how much the total changes, and nothing has changed', start.focus === 'budget-decimals-itemPrice' && start.off && shown[1] !== shown[2] && /^[+-]/.test(shown[3]) && still.pem === first.pem && still.past === first.past, { start, shown, still });

  await main.click('budget-decimals-apply');
  await main.waitFor(`!${has('budget-decimals-dialog')}`);
  const applied = await now();
  const euros = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: true }).format(applied.pem);
  check('DE2 applied, the total is the one that it said', applied.decimals.itemPrice === 0 && !near(applied.pem, first.pem) && shown[2].replace(/\s/g, ' ') === euros.replace(/\s/g, ' '), { applied, euros, shown });

  await main.click('budget-save');
  const bc3 = await downloaded('.bc3');
  await main.waitFor(`!document.querySelector('${q('budget-save')}').hasAttribute('data-unsaved')`);
  await main.click('budget-undo-edit');
  const undone = await now();
  await main.setFile(q('budget-file'), bc3);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read?.budget.decimals.itemPrice === 0)`);
  const again = await now();
  check('DE3 undone, it is as it was; and the BC3 that was saved has the new ones', undone.pem === first.pem && undone.decimals.itemPrice === first.decimals.itemPrice && near(again.pem, applied.pem), { undone, again });

  await main.press('budget-detach');
  const own = await popup('budget');
  await own.waitFor(has('budget-totals'));
  await own.click('budget-edit');
  await own.click('budget-decimals');
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await choose(own, 'quantity', 0);
  await cells(own);
  await sleep(200);
  await own.shot('small');
  const fits = await own.ev(`(() => { const b = (id) => { const r = document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }; const body = document.querySelector('${q('budget-decimals-total')}'); body.scrollIntoView({ block: 'nearest' }); return { dialog: b('budget-decimals-dialog'), total: b('budget-decimals-total'), apply: b('budget-decimals-apply') }; })()`);
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await own.ev(`document.querySelector('${q('budget-decimals-dialog')}').textContent`);
  }
  await own.click('budget-decimals-apply');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read.budget.decimals.quantity === 0)`);
  check('DE4 the window changes them for both, and it fits in 800 by 600', fits.dialog[0] >= 0 && fits.dialog[1] >= 0 && fits.dialog[2] <= 800 && fits.dialog[3] <= 600 && fits.total[3] <= fits.apply[1] && fits.apply[3] <= 600, fits);
  check('DE5 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), texts);
  check('DE6 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('DE0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
