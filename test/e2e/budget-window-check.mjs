// Browser E2E check of the budget in its own window, next to the viewer, the planner in its own and another tab;
// and of the notice when the browser cannot store the plan.
// Usage: node budget-window-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const IFC = path.join(FIXTURES, 'building-5d.ifc');
const PLAN = readFileSync(path.join(FIXTURES, 'building-5d.plan.json'), 'utf8');
const expected = JSON.parse(readFileSync(path.join(FIXTURES, 'building-5d.expected.json'), 'utf8'));
const BIG = path.resolve(outDir, `window-${mode}-big.bc3`);
{
  // 60000 items.
  const out = ['~V|x|FIEBDC-3/2020|t||ANSI|~C|R##||Grande|0|'];
  let chapters = '';
  for (let c = 0; c < 200; c++) {
    let items = '';
    for (let i = 0; i < 300; i++) {
      items += `${c}.${i}\\1\\2\\`;
      out.push(`~C|${c}.${i}|m2|Partida ${c}-${i}|3.5|~T|${c}.${i}|${'Texto de la partida. '.repeat(20)}|`);
    }
    out.push(`~C|c${c}#||Cap ${c}|0|~D|c${c}#|${items}|`);
    chapters += `c${c}#\\1\\1\\`;
  }
  writeFileSync(BIG, `${out.join('')}~D|R##|${chapters}|`, 'latin1');
}

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9590 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-window-${mode}`) });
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
    async shot(name) {
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(outDir, `window-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
const opened = async (view) => (await targets()).some((t) => t.type === 'page' && t.url.includes(`view=${view}`));
const quantity = (id) => `${q('cert-quantity')}[data-item-id="${id}"]`;
const valueOf = (id) => `document.querySelector('${quantity(id)}')?.value`;
/** Long tasks: nothing moves while one runs. */
const WATCH = `(() => { window.__worst = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__worst = Math.max(window.__worst, e.duration); }).observe({ type: 'longtask' }); return true; })()`;

try {
  const main = await page(wsUrl);
  await applyMode(main.cdp.send, mode);
  const budget = (expr) => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const s = b.getState(); return ${expr}; })()`);
  const display = (expr) => main.ev(`(async () => { const { displayStore: d } = await import('/src/ui/stores/displayStore.ts'); const s = d.getState(); return ${expr}; })()`);
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
  await main.setFile('input[type=file][accept=".ifc"]', IFC);
  await main.waitFor(`document.querySelector('.tab-s4d') && document.body.textContent.includes('36 elem')`, 40000);
  const pem = await main.text('budget-pem');

  // The browser blocks the window: the budget stays, and says so.
  await main.ev(`window.__open = window.open; window.open = () => null; true`);
  await main.press('budget-detach');
  await main.waitFor(has('budget-place-notice'));
  check('BW1 a blocked window leaves the budget where it was, and says so', (await main.ev(has('budget-totals'))) && !(await opened('budget')), { notice: await main.text('budget-place-notice') });
  await main.ev(`window.open = window.__open; true`);

  await main.press('budget-detach');
  let win = await popup('budget');
  await win.waitFor(has('budget-totals'));
  const shell = await win.ev(`[document.title, !!document.querySelector('canvas'), ${has('budget-connected')}]`);
  check('BW2 the budget opens in its own window, whole, and leaves the place under the model',
    (await win.text('budget-pem')) === pem && pem === euros(expected.pem) && !(await main.ev(has('gantt-dock'))) && !shell[1] && shell[2],
    { pem, shell });

  await win.clickItem('01/01.01');
  await win.waitFor(has('budget-frame'));
  await main.waitFor(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => d.getState().colorOverrideMode === 'budget-item')`);
  const painted = await display(`[...s.compareColorScheme.colorsByModel.values()].reduce((n, m) => n + m.size, 0)`);
  const inDetail = [await win.text('budget-elements'), await win.ev(`document.querySelectorAll('${q('budget-line')}').length`)];
  await win.shot('item');
  await main.shot('item-3d');
  await win.clickItem('01/01.01');
  await main.waitFor(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => d.getState().colorOverrideMode === null)`);
  check('BW3 an item chosen in the window is painted in the model, with its detail in the window', painted === 6 && inDetail[0].startsWith('6 elementos') && inDetail[1] === 6, { painted, inDetail });

  const canvas = await main.ev(`(() => { const r = document.querySelector('canvas.bim-viewport').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await main.cdp.send('Page.bringToFront');
  for (const [dx, dy] of [[0, 0], [0, 60], [-80, 30], [80, 30], [0, -60]]) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await main.cdp.send('Input.dispatchMouseEvent', { type, x: canvas[0] + dx, y: canvas[1] + dy, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
    // A slow computer takes its time: a second press would choose another element.
    if (await main.waitFor(has('element-cost'), 5000).catch(() => false)) break;
  }
  await win.waitFor(`!!document.querySelector('[data-marked]')`);
  const marked = await win.ev(`[...document.querySelectorAll('[data-marked]')].map((r) => r.querySelector('button[aria-pressed]').title)`);
  const cost = await main.text('element-cost');
  await main.ev(`document.querySelector('${q('element-cost-item')} button').click(); true`);
  await win.waitFor(has('budget-detail'));
  const label = await win.ev(`document.querySelector('${q('budget-detail')}').getAttribute('aria-label')`);
  await win.shot('marked');
  check('BW4 an element chosen in the model marks its items in the window, and its properties open one there',
    marked.length > 0 && marked.every((m) => cost.includes(m)) && cost.includes(label) && !(await main.ev(has('gantt-dock'))), { marked, label });

  // The plan, linked from the window.
  await main.ev(`(async () => { const { schedule4dStore: s } = await import('/src/ui/stores/schedule4dStore.ts');
    const { parseScheduleJson } = await import('/src/domain/schedule4d/exchange.ts'); s.setSchedule(parseScheduleJson(${JSON.stringify(PLAN)})); return true; })()`);
  await win.waitFor(`document.querySelector('${q('budget-autolink')}')?.disabled === false`);
  await win.click('budget-autolink');
  await win.waitFor(has('budget-link-report'));
  const linked = [await win.text('budget-linked'), await win.text('budget-unlinked')];
  await win.clickItem('04/04.02');
  await win.waitFor(has('budget-tab-tasks'));
  await win.click('budget-tab-tasks');
  await win.set(q('budget-task-choice'), 'T1');
  await win.click('budget-task-add');
  await win.waitFor(`document.querySelector('${q('budget-unlinked')}').textContent === ${JSON.stringify(euros(0))}`);
  await win.set(`${q('budget-task')} input`, '25,5');
  await win.waitFor(`document.querySelector('${q('budget-task')} input').value === '25,5'`);
  const share = await main.ev(`import('/src/ui/stores/schedule4dStore.ts').then(({ schedule4dStore: s }) => s.getState().schedule.steps.find((x) => x.id === 'T1').cost_links.find((l) => l.item_id === '04/04.02').share)`);
  check('BW5 the window links the budget to the plan, and gives a task its part', linked.join() === [expected.linked, expected.unlinked].map(euros).join() && share === 0.255, { linked, share });

  await win.click('budget-view-compare');
  await win.waitFor(has('budget-compare-run'));
  await win.click('budget-compare-run');
  await win.waitFor(has('quantity-compare-panel'), 40000);
  await win.shot('compare');
  const compared = await win.text('quantity-compare-summary');
  await main.waitFor(`true`);
  check('BW6 the comparison with the model is asked for and shown in the window', /\d/.test(compared), { compared });

  // A report made in the window: the viewer saves it, because on the desktop only that one can.
  const watch = "window.__saved = []; const make = URL.createObjectURL; URL.createObjectURL = (blob) => { window.__saved.push([blob.type, blob.size]); return make.call(URL, blob); }; true";
  for (const p of [main, win]) await p.ev(watch);
  await win.click('budget-reports-open');
  await win.waitFor(has('budget-report-dialog'));
  await win.click('report-export-excel');
  const inMain = await main.waitFor('window.__saved.length ? window.__saved : null');
  await win.waitFor(`!document.querySelector('${q('report-export-excel')}').disabled`);
  const saidThere = await win.ev(`document.querySelector('${q('budget-report-dialog')}').textContent`);
  const inWin = await win.ev('window.__saved');
  await win.click('report-close');
  check('BW16 a report of the window is saved by the viewer, and the window says so', inMain.length === 1 && inMain[0][1] > 1000 && inWin.length === 0 && /\.xlsx/.test(saidThere), { inMain, inWin });

  // Certifications: this window, the viewer and another tab with the same budget.
  await win.click('budget-view-certify');
  await win.waitFor(has('cert-add'));
  await win.click('cert-add');
  await win.waitFor(has('cert-quantity'));
  await win.ev(`(() => { for (const [id, value] of [['04/04.02', '0,5'], ['03/03.01', '7']]) { const el = document.querySelector('${q('cert-quantity')}[data-item-id="' + id + '"]'); el.value = value; el.dispatchEvent(new Event('change', { bubbles: true })); } return true; })()`);
  await sleep(700);
  const both = await budget(`s.certifications[0].quantities`);
  const made = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const tab = await page(made.webSocketDebuggerUrl);
  await applyMode(tab.cdp.send, mode);
  await tab.cdp.send('Page.navigate', { url: base });
  await tab.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await tab.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().certifications.length === 1)`);
  await tab.click('open-budget').catch(async () => {
    await tab.ev(`document.querySelector('.tab-s4d').click(); true`);
    await tab.click('open-budget');
  });
  await tab.waitFor(`${has('budget-view-certify')} || document.title === ''`);
  await tab.click('budget-view-certify');
  await tab.waitFor(`${valueOf('03/03.01')} === '7'`);
  await tab.set(quantity('03/03.01'), '8');
  await win.waitFor(`${valueOf('03/03.01')} === '8'`, 5000);
  await win.set(quantity('04/04.02'), '0,75');
  await tab.waitFor(`${valueOf('04/04.02')} === '0,75'`, 5000);
  check('BW7 what is certified in the window reaches the viewer and the other tab, and the other way round', both['04/04.02'] === 0.5 && both['03/03.01'] === 7, { both, now: await budget(`s.certifications[0].quantities`) });
  await tab.cdp.send('Page.close').catch(() => {});
  await sleep(500);

  // The planner in its own window too, and a browser with no room.
  await main.ev(`document.querySelector('.tab-s4d').click(); true`);
  await main.press('s4d-detach-gantt-btn');
  await main.waitFor(has('gantt-detach'));
  await main.press('gantt-detach');
  let planner = await popup('gantt');
  await planner.waitFor(has('gantt-row'));
  const quiet = [await planner.ev(has('gantt-not-saved')), await main.ev(has('s4d-not-saved')), await win.ev(has('budget-not-saved'))];
  await main.ev(`(() => { const put = (window.__put = IDBObjectStore.prototype.put); IDBObjectStore.prototype.put = function (value, key) {
    if (key === 'schedule4d' || key === 'budget') throw new DOMException('full', 'QuotaExceededError'); return put.call(this, value, key); }; return true; })()`);
  const rename = (name) => main.ev(`import('/src/ui/stores/schedule4dStore.ts').then(({ schedule4dStore: s }) => { s.upsertStep({ ...s.getState().schedule.steps[0], name: '${name}' }); return true; })`);
  await rename('Sin sitio');
  await planner.waitFor(has('gantt-not-saved'));
  await main.waitFor(has('s4d-not-saved'));
  await win.set(quantity('04/04.02'), '0,25');
  await win.waitFor(has('budget-not-saved'));
  const told = [await planner.text('gantt-not-saved'), await win.text('budget-not-saved')];
  await planner.shot('plan-not-saved');
  await main.shot('panel-not-saved');
  await main.ev(`IDBObjectStore.prototype.put = window.__put; true`);
  await rename('Con sitio');
  await win.set(quantity('04/04.02'), '0,75');
  await planner.waitFor(`!${has('gantt-not-saved')}`);
  await main.waitFor(`!${has('s4d-not-saved')}`);
  await win.waitFor(`!${has('budget-not-saved')}`);
  check('BW8 a plan or a budget that cannot be stored is told in every window, until a save works', quiet.every((x) => !x) && /plan/.test(told[0]) && /certificaciones/.test(told[1]), { told });

  // The viewer is loaded again: both windows wait for it, and go on.
  await sleep(600);
  await main.cdp.send('Page.reload');
  await win.waitFor(has('budget-disconnected'));
  const inert = await win.ev(`document.querySelector('${q('budget-panel')}').closest('[inert]') !== null`);
  await win.shot('disconnected');
  await win.waitFor(`!${has('budget-disconnected')} && ${has('budget-connected')} && ${has('budget-totals')}`, 60000);
  await planner.waitFor(`!${has('gantt-disconnected')} && document.body.textContent.includes('Con sitio')`, 60000);
  await win.click('budget-view-certify');
  await win.waitFor(`${valueOf('04/04.02')} === '0,75'`);
  await win.set(quantity('04/04.02'), '1');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().certifications[0].quantities['04/04.02'] === 1)`);
  check('BW9 after the viewer is loaded again both windows find it, with the budget and its certifications', inert, { inert });

  // Another budget, of 60000 items, opened from the window.
  await main.ev(WATCH);
  await win.ev(WATCH);
  const from = Date.now();
  await win.setFile(q('budget-file'), BIG);
  await win.waitFor(`document.querySelector('${q('budget-pem')}')?.textContent.startsWith('420') || (document.querySelector('${q('budget-view-items')}')?.click(), false)`, 60000);
  const took = Date.now() - from;
  await win.ev(`document.querySelector('${q('budget-row')}[data-item-id="c0"] button[aria-expanded]').click(); true`);
  await win.waitFor(`!!document.querySelector('${q('budget-row')}[data-item-id="c0/0.5"]')`);
  const clicked = Date.now();
  await win.clickItem('c0/0.5');
  await win.waitFor(has('budget-detail'));
  const answer = Date.now() - clicked;
  await win.shot('big');
  const offered = await win.text('budget-undo');
  const worst = [await main.ev('Math.round(window.__worst)'), await win.ev('Math.round(window.__worst)')];
  check('BW10 60000 items open in the window without freezing either', Math.max(...worst) < 1500 && answer < 1000 && /certificaciones/.test(offered), { took, worst, answer, offered });
  await win.click('budget-view-certify');
  await win.click('cert-add');
  await win.waitFor(has('cert-quantity'));
  await main.ev('window.__worst = 0'); await win.ev('window.__worst = 0');
  const typed = Date.now();
  await win.set(quantity('c0/0.1'), '1');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().certifications[0].quantities['c0/0.1'] === 1)`);
  check('BW11 certifying in it is quick', Date.now() - typed < 1500, { ms: Date.now() - typed, worst: [await main.ev('Math.round(window.__worst)'), await win.ev('Math.round(window.__worst)')] });
  await win.ev(`document.querySelector('${q('budget-undo')} .btn').click(); true`);
  await win.waitFor(`${valueOf('04/04.02')} === '1'`);

  // Languages and a small screen.
  const languages = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/ui/stores/workspaceStore.ts').then(({ workspaceStore: w }) => { w.setLocale('${locale}'); return true; })`);
    await win.waitFor(`document.documentElement.lang.startsWith('${locale}')`);
    languages[locale] = await win.ev(`[document.title, document.querySelector('${q('budget-dock-btn')}').title]`);
  }
  await win.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await win.click('budget-view-items');
  await sleep(400);
  const small = await win.ev(`(() => { const d = document.documentElement; const b = document.querySelector('${q('budget-dock-btn')}').getBoundingClientRect();
    const t = document.querySelector('[data-lazy-scroll]').getBoundingClientRect(); return { wide: d.scrollWidth > innerWidth, dock: b.right <= innerWidth && b.width > 0, rows: Math.round(Math.min(t.bottom, innerHeight) - t.top) }; })()`);
  await win.shot('800');
  await win.cdp.send('Emulation.clearDeviceMetricsOverride');
  check('BW12 the window speaks the three languages and fits in 800x600', new Set(Object.values(languages).map(String)).size === 3 && !small.wide && small.dock && small.rows > 150, { languages, small });

  // Back under the model, with what was chosen.
  await win.clickItem('02/02.01');
  await win.waitFor(has('budget-detail'));
  // It closes its own window, maybe before it answers.
  await win.click('budget-dock-btn').catch(() => {});
  await main.waitFor(`${has('gantt-dock')} && ${has('budget-detail')}`);
  for (let i = 0; i < 50 && (await opened('budget')); i++) await sleep(100);
  check('BW13 it goes back under the model with its item, and its window closes', !(await opened('budget')) && (await budget('s.selectedId')) === '02/02.01', {});

  // The viewer is closed for good.
  await main.press('budget-detach');
  win = await popup('budget');
  await win.waitFor(has('budget-totals'));

  // The whole of a month from the window: an item of a bank, a certification that is closed, a new price and the forecast.
  await win.click('price-banks-open');
  await win.waitFor(has('price-banks-dialog'));
  await win.setFile(q('price-bank-file-input'), BC3);
  await win.waitFor(has('bank-row-02.02'));
  await win.click('bank-row-02.02');
  await win.click('bank-copy-btn');
  await win.waitFor(`${has('bank-notice')} || ${has('bank-conflict-dialog')}`, 10000).catch(async () => {
    await win.shot('bank-copy');
    const now = await win.ev(`['price-banks-dialog', 'budget-connected', 'budget-disconnected', 'bank-tree', 'budget-totals'].map((id) => id + ':' + !!document.querySelector('[data-testid="' + id + '"]')).concat('copy disabled:' + document.querySelector('${q('bank-copy-btn')}')?.disabled, 'selected:' + document.querySelector('[data-testid^="bank-row-"][aria-selected="true"]')?.dataset.testid)`);
    throw new Error(`the copy said nothing: ${now.join(' ')} ${await budget('[s.read.amounts.pem, s.past.length]')}`);
  });
  await win.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(200);
  await win.shot('banks-800');
  const [shown, goesTo] = await win.ev(`[document.querySelector('${q('bank-target-chapter')}').selectedOptions[0].textContent, document.querySelector('${q('bank-notice')}').textContent]`);
  const banksFit = await win.ev(`(() => { const r = document.querySelector('${q('price-banks-dialog')}').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; })()`);
  await win.cdp.send('Emulation.clearDeviceMetricsOverride');
  await win.click('price-banks-close');
  await win.click('budget-view-certify');
  await win.waitFor(has('cert-add'));
  for (const n of await budget('s.certifications.map((c) => c.number)')) await budget(`b.removeCertification(${n})`);
  await win.waitFor(`!${has('cert-close-btn')}`);
  await win.click('cert-add');
  await win.waitFor(has('cert-close-btn'));
  const numbers = await budget('s.certifications.map((c) => c.number)');
  await win.click('cert-close-btn');
  await win.waitFor(has('cert-closed-badge'), 5000).catch(async () => { await win.shot('closing'); throw new Error(`not closed: ${await win.text('cert-said')} ${JSON.stringify(await budget('s.certifications.map((c) => [c.number, c.date, !!c.closed])'))} ${numbers}`); });
  const closedThere = await budget('s.certifications.map((c) => !!c.closed)');
  await win.click('cert-add');
  await win.waitFor(`!${has('cert-closed-badge')}`);
  await win.click('cert-new-price-btn');
  await win.waitFor(has('new-price-dialog'));
  await win.ev(`(() => { for (const [id, v] of [['new-price-summary', 'Desde la ventana'], ['new-price-qty', '2'], ['new-price-price', '10,5']]) { const el = document.querySelector('[data-testid="' + id + '"]'); el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); } return true; })()`);
  await win.click('new-price-submit');
  await win.waitFor(`!${has('new-price-dialog')}`);
  await win.click('cert-sub-forecast');
  await win.waitFor(has('forecast-final-pem'));
  await sleep(300);
  const [forecastThere, pemHere] = [await win.text('forecast-final-pem'), await budget('s.read.amounts.pem')];
  const newOnes = await budget(`Object.values(s.read.budget.concepts).filter((c) => c.summary === 'Desde la ventana').length`);
  check('BW17 banks, closing, a new price and the forecast work from the window, and the viewer has it all',
    banksFit && goesTo.includes(`«${shown.replace('· ', '').split(' — ')[0]}`) && closedThere.at(-1) === true && newOnes === 1 && forecastThere.includes(euros(pemHere)), { banksFit, shown, goesTo, numbers, closedThere, newOnes, forecastThere, pemHere });

  await main.cdp.send('Page.close').catch(() => {});
  await win.waitFor(has('budget-disconnected'), 15000);
  check('BW14 without the viewer the window says so and nothing can be changed', await win.ev(`document.querySelector('${q('budget-panel')}').closest('[inert]') !== null`), { said: await win.text('budget-disconnected') });
  check('BW15 no errors', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('HARNESS', false, { error: String(err), errors: errors.slice(0, 5) });
} finally {
  proc.kill();
}
await sleep(300);
process.exit(results.every(Boolean) ? 0 : 1);
