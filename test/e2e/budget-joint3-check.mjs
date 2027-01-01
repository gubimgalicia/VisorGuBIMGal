// Browser E2E check of round 3 of docs/24 together, in the window of the budget at 800x600: parametric prices, measuring
// on plans and the specifications, with the viewer always knowing the same.
// Usage: node budget-joint3-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const file = (name, content) => {
  const at = path.resolve(outDir, `joint3-${mode}-${name}`);
  writeFileSync(at, content);
  return at;
};
const BC3 = file(
  'base.bc3',
  [
    '~V|Test|FIEBDC-3/2020|p||UTF-8||2|', '~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|', '~C|OBRA##||Obra|0|', '~C|C01#||Capítulo|0|', '~C|P01|m3|Hormigón|100|', '~C|MAT|kg|Acero|2|', '~C|VIGA$|m|Viga|0|', '~C|ROTA$|m|Rota|0|',
    '~D|OBRA##|C01#\\1\\1\\|', '~D|C01#|P01\\1\\10\\|',
    '~P|VIGA$|\r\n\\ALTO\\20 cm\\30 cm\\\r\n%K(2)=10,15.5\r\nMAT:%K(%A)\r\n\\RESUMEN\\Viga de $A\\\r\n\\TEXTO\\Viga de acero de $A, puesta.\\\r\n|',
    '~P|ROTA$|\r\n\\ALTO\\20 cm\\30 cm\\\r\nMAT:0,5\r\n|', '~L||EJE\\Ejecución\\|', '~Q|P01\\|EJE\\1\\*;\\|', '~J|1|Se cura siete días.|'
  ].join('\r\n')
);
const pdfPlan = (name) =>
  file(name, '%PDF-1.4\n1 0 obj\n<< /Type /Page /MediaBox [0 0 600 400] /Contents 2 0 R >>\nendobj\n2 0 obj\n<< /Length 29 >>\nstream\n50 200 m 550 200 l S\nendstream\nendobj\n%%EOF');
const PLANTA = pdfPlan('planta.pdf');
const ALZADO = pdfPlan('alzado.pdf');

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9720 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-joint3-${mode}`) });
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
      writeFileSync(path.join(outDir, `joint3-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

  // One option of a parametric price, and the viewer has it.
  await own.press('parametric-open');
  await own.waitFor(has('parametric-dialog'));
  await own.set(q('parametric-param-A'), '2');
  await own.waitFor(`document.querySelector('${q('parametric-result-code')}')?.textContent.trim() === 'VIGAb'`);
  await own.shot('parametric');
  await own.click('parametric-insert-btn');
  const inserted = await until((s) => s.items.includes('VIGAb'));
  check('CK1 what a parametric price gives goes in, with its price', inserted.pem === 1031, inserted);

  // A yield with a comma is not of the format: it is said, and gives no price.
  await own.set(q('parametric-concept-select'), 'ROTA$');
  await own.waitFor(has('parametric-invalid-banner'));
  const banner = await own.text('parametric-invalid-banner');
  const disabled = await own.ev(`document.querySelector('${q('parametric-insert-btn')}').disabled`);
  check('CK2 what is not understood is said, and does not go in', disabled && banner.includes('MAT:0,5'), { banner, disabled });
  await own.key('Escape');
  await own.waitFor(`!${has('parametric-dialog')}`);

  // One line on each of two plans that have different scales.
  await own.clickItem('C01/P01');
  await own.press('plan-measure-open');
  await own.waitFor(has('plan-measure-dialog'));
  const measure = async (plan, scale) => {
    await own.setFile(q('plan-measure-file'), plan);
    await own.waitFor(`document.querySelector('${q('plan-measure-filename')}')?.textContent.trim() === '${path.basename(plan)}'`);
    await own.set(q('plan-pdf-scale'), scale);
    await own.click('plan-tool-entity');
    await sleep(300);
    const before = await own.ev(`document.querySelectorAll('${q('plan-measure-row-length')}').length`);
    const at = await own.ev(`(() => { const r = document.querySelector('${q('plan-measure-canvas')}').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
    for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await own.cdp.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button: type === 'mouseMoved' ? 'none' : 'left', clickCount: 1 });
    await own.waitFor(`document.querySelectorAll('${q('plan-measure-row-length')}').length === ${before + 1}`);
  };
  await measure(PLANTA, '100');
  const said = await own.text('plan-measure-banner');
  await measure(ALZADO, '50');
  await own.shot('plans');
  await own.click('plan-measure-apply');
  const measured = await until((s) => s.lines.length === 2);
  // 500 points are 17.639 m at 1:100 and 8.819 m at 1:50.
  const [first, second] = measured.lines.map((l) => Number(l.split('=').pop()));
  check('CK3 each measurement has the scale and the name of its plan', Math.abs(first - 17.639) < 0.01 && Math.abs(second - 8.819) < 0.01 && measured.lines[0].includes('planta') && measured.lines[1].includes('alzado'), measured);
  check('CK4 the scale of a PDF is said to be a supposition', /no dice su escala/.test(said ?? ''), { said });
  await own.key('Escape');
  await own.waitFor(`!${has('plan-measure-dialog')}`);

  // The specifications have what has just gone in, and the paragraph of ~Q with its section.
  await own.press('specs-open');
  await own.waitFor(has('specs-dialog'));
  const specs = await own.text('specs-preview');
  const width = await own.ev(`document.documentElement.scrollWidth`);
  await own.shot('specs');
  check('CK5 the specifications have both', specs.includes('Viga de acero de 30 cm, puesta.') && specs.includes('Se cura siete días.') && specs.includes('Ejecución') && width <= 800, { width, specs: specs.slice(-300) });
  await own.key('Escape');
  await own.waitFor(`!${has('specs-dialog')}`);
  check('CK6 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CK0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
