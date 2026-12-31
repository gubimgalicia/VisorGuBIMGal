// Browser E2E check of the cash flow: collections, payments and what is kept, with the plan, the keyboard, after a reload,
// in the budget window, on a small screen and in the three languages.
// Usage: node budget-cash-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `cash-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9790 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-cash-${mode}`) });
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
      writeFileSync(path.join(outDir, `cash-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  // --- What is on paper -------------------------------------------------------------
  /** As the dates go with the day that it is run. */
  const day = (months, date = 1) => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + months, date)).toISOString().slice(0, 10); };
  const run = (...rows) => store(`b.edit({ do: 'extras', rows: ${JSON.stringify(rows)} })`);
  const invoice = (number, price, more = {}) => ({ kind: 'received', number, date: day(-2), due: '', supplier: 's1', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null, vat: 21, retention: 0, note: '', lines: [{ id: 'l1', kind: 'other', ref: null, code: '', unit: 'ud', summary: 'x', quantity: 1, price }], ...more });
  await run(
    ['costs', '01.01', 70], ['costs', '01.02', 1], ['costs', '02.01', 250], ['costs', '02.02', 50],
    ['suppliers', 's1', { name: 'Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
    ['invoices', 'i1', invoice('F1', 1000, { status: 'paid', paid: day(-1), retention: 5 })],
    ['invoices', 'i2', invoice('F2', 200, { due: day(-1, 5) })],
    ['invoices', 'i3', invoice('F3', 300, { due: day(2, 10) })],
    ['invoices', 'i4', invoice('E1', 5000, { kind: 'issued', supplier: null, customer: 'Promotora', due: day(3, 10) })]
  );
  await view(main, 'cash');
  await main.waitFor(has('cash-table'));
  const cells = (p, month) => p.ev(`Object.fromEntries([...document.querySelectorAll('[data-testid="cash-month"][data-month="${month}"] [data-column]')].map((e) => [e.dataset.column, e.textContent.trim()]))`);
  const unplaced = await main.ev(has('cash-unplaced'));
  await main.click('cash-forecast');
  await main.waitFor(`!${has('cash-unplaced')}`);
  const figures = [await main.text('cash-now'), await main.text('cash-lowest'), await main.text('cash-end'), await main.text('cash-late-out')];
  const [paid, now, later] = [await cells(main, day(-1).slice(0, 7)), await cells(main, day(0).slice(0, 7)), await cells(main, day(3).slice(0, 7))];
  await main.shot('paper');
  check('CF1 what is paid, late and owed is in its month, with VAT and less what is kept', unplaced && /^-1\.?160,00/.test(figures[0]) && /^-1\.?765,00/.test(figures[1]) && /^4\.?285,00/.test(figures[2]) && figures[3].startsWith('242,00') && now.out.includes('242,00') && /^6\.?050,00/.test(later.in) && /^-1\.?160,00/.test(paid.balance), { figures, paid, now, later });

  // --- The terms, and the end of the work, with the keyboard ------------------------------
  await main.click('cash-forecast');
  await main.click('cash-terms');
  await main.waitFor(has('cash-terms-form'));
  await main.ev(`document.querySelector('[data-field="opening"]').focus(), document.querySelector('[data-field="opening"]').select(), true`);
  await main.type('10000');
  await main.key('Tab');
  await until(`x.cash?.terms.opening === 10000`);
  const focused = await main.ev(`document.activeElement.dataset.testid`);
  await write(main, q('cash-end-date'), day(4, 20));
  await until(`x.cash.terms.end === '${day(4, 20)}'`);
  await main.waitFor(`!${has('cash-unplaced')}`);
  await write(main, '[data-field="clientDays"]', '1,5');
  const refused = await main.text('results-problem');
  const spread = await main.ev(`[...document.querySelectorAll('${q('cash-month')}')].filter((e) => e.querySelector('em')).length`);
  await main.shot('terms');
  check('CF2 with an end of the work, the rest is spread until it; a wrong figure is refused', focused === 'cash-end-date' && refused.includes('3650') && spread >= 3 && (await extras()).cash.terms.clientDays === 30, { focused, refused, spread });

  // --- The chart with the keyboard, and what each month is made of -------------------------
  await main.ev(`document.querySelector('${q('cash-chart')} [data-slot][tabindex="0"]').focus(), true`);
  await main.key('End');
  await main.key('Home');
  await main.key('ArrowRight');
  await main.key('Enter');
  await main.waitFor(has('cash-moves'));
  const read = await main.text('cash-read');
  const moves = await main.ev(`document.querySelector('${q('cash-moves')}').textContent`);
  const pressed = await main.ev(`document.querySelector('[data-testid="cash-month"] [aria-pressed="true"]').closest('[data-month]').dataset.month`);
  await main.shot('chart');
  check('CF3 the chart goes from month to month with the arrows, and opens one', pressed === day(0).slice(0, 7) && moves.includes('F2') && moves.includes('Uno') && read.includes('242,00'), { pressed, moves, read });

  // --- What is kept, given back ------------------------------------------------------------
  await main.click('budget-view-purchases');
  await main.waitFor(has('purchases-invoices'));
  await main.click('purchases-invoices');
  await main.ev(`document.querySelector('[data-testid="invoice"][data-key="i1"]').click(), true`);
  await main.waitFor(has('invoice-released'));
  await write(main, q('invoice-released'), day(0));
  await until(`x.invoices.i1.released === '${day(0)}'`);
  await main.shot('retention');
  await view(main, 'cash');
  await main.waitFor(has('cash-now'));
  const after = await main.text('cash-now');
  check('CF4 what was kept of a paid invoice can be given back', /^8\.?790,00/.test(after), { after });

  // --- By the plan ------------------------------------------------------------------------------
  const terms = (await extras()).cash.terms;
  await run(['cash', 'terms', { ...terms, end: '' }]);
  await main.waitFor(has('cash-unplaced'));
  const links = await main.ev(`(async () => {
    const { schedule4dStore: p } = await import('/src/ui/stores/schedule4dStore.ts');
    p.upsertStep({ id: 'T1', name: 'T1', kind: 'construct', ifc_guids: [], phase: '', depends_on: [], lag_days: 0, start_date: '${day(1)}', duration_days: 120, end_date: '${day(5)}', cost_links: [{ item_id: '02/02.02', share: 1 }] });
    return p.getState().schedule?.steps.length ?? null;
  })()`);
  await main.waitFor(`!${has('cash-unplaced')}`);
  const planned = await main.ev(`[...document.querySelectorAll('${q('cash-month')}')].filter((e) => e.querySelector('em')).map((e) => e.dataset.month)`);
  await main.shot('plan');
  check('CF5 without a written end, the plan says when', planned.length >= 2 && planned.every((m) => m > day(0).slice(0, 7)), { links, planned });

  // --- After a reload, in its own window, small ---------------------------------------
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const again = await extras();
  check('CF6 all of it is there after a reload', again.cash?.terms.opening === 10000 && again.invoices.i1.released === day(0), again.cash);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const small = await popup('budget');
  await small.waitFor(has('budget-totals'));
  await small.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await view(small, 'cash');
  await small.waitFor(has('cash-month'));
  await small.waitFor(`!${has('cash-unplaced')}`);
  const inWindow = await small.ev(`[...document.querySelectorAll('${q('cash-month')}')].filter((e) => e.querySelector('em')).map((e) => e.dataset.month)`);
  await small.click('cash-terms');
  await write(small, '[data-field="guarantee"]', '6');
  await until(`x.cash.terms.guarantee === 6`);
  const fits = await fitsIn(small, 'cash-view', 'cash-terms');
  await small.shot('small');
  await small.click('cash-terms');
  await small.shot('small-chart');
  check('CF7 the window has the plan too, writes for both and fits in 800 by 600', inWindow.join() === planned.join() && isIn(fits), { inWindow, fits });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await small.ev(`document.querySelector('${q('results')}').textContent`);
  }
  check('CF8 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), Object.keys(texts));
  check('CF9 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CF0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
