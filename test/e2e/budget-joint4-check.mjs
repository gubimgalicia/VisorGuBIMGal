// Browser E2E check of round 4 of docs/24 together, in the window of the budget at 800x600: waste, carbon footprint, quality
// control with its BCF issue in the viewer, invoices with their entries, and the reports of all of it.
// Usage: node budget-joint4-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const file = (name, content) => {
  const at = path.resolve(outDir, `joint4-${mode}-${name}`);
  writeFileSync(at, content);
  return at;
};
const GUID = '0Lt8gR_E9ESeGH5uY_g9e9';
const BC3 = file(
  'base.bc3',
  [
    '~V|Test|FIEBDC-3/2020|p||UTF-8||2|', '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|', '~C|OBRA##||Obra|0|', '~C|C01#||Capítulo|0|',
    '~D|OBRA##|C01#\\1\\1\\|', '~D|C01#|P01\\1\\10\\P02\\1\\100\\|', '~C|P01|m3|Hormigón en zapatas|100|', '~C|P02|m2|Tabique|20|', '~D|P02|LAD\\1\\30\\|', '~C|LAD|u|Ladrillo|0.6667|', '~C|PALET|u|Palet|0||4|',
    `~M|C01#\\P01|1\\1\\|10|\\Zapata#${GUID}\\10\\\\\\\\|`,
    '~R|LAD|3\\PALET\\r\\0.001\\\\||', '~X|PALET|ler\\150103\\m\\27\\v\\0.144\\|', '~X|LAD|ler\\170102\\m\\1.9\\v\\0.00138\\ce\\4.7\\GWP-total\\0.5\\|'
  ].join('\r\n')
);

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9840 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-joint4-${mode}`) });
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
      writeFileSync(path.join(outDir, `joint4-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  const state = () => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const { budget, amounts } = b.getState().read; const items = budget.root.children[0].children; return { pem: amounts.pem, items: items.map((i) => i.code), lines: items[0].lines.map((l) => l.comment + '=' + l.dims[1]) }; })()`);
  const until = async (test, timeout = 15000) => {
    const t0 = Date.now();
    let now;
    while (!test((now = await state()))) {
      if (Date.now() - t0 > timeout) throw new Error('timeout ' + test + ' ' + JSON.stringify(now));
      await sleep(80);
    }
    return now;
  };
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`, 90000);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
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

  // 100 m2 x 30 bricks x 0.001 pallets x 27 kg = 81 kg, by the ~R of the brick. Its own LER is not waste.
  await own.press('waste-open');
  await own.waitFor(has('waste-dialog'));
  const waste = await own.text('waste-dialog');
  const wasteFits = await inside('waste-dialog');
  await own.shot('waste');
  check('CL1 the waste that the file gives is there, and nothing else', waste.includes('15 01 03') && waste.includes('0,081') && !waste.includes('17 01 02') && wasteFits, { wasteFits, waste: waste.slice(0, 500) });
  await closed('waste-dialog');

  // A figure with three decimals is saved, shown again and saved again as it was.
  await own.press('carbon-open');
  await own.waitFor(has('carbon-dialog'));
  const carbon = await own.text('carbon-dialog');
  await own.click('carbon-tab-items');
  await own.waitFor(has('carbon-input-gwp'));
  await own.set(q('carbon-input-gwp'), '1,234');
  await own.click('carbon-save-factor');
  await untilExtras((x) => x.environmental?.P01?.gwpKgCo2e === 1.234);
  await sleep(300);
  const again = await own.ev(`document.querySelector('${q('carbon-input-gwp')}').value`);
  await own.click('carbon-save-factor');
  await sleep(500);
  const factor = (await extras()).environmental.P01;
  const carbonFits = await inside('carbon-dialog');
  await own.shot('carbon');
  check('CL2 the CO2 of the file counts, and 1,234 goes on being 1,234', /1,5\d*\s*t/.test(carbon) && again === '1,234' && factor.gwpKgCo2e === 1.234 && carbonFits, { again, factor, carbonFits, carbon: carbon.slice(0, 400) });
  await closed('carbon-dialog');

  // A test that fails: its issue is in the BCF of the viewer, and the window knows how it is.
  await own.press('quality-open');
  await own.waitFor(has('quality-dialog'));
  await own.click('quality-suggest');
  await own.waitFor(has('quality-check-qc1'));
  await own.click('quality-log-result');
  await own.waitFor(has('quality-result-status-r1'));
  await own.set(q('quality-result-status-r1'), 'fail');
  await own.waitFor(has('quality-create-bcf-r1'));
  await own.click('quality-create-bcf-r1');
  await own.waitFor(`document.querySelector('${q('quality-kpi-bcf')}')?.textContent.trim() === '1'`);
  const topics = () => main.ev(`(async () => (await import('/src/ui/stores/bcfStore.ts')).bcfStore.getState().project.topics.map((x) => ({ guid: x.guid, status: x.topicStatus, elements: x.viewpoints[0]?.selection.map((s) => s.ifcGuid) })))()`);
  const [topic, ...others] = await topics();
  const result = (await extras()).quality.qc1.results[0];
  await main.ev(`(async () => { const { bcfStore } = await import('/src/ui/stores/bcfStore.ts'); bcfStore.updateProject((p) => ({ ...p, topics: p.topics.map((x) => ({ ...x, topicStatus: 'Closed' })) })); return true; })()`);
  await own.waitFor(`document.querySelector('${q('quality-kpi-bcf')}')?.textContent.trim() === '0'`);
  const qualityFits = await inside('quality-dialog');
  await own.shot('quality');
  check('CL3 the issue of a test that fails is in the viewer, and closing it there is seen here', topic?.guid === result.bcfTopicGuid && others.length === 0 && topic.elements?.[0] === GUID && qualityFits, { topic, result, qualityFits });
  await closed('quality-dialog');

  // Invoices: results, entries and reports speak of the same.
  await main.ev(`(async () => {
    const { budgetStore } = await import('/src/ui/stores/budgetStore.ts');
    return budgetStore.edit({ do: 'extras', rows: [
      ['suppliers', 's1', { name: 'Áridos Uno', taxId: 'B1', trade: '', contact: '', email: '', phone: '', note: '' }],
      ['invoices', 'i1', { kind: 'received', number: 'F-77', date: '2026-05-10', due: '', supplier: 's1', contract: null, deliveries: [], customer: '', taxId: '', certification: null, status: 'approved', paid: '', stated: null, vat: 21, retention: 0, note: '', lines: [{ id: 'l1', kind: 'work', ref: 'C01/P01', code: 'P01', unit: 'm3', summary: 'Hormigón', quantity: 4, price: 90 }] }]
    ] });
  })()`);
  await own.press('budget-view-results');
  await own.waitFor(has('results-accounting'));
  await own.click('results-accounting');
  await own.waitFor(has('accounting-view'));
  await own.set(q('accounting-from'), '2026-04-01');
  await own.set(q('accounting-to'), '2026-06-30');
  await own.waitFor(has('accounting-table'));
  const debit = await own.text('accounting-debit');
  await own.press('budget-reports-open');
  await own.waitFor(has('budget-report-dialog'));
  const preview = {};
  for (const [kind, text] of [['waste', '15 01 03'], ['carbon', 'P01'], ['quality', 'ENS-001'], ['invoices', 'F-77']]) {
    await own.set(q('report-kind'), kind);
    try {
      await own.waitFor(`[...document.querySelectorAll('${q('report-preview-stage')} svg')].some((svg) => svg.textContent.includes('${text}')${kind === 'carbon' ? " || svg.textContent.includes('LAD')" : ''})`, 8000);
      preview[kind] = true;
    } catch {
      preview[kind] = false;
    }
  }
  await own.shot('reports');
  check('CL4 the entries, and the reports of waste, carbon, quality and invoices', debit.startsWith('435,60') && Object.values(preview).every(Boolean), { debit, preview });
  await closed('budget-report-dialog');
  check('CL5 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CL0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
