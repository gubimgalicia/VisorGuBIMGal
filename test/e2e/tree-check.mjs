// Browser E2E check for the spatial tree with many elements: all of them can be reached and chosen,
// while only those near the visible part are in the page.
// Usage: node tree-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// SimpleWall with elements without geometry added: many on its storey, and some on none. The kernel
// only lists products with a representation, so they share an empty one.
const ON_STOREY = 20_000;
const LOOSE = 130;
const FIRST = 100_001;
const source = readFileSync(path.join(REPO, 'public/samples/SimpleWall.ifc'), 'utf8');
const storey = /#(\d+)\s*=\s*IFCBUILDINGSTOREY\(/i.exec(source)[1];
const guid = (n) => `0Tree${String(n).padStart(17, '0')}`;
const added = ['#100000=IFCPRODUCTDEFINITIONSHAPE($,$,());'];
for (let i = 0; i < ON_STOREY + LOOSE; i++) {
  const name = i < ON_STOREY ? `Storey wall ${i + 1}` : `Loose wall ${i - ON_STOREY + 1}`;
  added.push(`#${FIRST + i}=IFCBUILDINGELEMENTPROXY('${guid(i)}',$,'${name}',$,$,$,#100000,$,$);`);
}
const refs = Array.from({ length: ON_STOREY }, (_, i) => `#${FIRST + i}`).join(',');
added.push(`#${FIRST + ON_STOREY + LOOSE}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(999_999)}',$,$,$,(${refs}),#${storey});`);
const end = source.lastIndexOf('ENDSEC;');
const ifcPath = path.join(outDir, `tree-${mode}.ifc`);
writeFileSync(ifcPath, `${source.slice(0, end)}${added.join('\n')}\n${source.slice(end)}`);

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const { proc, wsUrl } = await launch({
  port: 9470 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9),
  profileDir: path.resolve(outDir, `profile-tree-${mode}`)
});
const cdp = await connect(wsUrl);
const ev = cdp.evaluate;
const errors = [];
cdp.on('Runtime.consoleAPICalled', (p) => {
  if (p.type === 'error') errors.push(p.args.map((a) => a.value ?? a.description).join(' '));
});
cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description ?? p.exceptionDetails?.text));
await cdp.send('Runtime.enable');
await cdp.send('Page.enable');
await applyMode(cdp.send, mode);
async function waitFor(expr, timeout = 45000) {
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(100)) {
    try {
      if (await ev(expr)) return;
    } catch {}
  }
  throw new Error('timeout ' + expr);
}
const ROWS = `[...document.querySelectorAll('[data-testid="tree-element"]')]`;
const scrollTo = (top) => ev(`document.querySelector('[data-testid="sidebar-left"] .panel-body').scrollTop = ${top}; true`);
/** Rows whose middle is inside the panel: what the user sees. */
const seen = () =>
  ev(`(() => { const p = document.querySelector('[data-testid="sidebar-left"] .panel-body').getBoundingClientRect();
    return ${ROWS}.filter((r) => { const b = r.getBoundingClientRect(); const y = b.y + b.height / 2; return y > p.top && y < p.bottom; }).map((r) => r.textContent); })()`);
const drawn = () => ev(`${ROWS}.length`);

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][accept=".ifc"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.resolve(ifcPath)] });
  await waitFor(`document.querySelectorAll('.model-card[data-status="ready"]').length === 1`);
  await ev(`(async () => { (await import('/src/ui/stores/workspaceStore.ts')).workspaceStore.setLeftTab('tree'); return true; })()`);
  await waitFor(`!!document.querySelector('.panel-body span[title="tree-${mode}.ifc"]')`);
  await ev(`document.querySelector('.panel-body span[title="tree-${mode}.ifc"]').click(); true`);

  await waitFor(`${ROWS}.length > 0`, 5000);
  await scrollTo(1e9);
  await sleep(300);
  const loose = await seen();
  check('T1 the last element outside every storey can be reached', loose.at(-1)?.includes(`Loose wall ${LOOSE}`), loose.slice(-2));

  // Open everything down to the storey.
  await scrollTo(0);
  for (let i = 0; i < 6 && !(await ev(`document.body.textContent.includes('Storey wall')`)); i++) {
    await ev(`[...document.querySelectorAll('.tree-spatial-row')].at(-1).click(); true`);
    await sleep(300);
  }
  const top = await ev(`(() => { const p = document.querySelector('[data-testid="sidebar-left"] .panel-body');
    const first = ${ROWS}.find((r) => r.textContent.includes('Storey wall 1')).getBoundingClientRect(); return first.y - p.getBoundingClientRect().y + p.scrollTop; })()`);
  const places = {};
  let most = 0;
  for (const n of [1, 51, 10_000, ON_STOREY]) {
    await scrollTo(top + (n - 1) * 22 - 100);
    await sleep(300);
    places[n] = (await seen()).some((text) => text.endsWith(`Storey wall ${n}`) || text.includes(`Storey wall ${n} `));
    most = Math.max(most, await drawn());
  }
  check('T2 every element of a storey has its row, and few are drawn at once', Object.values(places).every(Boolean) && most < 500, { places, most });

  await ev(`${ROWS}.find((r) => r.textContent.includes('Storey wall ${ON_STOREY}')).click(); true`);
  await waitFor(`(async () => (await import('/src/ui/stores/selectionStore.ts')).selectionStore.getState().selectedRef?.expressId === ${FIRST + ON_STOREY - 1})()`, 5000);
  check('T3 clicking the last one selects it', true, FIRST + ON_STOREY - 1);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `tree-${mode}.png`), Buffer.from(data, 'base64'));
} catch (err) {
  check('HARNESS', false, String(err));
}
check('T0 console errors', errors.length === 0, errors.slice(0, 5));
// The browser may close before it answers: never wait on that reply for long.
await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
try { proc.kill(); } catch {}
console.log(`\n${mode}: ${results.filter(Boolean).length}/${results.length} pass`);
process.exit(results.every(Boolean) ? 0 : 1);
