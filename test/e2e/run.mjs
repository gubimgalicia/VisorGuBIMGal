// Runs the browser suites against a Vite dev server it starts itself.
// E2E_MODES: comma-separated backends (default gpu,gl2,none). E2E_SUITES: tc,e2e,glb (default all).
// E2E_OUT: output folder, outside the repo (default <tmp>/gubim-e2e). Exit code 1 if any suite fails.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, launch } from './cdp.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const PORT = Number(process.env.E2E_PORT ?? 5173);
const BASE = `http://127.0.0.1:${PORT}/`;
const OUT = process.env.E2E_OUT ?? path.join(os.tmpdir(), 'gubim-e2e');
const MODES = (process.env.E2E_MODES ?? 'gpu,gl2,none').split(',').map((m) => m.trim()).filter(Boolean);
const SUITES = { tc: 'tc.mjs', e2e: 'e2e.mjs', glb: 'glb-check.mjs', fmt: 'formats-check.mjs', inst: 'instances-check.mjs', edge: 'edges-check.mjs', walk: 'walk-check.mjs', compare: 'compare-check.mjs', f5: 'f5-check.mjs', k1: 'k1-check.mjs', a11y: 'a11y-check.mjs', p1: 'p1-check.mjs', l1l2: 'l1-l2-check.mjs', bridges: 'bridges-check.mjs', gantt: 'gantt-check.mjs', tree: 'tree-check.mjs', update: 'update-check.mjs', place: 'placement-check.mjs', session: 'session-check.mjs', budget: 'budget-check.mjs', tabs: 'budget-tabs-check.mjs', window: 'budget-window-check.mjs', edit: 'budget-edit-check.mjs', reports: 'budget-reports-check.mjs', rules: 'budget-rules-check.mjs', closing: 'budget-closing-check.mjs', banks: 'budget-banks-check.mjs', route: 'budget-route-check.mjs', costs: 'budget-costs-check.mjs', lines: 'budget-lines-check.mjs', bcompare: 'budget-compare-check.mjs', sheetimport: 'budget-spreadsheet-import-check.mjs', rtemplates: 'budget-report-templates-check.mjs', joint: 'budget-joint-check.mjs', prices: 'budget-prices-check.mjs', decimals: 'budget-decimals-check.mjs', orders: 'budget-orders-check.mjs', offers: 'budget-offers-check.mjs', attachments: 'budget-attachments-check.mjs', joint2: 'budget-joint2-check.mjs', purchases: 'budget-purchases-check.mjs', parametric: 'budget-parametric-check.mjs', planmeasure: 'budget-plan-measure-check.mjs', specs: 'budget-specs-check.mjs', joint3: 'budget-joint3-check.mjs', results: 'budget-results-check.mjs', cash: 'budget-cash-check.mjs', accounting: 'budget-accounting-check.mjs', waste: 'budget-waste-check.mjs', carbon: 'budget-carbon-check.mjs', quality: 'budget-quality-check.mjs', joint4: 'budget-joint4-check.mjs', safety: 'budget-safety-check.mjs', maintenance: 'budget-maintenance-check.mjs', assistant: 'budget-assistant-check.mjs', revision: 'budget-revision-check.mjs', joint5: 'budget-joint5-check.mjs', main: 'main-screen-check.mjs' };
const chosen = (process.env.E2E_SUITES ?? 'tc,e2e,glb,fmt,inst,edge,walk,compare,f5,k1,a11y,p1,l1l2,bridges,gantt,tree,update,place,session,budget,tabs,window,edit,reports,rules,closing,banks,route,costs,lines,bcompare,sheetimport,rtemplates,joint,prices,decimals,orders,offers,attachments,joint2,purchases,parametric,planmeasure,specs,joint3,results,cash,accounting,waste,carbon,quality,joint4,safety,maintenance,assistant,revision,joint5,main').split(',').map((s) => s.trim()).filter(Boolean);
if (path.resolve(OUT).startsWith(REPO)) throw new Error('E2E_OUT must be outside the repo: Chrome profiles there crash the Vite watcher');
mkdirSync(OUT, { recursive: true });

try { await fetch(BASE); console.error(`Port ${PORT} is already in use: stop that server or set E2E_PORT`); process.exit(1); } catch {}
const vite = spawn(process.execPath, [path.join(REPO, 'node_modules/vite/bin/vite.js'), '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'], { cwd: REPO, stdio: ['ignore', 'pipe', 'inherit'] });
let viteExited = false;
vite.on('exit', () => { viteExited = true; });
const stop = () => { try { vite.kill(); } catch {} };
process.on('exit', stop);

let up = false;
for (let i = 0; i < 300 && !up && !viteExited; i++) {
  try { up = (await fetch(BASE)).ok; } catch {}
  if (!up) await new Promise((r) => setTimeout(r, 200));
}
if (!up) { console.error('Vite did not start'); process.exit(1); }

// Vite compiles the page on its first load, which can take longer than the 30 s a suite waits for it.
// Without this, the first suite after a cold start fails, whichever it is.
async function warmUp() {
  const started = Date.now();
  // Any free port: several runs, each with its own E2E_PORT, may start at the same time.
  const port = await new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject);
    probe.listen(0, '127.0.0.1', () => { const free = probe.address().port; probe.close(() => resolve(free)); });
  });
  const { proc, wsUrl } = await launch({ port, profileDir: path.resolve(OUT, 'profile-warm-up') });
  const exited = new Promise((resolve) => proc.once('exit', resolve));
  const page = await connect(wsUrl);
  let ready = false;
  try {
    await page.send('Page.enable');
    await page.send('Page.navigate', { url: BASE });
    while (!ready && Date.now() - started < 180_000) {
      try { ready = await page.evaluate('!!window.__gubim_dev__'); } catch {}
      if (!ready) await new Promise((r) => setTimeout(r, 200));
    }
  } finally {
    page.close();
    proc.kill();
    await exited;
  }
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  // The suites still run: they say better what is wrong.
  console.log(ready ? `Page loaded once in ${seconds} s` : `The page did not load in ${seconds} s`);
}
await warmUp();

const run = (script, mode) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(HERE, script), mode, BASE, OUT], { stdio: 'inherit' });
  child.on('exit', (code) => resolve(code ?? 1));
});

const summary = [];
for (const mode of MODES) {
  for (const suite of chosen) {
    if (!SUITES[suite]) throw new Error(`unknown suite ${suite}`);
    console.log(`\n=== ${suite} on ${mode} ===`);
    const code = await run(SUITES[suite], mode);
    summary.push({ suite, mode, ok: code === 0 });
  }
}
stop();
console.log('\nSummary');
for (const s of summary) console.log(`${s.ok ? 'PASS' : 'FAIL'} ${s.suite} ${s.mode}`);
console.log(`Output: ${OUT}`);
process.exit(summary.every((s) => s.ok) ? 0 : 1);
