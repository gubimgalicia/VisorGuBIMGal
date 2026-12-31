// Browser E2E check of the accounting: the entries on screen, the two files, the accounts with the keyboard, after a reload,
// in the budget window, on a small screen and in the three languages.
// Usage: node budget-accounting-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `accounting-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9800 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-accounting-${mode}`) });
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
      writeFileSync(path.join(outDir, `accounting-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  // --- The entries -------------------------------------------------------------------
  const run = (...rows) => store(`b.edit({ do: 'extras', rows: ${JSON.stringify(rows)} })`);
  const invoice = (number, price, more = {}) => ({ kind: 'received', number, date: '2026-05-10', due: '', supplier: 's1', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null, vat: 21, retention: 0, note: '', lines: [{ id: 'l1', kind: 'other', ref: null, code: '', unit: 'ud', summary: 'x', quantity: 1, price }], ...more });
  await run(
    ['suppliers', 's1', { name: 'Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
    ['invoices', 'i1', invoice('F1', 1000, { status: 'paid', paid: '2026-06-20', retention: 5 })],
    ['invoices', 'i2', invoice('F2', 200, { status: 'pending' })],
    ['invoices', 'i3', invoice('E1', 5000, { kind: 'issued', supplier: null, customer: 'Promotora', taxId: 'A9' })],
    ['invoices', 'i4', invoice('F9', 10, { date: '2026-07-01' })]
  );
  await view(main, 'accounting');
  await main.waitFor(has('accounting-table'));
  await write(main, q('accounting-from'), '2026-04-01');
  await write(main, q('accounting-to'), '2026-06-30');
  const figures = async (p) => [await p.text('accounting-received'), await p.text('accounting-issued'), await p.text('accounting-entries'), await p.text('accounting-debit'), await p.text('accounting-credit')];
  const second = await figures(main);
  const problems = await main.ev(`document.querySelector('${q('accounting-problems')}').textContent`);
  await main.shot('entries');
  await main.click('accounting-after');
  const third = [await main.ev(`document.querySelector('${q('accounting-from')}').value + ' ' + document.querySelector('${q('accounting-to')}').value`), ...(await figures(main))];
  await main.click('accounting-before');
  check('AC1 the entries of those days are balanced, and what is left out is said', second.slice(0, 3).join() === '1,1,3' && second[3] === second[4] && /^8\.?420,00/.test(second[3]) && problems.includes('F2') && !problems.includes('F9') && third[0] === '2026-07-01 2026-09-30' && third[3] === '1', { second, problems, third });

  // --- The accounts, with the keyboard ----------------------------------------------------
  await main.click('accounting-chart');
  await main.waitFor(has('accounting-accounts'));
  const party = `[data-testid="accounting-party"][data-key="supplier:s1"] input`;
  await main.ev(`document.querySelector('${party}').focus(), document.querySelector('${party}').select(), true`);
  await main.type('40000123');
  await main.key('Tab');
  await until(`x.accounts?.chart.parties['supplier:s1'] === '40000123'`);
  await write(main, '[data-field="bank"]', '57x');
  const refused = await main.text('results-problem');
  await write(main, '[data-field="bank"]', '5720001');
  await until(`x.accounts.chart.accounts.bank === '5720001'`);
  const shown = await main.ev(`[...document.querySelectorAll('${q('accounting-line')}')].map((e) => e.children[2].textContent).join()`);
  const fields = await main.ev(`[document.querySelector('[data-field="bank"]').value, document.querySelector('${party}').value].join()`);
  await main.shot('accounts');
  check('AC2 the accounts of the books are written, and what is not one is refused', refused.includes('57x') && fields === '5720001,40000123' && shown.includes('40000123') && shown.includes('5720001') && !shown.includes('40000001'), { refused, shown, fields });

  // --- The files -----------------------------------------------------------------------------
  await main.click('accounting-csv');
  const csvPath = await downloaded('.csv');
  await sleep(300);
  const csv = csvPath && readFileSync(csvPath, 'utf8');
  await main.click('accounting-xlsx');
  const xlsxPath = await downloaded('.xlsx');
  await sleep(300);
  const xlsx = xlsxPath ? readFileSync(xlsxPath) : Buffer.alloc(0);
  const rows = (csv ?? '').trim().split('\r\n');
  check('AC3 both files are saved, with every line', rows.length === 1 + shown.split(',').length && rows.some((r) => r.includes(';40000123;') && r.endsWith(';;1160,00')) && xlsx.subarray(0, 2).toString() === 'PK', { rows, xlsx: xlsx.length, names: [csvPath, xlsxPath].map((p) => p && path.basename(p)) });

  // --- After a reload, in its own window, small ---------------------------------------
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const again = await extras();
  check('AC4 the accounts are there after a reload', again.accounts?.chart.accounts.bank === '5720001' && again.accounts.chart.parties['supplier:s1'] === '40000123', again.accounts);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const small = await popup('budget');
  await small.waitFor(has('budget-totals'));
  await small.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await view(small, 'accounting');
  await small.waitFor(has('accounting-table'));
  await write(small, q('accounting-from'), '2026-04-01');
  await write(small, q('accounting-to'), '2026-06-30');
  const there = await figures(small);
  const fits = await fitsIn(small, 'accounting-view', 'accounting-chart');
  await small.shot('small');
  for (const f of readdirSync(DOWNLOADS).filter((name) => name.endsWith('.csv'))) rmSync(path.join(DOWNLOADS, f));
  await small.click('accounting-csv');
  const fromWindow = await downloaded('.csv');
  check('AC5 the window has the same, fits in 800 by 600 and saves its file', there.join() === second.join() && isIn(fits) && !!fromWindow, { there, fits, fromWindow: !!fromWindow });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await small.ev(`document.querySelector('${q('results')}').textContent`);
  }
  check('AC6 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), Object.keys(texts));
  check('AC7 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('AC0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
