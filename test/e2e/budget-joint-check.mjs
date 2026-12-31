// Browser E2E check of round 1 of docs/24 together, in the window of the budget: a budget from a spreadsheet, its cost,
// its certification by lines, comparing it with another one and a report template, which the viewer also has.
// Usage: node budget-joint-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const CSV = path.join(outDir, `joint-${mode}.csv`);
// Every figure can be read two ways but the amounts, there is a lump sum, and a chapter that begins like a total.
writeFileSync(CSV, ['Código;Ud.;Resumen;Medición;Precio;Importe;GUID', '01;;Baja tensión;;;;', '01.01;m;Cable;1,250;100,00;125,00;2Bc35DGubim00000000012', '01.02;;Partida alzada;;;1.000,00;'].join('\r\n'));

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9650 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-joint-${mode}`) });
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
      writeFileSync(path.join(outDir, `joint-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  const budget = () => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const s = b.getState(); return { name: s.source?.name, pem: s.read?.amounts.pem, extras: Object.keys(s.read?.budget.extras ?? {}), cert: s.certifications[0] ?? null }; })()`);
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
  const first = (await budget()).pem;
  await main.press('budget-detach');
  const own = await popup('budget');
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await own.waitFor(has('budget-totals'));

  await own.click('budget-import-sheet');
  await own.waitFor(has('spreadsheet-import-dialog'));
  await own.setFile(q('spreadsheet-import-file'), CSV);
  await own.waitFor(has('spreadsheet-import-totals'));
  await own.shot('import');
  const said = await own.text('spreadsheet-import-totals');
  await own.click('spreadsheet-import-apply');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().read?.amounts.pem === 1125)`);
  await own.waitFor(`!${has('spreadsheet-import-dialog')}`);
  check('CJ1 a spreadsheet opened from the window is the budget of the viewer, with all its money', first !== 1125 && /1\.?125,00/.test(said), { said, now: await budget() });

  // Comparing it with the one there was.
  await own.click('budget-view-compare');
  await own.waitFor(has('budget-compare-budgets-tab'));
  await own.click('budget-compare-budgets-tab');
  await own.setFile(q('budget-compare-file'), BC3);
  await own.waitFor(has('budget-compare-summary'));
  await sleep(200);
  const compared = [await own.text('budget-compare-base-name'), await own.text('budget-compare-other-name'), await own.ev(`document.documentElement.scrollWidth`)];
  await own.shot('compare');
  check('CJ2 the window compares it with another one', compared[1] === 'building-5d.bc3' && compared[2] <= 800, { compared });

  // Certified by its line, which came from the column of the elements.
  await own.click('budget-view-certify');
  await own.waitFor(has('cert-add'));
  await own.click('cert-add');
  await own.waitFor(`document.querySelector('${q('cert-expand')}[data-item-id="01/01.01"]')`);
  await own.click('cert-expand');
  await own.waitFor(has('cert-line-check'));
  await own.click('cert-line-check');
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => b.getState().certifications[0]?.quantities['01/01.01'] === 1.25)`);
  check('CJ3 what came from the spreadsheet is certified by its lines', (await budget()).cert.lines['01/01.01'].rows.length === 1, await budget());

  // A template with its sheet, saved in the window.
  await own.click('budget-reports-open');
  await own.waitFor(has('report-tab-template'));
  const set = (tab, id, value, event) => tab.ev(`(() => { const el = document.querySelector('[data-testid="' + ${JSON.stringify(id)} + '"]'); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event(${JSON.stringify(event)}, { bubbles: true })); return true; })()`);
  await set(own, 'report-paper', 'A3', 'change');
  await set(own, 'report-orientation', 'landscape', 'change');
  await own.click('report-tab-template');
  await own.waitFor(has('report-template-name'));
  await set(own, 'report-template-name', 'Oficina', 'input');
  await own.click('report-template-save');
  await own.waitFor(`document.querySelector('${q('report-template-select')}').textContent.includes('Oficina')`);
  await own.shot('template');
  await own.click('report-close');
  await own.waitFor(`!${has('report-close')}`);
  await own.click('budget-reports-open');
  await own.waitFor(has('report-paper'));
  const again = await own.ev(`[${JSON.stringify('report-template-select')}, 'report-paper', 'report-orientation'].map((id) => { const el = document.querySelector('[data-testid="' + id + '"]'); return el.selectedOptions[0]?.textContent + '/' + el.value; })`);
  check('CJ4 the template in use comes back with its paper and its orientation', again[0].startsWith('Oficina/') && again[1].endsWith('/A3') && again[2].endsWith('/landscape'), { again });
  await own.click('report-close');
  check('CJ5 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CJ0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
