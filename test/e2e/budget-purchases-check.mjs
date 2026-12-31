// Browser E2E check of the purchases: suppliers, price requests and the rest, with the keyboard, after a reload, in the
// budget window, on a small screen and in the three languages.
// Usage: node budget-purchases-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.join(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated'), 'building-5d.bc3');
const DOWNLOADS = path.resolve(outDir, `purchases-${mode}-files`);
rmSync(DOWNLOADS, { recursive: true, force: true });
mkdirSync(DOWNLOADS, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9770 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-purchases-${mode}`) });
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
      writeFileSync(path.join(outDir, `purchases-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  const extras = () => store(`s.read.budget.extras ?? {}`);
  const until = (expr) => main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => { const s = b.getState(); const x = s.read?.budget.extras ?? {}; return ${expr}; })`);
  /** Writes in a field as a change of the user. */
  const write = (p, selector, value) => p.ev(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); el.focus(); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(el.type === 'search' ? 'input' : 'change', { bubbles: true })); return true; })()`);
  const view = async (p, tab) => {
    if (!(await p.ev(has('purchases')))) await p.click('budget-view-purchases');
    await p.waitFor(has(`purchases-${tab}`));
    await p.click(`purchases-${tab}`);
  };
  const addSupplier = async (name, taxId) => {
    await main.click('supplier-new');
    await main.waitFor(`document.activeElement?.dataset.testid === 'supplier-name' && document.activeElement.value === ''`);
    await main.type(name);
    await main.key('Tab');
    await main.type(taxId);
    await main.key('Tab');
  };
  const priceIn = (line, supplier) => `[data-testid="request-line"][data-line="${line}"] [data-supplier="${supplier}"] input`;
  const fitsIn = (p, form, button) => p.ev(`(() => { const f = document.querySelector('${q(form)}').getBoundingClientRect(); const b = document.querySelector('${q(button)}'); b.scrollIntoView({ block: 'nearest' }); return { form: [f.left, f.top, f.right, f.bottom], button: b.getBoundingClientRect().bottom, wide: document.documentElement.scrollWidth }; })()`);
  const isIn = (f) => f.form[2] <= 800 && f.form[3] <= 600 && f.form[3] - f.form[1] >= 150 && f.button <= 600 && f.wide <= 800;

  // --- Suppliers and price requests ---------------------------------------------
  await view(main, 'suppliers');
  await addSupplier('Uno', 'B1');
  await addSupplier('Dos', 'B-1');
  const twin = await main.ev(has('supplier-twin'));
  await write(main, q('supplier-tax'), 'B2');
  const two = (await extras()).suppliers;
  check('PU1 suppliers are written with the keyboard, and the same one twice is said', twin && !(await main.ev(has('supplier-twin'))) && two?.s1?.name === 'Uno' && two.s2?.taxId === 'B2', { twin, two });

  await view(main, 'requests');
  await main.click('request-new');
  await main.waitFor(`document.activeElement?.dataset.testid === 'request-title'`);
  await main.type('Tabiques');
  await main.key('Tab');
  for (const code of ['02.01', '01.02']) {
    await write(main, q('purchase-search'), code);
    await main.waitFor(has('purchase-found'));
    await main.click('purchase-found');
  }
  await main.click('purchase-add-other');
  for (const key of ['s1', 's2']) {
    await write(main, q('request-supplier'), key);
    await main.waitFor(`!document.querySelector('${q('request-ask')}').disabled`);
    await main.click('request-ask');
  }
  await main.waitFor(`document.querySelectorAll('${priceIn(0, 's2')}').length === 1`);
  // One by one for the first; a column of a spreadsheet for the second.
  await main.ev(`document.querySelector('${priceIn(0, 's1')}').focus(), true`);
  await main.type('10,5');
  await main.key('Tab');
  const stays = await main.ev(`!!document.activeElement.closest('[data-line="0"]')`);
  await main.ev(`(() => { const el = document.querySelector('${priceIn(0, 's2')}'); el.focus(); const data = new DataTransfer(); data.setData('text/plain', '9\\r\\n20\\r\\n30\\r\\n'); el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true; })()`);
  await until(`Object.keys(x.requests?.q1?.quotes[1]?.prices ?? {}).length === 3`);
  const asked = (await extras()).requests.q1;
  const ranks = await main.ev(`[...document.querySelectorAll('${q('request-quote-rank')}')].map((e) => e.textContent)`);
  check('PU2 a request with works and something else, and the prices of two suppliers', stays && asked.title === 'Tabiques' && asked.lines.length === 3 && asked.lines[0].ref && asked.lines[2].kind === 'other' && asked.quotes[0].prices.l1 === 10.5 && asked.quotes[1].prices.l3 === 30 && ranks.join() === '–,1', { stays, asked, ranks });

  await main.click('request-choose-lowest');
  await until(`Object.keys(x.requests.q1.chosen).length === 3`);
  const before = await store(`({ pem: s.read.amounts.pem, past: s.past.length })`);
  await main.waitFor(`!document.querySelector('${q('request-costs')}').disabled`);
  await main.click('request-costs');
  await until(`Object.keys(x.costs ?? {}).length === 2`);
  const after = await store(`({ pem: s.read.amounts.pem, past: s.past.length })`);
  const said = await main.text('request-said');
  await main.shot('request');
  check('PU3 the chosen prices become costs, in one step, and what is sold is the same', near(before.pem, after.pem) && after.past === before.past + 1 && said.length > 10, { before, after, said });

  await main.click('request-save');
  const sheet = await downloaded('.xlsx');
  check('PU4 the sheet for the supplier is saved', !!sheet, { sheet });

  // --- Contracts and orders -------------------------------------------------------
  await main.click('request-contracts');
  await main.waitFor(has('contract-form'));
  const made = (await extras()).contracts;
  const baseText = await main.text('contract-base');
  check('PU9 the chosen lines make a contract with that supplier, once', Object.keys(made).length === 1 && made.c1.supplier === 's2' && made.c1.lines.length === 3 && made.c1.lines[0].price === 9 && baseText.includes('5.457,22'), { made, baseText });
  await write(main, `${q('contract-form')} [data-field="retention"]`, '5');
  await until(`x.contracts.c1.retention === 5`);
  await write(main, `${q('contract-form')} [data-field="vat"]`, '210');
  const refused = await main.text('purchases-problem');
  await write(main, `[data-testid="contract-line"][data-line="0"] [data-field="quantity"]`, '4');
  await main.waitFor(has('contract-line-problem'));
  const over = await main.text('contract-line-problem');
  await write(main, q('contract-status'), 'signed');
  await until(`x.contracts.c1.status === 'signed'`);
  const locks = await main.ev(`document.querySelector('${q('contract-title')}').disabled && !document.querySelector('[data-testid="contract-line"] input') && document.querySelector('${q('contract-remove')}').disabled`);
  const agreed = await main.text('contracts-agreed');
  await main.shot('contract');
  const vat = (await extras()).contracts.c1.vat;
  check('PU10 too much is said, a wrong percentage is refused, and what is signed does not change', over.includes('3,02') && refused.length > 5 && vat === 21 && locks && agreed.includes('5.466'), { over, refused, vat, locks, agreed });
  await view(main, 'suppliers');
  await main.ev(`document.querySelector('[data-testid="supplier"][data-key="s2"]').click(), true`);
  const kept = await main.ev(`document.querySelector('${q('supplier-remove')}').disabled`);
  check('PU11 a supplier with a contract cannot be removed', kept, { kept });

  await view(main, 'contracts');
  const noOffer = await main.ev(has('contract-from-offer'));
  await store(`(b.edit({ do: 'extras', rows: [['offers', 'x', { name: 'Constructora', fileName: 'x.bc3', date: '2026-12-31', selected: true, bc3: new Blob([await s.source.file.arrayBuffer()]) }]] }), true)`);
  await main.waitFor(has('contract-from-offer'));
  await main.click('contract-from-offer');
  await until(`!!x.contracts.c2`);
  const whole = await store(`({ lines: s.read.budget.extras.contracts.c2.lines, supplier: s.read.budget.extras.suppliers[s.read.budget.extras.contracts.c2.supplier].name, net: s.read.amounts.pec - s.read.amounts.discount })`);
  const sum = whole.lines.reduce((n, l) => n + Math.round(l.quantity * l.price * 100) / 100, 0);
  check('PU12 the offer chosen for the whole work is a contract for what it charges', !noOffer && whole.supplier === 'Constructora' && near(sum, whole.net), { noOffer, sum, net: whole.net, lines: whole.lines.length });

  // --- Delivery notes and invoices ----------------------------------------------------
  const pick = (p, id, key) => p.ev(`document.querySelector('[data-testid="${id}"][data-key="${key}"]').click(), true`);
  const problems = () => main.ev(`[...document.querySelectorAll('[data-testid="line-problem"], [data-testid="paper-problems"] li')].map((e) => e.dataset.kind)`);
  const lineField = (line, field) => `[data-testid="checked-line"][data-line="${line}"] [data-field="${field}"]`;
  await pick(main, 'contract', 'c1');
  await main.waitFor(has('contract-deliver'));
  await main.click('contract-deliver');
  await main.waitFor(`document.activeElement?.dataset.testid === 'delivery-number'`);
  await main.type('A1');
  await main.key('Tab');
  await until(`x.deliveries.d1.number === 'A1'`);
  await write(main, lineField(0, 'quantity'), '3');
  await until(`x.deliveries.d1.lines[0].quantity === 3`);
  await main.click('delivery-new');
  await until(`!!x.deliveries.d2`);
  await main.waitFor(`document.querySelector('${q('delivery-contract')}')?.value === ''`);
  await write(main, q('delivery-contract'), 'c1');
  await until(`x.deliveries.d2.lines.length === 1`);
  const rest = (await extras()).deliveries.d2;
  await write(main, lineField(0, 'quantity'), '2');
  await main.waitFor(has('line-problem'));
  const tooMuch = await problems();
  await main.shot('delivery');
  await main.click('delivery-remove');
  await until(`!x.deliveries.d2`);
  check('PU13 a delivery note has what is left of the contract, and more than that is said', rest.supplier === 's2' && rest.lines[0].quantity === 1 && tooMuch.join() === 'overOrdered', { rest, tooMuch });

  await view(main, 'invoices');
  await main.click('invoice-new-received');
  await main.waitFor(has('invoice-form'));
  await write(main, q('invoice-contract'), 'c1');
  await main.waitFor(has('invoice-note'));
  await pick(main, 'invoice-note', 'd1');
  await until(`x.invoices.i1.deliveries.length === 1 && x.invoices.i1.lines[0].quantity === 3`);
  const bill = (await extras()).invoices.i1;
  const sums = [await main.text('invoice-base'), await main.text('invoice-total'), await main.text('invoice-due-amount')];
  const clean = await problems();
  check('PU14 an invoice of a delivery note has its lines, at the agreed price, and nothing to say', bill.supplier === 's2' && bill.lines.length === 3 && bill.retention === 5 && clean.length === 0 && sums[0].includes('5.457,00') && sums[1].includes('6.602,97') && sums[2].includes('6.330,12'), { sums, clean, bill });
  await write(main, lineField(0, 'price'), '10');
  await write(main, lineField(1, 'quantity'), '271');
  await write(main, '[data-testid="invoice-form"] [data-field="stated"]', '6602,97');
  await until(`x.invoices.i1.stated === 6602.97 && x.invoices.i1.lines[1].quantity === 271`);
  const wrong = await problems();
  await main.shot('invoice');
  await main.click('invoice-refill');
  await until(`x.invoices.i1.lines[0].price === 9`);
  const right = await problems();
  await write(main, q('invoice-status'), 'paid');
  await until(`x.invoices.i1.status === 'paid' && !!x.invoices.i1.paid`);
  const closed = await main.ev(`!document.querySelector('[data-testid="checked-line"] input') && document.querySelector('${q('invoice-remove')}').disabled`);
  await view(main, 'contracts');
  await pick(main, 'contract', 'c1');
  await main.waitFor(has('contract-paid'));
  const progress = [await main.text('contract-invoiced'), await main.text('contract-paid'), await main.text('contract-left')];
  await main.shot('contract-progress');
  check('PU15 what does not agree is said, the lines come back, and the contract knows what is paid', wrong.join() === 'stated,price,overOrdered,overDelivered' && right.length === 0 && closed && progress[0].includes('5.457,00') && progress[1].includes('5.457,00') && progress[2].includes('9,00'), { wrong, right, closed, progress });

  const certified = await store(`(() => { const item = s.read.budget.extras.contracts.c2.lines[0]; const done = b.putCertification({ number: 1, date: '2026-12-31', quantities: { [item.ref]: item.quantity } }); return { done, ref: item.ref }; })()`);
  await view(main, 'invoices');
  await main.click('invoice-new-issued');
  await main.waitFor(`document.activeElement?.dataset.testid === 'invoice-certification'`);
  await write(main, q('invoice-certification'), '1');
  await until(`x.invoices.i2.certification === 1 && x.invoices.i2.lines.length === 1`);
  const issued = (await extras()).invoices.i2;
  const none = await problems();
  await write(main, lineField(0, 'quantity'), '2');
  await main.waitFor(has('paper-problems'));
  const twice = await problems();
  await write(main, lineField(0, 'quantity'), '1');
  await until(`x.invoices.i2.lines[0].quantity === 1`);
  check('PU16 an invoice to the client is for what was certified, and more than that is said', issued.lines[0].price > 0 && none.length === 0 && twice.join() === 'overCertified', { certified, issued, none, twice });

  // --- In its own window, small, after a reload ------------------------------------
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await isOpen();
  const again = await extras();
  check('PU5 all of it is there after a reload', again.requests?.q1?.quotes.length === 2 && Object.keys(again.contracts).length === 2 && Object.keys(again.deliveries).length === 1 && again.invoices.i2.certification === 1 && Object.keys(again.suppliers).length === 3 && Object.keys(again.costs).length === 2, again);
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('s4d-open-budget'));
  await main.click('s4d-open-budget');
  await main.waitFor(has('budget-totals'));
  await main.press('budget-detach');
  const own = await popup('budget');
  await own.waitFor(has('budget-totals'));
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  const fits = {};
  await view(own, 'suppliers');
  await own.waitFor(has('supplier-form'));
  fits.suppliers = await fitsIn(own, 'supplier-form', 'supplier-remove');
  await view(own, 'requests');
  await own.waitFor(has('request-form'));
  await write(own, q('request-title'), 'Desde la ventana');
  await until(`x.requests.q1.title === 'Desde la ventana'`);
  await own.shot('request-small');
  fits.requests = await fitsIn(own, 'request-form', 'request-remove');
  await view(own, 'contracts');
  await own.waitFor(has('contract-form'));
  await own.shot('contract-small');
  fits.contracts = await fitsIn(own, 'contract-form', 'contract-remove');
  await view(own, 'deliveries');
  await own.waitFor(has('delivery-form'));
  fits.deliveries = await fitsIn(own, 'delivery-form', 'delivery-remove');
  await view(own, 'invoices');
  await own.waitFor(has('invoice-form'));
  await pick(own, 'invoice', 'i1');
  await own.waitFor(has('invoice-note'));
  await own.shot('invoice-small');
  fits.invoices = await fitsIn(own, 'invoice-form', 'invoice-remove');
  check('PU6 the window writes for both, and every view fits in 800 by 600', Object.values(fits).every(isIn), fits);
  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = await own.ev(`document.querySelector('${q('purchases')}').textContent`);
  }
  check('PU7 in the three languages', new Set(Object.values(texts)).size === 3 && Object.values(texts).every((x) => !x.includes('cost.')), texts);
  check('PU8 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('PU0 the check runs to its end', false, { err: String(err?.stack ?? err), errors: errors.slice(0, 5) });
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
