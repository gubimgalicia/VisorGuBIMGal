// Browser E2E check of round 5 of docs/24 together, in the window of the budget at 800x600 and with a real model: the safety
// study, the maintenance manual with its elements in 3D, the assistant, the revision of prices and the reports.
// Usage: node budget-joint5-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const IFC = path.join(FIXTURES, 'building-5d.ifc');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9870 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-joint5-${mode}`) });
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
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file].flat() });
    },
    set: (selector, value) =>
      ev(`(() => { const el = document.querySelector('${selector}'); el.value = '${value}'; for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true })); return true; })()`),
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
      writeFileSync(path.join(outDir, `joint5-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
  await main.setFile('input[type=file][accept=".ifc"]', IFC);
  await main.waitFor(`document.querySelector('.tab-s4d') && document.body.textContent.includes('36 elem')`, 60000);
  await main.press('budget-detach');
  const own = await popup('budget');
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await own.waitFor(has('budget-totals'));

  const extras = () => main.ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.budget.extras ?? {})()`);
  const untilExtras = async (test, timeout = 15000) => {
    const t0 = Date.now();
    let now;
    while (!test((now = await extras()))) {
      if (Date.now() - t0 > timeout) throw new Error('timeout ' + test + ' ' + JSON.stringify(now));
      await sleep(80);
    }
    return now;
  };
  const inside = (id) => own.ev(`(() => { const r = document.querySelector('${q(id)}').getBoundingClientRect(); return r.left >= 0 && r.top >= 0 && r.right <= 801 && r.bottom <= 601 && document.documentElement.scrollWidth <= 800; })()`);
  const closed = async (id) => {
    await own.key('Escape');
    await own.waitFor(`!${has(id)}`);
  };

  const pem = () => main.ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem)()`);
  const edit = (change) => main.ev(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.edit(${JSON.stringify(change)}))()`);
  const near = (x, y) => Math.abs(x - y) < 0.006;
  const start = await pem();

  // --- Safety study: the chapter adds what the study says -------------------------------------------
  await own.press('safety-open');
  await own.waitFor(has('safety-dialog'));
  await own.click('safety-suggest');
  const { safety } = await untilExtras((x) => Object.keys(x.safety ?? {}).length > 3);
  const study = Object.values(safety).reduce((n, m) => n + Math.round(m.quantity * m.unitPrice * 100) / 100, 0);
  const safetyFits = await inside('safety-dialog');
  await own.shot('safety');
  if (!(await own.ev(has('safety-insert-chapter')))) await own.click('safety-tab-docs');
  await own.waitFor(has('safety-insert-chapter'));
  await own.click('safety-insert-chapter');
  await main.waitFor(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem !== ${start})()`);
  const withChapter = await pem();
  check('CM1 the safety study is made in the window, and its chapter adds just that', near(withChapter - start, study) && safetyFits, { start, withChapter, study, safetyFits });
  await closed('safety-dialog');

  // --- Maintenance: its elements, in the model ------------------------------------------------------
  await own.press('maintenance-open');
  await own.waitFor(has('maintenance-dialog'));
  await own.click('maintenance-suggest');
  const { maintenance } = await untilExtras((x) => Object.keys(x.maintenance ?? {}).length > 0);
  const linked = Object.entries(maintenance).find(([, m]) => m.guids.length > 0);
  await own.waitFor(has('maintenance-task-' + linked[0]));
  await own.ev(`(() => { const row = document.querySelector('${q('maintenance-task-' + linked[0])}'); (row.querySelector('button') ?? row).click(); return true; })()`);
  await own.waitFor(has('maintenance-show-3d'));
  const maintenanceFits = await inside('maintenance-dialog');
  await own.click('maintenance-show-3d');
  await main.waitFor(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => d.getState().colorOverrideMode === 'budget-item')`);
  const painted = await main.ev(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => [...d.getState().compareColorScheme.colorsByModel.values()].reduce((n, m) => n + m.size, 0))`);
  await own.shot('maintenance');
  await main.shot('maintenance-3d');
  await closed('maintenance-dialog');
  await main.waitFor(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => d.getState().colorOverrideMode === null)`);
  check('CM2 the elements of a task are painted in the model from the window, and stop when it is closed', painted === linked[1].guids.length && maintenanceFits, { painted, guids: linked[1].guids.length, maintenanceFits });

  // --- The assistant: a proposal of before is not applied over what changed since ---------------------------
  await own.press('assistant-open');
  await own.waitFor(has('assistant-dialog'));
  const say = async (text) => {
    const before = await own.ev(`document.querySelectorAll('${q('assistant-messages')} > *').length`);
    await own.set(q('assistant-input'), text);
    await own.waitFor(`!document.querySelector('${q('assistant-send')}').disabled`);
    await own.click('assistant-send');
    await own.waitFor(`document.querySelectorAll('${q('assistant-messages')} > *').length === ${before + 2}`);
  };
  const apply = () => own.ev(`[...document.querySelectorAll('${q('assistant-apply-proposal')}')].at(-1).click(); true`);
  await say('reducir precios 10%');
  await apply();
  await main.waitFor(`(async () => (await import('/src/ui/stores/budgetStore.ts')).budgetStore.getState().read.amounts.pem < ${withChapter})()`);
  const lowered = await pem();
  await say('subir precios 5%');
  await edit({ do: 'general', rates: { vat: 10 } });
  await sleep(500);
  await apply();
  await sleep(500);
  const kept = await pem();
  const notice = await own.text('assistant-notice');
  const assistantFits = await inside('assistant-dialog');
  await own.shot('assistant');
  check('CM3 the assistant lowers what it is told to lower, and an old proposal is refused', Math.abs(lowered / withChapter - 0.9) < 0.002 && kept === lowered && !!notice && assistantFits, { withChapter, lowered, kept, notice, assistantFits });
  await closed('assistant-dialog');

  // --- The revision of prices, and the reports ---------------------------------------------------------------
  const leaves = await main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const f = (i) => (i.chapter ? i.children.flatMap(f) : [[i.id, i.quantity]]); b.putCertification({ number: 1, date: '2026-05-31', quantities: Object.fromEntries(f(b.getState().read.budget.root)) }); return true; })()`);
  await edit({ do: 'extras', rows: [
    ['revision', 'terms', { formula: '811', weights: {}, signed: '2025-01-20', offers: '', base: '', exempt: 20, exemptMonths: 12, contract: null, decimals: 4, own: {} }],
    ['suppliers', 's1', { name: 'Áridos Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
    ['invoices', 'i1', { kind: 'received', number: 'F-77', date: '2026-05-10', due: '', supplier: 's1', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null, vat: 21, retention: 0, note: '', lines: [{ id: 'l1', kind: 'other', ref: null, code: '', unit: '', summary: 'x', quantity: 4, price: 90 }] }]
  ] });
  await own.press('budget-view-results');
  await own.waitFor(has('results-revision'));
  await own.click('results-revision');
  await own.waitFor(has('revision-pending'));
  const pending = await own.text('revision-pending');
  await own.click('results-cash');
  await own.waitFor(has('cash-view'));
  await own.press('budget-reports-open');
  await own.waitFor(has('budget-report-dialog'));
  const preview = {};
  for (const [kind, text] of [['safety', 'SYS-'], ['maintenance', 'MNT-'], ['results', '01'], ['cashFlow', `${new Date().getFullYear()}-`], ['accounting', 'F-77']]) {
    await own.set(q('report-kind'), kind);
    try {
      await own.waitFor(`document.querySelector('${q('report-kind')}').value === '${kind}' && [...document.querySelectorAll('${q('report-preview-stage')} svg')].some((svg) => svg.textContent.includes('${text}'))`, 8000);
      preview[kind] = true;
    } catch {
      preview[kind] = false;
    }
  }
  await own.shot('reports');
  check('CM4 the revision is worked out over the changed budget, and the five new reports are there', !!leaves && !/^0,00/.test(pending) && Object.values(preview).every(Boolean), { pending, preview });
  await closed('budget-report-dialog');
  check('CM5 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CM0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
