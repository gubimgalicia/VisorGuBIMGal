// Browser E2E check of the several prices of each concept: adding, typing, choosing and saving them, with the
// keyboard, after a reload, in the budget window, on a small screen and in the three languages.
// Usage: node budget-prices-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `prices-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9760 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-prices-${mode}`) });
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
      writeFileSync(path.join(outDir, `prices-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  const pem = () => store(`s.read.amounts.pem`);
  const labels = () => store(`s.read.budget.header.priceLabels`);
  const first = await pem();
  const setInput = (p, id, value) => p.ev(`(() => { const el = document.querySelector('${q(id)}'); el.focus(); el.value = '${value}'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const shownTotal = (p, i) => p.waitFor(`(() => { const text = document.querySelector('[data-set="${i}"] ${q('budget-price-set-total')}')?.textContent ?? ''; return text && !text.includes('…') && text; })()`);

  await main.click('budget-prices');
  await main.waitFor(has('budget-prices-dialog'));
  // The keyboard is already on the name of the new one.
  await main.type('Norte');
  await main.key('Enter');
  const alone = await labels();
  await setInput(main, 'budget-price-new-name', 'Taller');
  await setInput(main, 'budget-price-new-percent', '10');
  await main.key('Enter');
  const text = await shownTotal(main, 2);
  check('PR1 prices are added with the keyboard, one of them 10 % dearer', alone.length === 2 && (await labels()).length === 3 && near(await pem(), first) && text.includes('+'), { labels: await labels(), text });

  // Its price in the third column, and down with the arrow.
  const cell = await main.ev(`(() => { const el = document.querySelector('${q('budget-prices-table')} input[data-price="2"]'); el.focus(); el.select(); return el.closest('[data-concept]').dataset.concept; })()`);
  await main.type('777,5');
  await main.key('ArrowDown');
  const typed = await store(`s.read.budget.concepts['${cell}'].prices`);
  const moved = await main.ev(`document.activeElement.dataset.price === '2' && document.activeElement.closest('[data-concept]').dataset.concept !== '${cell}'`);
  await main.shot('dialog');
  check('PR2 a price is typed in its column, the others stay and the keyboard goes down', typed[2] === 777.5 && typed[0] !== 777.5 && moved && near(await pem(), first), { cell, typed, moved });

  const expected = await main.ev(`import('/src/domain/cost/priceSets.ts').then(async (m) => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); return m.totalsBySet(b.getState().read)[2].pem; })`);
  await main.ev(`document.querySelector('[data-set="2"] ${q('budget-price-set-use')}').click(), true`);
  const chosen = await pem();
  const names = await labels();
  await main.click('budget-prices-close');
  await main.waitFor(`!${has('budget-prices-dialog')}`);
  const button = await main.text('budget-prices');
  check('PR3 the one that is chosen counts in the whole budget, and it is on screen', near(chosen, expected) && !near(chosen, first) && names[0] === 'Taller' && button.includes('Taller'), { first, chosen, names, button });

  await main.click('budget-save');
  const bc3 = await downloaded('.bc3');
  await main.waitFor(`!document.querySelector('${q('budget-save')}').hasAttribute('data-unsaved')`);
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const reloaded = [await pem(), await labels()];
  await store(`(b.forget(), true)`);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-file'));
  await main.setFile(q('budget-file'), bc3);
  await main.waitFor(has('budget-totals'));
  check('PR4 it is so after a reload, and in the BC3 that was saved', near(reloaded[0], chosen) && reloaded[1].join() === names.join() && near(await pem(), chosen) && (await labels()).join() === names.join(), { reloaded, opened: [await pem(), await labels()] });

  await main.press('budget-detach');
  const own = await popup('budget');
  await own.waitFor(has('budget-totals'));
  await own.click('budget-prices');
  await own.waitFor(has('budget-prices-dialog'));
  const locked = await own.ev(`!document.querySelector('${q('budget-prices-table')} input') && document.querySelector('${q('budget-price-set-use')}').disabled`);
  await own.key('Escape');
  await own.click('budget-edit');
  await own.click('budget-prices');
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  await own.ev(`document.querySelector('[data-set="1"] ${q('budget-price-set-use')}').click(), true`);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read.budget.header.priceLabels[0] !== 'Taller')`);
  await own.shot('small');
  const undoable = await own.ev(`!document.querySelector('${q('budget-prices-undo')}').disabled`);
  const fits = await own.ev(`(() => { const d = document.querySelector('${q('budget-prices-dialog')}').getBoundingClientRect(); const t = document.querySelector('${q('budget-prices-table')}').getBoundingClientRect(); const c = document.querySelector('${q('budget-prices-close')}').getBoundingClientRect(); return { d: [d.left, d.top, d.right, d.bottom], rows: Math.floor(t.height / 26), close: c.bottom <= 600 }; })()`);
  check('PR5 only looked at until it is edited; the window chooses for both, and it fits in 800 by 600', undoable && locked && fits.d[0] >= 0 && fits.d[1] >= 0 && fits.d[2] <= 800 && fits.d[3] <= 600 && fits.rows >= 4 && fits.close, { locked, fits });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = [await own.ev(`document.querySelector('${q('budget-prices-dialog')} h2').textContent`), await own.text('budget-price-add')];
  }
  check('PR6 in the three languages', new Set(Object.values(texts).map((x) => x.join())).size === 3 && Object.values(texts).flat().every((x) => x && !x.includes('cost.')), texts);
  check('PR7 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('PR0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
