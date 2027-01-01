// Browser E2E check of the budget in two tabs of the same browser, of what happens to the certifications when
// another file is opened, and of the panel on a small screen.
// Usage: node budget-tabs-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const BC3 = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated/building-5d.bc3');
const source = readFileSync(BC3, 'latin1');
const root = /~C\|([^|]*##)\|[^|]*\|([^|]*)\|/.exec(source);
const write = (name, text) => {
  const full = path.resolve(outDir, `tabs-${mode}-${name}`);
  writeFileSync(full, text, 'latin1');
  return full;
};
// The same project with another price, and another project with the same codes.
const dearer = write('v2.bc3', source.replace(/(~C\|04\.02\|[^|]*\|[^|]*\|)([\d.]+)/, (_, a, price) => `${a}${Number(price) * 2}`));
const other = write('other.bc3', source.replace(root[0], root[0].replace(`|${root[2]}|`, '|Otra obra|')));

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const port = 9570 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(outDir, `profile-tabs-${mode}`) });
const errors = [];
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;

async function tab(url) {
  const cdp = await connect(url);
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await applyMode(cdp.send, mode);
  const ev = cdp.evaluate;
  const me = {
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
    text: (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`),
    async open(file) {
      const { root: doc } = await cdp.send('DOM.getDocument');
      const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: doc.nodeId, selector: q('bc3-file-input') });
      await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
    },
    quantity: (id) => ev(`document.querySelector('${q('cert-quantity')}[data-item-id="${id}"]')?.value ?? null`),
    type: (id, value) =>
      ev(`(() => { const el = document.querySelector('${q('cert-quantity')}[data-item-id="${id}"]'); el.value = '${value}'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`),
    async shot(name) {
      await cdp.send('Page.bringToFront');
      const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(path.join(outDir, `tabs-${mode}-${name}.png`), Buffer.from(data, 'base64'));
    }
  };
  await cdp.send('Page.navigate', { url: base });
  await me.waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  return me;
}
const certify = async (t) => {
  await t.waitFor(has('budget-view-certify'));
  await t.click('budget-view-certify');
};

try {
  const a = await tab(wsUrl);
  await a.open(BC3);
  await certify(a);
  await a.click('cert-add');
  await a.waitFor(has('cert-quantity'));
  await a.type('04/04.02', '1');
  await sleep(600);

  // A second tab: it opens the budget of the session, and from there on they go together.
  const made = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const b = await tab(made.webSocketDebuggerUrl);
  await b.waitFor(`document.querySelector('${q('dock-view-budget')}') || ${has('open-budget-btn')} || ${has('bc3-file-input')}`);
  if (!(await b.ev(has('budget-view-certify')))) await b.open(BC3);
  await certify(b);
  const second = await b.waitFor(`document.querySelector('${q('cert-quantity')}[data-item-id="04/04.02"]')?.value === '1'`);
  await b.type('04/04.02', '0,5');
  await a.waitFor(`document.querySelector('${q('cert-quantity')}[data-item-id="04/04.02"]')?.value === '0,5'`, 5000);
  await a.type('03/03.01', '7');
  await b.waitFor(`document.querySelector('${q('cert-quantity')}[data-item-id="03/03.01"]')?.value === '7'`, 5000);
  check('BT1 two tabs with the same budget share what is certified, both ways', second, { b: await b.quantity('03/03.01'), a: await a.quantity('04/04.02') });

  // What one closes is closed in the other, and so it is when it is opened again.
  await a.click('cert-close-btn');
  await b.waitFor(has('cert-closed-badge'), 5000);
  const locked = !(await b.ev(has('cert-quantity')));
  await b.click('cert-reopen-btn');
  await b.waitFor(has('reopen-confirm-dialog'));
  await b.click('reopen-confirm-btn');
  await a.waitFor(`!${has('cert-closed-badge')} && ${has('cert-quantity')}`, 5000);
  check('BT8 closing and opening again reach the other tab', locked, { locked });

  // A new version of the budget in the second tab: the first one stays as it was, and says which will be kept.
  // The last to save is the one that is kept: the first tab may still be at it.
  await sleep(1000);
  await b.open(dearer);
  await b.waitFor(`/pasa de/.test(document.querySelector('${q('budget-undo')}')?.textContent ?? '')`);
  await a.waitFor(has('budget-elsewhere'), 5000);
  check('BT2 a new version keeps the certifications and tells the new amount; the other tab says which one is kept',
    (await a.quantity('04/04.02')) === '0,5', { b: await b.text('budget-undo'), a: await a.text('budget-elsewhere') });

  await b.open(other);
  await b.waitFor(has('budget-adopt'));
  const asked = await b.text('budget-undo');
  await b.shot('ask');
  const before = await b.ev(has('cert-quantity'));
  await b.click('budget-adopt');
  await certify(b);
  await b.waitFor(has('cert-quantity'));
  check('BT3 another project with the same codes asks before keeping them', !before && (await b.quantity('04/04.02')) === '0,5', { asked, before });

  // What is not taken as it was written is said.
  await a.type('04/04.02', 'mucho');
  await a.waitFor(has('cert-said'));
  const refused = [await a.text('cert-said'), await a.quantity('04/04.02')];
  await a.type('04/04.02', '3');
  await a.waitFor(has('cert-over'));
  check('BT4 a text that is no number, and more than the whole, are told', /mucho/.test(refused[0]) && refused[1] === '0,5', { refused, over: await a.text('cert-over') });

  // A number that is taken: it says so, and the field goes back to the one it has.
  await a.click('cert-add');
  await sleep(200);
  await a.ev(`(() => { const el = document.querySelector('${q('cert-number-input')}'); el.value = '1'; el.dispatchEvent(new Event('change', { bubbles: true })); return true; })()`);
  await a.waitFor(`/n\\.º 1/.test(document.querySelector('${q('cert-said')}')?.textContent ?? '')`);
  const number = await a.ev(`document.querySelector('${q('cert-number-input')}').value`);
  check('BT7 a number that is taken is refused, and said', number === '2', { number, said: await a.text('cert-said') });

  // Rows on a small screen.
  // A tab at the back draws nothing.
  await a.cdp.send('Page.bringToFront');
  const seen = {};
  for (const [width, height] of [[1400, 900], [800, 600], [640, 600]]) {
    await a.cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await sleep(400);
    seen[`${width}x${height}`] = await a.ev(`(() => {
      const box = document.querySelector('${q('cert-quantity')}')?.closest('[data-lazy-scroll]');
      box?.scrollIntoView({ block: 'nearest' });
      return Math.round(box?.getBoundingClientRect().height ?? 0);
    })()`);
    await a.shot(`cert-${width}`);
  }
  check('BT5 the rows are seen on a small screen', Object.values(seen).every((h) => h >= 90), seen);
  check('BT6 no errors', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  check('HARNESS', false, { error: String(err), errors });
} finally {
  proc.kill();
}
await sleep(300);
process.exit(results.every(Boolean) ? 0 : 1);
