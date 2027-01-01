// Browser E2E check of certifying by lines (docs/24, A4): with the keyboard, by the elements chosen in the model,
// written by hand over them, after a reload, in the budget window, on a small screen and in the three languages.
// Usage: node budget-lines-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const BC3 = path.join(FIXTURES, 'building-5d.bc3');
const IFC = path.join(FIXTURES, 'building-5d.ifc');

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9540 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-lines-${mode}`) });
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
      writeFileSync(path.join(outDir, `lines-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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

const G = (n) => `2Bc35DGubim000000000${String(n).padStart(2, '0')}`;
const ELEMENTS = readFileSync(IFC, 'latin1');

let main;
try {
  main = await page(wsUrl);
  await applyMode(main.cdp.send, mode);
  const cert = () => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const c = b.getState().certifications[0]; return { quantities: c.quantities, lines: Object.fromEntries(Object.entries(c.lines ?? {}).map(([id, l]) => [id, l.rows.length])) }; })()`);
  const until = async (what) => {
    for (let i = 0; i < 100; i++) {
      const now = await cert();
      if (what(now)) return now;
      await sleep(50);
    }
    return cert();
  };
  /** What the viewer does with a click on that element. CL7 clicks on the model itself. */
  const pick = async (n) => {
    const expressId = Number(new RegExp(`#(\\d+)\\s*=\\s*\\w+\\('${G(n).replace('$', '\\$')}'`).exec(ELEMENTS)[1]);
    await main.ev(`(async () => { const { modelsStore: m } = await import('/src/ui/stores/modelsStore.ts'); const { selectionStore: s } = await import('/src/ui/stores/selectionStore.ts'); s.setSelectedElement({ modelId: m.getState().models[0].id, expressId: ${expressId}, globalId: '${G(n)}', ifcClass: 'IfcWall', name: 'x', attributes: [], propertySets: [] }); return true; })()`);
    await main.waitFor(`import('/src/ui/stores/selectionStore.ts').then(({ selectionStore: s }) => s.getState().selectedElement?.globalId === '${G(n)}')`);
  };
  await main.cdp.send('Page.navigate', { url: base });
  await main.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await main.setFile('input[type=file][accept=".ifc"]', IFC);
  await main.waitFor(`import('/src/ui/stores/modelsStore.ts').then(({ modelsStore: m }) => m.getState().models.some((x) => x.status === 'ready'))`, 60000);
  await main.setFile(q('bc3-file-input'), BC3);
  await main.waitFor(has('budget-totals'));
  await main.click('budget-view-certify');
  await main.waitFor(has('cert-add'));
  await main.click('cert-add');
  await main.waitFor(has('cert-quantity'));

  // The lines of the footings, with the keyboard.
  await main.ev(`document.querySelector('${q('cert-expand')}[data-item-id="01/01.01"]').focus(), true`);
  await main.key('Enter');
  await main.waitFor(has('cert-lines'));
  await main.ev(`document.querySelector('${q('cert-line-check')}').focus(), true`);
  await main.key(' ');
  const one = await until((c) => c.quantities['01/01.01']);
  const focus = await main.ev('document.activeElement.dataset.testid');
  await main.key('Tab');
  await main.key('Tab');
  await main.key(' ');
  const two = await until((c) => c.lines['01/01.01'] === 2);
  check('CL1 lines are certified with the keyboard, which stays in its place', near(one.quantities['01/01.01'], 0.72) && focus === 'cert-line-check' && near(two.quantities['01/01.01'], 1.44), { one, focus, two });

  // A part of a line.
  await main.ev(`(() => { const i = document.querySelectorAll('${q('cert-line-quantity')}')[2]; i.focus(); i.select(); return true; })()`);
  await main.type('0,3');
  await main.key('Tab');
  const part = await until((c) => c.lines['01/01.01'] === 3);
  const mixed = await main.ev(`document.querySelectorAll('${q('cert-line-check')}')[2].indeterminate`);
  await main.shot('lines');
  check('CL2 a part of a line counts, and its box says that it is a part', near(part.quantities['01/01.01'], 1.74) && mixed === true, { part, mixed });

  // By hand over the lines.
  await main.ev(`(() => { const i = document.querySelector('${q('cert-quantity')}[data-item-id="01/01.01"]'); i.focus(); i.select(); return true; })()`);
  await main.type('2');
  await main.key('Tab');
  await main.waitFor(has('cert-said'));
  const byHand = await until((c) => c.quantities['01/01.01'] === 2);
  const said = await main.text('cert-said');
  await main.click('cert-undo');
  const again = await until((c) => c.lines['01/01.01'] === 3);
  check('CL3 a quantity by hand leaves the lines, says so, and is undone', !byHand.lines['01/01.01'] && said.includes('01.01') && near(again.quantities['01/01.01'], 1.74), { byHand, said, again });
  await main.click('cert-lines-none');
  await until((c) => !c.quantities['01/01.01']);

  // Elements of the model: two walls, each in two items.
  await main.click('cert-pick');
  await main.waitFor(has('cert-picking'));
  await pick(19);
  await pick(20);
  await main.waitFor(`document.querySelector('${q('cert-pick-on')}')`);
  await main.waitFor(`/2/.test(document.querySelector('${q('cert-picking')}').textContent)`);
  const offered = await main.text('cert-picking');
  await main.shot('picking');
  await main.click('cert-pick-on');
  const walls = await until((c) => c.quantities['03/03.01']);
  check('CL4 the elements chosen in the model certify their lines in every item', near(walls.quantities['03/03.01'], 56) && near(walls.quantities['03/03.02'], 112) && walls.lines['03/03.01'] === 2 && /4 líneas/.test(offered), { walls, offered });
  // And they are painted for their lines, not for the whole item.
  await main.click('cert-pick-end');
  await main.click('cert-color-btn');
  const legend = await main.waitFor(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => { const l = d.getState().compareColorScheme?.legend; return l?.length ? l.map((x) => [x.label, x.count]) : null; })`).catch(() => null);
  await main.shot('colours');
  check('CL5 each element has the colour of its own lines', legend?.some(([label, count]) => /ertificad/.test(label) && count === 2), { legend });

  // After a reload.
  const before = await cert();
  await sleep(1500);
  await main.ev('window.__old = true');
  await main.cdp.send('Page.reload');
  await main.waitFor(`!window.__old && !!window.__gubim_dev__ && !!document.querySelector('.tab-s4d')`);
  await main.waitFor(`import('/src/ui/stores/budgetStore.ts').then(({ budgetStore: b }) => !!b.getState().read)`);
  check('CL6 the lines are there after a reload', JSON.stringify(await cert()) === JSON.stringify(before), await cert());

  // Its own window, with the model in the other one.
  await main.ev(`document.querySelector('.tab-s4d').click(), true`);
  await main.waitFor(has('open-budget'));
  await main.click('open-budget');
  await main.waitFor(has('budget-totals'));
  await main.waitFor(`import('/src/ui/stores/modelsStore.ts').then(({ modelsStore: m }) => m.getState().models.some((x) => x.status === 'ready'))`, 60000);
  await main.press('budget-detach');
  const own = await popup('budget');
  await own.waitFor(has('budget-totals'));
  await own.click('budget-view-certify');
  await own.waitFor(has('cert-pick'));
  await own.click('cert-pick');
  await own.waitFor(has('cert-picking'));
  const last = await cert();
  const canvas = await main.ev(`(() => { const r = document.querySelector('canvas.bim-viewport').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  for (const [dx, dy] of [[0, 0], [0, 60], [-80, 30], [80, 30], [0, -60]]) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await main.cdp.send('Input.dispatchMouseEvent', { type, x: canvas[0] + dx, y: canvas[1] + dy, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1 });
    }
    // A slow computer takes its time to say what was pressed: a second press would choose another element as well.
    if (await own.waitFor(has('cert-pick-on'), 5000).catch(() => false)) break;
  }
  const clicked = await own.text('cert-picking');
  // The one that was clicked, and a pillar for sure.
  await pick(12);
  await own.waitFor(has('cert-pick-on'));
  await own.click('cert-pick-on');
  const pillar = await until((c) => c.quantities['02/02.01']);
  await own.waitFor(`document.querySelector('${q('cert-quantity')}[data-item-id="02/02.01"]').value.startsWith('0,')`);
  await own.cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await own.ev(`document.querySelector('${q('cert-expand')}[data-item-id="02/02.01"]').click(), true`);
  await own.waitFor(has('cert-lines'));
  await sleep(300);
  const seen = await own.ev(`(() => { const l = document.querySelector('${q('cert-lines')}').getBoundingClientRect(); return { wide: document.documentElement.scrollWidth, lines: l.height, shown: document.querySelectorAll('${q('cert-line')}').length }; })()`);
  await own.shot('small');
  check('CL7 the window certifies what is chosen in the model, and it fits in 800 by 600', /1 elemento/.test(clicked) && pillar.quantities['02/02.01'] >= 0.252 && Object.keys(pillar.quantities).length > Object.keys(last.quantities).length && seen.wide <= 800 && seen.shown === 12, { clicked, pillar, seen });

  // Closing the certification ends the choosing: there would be nothing left to stop it with.
  await pick(13);
  await own.waitFor(has('cert-pick-on'));
  await main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const c = await import('/src/domain/cost/certification.ts'); const s = b.getState(); return b.putCertification(c.closeCertification(s.read.budget, s.read.amounts, s.certifications[0]), 1); })()`);
  await own.waitFor(`!${has('cert-picking')}`);
  await sleep(300);
  const painted = await main.ev(`import('/src/ui/stores/displayStore.ts').then(({ displayStore: d }) => d.getState().colorOverrideMode)`);
  const boxes = await own.ev(`[...document.querySelectorAll('${q('cert-line-check')}')].every((b) => b.disabled)`);
  await main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const c = await import('/src/domain/cost/certification.ts'); return b.putCertification(c.reopenCertification(b.getState().certifications, 1), 1); })()`);
  await own.waitFor(has('cert-pick'));
  await sleep(300);
  const back = await own.ev(has('cert-picking'));
  await own.click('cert-pick');
  await own.waitFor(has('cert-picking'));
  check('CL8 closing the certification ends the choosing, and its lines cannot be changed', painted === null && boxes && back === false, { painted, boxes, back });

  const texts = {};
  for (const locale of ['gl', 'en', 'es']) {
    await main.ev(`import('/src/shared/i18n/index.ts').then((m) => (m.setLocale('${locale}'), true))`);
    await sleep(300);
    texts[locale] = [await own.text('cert-pick'), await own.text('cert-pick-end'), await own.text('cert-lines-none')];
  }
  check('CL9 in the three languages', new Set(Object.values(texts).map((x) => x.join())).size === 3 && Object.values(texts).flat().every((x) => x && !x.includes('cost.')), texts);
  check('CL10 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('CL0 the check runs to its end', false, String(err?.stack ?? err));
  await main?.shot('failed').catch(() => {});
} finally {
  proc.kill();
}
const failed = results.filter((ok) => !ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
