// Browser E2E check of the results of the work: what it costs, with the keyboard, after a reload, in the budget window,
// on a small screen and in the three languages.
// Usage: node budget-results-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `results-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9780 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-results-${mode}`) });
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
      const codes = { Enter: 13, Tab: 9, Escape: 27, Delete: 46, Insert: 45, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35, F2: 113, ' ': 32, '.': 190 };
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
    async shot(name) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(outDir, `results-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  const extras = () => store(`s.read.budget.extras ?? {}`);
  const until = (expr) => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => { const s = b.getState(); const x = s.read?.budget.extras ?? {}; return ${expr}; })`);
  /** Writes in a field as a change of the user. */
  const write = (p, selector, value) => p.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(el.type === 'search' ? 'input' : 'change', { bubbles: true })); return true; })()`);
  const view = async (p, tab) => {
    if (!(await p.ev(has('results')))) await p.click('budget-view-results');
    await p.waitFor(has(`results-${tab}`));
    await p.click(`results-${tab}`);
  };
  const fitsIn = (p, form, button) => p.ev(`(() => { const f = document.querySelector('${q(form)}').getBoundingClientRect(); const b = document.querySelector('${q(button)}'); b.scrollIntoView({ block: 'nearest' }); return { form: [f.left, f.top, f.right, f.bottom], button: b.getBoundingClientRect().bottom, wide: document.documentElement.scrollWidth }; })()`);
  const isIn = (f) => f.form[2] <= 800 && f.form[3] <= 600 && f.form[3] - f.form[1] >= 110 && f.button <= 600 && f.wide <= 800;

  // --- What each item costs ---------------------------------------------------------
  const run = (...rows) => store(`b.edit({ do: 'extras', rows: ${JSON.stringify(rows)} })`);
  const line = (id, kind, ref, code, unit, quantity, price, more = {}) => ({ id, kind, ref, code, unit, summary: code, quantity, price, ...more });
  const invoice = (number, lines, more = {}) => ({ kind: 'received', number, date: '2026-12-01', due: '2027-01-30', supplier: 's1', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null, vat: 21, retention: 0, note: '', lines, ...more });
  await run(
    ['costs', '01.01', 70], ['costs', '01.02', 1], ['costs', '02.01', 250], ['costs', '02.02', 50],
    ['suppliers', 's1', { name: 'Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
    ['contracts', 'c1', { kind: 'contract', number: '1', title: 'Fábrica', supplier: 's1', date: '2026-11-01', start: '2026-11-15', end: '2027-02-28', status: 'signed', vat: 21, retention: 5, days: 60, note: '', lines: [line('l1', 'work', '02/02.02', '02.02', 'm2', 158, 52)] }],
    ['invoices', 'i1', invoice('F1', [line('l1', 'work', '02/02.02', '02.02', 'm2', 100, 52, { of: 'l1' })], { contract: 'c1', retention: 5 })],
    ['invoices', 'i2', invoice('F2', [line('l1', 'other', null, '', 'ud', 1, 300), line('l2', 'material', 'P01', 'P01', 'm3', 4, 60)])]
  );
  await store(`b.putCertification({ number: 1, date: '2026-12-15', quantities: { '02/02.02': 100, '03/03.01': 10 } })`);
  await view(main, 'items');
  await main.waitFor(has('results-table'));
  const cells = (p, id) => p.ev(`Object.fromEntries([...document.querySelectorAll('[data-testid="result-row"][data-item-id="${id}"] [data-column]')].map((e) => [e.dataset.column, e.textContent.trim()]))`);
  const wall = await cells(main, '02/02.02');
  const slab = await cells(main, '01/01.01');
  const total = [await main.text('results-spent'), await main.text('results-final'), await main.text('results-notes')];
  await main.shot('items');
  check('RE1 each item says what it was going to cost, what is spent and what it will cost', wall.planned.startsWith('7.900,00') && wall.spent.startsWith('5.200,00') && wall.overNow.startsWith('+200,00') && wall.final.startsWith('8.216,00') && wall.profit.startsWith('2.038,20') && slab.spent.startsWith('240,00') && total[0].startsWith('5.740,00') && total[1].endsWith('*') && total[2].length > 20, { wall, slab, total });

  // --- Whose each cost is, and what is not in any invoice --------------------------------
  const lost = await main.text('results-unassigned');
  await main.click('results-unassigned');
  await main.waitFor(has('loose-table'));
  const to = `[data-testid="loose-row"][data-key="invoices/i2/l1"] ${q('loose-to')}`;
  await write(main, to, 'nada');
  const refused = await main.text('results-problem');
  await main.ev(`document.querySelector('${to}').focus(), document.querySelector('${to}').select(), true`);
  await main.type('02');
  await main.key('Tab');
  await until(`x.invoices.i2.lines[0].to === '02'`);
  const stays = await main.ev(`!!document.activeElement.closest('[data-testid="loose-row"], [data-testid="results"]')`);
  await main.shot('loose');
  check('RE2 a cost without an item is said, and goes to a chapter with the keyboard', lost.includes('300,00') && refused.includes('nada') && stays, { lost, refused, stays });

  await view(main, 'expenses');
  await main.click('expense-new');
  await main.waitFor(`document.activeElement?.dataset.field === 'summary'`);
  await main.type('Cuadrilla');
  await main.key('Tab');
  await main.type('8');
  await main.key('Tab');
  await main.type('21,5');
  await main.key('Tab');
  await main.type('03.01');
  await main.key('Tab');
  await until(`x.expenses?.e1?.to === '03/03.01'`);
  const own = (await extras()).expenses.e1;
  await main.shot('expenses');
  await view(main, 'items');
  const plaster = await cells(main, '03/03.01');
  check('RE3 an own cost, written with the keyboard, is in its item', own.summary === 'Cuadrilla' && own.quantity === 8 && own.price === 21.5 && plaster.spent.startsWith('172,00') && plaster.final === '–', { own, plaster });

  await main.ev(`document.querySelector('[data-testid="result-row"][data-item-id="03/03.01"] button[aria-pressed]').click(), true`);
  await main.waitFor(has('result-detail'));
  const sources = await main.ev(`document.querySelectorAll('${q('result-source')}').length`);
  await write(main, `${q('result-detail')} [data-field="final"]`, '6.000');
  await until(`x.finals?.['03/03.01'] === 6000`);
  const written = await cells(main, '03/03.01');
  await main.click('results-undo');
  await until(`!x.finals`);
  await main.click('results-only');
  const only = await main.ev(`[...document.querySelectorAll('${q('result-row')}')].map((e) => e.dataset.itemId)`);
  await main.click('results-only');
  await main.shot('detail');
  check('RE4 its costs are listed, and what it will cost can be written and undone', sources === 1 && written.final.startsWith('6.000,00') && only.join() === '01,01/01.01,02,02/02.02,03,03/03.01', { sources, written, only });

  // --- In its own window, small, after a reload ------------------------------------
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const again = await extras();
  check('RE5 all of it is there after a reload', again.expenses?.e1?.price === 21.5 && again.invoices.i2.lines[0].to === '02', again);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const small = await popup('budget');
  await small.waitFor(has('budget-totals'));
  await small.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  const fits = {};
  await view(small, 'expenses');
  await small.waitFor(has('expense-row'));
  await write(small, `[data-testid="expense-row"] [data-field="price"]`, '22');
  await until(`x.expenses.e1.price === 22`);
  fits.expenses = await fitsIn(small, 'expenses-table', 'expense-new');
  await small.shot('expenses-small');
  await view(small, 'loose');
  await small.waitFor(has('loose-row'));
  fits.loose = await fitsIn(small, 'loose-table', 'loose-only');
  await view(small, 'items');
  await small.waitFor(has('result-row'));
  await small.ev(`document.querySelector('[data-testid="result-row"][data-item-id="02/02.02"] button[aria-pressed]').click(), true`);
  await small.waitFor(has('result-detail'));
  fits.items = await fitsIn(small, 'results-table', 'results-search');
  await small.shot('items-small');
  const there = await cells(small, '03/03.01');
  check('RE6 the window writes for both, and every view fits in 800 by 600', there.spent.startsWith('176,00') && Object.values(fits).every(isIn), { there, fits });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await small.ev(`document.querySelector('${q('results')}').textContent`);
  }
  check('RE7 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), Object.keys(texts));
  check('RE8 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('RE0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
