// Browser E2E check for G2: rule-based budget creation from building-5d.ifc, diagnostics, 3D highlight,
// Compare finding 0 differences, gl/en locales, 800x600 screen, and Escape key.
// Usage: node budget-rules-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/generated');
const IFC = path.join(FIXTURES, 'building-5d.ifc');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9530 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-rules-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});

await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await ev(expr);
      if (v) return v;
    } catch {}
    await sleep(100);
  }
  throw new Error('timeout ' + expr);
}
const q = (id) => `[data-testid="${id}"]`;
const has = (id) => `!!document.querySelector('${q(id)}')`;
const click = (selector) => ev(`document.querySelector(${JSON.stringify(selector)}).click(); true`);
const text = (id) => ev(`document.querySelector('${q(id)}')?.textContent ?? null`);
const setFile = async (selector, filePath) => {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [filePath] });
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);
  await ev(`localStorage.removeItem('gubim.budgetRules.v1'); true`);

  // Load building-5d.ifc
  await setFile('input[type=file][accept=".ifc"]', IFC);
  await waitFor(`document.body.textContent.includes('building-5d.ifc')`, 40000);
  await sleep(500);

  // Open QTO tab -> Rules dialog
  await click('.tab-qto');
  await waitFor(has('qto-rules-btn'));
  await click(q('qto-rules-btn'));
  await waitFor(has('budget-rules-dialog'));
  await waitFor(`!document.querySelector('${q('budget-rules-dialog')} [role="status"]')?.textContent?.includes('Leyendo')`, 20000);

  // Add 2 rules targeting IfcWall (blockwork + plaster with factor 2)
  await click(q('rules-add-btn'));
  await click(q('rules-add-btn'));
  await ev(`(() => {
    const cards = [...document.querySelectorAll('${q('rule-card')}')];
    const setIn = (el, v, evName = 'change') => { el.value = v; el.dispatchEvent(new Event(evName, { bubbles: true })); };
    setIn(cards[0].querySelector('${q('rule-filter-class')}'), 'IfcWall');
    setIn(cards[0].querySelector('${q('rule-item-code')}'), '03.01');
    setIn(cards[0].querySelector('${q('rule-item-summary')}'), 'Fábrica bloque');
    setIn(cards[0].querySelector('${q('rule-measure')}'), 'area', 'change');
    setIn(cards[0].querySelector('${q('rule-price')}'), '38.75', 'change');

    setIn(cards[1].querySelector('${q('rule-filter-class')}'), 'IfcWall');
    setIn(cards[1].querySelector('${q('rule-item-code')}'), '03.02');
    setIn(cards[1].querySelector('${q('rule-item-summary')}'), 'Enlucido dos caras');
    setIn(cards[1].querySelector('${q('rule-measure')}'), 'area', 'change');
    setIn(cards[1].querySelector('${q('rule-factor')}'), '2', 'change');
    setIn(cards[1].querySelector('${q('rule-price')}'), '12.45', 'change');
    return true;
  })()`);
  await sleep(150);

  const multiTab = await text('rules-tab-multi');
  const unmatchedTab = await text('rules-tab-unmatched');
  check(
    'G2-1 multi-rule walls show 8 elements in 2+ rules and 28 unmatched elements',
    multiTab.includes('(8)') && unmatchedTab.includes('(28)'),
    { multiTab, unmatchedTab }
  );

  // Check 800x600 fit & gl/en i18n
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(120);
  const fits800 = await ev(`(() => {
    const r = document.querySelector('${q('budget-rules-dialog')}').getBoundingClientRect();
    const btn = document.querySelector('${q('rules-create-budget')}').getBoundingClientRect();
    return r.width <= 800 && r.height <= 600 && btn.bottom <= 600;
  })()`);
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('gl'); return true; })()`);
  await sleep(80);
  const glText = await text('budget-rules-dialog');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('en'); return true; })()`);
  await sleep(80);
  const enText = await text('budget-rules-dialog');
  await ev(`(async () => { const { setLocale } = await import('/src/ui/i18n/index.ts'); setLocale('es'); return true; })()`);
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  check(
    'G2-2 dialog fits 800x600 and translates to gl and en',
    fits800 && glText.includes('Orzamento desde o modelo') && enText.includes('Budget from model'),
    { fits800 }
  );

  // Create budget -> open budget panel -> run Compare -> verify 0 differences!
  await click(q('rules-create-budget'));
  await waitFor(`!${has('budget-rules-dialog')}`);
  await click('.tab-s4d');
  await click(q('s4d-open-budget'));
  await waitFor(has('budget-totals'), 20000);
  await click(q('budget-view-compare'));
  await waitFor(has('budget-compare-run'));
  await click(q('budget-compare-run'));
  await waitFor(`document.querySelector('${q('budget-panel')}')?.textContent.includes('2 coinciden')`, 30000);
  const cmpText = await text('budget-panel');
  check(
    'G2-3 generated budget opens cleanly and Compare finds 0 differences (2 matches)',
    cmpText.includes('2 coinciden') && !cmpText.includes('difiere'),
    { snippet: cmpText.slice(0, 220) }
  );

  // Reopen Rules dialog and check Escape closes it
  await click('.tab-qto');
  await click(q('qto-rules-btn'));
  await waitFor(has('budget-rules-dialog'));
  await waitFor(`${has('rules-tab-diff')}`, 20000);
  const change = (testid, value) => ev(`(() => { const e = document.querySelector('${q(testid)}'); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('change', { bubbles: true })); })()`);

  // Typing: the field that has the focus is still the same one after the rule changes.
  const typed = await ev(`(() => {
    const e = document.querySelector('${q('rule-item-summary')}');
    e.focus(); e.value = 'Otro texto'; e.dispatchEvent(new Event('change', { bubbles: true }));
    return document.activeElement === e && e.isConnected;
  })()`);
  await click(q('rules-tab-diff'));
  await waitFor(has('rules-diff-table'));
  const nothing = await ev(`document.querySelector('${q('rules-apply-update')}').disabled`);
  await click(q('rules-tab-rules'));
  await change('rule-factor', '1,5');
  await click(q('rules-tab-diff'));
  await waitFor(`!document.querySelector('${q('rules-apply-update')}').disabled`);
  writeFileSync(path.join(outDir, `rules-${mode}-diff.png`), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  const covered = await ev(`(() => {
    const dialog = document.querySelector('${q('budget-rules-dialog')}');
    const r = dialog.getBoundingClientRect();
    let n = 0;
    for (let x = r.left + 5; x < r.right; x += 20) for (let y = r.top + 5; y < r.bottom; y += 20) if (!dialog.contains(document.elementFromPoint(x, y))) n++;
    return n;
  })()`);
  check('G2-7 nothing of the viewer is on top of the dialog', covered === 0, { covered });
  const store = (what) => ev(`(async () => { const { budgetStore } = await import('/src/ui/stores/index.ts'); const s = budgetStore.getState(); return ${what}; })()`);
  const before = await store('s.read.amounts.pem');
  await click(q('rules-apply-update'));
  await sleep(200);
  const after = await store('[s.read.amounts.pem, s.past.length]');
  const back = await store('(budgetStore.undoEdit(), budgetStore.getState().read.amounts.pem)');
  check('G2-6 updating is one step of the same budget, and the fields keep the focus', typed && nothing && after[0] > before && after[1] === 1 && back === before, { typed, nothing, before, after, back });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await sleep(150);
  check('G2-4 Escape closes rules dialog', !(await ev(has('budget-rules-dialog'))), {});
  check('G2-5 no console or runtime errors', errors.length === 0, { errors });
} finally {
  cdp.close();
  proc.kill();
}

const failed = results.filter((r) => !r.ok);
console.log(`\nbudget-rules-check (${mode}): ${results.length - failed.length}/${results.length} pass`);
process.exit(failed.length === 0 ? 0 : 1);
