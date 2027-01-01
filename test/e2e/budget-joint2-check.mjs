// Browser E2E check of round 2 of docs/24 together, in the window of the budget at 800x600: files of the items, offers
// of contractors with their prices, and undoing them, with the viewer always knowing the same.
// Usage: node budget-joint2-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const HEAD = '~V|Test|FIEBDC-3/2020|p||UTF-8||2|~K||0\\13\\6\\0\\21|3\\2\\\\3\\3\\\\2\\2\\2\\2\\2\\2\\2\\2\\EUR\\|';
const work = (first, second) =>
  `${HEAD}~C|OBRA##||Obra|0|~C|C01#||Capítulo|0|~C|P01|m3|Hormigón|${first}|~C|P02|m2|Encofrado|${second}|~D|OBRA##|C01#\\1\\1\\|~D|C01#|P01\\1\\10\\P02\\1\\20\\|`;
const file = (name, content) => {
  const at = path.resolve(outDir, `joint2-${mode}-${name}`);
  writeFileSync(at, content);
  return at;
};
const BC3 = file('base.bc3', work(100, 25));
const NORTE = file('norte.bc3', work(90, 20));
const SUR = file('sur.bc3', work(95, 30));
const NOTE = file('nota.pdf', '%PDF-1.4 nota');
const PHOTO = file(
  'foto.png',
  Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
);

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9680 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-joint2-${mode}`) });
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
      writeFileSync(path.join(outDir, `joint2-${mode}-${name}.png`), Buffer.from(data, 'base64'));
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
  const state = () => main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const { budget, amounts } = b.getState().read; const x = budget.extras ?? {}; return { pem: amounts.pem, chosen: Object.values(x.offers ?? {}).filter((o) => o.selected).length, offers: Object.keys(x.offers ?? {}).length, files: Object.keys(x.files ?? {}).length, attached: Object.entries(x.attachments ?? {}).map(([k, l]) => k + ':' + l.map((a) => (a.caption ?? '-') + (a.includeInReport ? '+' : '')).join(',')) }; })()`);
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

  // A slow disk, and whoever goes on to the next item meanwhile.
  await own.clickItem('C01/P01');
  await own.waitFor(has('budget-tab-attachments'));
  await own.click('budget-tab-attachments');
  await own.waitFor(has('attachment-file-input'));
  await own.ev(`(() => { const read = Blob.prototype.arrayBuffer; File.prototype.arrayBuffer = async function () { await new Promise((r) => setTimeout(r, 600)); return read.call(this); }; return true; })()`);
  await own.setFile(q('attachment-file-input'), [PHOTO, NOTE]);
  await own.clickItem('C01/P02');
  const attached = await until((s) => s.files === 2);
  check('CK1 files go to the item that they were chosen for, and the viewer has them', attached.attached.join() === 'P01:-+,-+', attached);

  // Its caption and its box, with the keyboard only.
  await own.clickItem('C01/P01');
  await own.waitFor(has('attachment-caption-att-1'));
  await own.ev(`document.querySelector('${q('attachment-caption-att-1')}').focus(); true`);
  await own.type('Foto');
  await own.key('Tab');
  await until((s) => s.attached[0].startsWith('P01:Foto+'));
  const at = [await own.ev(`document.activeElement.dataset.testid ?? document.activeElement.tagName`)];
  await own.key(' ');
  await until((s) => s.attached[0].startsWith('P01:Foto,'));
  at.push(await own.ev(`document.activeElement.dataset.testid ?? document.activeElement.tagName`));
  await own.key(' ');
  await until((s) => s.attached[0].startsWith('P01:Foto+'));
  await own.shot('attachments');
  check('CK2 the keyboard goes on from where it was after each change', at.every((id) => id === 'attachment-in-report-att-1'), { at });

  // The picture is in the report of the window.
  await own.press('budget-reports-open');
  await own.waitFor(`document.querySelector('[data-testid="report-preview-stage"] svg')?.innerHTML?.includes('<image')`);
  check('CK3 the report of the window has the picture', true, {});
  await own.click('report-close');
  await own.waitFor(`!${has('report-close')}`);

  // Two offers, and the prices of one of them.
  await own.click('budget-view-compare');
  await own.waitFor(has('budget-compare-offers-tab'));
  await own.click('budget-compare-offers-tab');
  await own.waitFor(has('offers-file-input'));
  await own.setFile(q('offers-file-input'), [NORTE, SUR]);
  await own.waitFor(`document.querySelectorAll('[data-testid^="offer-card-"]').length === 2`);
  const id = await own.ev(`document.querySelector('[data-testid^="offer-card-"][data-testid*="norte"]').dataset.testid.replace('offer-card-', '')`);
  await own.shot('offers');
  const width = await own.ev(`document.documentElement.scrollWidth`);
  await own.click(`offer-apply-${id}`);
  await own.waitFor(has('offer-apply-dialog'));
  await own.click('offer-apply-confirm');
  const applied = await until((s) => s.pem === 1300);
  await own.click('budget-view-items');
  await own.waitFor(has('budget-edit'));
  await own.click('budget-edit');
  await own.waitFor(has('budget-undo-edit'));
  await own.click('budget-undo-edit');
  const undone = await until((s) => s.pem === 1500);
  check('CK4 the prices of an offer and its choice go in and out in one step', applied.chosen === 1 && undone.chosen === 0 && undone.offers === 2 && width <= 800, { applied, undone, width });

  // One that cannot be read any more has to have a way out.
  await main.ev(`(async () => { const { budgetStore: b } = await import('/src/ui/stores/budgetStore.ts'); const offers = Object.keys(b.getState().read.budget.extras.offers); return b.edit({ do: 'extras', rows: [...offers.map((id) => ['offers', id, null]), ['offers', 'rota', { name: 'Rota', fileName: 'rota.bc3', date: '2026-12-31', bc3: new Blob(['nada']) }]] }); })()`);
  await own.click('budget-view-compare');
  await own.waitFor(has('budget-compare-offers-tab'));
  await own.click('budget-compare-offers-tab');
  await own.waitFor(has('offer-remove-rota'));
  await own.click('offer-remove-rota');
  const gone = await until((s) => s.offers === 0);
  check('CK5 an offer that cannot be read is said, and can be removed', gone.files === 2, gone);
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
