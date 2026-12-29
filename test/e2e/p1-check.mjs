// Browser E2E check for P1: IndexedDB session persistence across real page reloads.
// Verifies saved 3D views, BCF topics + PNG viewpoint snapshots, clash rules + K1 threshold,
// UI layout preferences, and clearing local session data via the About modal.
// Usage: node p1-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODEL = path.resolve(REPO, 'public/samples/SimpleWall.ifc');

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9400 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-p1-${mode}`)
});
const cdp = await connect(wsUrl);
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => {
  errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text);
});
cdp.on('Log.entryAdded', (p) => {
  const e = p.entry;
  if (e.level !== 'error' && e.level !== 'warning') return;
  let local = true;
  try {
    const h = new URL(e.url ?? '').hostname;
    local = !h || h === '127.0.0.1' || h === 'localhost';
  } catch {}
  if (e.source === 'network' && (!local || /favicon\.ico$/.test(e.url ?? ''))) return;
  if (e.level === 'warning' && /GL Driver Message \([^,]*, Performance,/.test(e.text)) return;
  errors.push(`log ${e.level}: ${e.text.slice(0, 300)}${e.url ? ' ' + e.url : ''}`);
});
await cdp.send('Log.enable');
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);

const ev = cdp.evaluate;
async function waitFor(expr, timeout = 45000) {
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
const frames = (n = 3) =>
  ev(
    `new Promise((res) => { let i = 0; const f = () => (++i >= ${n} ? res(true) : requestAnimationFrame(f)); requestAnimationFrame(f); })`
  );

async function openModel() {
  await waitFor(
    `!!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!window.__gubim_dev__.activeRenderer && !!document.querySelector('input[type=file][accept=".ifc"]')`
  );
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type=file][accept=".ifc"]'
  });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [MODEL] });
  await modelDrawn();
}

async function modelDrawn() {
  await waitFor(
    `(() => { const s = window.__gubim_dev__?.renderer?.getDebugStats?.(); return !!s && s.modelCount === 1 && s.batchCount > 0; })()`
  );
  await frames(4);
}

async function hardReload() {
  await ev(`window.__p1_before_reload = true; true`);
  await cdp.send('Page.reload', { ignoreCache: true });
  await waitFor(
    `!window.__p1_before_reload && !!window.__gubim_dev__ && !!window.__gubim_kernel__ && !!window.__gubim_dev__.activeRenderer`
  );
  await sleep(350);
}

const setInput = (sel, val) =>
  ev(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(val)});
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  })()`);

try {
  // 1. Open app, create saved view, BCF topic with snapshot, clash rules + K1 threshold, and layout state
  await cdp.send('Page.navigate', { url: base });
  await openModel();

  // Save a 3D view
  await ev(`document.querySelector('[data-testid="dock-views"]').click(); true`);
  await frames(2);
  await setInput('.saved-views-bar input', 'Vista P1');
  await ev(`document.querySelector('.saved-view-add').click(); true`);
  await frames(2);
  const savedBefore = await ev(`[...document.querySelectorAll('.saved-view-apply')].map(b => b.textContent.trim())`);

  // Create a BCF topic and capture a viewpoint snapshot
  await ev(`document.querySelector('[data-testid="tab-bcf"]').click(); true`);
  await waitFor(`!!document.querySelector('.bcf-new-topic-title')`, 5000);
  await setInput('.bcf-new-topic-title', 'Incidencia P1');
  await ev(`document.querySelector('.bcf-add-topic-btn').click(); true`);
  await frames(2);
  await ev(`document.querySelector('.bcf-topic-card').click(); true`);
  await frames(2);
  await ev(`document.querySelector('.bcf-capture-viewpoint-btn').click(); true`);
  await waitFor(`!!document.querySelector('.bcf-viewpoint-thumb')`, 8000);

  // Set clash clearance (25 mm) and K1 penetration threshold (15 mm)
  await ev(`document.querySelector('[data-testid="tab-clash"]').click(); true`);
  await waitFor(`!!document.querySelector('[data-testid="clash-ignore-below"]')`, 5000);
  await setInput('.clash-form input[type="number"]', '25');
  await setInput('[data-testid="clash-ignore-below"]', '15');

  // Allow debounced IndexedDB writes to flush cleanly
  await sleep(400);

  check('P1a created view, BCF topic+snapshot, and clash K1 threshold before reload', savedBefore.includes('Vista P1'), {
    savedBefore
  });

  // 2. Reload the page in the same profile and verify IndexedDB hydration; the model comes back too
  await hardReload();
  await modelDrawn();

  // Check layout tabs restored (leftTab: clash, rightTab: bcf)
  const restoredTabs = await ev(`({
    leftClashActive: document.querySelector('[data-testid="tab-clash"]')?.getAttribute('aria-selected'),
    rightBcfActive: document.querySelector('[data-testid="tab-bcf"]')?.getAttribute('aria-selected'),
    bcfTitle: document.querySelector('.bcf-topic-title')?.textContent?.trim() ?? '',
    bcfThumb: document.querySelector('.bcf-viewpoint-thumb')?.getAttribute('src')?.startsWith('data:image/png') ?? false,
    clashIgnoreBelow: document.querySelector('[data-testid="clash-ignore-below"]')?.value ?? '',
    clashClearance: document.querySelector('.clash-form input[type="number"]')?.value ?? ''
  })`);

  // The Views dock was left open, and comes back open with the saved view
  await frames(2);
  const restoredViews = await ev(`[...document.querySelectorAll('.saved-view-apply')].map(b => b.textContent.trim())`);

  check(
    'P1b reload restores saved view, BCF topic+PNG snapshot, clash K1 threshold, and active tabs',
    restoredViews.includes('Vista P1') &&
      restoredTabs.leftClashActive === 'true' &&
      restoredTabs.rightBcfActive === 'true' &&
      restoredTabs.bcfTitle === 'Incidencia P1' &&
      restoredTabs.bcfThumb === true &&
      restoredTabs.clashIgnoreBelow === '15' &&
      restoredTabs.clashClearance === '25',
    { restoredViews, restoredTabs }
  );

  // 3. Clear persisted session via About modal and verify clean reset after another reload
  await ev(`[...document.querySelectorAll('header button')].find((b) => /Acerca/.test(b.textContent))?.click(); true`);
  await waitFor(`!!document.querySelector('[data-testid="session-clear-btn"]')`, 5000);
  const summaryBeforeClear = await ev(`document.querySelector('[data-testid="session-summary"]')?.textContent ?? ''`);
  await ev(`document.querySelector('[data-testid="session-clear-btn"]').click(); true`);
  await sleep(300);

  await hardReload();
  await openModel();

  await ev(`document.querySelector('[data-testid="dock-views"]').click(); true`);
  await frames(2);
  const viewsAfterClear = await ev(`document.querySelectorAll('.saved-view-apply').length`);
  await ev(`document.querySelector('[data-testid="tab-bcf"]').click(); true`);
  await frames(2);
  const bcfAfterClear = await ev(`document.querySelectorAll('.bcf-topic-card').length`);
  await ev(`document.querySelector('[data-testid="tab-clash"]').click(); true`);
  await frames(2);
  const k1AfterClear = await ev(`document.querySelector('[data-testid="clash-ignore-below"]')?.value ?? ''`);

  check(
    'P1c clearing session via About modal wipes IndexedDB and resets views, BCF, and K1 threshold',
    /1 vistas.*1 incidencias BCF/.test(summaryBeforeClear) &&
      viewsAfterClear === 0 &&
      bcfAfterClear === 0 &&
      k1AfterClear === '0',
    { summaryBeforeClear, viewsAfterClear, bcfAfterClear, k1AfterClear }
  );
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('P1d no console errors', errors.length === 0, errors.slice(0, 5));
  const failed = results.filter((r) => !r.ok).length;
  console.log(`p1 ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}
