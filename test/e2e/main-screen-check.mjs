// The main screen: what everyday users need is in sight, with a name, in the three languages and in a small window.
// Usage: node main-screen-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });

const results = [];
const check = (id, ok, detail) => {
  results.push({ id, ok: !!ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};

const port = 9640 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9);
const { proc, wsUrl } = await launch({
  port,
  profileDir: path.resolve(outDir, `profile-main-${mode}`)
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
const size = (width, height) => cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
const shot = async (name) => writeFileSync(path.join(outDir, `main-${mode}-${name}.png`), Buffer.from((await cdp.send('Page.captureScreenshot')).data, 'base64'));
const open = async () => {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && ${has('bc3-file-input')}`);
  await sleep(300);
};
/** What is cut, out of the window or over something else in the bars. */
const wrong = () => ev(`(() => {
  const bad = [];
  for (const e of document.querySelectorAll('.app-header button, .brand, .header-areas, .header-actions, [data-testid="left-rail"] button, [data-testid="left-rail"] span, .panel-tabs button')) {
    const r = e.getBoundingClientRect();
    if (r.width < 2) continue;
    const name = e.dataset.testid || e.className || e.textContent;
    if (r.right > innerWidth + 1 || r.left < 0 || r.bottom > innerHeight) bad.push('out ' + name);
    if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline') bad.push('cut ' + name);
  }
  const box = (s) => document.querySelector(s).getBoundingClientRect();
  if (box('.brand').right > box('.header-areas').left || box('.header-areas').right > box('.header-actions').left) bad.push('the parts of the top bar overlap');
  return bad;
})()`);

try {
  await size(1366, 768);
  await open();

  await click(q('tab-props'));
  await click(q('open-budget'));
  await waitFor(has('budget-empty'));
  const afterBudget = await ev(`[document.querySelector('${q('tab-props')}').getAttribute('aria-selected'), document.querySelector('${q('open-budget')}').classList.contains('is-open')]`);
  await click(q('open-planner'));
  await waitFor(has('gantt-workspace'));
  const afterPlan = await ev(`['open-planner', 'open-budget'].map((id) => document.querySelector('[data-testid="' + id + '"]').classList.contains('is-open'))`);
  check('MS1 the budget and the planner are one press away, and say which is open', String(afterBudget) === 'true,true' && String(afterPlan) === 'true,false', { afterBudget, afterPlan });

  const start = await text('viewport-open-budget');
  check('MS2 with nothing open, the budget is one of the ways to start', /BC3/.test(start ?? ''), { start });

  const seen = {};
  for (const locale of ['es', 'gl', 'en']) {
    await ev(`import('/src/ui/stores/workspaceStore.ts').then(({ workspaceStore: w }) => { w.setLocale('${locale}'); return true; })`);
    for (const [w, h] of [[1920, 1080], [1366, 768], [1024, 700], [800, 600]]) {
      await size(w, h);
      await sleep(150);
      const bad = await wrong();
      const rows = await ev(`new Set([...document.querySelectorAll('.panel-tabs [role="tab"]')].map((e) => Math.round(e.getBoundingClientRect().top))).size`);
      if (bad.length || rows !== 2) seen[`${locale} ${w}`] = { bad, rows };
      if (locale === 'es') await shot(w);
    }
  }
  const names = await ev(`[...document.querySelectorAll('${q('left-rail')} [role="tab"]')].map((e) => e.querySelector('span').getBoundingClientRect().width > 10)`);
  check('MS3 every tab has its name whole, the everyday ones in one row and those of specialists in another', Object.keys(seen).length === 0 && names.length === 6 && names.every(Boolean), { seen, names });

  // Opened in a small window, the model keeps its place.
  await ev(`import('/src/ui/stores/workspaceStore.ts').then(({ workspaceStore: w }) => { w.setLocale('es'); return true; })`);
  await cdp.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'all' });
  await size(800, 600);
  await open();
  const room = await ev(`(() => { const r = (id) => document.querySelector('[data-testid="' + id + '"]').getBoundingClientRect(); return Math.round(r('sidebar-right').left - Math.max(r('sidebar-left').right, r('left-rail').right)); })()`);
  await shot('small-start');
  check('MS4 in a small window there is room for the model', room > 350, { room });

  check('MS5 no errors in the console', errors.length === 0, errors.slice(0, 5));
} catch (err) {
  await shot('failed').catch(() => {});
  check('HARNESS', false, { error: String(err), errors: errors.slice(0, 5) });
} finally {
  try { cdp.close(); } catch {}
  try { proc.kill(); } catch {}
}

process.exit(results.every((r) => r.ok) ? 0 : 1);
