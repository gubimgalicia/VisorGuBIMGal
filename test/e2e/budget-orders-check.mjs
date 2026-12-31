// Browser E2E check of the change orders: writing one with the keyboard, what it adds, applying it, undoing, keeping it
// after a reload, in the budget window, on a small screen and in the three languages.
// Usage: node budget-orders-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `orders-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9750 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-orders-${mode}`) });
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
      writeFileSync(path.join(outDir, `orders-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  const now = () => store(`({ pem: s.read.amounts.pem, past: s.past.length, orders: s.read.budget.extras?.orders ?? {} })`);
  const until = (expr) => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => { const s = b.getState(); return ${expr}; })`);
  const settled = (p) => p.waitFor(`(() => { const text = document.querySelector('${q('budget-orders-pending')}')?.textContent; return text && !text.includes('…') && text; })()`);
  const pick = (p, id, value) => p.ev(`(() => { const el = document.querySelector('${q(id)}'); el.focus(); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  const first = await now();

  await main.click('budget-view-orders');
  await main.waitFor(has('budget-orders'));
  await main.click('budget-order-new');
  await main.waitFor(has('budget-order-form'));
  await sleep(100);
  // The keyboard is on the title. Then an item is searched, and its quantity is next.
  await main.type('Puerta nueva');
  await main.key('Tab');
  await main.ev(`(() => { const el = document.querySelector('${q('budget-order-search')}'); el.focus(); el.value = '02.01'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await main.waitFor(has('budget-order-found'));
  await main.click('budget-order-found');
  await sleep(100);
  const field = await main.ev(`document.activeElement.dataset.field`);
  await main.key('a', { ctrl: true });
  await main.type('2,5');
  await main.key('Tab');
  const onPrice = await main.ev(`document.activeElement.dataset.field`);
  const o1 = (await now()).orders.o1;
  check('OR1 an order is written with the keyboard', o1?.title === 'Puerta nueva' && o1.number === '1' && o1.lines.length === 1 && o1.lines[0].quantity === 2.5 && field === 'quantity' && onPrice === 'price', { o1, field, onPrice });

  await main.ev(`(() => { const el = document.querySelector('${q('budget-order-chapter')}'); el.value = el.options[1].value; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await main.click('budget-order-add-new');
  await sleep(100);
  await main.key('a', { ctrl: true });
  await main.type('3');
  await main.key('Tab');
  await main.key('a', { ctrl: true });
  await main.type('100');
  await main.key('Tab');
  await settled(main);
  const effect = await main.text('budget-order-effect');
  const pending = await settled(main);
  const waiting = await now();
  const locked = await main.ev(`document.querySelector('${q('budget-order-apply')}').disabled`);
  const rows = await main.ev(`document.querySelectorAll('${q('budget-order-changes')} [role="listitem"]').length`);
  await main.shot('order');
  check('OR2 it says what it adds; the budget is the same, and a draft cannot be applied', waiting.pem === first.pem && locked && rows === 2 && effect.includes('+') && effect.includes(pending), { effect, pending, rows, waiting: waiting.pem });

  await pick(main, 'budget-order-status', 'approved');
  await main.waitFor(`!document.querySelector('${q('budget-order-apply')}').disabled`);
  await main.click('budget-order-apply');
  await main.waitFor(has('budget-order-applied'));
  const applied = await now();
  const item = await store(`s.read.budget.root.children.flatMap((c) => c.children).find((i) => i.code === '02.01').lines.at(-1)`);
  check('OR3 applied, it is in the budget with its mark, in one step', near(applied.orders.o1.applied.now, applied.pem) && applied.pem > first.pem + 300 && applied.past === waiting.past + 2 && item.comment.includes('Puerta nueva') && item.dims[0] === 2.5, { pem: [first.pem, applied.pem], past: [waiting.past, applied.past], item });

  // With the keyboard, that is nowhere in a text.
  await main.ev(`document.querySelector('${q('budget-order')}').focus(), true`);
  await main.key('z', { ctrl: true });
  await main.waitFor(has('budget-order-apply'));
  const undone = await now();
  await main.click('budget-order-apply');
  await main.waitFor(has('budget-order-applied'));
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const reloaded = await now();
  check('OR4 undone, the budget is as it was; and all of it is there after a reload', near(undone.pem, first.pem) && !undone.orders.o1.applied && near(reloaded.pem, applied.pem) && !!reloaded.orders.o1?.applied, { undone: undone.pem, reloaded });

  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const own = await popup('budget');
  await own.waitFor(has('budget-totals'));
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await own.click('budget-view-orders');
  await own.waitFor(has('budget-order-applied'));
  await own.click('budget-order-new');
  await until(`!!s.read.budget.extras.orders.o2`);
  await own.waitFor(`document.querySelectorAll('${q('budget-order')}').length === 2 && !document.querySelector('${q('budget-order-title')}').disabled`);
  await own.ev(`(() => { const el = document.querySelector('${q('budget-order-search')}'); el.focus(); el.value = '01.02'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await own.waitFor(has('budget-order-found'));
  await own.click('budget-order-found');
  await until(`s.read.budget.extras.orders.o2.lines.length === 1`);
  await settled(own);
  await own.shot('small');
  const fits = await own.ev(`(() => { const form = document.querySelector('${q('budget-order-form')}'); const f = form.getBoundingClientRect(); const apply = document.querySelector('${q('budget-order-apply')}'); apply.scrollIntoView({ block: 'nearest' }); const a = apply.getBoundingClientRect(); return { form: [f.left, f.top, f.right, f.bottom], apply: a.bottom, wide: document.documentElement.scrollWidth }; })()`);
  check('OR5 the window writes them for both, and it fits in 800 by 600', fits.form[2] <= 800 && fits.form[3] <= 600 && fits.form[3] - fits.form[1] >= 150 && fits.apply <= 600 && fits.wide <= 800, fits);
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await own.ev(`document.querySelector('${q('budget-orders')}').textContent`);
  }
  check('OR6 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), texts);
  check('OR7 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('OR0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
