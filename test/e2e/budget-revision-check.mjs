// Browser E2E check of the revision of prices: the official formula, what is written by hand, its invoices, pasted indices,
// after a reload, in the budget window, on a small screen and in the three languages.
// Usage: node budget-revision-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9850 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-revision-${mode}`) });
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
      writeFileSync(path.join(outDir, `revision-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

let main;
try {
  main = await page(wsUrl);
  await applyMode(main.cdp.send, mode);
  const store = (expr) => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const s = b.getState(); return ${expr}; })()`);
  const isOpen = () => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => !!b.getState().read)`);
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

  // --- The formula, the terms and the certifications --------------------------------------
  // A third in each: before a year, after it, and in a month without indices.
  const leaves = await store(`(function f(i) { return i.chapter ? i.children.flatMap(f) : [[i.id, i.quantity]]; })(s.read.budget.root)`);
  const upTo = (part) => Object.fromEntries(leaves.map(([id, quantity]) => [id, Math.round(quantity * part * 1000) / 1000]));
  for (const [number, date, part] of [[1, '2025-03-31', 0.33], [2, '2026-05-31', 0.66], [3, '2026-09-30', 0.9]]) await store(`b.putCertification(${JSON.stringify({ number, date, quantities: upTo(part) })})`);
  await view(main, 'revision');
  await main.waitFor(has('revision-view'));
  const without = await main.ev(has('revision-table'));
  await write(main, q('revision-formula'), '811');
  await main.waitFor(has('revision-terms-form'));
  const asked = await main.text('revision-missing');
  await main.ev(`document.querySelector('${q('revision-signed')}').focus(), true`);
  await write(main, q('revision-signed'), '2025-01-20');
  await until(`x.revision?.terms.signed === '2025-01-20'`);
  const cell = (p, number, column) => p.ev(`document.querySelector('[data-testid="revision-period"][data-number="${number}"] [data-column="${column}"]').textContent`);
  const table = async (p) => { const all = []; for (const n of [1, 2, 3]) all.push([await cell(p, n, 'k'), await cell(p, n, 'amount'), (await cell(p, n, 'notes')).length > 0]); return all; };
  const first = await table(main);
  const figures = async (p) => [await p.text('revision-total'), await p.text('revision-pending'), await p.text('revision-invoiced')];
  const total = await figures(main);
  const provisional = await main.text('revision-provisional');
  await main.shot('table');
  check('RV1 an official formula asks for the date, and then revises each certification', !without && !!asked && first.every(([k]) => /^\d,\d{4}$/.test(k)) && /^0,00/.test(first[0][1]) && !/^0,00/.test(first[1][1]) && first[0][2] && first[2][2] && !!provisional && total[0] === total[1], { asked, first, total, provisional });

  // --- With the keyboard ----------------------------------------------------------------------
  const revisable = '[data-testid="revision-period"][data-number="2"] [data-field="revisable"]';
  const automatic = await main.ev(`document.querySelector('${revisable}').value`);
  await main.ev(`document.querySelector('${revisable}').focus(), document.querySelector('${revisable}').select(), true`);
  await main.type('1000');
  await main.key('Tab');
  await until(`x.revision.terms.own['2']?.amount === 1000`);
  const byHand = await cell(main, 2, 'amount');
  await main.ev(`document.querySelector('${revisable}').focus(), document.querySelector('${revisable}').select(), true`);
  await main.key('Delete');
  await main.key('Tab');
  await until(`!x.revision.terms.own['2']`);
  const backTo = await main.ev(`document.querySelector('${revisable}').value`);
  await main.ev(`document.querySelector('[data-testid="revision-period"][data-number="2"] button').focus(), true`);
  await main.key('Enter');
  await main.waitFor(has('revision-detail'));
  const parts = await main.ev(`document.querySelectorAll('${q('revision-part')}').length`);
  await main.shot('detail');
  check('RV2 the part that is revised is written with the keyboard and goes back, and the calculation opens', byHand !== first[1][1] && backTo === automatic && parts === 14, { automatic, byHand, backTo, parts });

  // --- The invoice, and new indices ------------------------------------------------------------------
  await main.click('revision-invoice');
  await until(`Object.keys(x.invoices ?? {}).length === 1`);
  const invoiced = await figures(main);
  const line = await store(`Object.values(s.read.budget.extras.invoices)[0].lines`);
  await main.click('revision-indices');
  await main.waitFor(has('revision-paste'));
  const letters = [...'ABCEFLMOPQRSTUVX'];
  const paste = (cells) => ` \tJul-26\tAgo-26\tSep-26\n${letters.map((l) => `${l}. x.\t${cells}`).join('\n')}`;
  await main.ev(`(() => { const el = document.querySelector('${q('revision-paste')}'); el.value = ${JSON.stringify(paste('200,000\t210,000'))}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await main.click('revision-read');
  const refused = await main.text('results-problem');
  await main.ev(`(() => { const el = document.querySelector('${q('revision-paste')}'); el.value = ${JSON.stringify(paste('200,000\t210,000\t220,000'))}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await main.click('revision-read');
  await until(`x.indices?.['2026-09']?.S === 220`);
  const after = await figures(main);
  await main.shot('indices');
  check('RV3 what is pending is invoiced, a table with something missing is refused, and new indices leave the difference pending', /^0,00/.test(invoiced[1]) && line.length === 1 && line[0].revision === true && refused.length > 0 && !/^0,00/.test(after[1]) && after[2] === invoiced[2] && !(await main.ev(has('revision-provisional'))), { invoiced, line, refused, after });

  // --- An invoice of a certification brings its revision ----------------------------------------------------
  await main.click('budget-view-purchases');
  await main.waitFor(has('purchases-invoices'));
  await main.click('purchases-invoices');
  await main.waitFor(has('invoice-new-issued'));
  await main.click('invoice-new-issued');
  await main.waitFor(has('invoice-certification'));
  await write(main, q('invoice-certification'), '3');
  await until(`Object.values(x.invoices).at(-1).certification === 3 && Object.values(x.invoices).at(-1).lines.length === 2`);
  const lines = await store(`Object.values(s.read.budget.extras.invoices).at(-1).lines`);
  const wrong = await main.ev(has('paper-problems'));
  await main.shot('invoice');
  check('RV4 the invoice of a certification has its work and the revision that is left, without warnings', !lines[0].revision && lines[1].revision === true && !wrong, { lines, wrong });

  // --- After a reload, in its own window, small ---------------------------------------
  await view(main, 'revision');
  const last = await figures(main);
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const again = await extras();
  check('RV5 it is all there after a reload', again.revision?.terms.formula === '811' && Object.keys(again.indices ?? {}).length === 3 && Object.values(again.invoices).at(-1).lines[1].revision === true, again.revision);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const small = await popup('budget');
  await small.waitFor(has('budget-totals'));
  await small.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await view(small, 'revision');
  await small.waitFor(has('revision-table'));
  const there = await figures(small);
  await small.click('revision-terms');
  await small.waitFor(has('revision-terms-form'));
  const fits = await fitsIn(small, 'revision-view', 'revision-indices');
  await write(small, '[data-field="decimals"]', '3');
  await until(`x.revision.terms.decimals === 3`);
  await small.waitFor(`/^\\d,\\d{3}$/.test(document.querySelector('[data-testid="revision-period"][data-number="2"] [data-column="k"]').textContent)`);
  await small.shot('small');
  check('RV6 the window has the same, fits in 800 by 600, and what is written in it stays', there.join() === last.join() && isIn(fits), { there, last, fits });
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await small.ev(`document.querySelector('${q('results')}').textContent`);
  }
  check('RV7 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), Object.keys(texts));
  check('RV8 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('RV0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
