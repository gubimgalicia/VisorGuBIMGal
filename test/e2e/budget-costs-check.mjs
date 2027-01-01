// Browser E2E check of the costs: K and margin next to the price, with the keyboard, saved to their own file, after
// a reload, in the budget window, on a small screen and in the three languages.
// Usage: node budget-costs-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `costs-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9730 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-costs-${mode}`) });
const errors = [];
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const euros = (value) => new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', useGrouping: true }).format(Number(value));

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
      writeFileSync(path.join(outDir, `costs-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  const costs = () => store(`({ ...s.read.budget.extras?.costs })`);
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

  await main.click('budget-costs');
  await main.waitFor(has('budget-margins'));
  const invited = await main.text('budget-margins');
  await main.click('budget-edit');
  await main.waitFor(has('budget-edit-bar'));

  // The price of 01.01 is known: with 80 % of it as its cost, K is 1.25.
  const price = await store(`s.read.amounts.items.get('01/01.01').price`);
  const cost = Math.round(price * 80) / 100;
  await main.cell(row('01/01.01'), 'cost');
  await main.type(String(cost).replace('.', ','));
  await main.key('Tab');
  const k = await main.ev(`document.querySelector('${row('01/01.01')} [data-col="k"]').textContent.trim()`);
  const own = await store(`(() => { const [i] = s.read.budget.root.children[0].children; return [i.quantity, s.read.amounts.items.get(i.id).amount]; })()`);
  const shown = await main.ev(`document.querySelector('${row('01/01.01')} ${q('budget-row-margin')}').textContent.trim()`);
  const expected = Math.round((own[1] - Math.round(own[0] * cost * 100) / 100) * 100) / 100;
  const flat = (text) => text.replace(/\s/g, ' ');
  check('CO1 a cost typed in the table gives K and margin of its row', invited.length > 20 && k === '1,25' && flat(shown) === flat(euros(expected)), { k, shown, expected: euros(expected), costs: await costs() });

  const inside = await main.ev(`(() => { const t = document.querySelector('${q('budget-table')}').getBoundingClientRect(); const c = document.querySelector('${row('01/01.01')} [data-col="k"]').getBoundingClientRect(); return c.left >= t.left && c.right <= t.right + 1; })()`);
  check('CO1b the table goes sideways with the keyboard', inside, { inside });
  // Tab leaves the keyboard on K: the price is the cost times that.
  await main.type('1,5');
  await main.key('Enter');
  const priced = await store(`s.read.amounts.items.get('01/01.01').price`);
  await main.key('z', { ctrl: true });
  check('CO2 a K typed changes the price, and one undo gives it back', near(priced, Math.round(cost * 150) / 100) && near(await store(`s.read.amounts.items.get('01/01.01').price`), price), { priced, cost });

  // Without a cost there is no K to type.
  const bare = await store(`s.read.budget.root.children.flatMap((c) => c.children).find((i) => !i.chapter && i.id !== '01/01.01' && i.quantity).id`);
  await main.cell(row(bare), 'k');
  await main.type('2');
  const told = await main.text('budget-edit-problem');
  await main.key('Escape');
  await main.click('budget-cost-missing');
  const at = await main.waitFor(`document.querySelector('[data-testid="budget-row"] [class*="current"]')?.closest('[data-testid="budget-row"]').dataset.itemId`);
  const partial = await main.ev(`document.querySelector('${row('01')} [data-col="k"]').textContent.trim()`);
  check('CO3 K asks for the cost first, and the button goes to the next item without one', !!told && at !== '01/01.01' && (await main.ev(`document.querySelector('[class*="current"]').dataset.col`)) === 'cost' && partial.endsWith('*'), { told, at, partial });

  // The rest with a K, by the keyboard.
  await main.click('budget-k-tool');
  await main.waitFor(has('budget-k-dialog'));
  await main.type('1,19');
  await main.key('Enter');
  await main.waitFor(`document.querySelector('${q('budget-k-result')}').textContent.length > 5`);
  await main.shot('dialog');
  await main.click('budget-k-apply');
  await main.waitFor(`!${has('budget-k-dialog')}`);
  const missing = await main.ev(has('budget-cost-missing'));
  const total = await main.ev(`({ k: document.querySelector('${q('budget-k-total')}').textContent, pem: null })`);
  await main.shot('table');
  check('CO4 a K for all writes the costs that were missing and leaves the ones there', !missing && near((await costs())[await store(`s.read.budget.root.children[0].children[0].concept`)], cost) && /^1,\d+$/.test(total.k), { total, count: Object.keys(await costs()).length });

  // Two files, each with its own.
  const before = await costs();
  await main.click('budget-save');
  const bc3 = await downloaded('.bc3');
  await main.waitFor(has('budget-file-notice'));
  const warned = await main.text('budget-file-notice');
  await main.waitFor(`!document.querySelector('${q('budget-save-data')}').disabled`);
  await main.click('budget-save-data');
  const data = await downloaded('.datos5d');
  await main.waitFor(`!document.querySelector('${q('budget-save-data')}').hasAttribute('data-unsaved')`);
  await store(`(b.forget(), true)`);
  await main.setFile(q('budget-file'), bc3 ?? BC3);
  await isOpen();
  const without = await costs();
  await main.setFile(q('budget-file'), data);
  await main.waitFor(has('budget-file-notice'));
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => !!b.getState().read.budget.extras)`);
  check('CO5 the BC3 says that it does not carry them, and their own file brings them back', /Guardar datos/.test(warned) && Object.keys(without).length === 0 && JSON.stringify(await costs()) === JSON.stringify(before), { warned, opened: await main.text('budget-file-notice') });

  // After a reload.
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  check('CO6 they are there after a reload', JSON.stringify(await costs()) === JSON.stringify(before), { count: Object.keys(await costs()).length });

  // Its own window.
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('open-budget'));
  await main.click('open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const own2 = await popup('budget');
  await own2.waitFor(has('budget-totals'));
  await own2.click('budget-costs');
  await own2.click('budget-edit');
  await own2.waitFor(has('budget-edit-bar'));
  await own2.cell(row('01/01.01'), 'cost');
  await own2.type('3');
  await own2.key('Enter');
  const concept = await store(`s.read.budget.root.children[0].children[0].concept`);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read.budget.extras.costs['${concept}'] === 3)`);
  await own2.shot('window');
  // 800 by 600, in the three languages.
  await own2.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const measure = () => own2.ev(`(() => { const t = document.querySelector('${q('budget-table')}'); const r = t.getBoundingClientRect(); return { rows: Math.floor(r.height / 26), scrolls: t.scrollWidth > t.clientWidth, wide: document.documentElement.scrollWidth }; })()`);
  const seen = await measure();
  await own2.shot('small');
  // With a wider font, as the one of many Linux computers, the bars take more room.
  await own2.ev(`document.documentElement.style.setProperty('--font-sans', "'DejaVu Sans', Verdana, sans-serif"), true`);
  await sleep(300);
  const wideFont = await measure();
  await own2.shot('small-wide-font');
  await own2.ev(`document.documentElement.style.removeProperty('--font-sans'), true`);
  const fits = (at) => at.rows >= 5 && at.scrolls && at.wide <= 800;
  check('CO7 the window writes in the same budget, and it fits in 800 by 600', fits(seen) && fits(wideFont), { seen, wideFont });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = [await own2.text('budget-costs'), await own2.text('budget-k-tool')];
  }
  check('CO8 in the three languages', new Set(Object.values(texts).map((x) => x.join())).size === 3 && Object.values(texts).flat().every((x) => x && !x.includes('cost.')), texts);
  check('CO9 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CO0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
