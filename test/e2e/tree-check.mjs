// Browser E2E check for the long lists, the spatial tree, the IDS failures and the installation audit:
// every row can be reached and chosen, while only those near the visible part are in the page.
// Usage: node tree-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode, forgetSession } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// SimpleWall with elements without geometry added: many on its storey, and some on none. The kernel
// only lists products with a representation, so they share an empty one.
const ON_STOREY = 20_000;
const LOOSE = 130;
const FAILING = 1_000;
const BLOCKING = 300;
const ON_MAP = 1_000;
const FIRST = 100_001;
const source = readFileSync(path.join(REPO, 'public/samples/SimpleWall.ifc'), 'utf8');
const storey = /#(\d+)\s*=\s*IFCBUILDINGSTOREY\(/i.exec(source)[1];
const guid = (n) => `0Tree${String(n).padStart(17, '0')}`;
const [, wallPlacement, wallShape] = /IFCWALL\w*\((?:[^,]*,){5}\s*(#\d+)\s*,\s*(#\d+)/i.exec(source);
/** With `inWall`, the added elements have the shape and the place of the wall; with `apart`, only the shape, on the map. */
function writeModel(name, onStorey, loose, inWall = false, apart = false) {
  const added = ['#100000=IFCPRODUCTDEFINITIONSHAPE($,$,());'];
  const [place, shape] = inWall ? [wallPlacement, wallShape] : ['$', '#100000'];
  for (let i = 0; i < onStorey + loose; i++) {
    const placement = apart ? `#${200_002 + i * 3}` : place;
    if (apart) {
      const at = 200_000 + i * 3;
      added.push(`#${at}=IFCCARTESIANPOINT((${(i % 40) * 6000}.,${3000 + Math.floor(i / 40) * 3000}.,0.));`);
      added.push(`#${at + 1}=IFCAXIS2PLACEMENT3D(#${at},$,$);`, `#${at + 2}=IFCLOCALPLACEMENT(${wallPlacement},#${at + 1});`);
    }
    const label = i < onStorey ? `Storey wall ${i + 1}` : `Loose wall ${i - onStorey + 1}`;
    added.push(`#${FIRST + i}=IFCBUILDINGELEMENTPROXY('${guid(i)}',$,'${label}',$,$,${placement},${shape},$,$);`);
  }
  const refs = Array.from({ length: onStorey }, (_, i) => `#${FIRST + i}`).join(',');
  if (refs) added.push(`#${FIRST + onStorey + loose}=IFCRELCONTAINEDINSPATIALSTRUCTURE('${guid(999_999)}',$,$,$,(${refs}),#${storey});`);
  const end = source.lastIndexOf('ENDSEC;');
  const file = path.resolve(outDir, name);
  if (apart) {
    const context = /#(\d+)\s*=\s*IFCGEOMETRICREPRESENTATIONCONTEXT\(/i.exec(source)[1];
    added.push(`#300000=IFCPROJECTEDCRS('EPSG:25829',$,'ETRS89',$,'UTM','29N',$);`);
    added.push(`#300001=IFCMAPCONVERSION(#${context},#300000,537000.,4747000.,0.,1.,0.,1.);`);
  }
  const text = `${source.slice(0, end)}${added.join('\n')}\n${source.slice(end)}`;
  writeFileSync(file, apart ? text.replace(/FILE_SCHEMA\s*\(\('IFC2X3'\)\)/i, "FILE_SCHEMA(('IFC4'))") : text);
  return file;
}
const ifcPath = writeModel(`tree-${mode}.ifc`, ON_STOREY, LOOSE);
const failingPath = writeModel(`ids-${mode}.ifc`, 0, FAILING);
const blockedPath = writeModel(`audit-${mode}.ifc`, 0, BLOCKING, true);
const mapPath = writeModel(`map-${mode}.ifc`, 0, ON_MAP, true, true);
const required = (name) =>
  `<property dataType="IFCLABEL"><propertySet><simpleValue>Pset_X</simpleValue></propertySet><baseName><simpleValue>${name}</simpleValue></baseName></property>`;
const idsPath = path.resolve(outDir, `rules-${mode}.ids`);
writeFileSync(idsPath, `<ids><info><title>Rules</title></info><specifications><specification name="Proxies" ifcVersion="IFC2X3">
  <applicability><entity><name><simpleValue>IFCBUILDINGELEMENTPROXY</simpleValue></name></entity></applicability>
  <requirements>${required('One')}${required('Two')}</requirements></specification></specifications></ids>`);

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
/** What the user sees once `found` holds, or after a while if it never does: rows are drawn some time after a scroll. */
async function seenWhen(found, timeout = 10_000) {
  for (const t0 = Date.now(); ; await sleep(100)) {
    const rows = await seen();
    if (found(rows) || Date.now() - t0 > timeout) return rows;
  }
}

async function setFile(selector, file) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [file] });
}
async function openModel(file) {
  // Until the reload starts the old page still answers, and would take the file.
  await ev(`window.__oldPage = true`);
  await forgetSession(cdp.send, base);
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!window.__oldPage && !!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);
  await setFile('input[type=file][accept=".ifc"]', file);
  // Not by its card: the saved session may open on another tab.
  await waitFor(`(async () => (await import('/src/ui/stores/modelsStore.ts')).modelsStore.getState().models.some((m) => m.fileName === '${path.basename(file)}' && m.status === 'ready'))()`);
}

/** Down a whole list a bit at a time, as a user scrolls: no row may be missing or left blank. */
const walk = (inside, scroller, row, label) =>
  ev(`(async () => {
    const panel = document.querySelector('${inside}').closest('${scroller}');
    const wait = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 20))));
    const names = new Set(); let most = 0; let blank = 0;
    for (let last = -1; panel.scrollTop !== last; await wait()) {
      last = panel.scrollTop;
      const items = [...panel.querySelectorAll('${row}')];
      items.forEach((el) => names.add(${label}.textContent));
      most = Math.max(most, items.length);
      const view = panel.getBoundingClientRect();
      const list = panel.querySelector('[role=list]').getBoundingClientRect();
      const y = (view.top + view.bottom) / 2;
      if (y > list.top && y < list.bottom && !items.some((el) => { const b = el.getBoundingClientRect(); return b.top - 5 <= y && b.bottom + 5 >= y; })) blank++;
      panel.scrollTop += Math.min(350, panel.clientHeight - 40);
    }
    return { names: names.size, most, blank };
  })()`);

try {
  await openModel(ifcPath);
  await ev(`(async () => { (await import('/src/ui/stores/workspaceStore.ts')).workspaceStore.setLeftTab('tree'); return true; })()`);
  await waitFor(`!!document.querySelector('.panel-body span[title="tree-${mode}.ifc"]')`);
  await ev(`document.querySelector('.panel-body span[title="tree-${mode}.ifc"]').click(); true`);

  await waitFor(`${ROWS}.length > 0`, 5000);
  await scrollTo(1e9);
  const isLast = (rows) => !!rows.at(-1)?.includes(`Loose wall ${LOOSE}`);
  const loose = await seenWhen(isLast);
  check('T1 the last element outside every storey can be reached', isLast(loose), loose.slice(-2));

  // The arrow of the project hides what is in it, and only that.
  const project = async () => {
    await ev(`document.querySelector('.tree-project-row').click(); true`);
    await sleep(200);
    return ev(`({ storeys: document.querySelectorAll('.tree-spatial-row').length, loose: ${ROWS}.length > 0 })`);
  };
  const [closed, opened] = [await project(), await project()];
  check('T5 the arrow of the project closes and opens it', closed.storeys === 0 && closed.loose && opened.storeys > 0, { closed, opened });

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
    const isHere = (rows) => rows.some((text) => text.endsWith(`Storey wall ${n}`) || text.includes(`Storey wall ${n} `));
    places[n] = isHere(await seenWhen(isHere));
    most = Math.max(most, await drawn());
  }
  check('T2 every element of a storey has its row, and few are drawn at once', Object.values(places).every(Boolean) && most < 500, { places, most });

  await ev(`${ROWS}.find((r) => r.textContent.includes('Storey wall ${ON_STOREY}')).click(); true`);
  await waitFor(`(async () => (await import('/src/ui/stores/selectionStore.ts')).selectionStore.getState().selectedRef?.expressId === ${FIRST + ON_STOREY - 1})()`, 5000);
  check('T3 clicking the last one selects it', true, FIRST + ON_STOREY - 1);
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `tree-${mode}.png`), Buffer.from(data, 'base64'));

  await openModel(failingPath);
  await ev(`(async () => { (await import('/src/ui/stores/workspaceStore.ts')).workspaceStore.setRightTab('ids'); return true; })()`);
  await waitFor(`!!document.querySelector('.ids-file-input')`, 5000);
  await setFile('.ids-file-input', idsPath);
  await waitFor(`document.querySelectorAll('.ids-failure-item').length > 0`, 30000);
  const walked = await walk('.ids-panel', '.panel-body', '.ids-failure-item', 'el.firstElementChild.firstElementChild');
  check('T4 every failure of an IDS rule is listed, and few are drawn at once', walked.names === FAILING && walked.blank === 0 && walked.most < 400, walked);
  await ev(`[...document.querySelectorAll('.ids-failure-item')].at(-1).click(); true`);
  await waitFor(`(async () => (await import('/src/ui/stores/selectionStore.ts')).selectionStore.getState().selectedRef?.expressId === ${FIRST + FAILING - 1})()`, 5000);
  const ids = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `ids-${mode}.png`), Buffer.from(ids.data, 'base64'));

  // The wall is put in after everything that stands in its place: the audit must name all of it.
  await openModel(blockedPath);
  await ev(`(async () => {
    const { schedule4dStore } = await import('/src/ui/stores/schedule4dStore.ts');
    const step = (id, ifc_classes, start_date, end_date) => ({ id, name: id, phase: 'P', kind: 'construct', duration_days: 5, start_date, end_date, depends_on: [], lag_days: 0, ifc_guids: [], ifc_classes });
    schedule4dStore.setSchedule({ version: '1.0', project_name: 'Audit', start_date: '2026-01-05', default_method: 'precast', steps: [
      step('BEFORE', ['IfcBuildingElementProxy'], '2026-01-05', '2026-01-10'),
      step('WALL', ['IfcWall', 'IfcWallStandardCase'], '2026-01-12', '2026-01-17')
    ] }, { enable: true });
    (await import('/src/ui/stores/workspaceStore.ts')).workspaceStore.setRightTab('schedule4d');
    return true;
  })()`);
  await waitFor(`!!document.querySelector('[data-testid="s4d-subtab-checks"]')`, 5000);
  await ev(`document.querySelector('[data-testid="s4d-subtab-checks"]').click(); true`);
  await waitFor(`(() => { const b = document.querySelector('[data-testid="c4d-run-full-btn"]'); return !!b && !b.disabled; })()`, 5000);
  await ev(`document.querySelector('[data-testid="c4d-run-full-btn"]').click(); true`);
  await waitFor(`!!document.querySelector('.c4d-issue-card')`, 30000);
  const audit = await ev(`(async () => {
    const r = (await import('/src/ui/stores/schedule4dStore.ts')).schedule4dStore.getState().constructabilityReport;
    return { swept: new Set(r.issues.filter((i) => i.category === 'swept').map((i) => i.obstacleElement.name)).size, total: r.counts.total, ms: r.elapsedMs, kernel: r.usedKernelNarrowPhase };
  })()`);
  // Another list in the same place: it may not go blank until the browser says what is visible.
  const kept = await ev(`(() => { [...document.querySelectorAll('.c4d-filter-row button')].find((b) => b.textContent.includes('(${BLOCKING})')).click(); return document.querySelectorAll('.c4d-issue-card').length; })()`);
  const issues = await walk('.c4d-issue-card', '.c4d-issues-list', '.c4d-issue-card', "el.querySelector('.c4d-issue-sub')");
  check('T6 the audit lists every obstacle in the way, and few are drawn at once', kept > 0 && audit.kernel && audit.swept === BLOCKING && issues.names === BLOCKING && issues.blank === 0 && issues.most < 250, { kept, audit, issues });
  const list = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `audit-${mode}.png`), Buffer.from(list.data, 'base64'));

  // Many walls apart, over 3000 lines. Without its short sides, the outline of a wall is in two pieces.
  await openModel(mapPath);
  await ev(`(async () => { (await import('/src/ui/stores/workspaceStore.ts')).workspaceStore.setGisExpanded(true); return true; })()`);
  await waitFor(`(document.querySelector('.gis-model-contour-line')?.getAttribute('d') ?? '').length > 10`, 30000);
  const lines = await ev(`(() => { const d = document.querySelector('.gis-model-contour-line').getAttribute('d'); return { pieces: d.split('M').length - 1, badge: !!document.querySelector('[data-testid="gis-detail-badge"]') }; })()`);
  check('T7 the map draws the whole outline of every wall', lines.pieces >= ON_MAP && lines.pieces < ON_MAP * 1.1 && !lines.badge, lines);
  const map = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `map-${mode}.png`), Buffer.from(map.data, 'base64'));
} catch (err) {
  check('HARNESS', false, String(err));
}
check('T0 console errors', errors.length === 0, errors.slice(0, 5));
// The browser may close before it answers: never wait on that reply for long.
await Promise.race([cdp.send('Browser.close').catch(() => {}), sleep(2000)]);
try { proc.kill(); } catch {}
console.log(`\n${mode}: ${results.filter(Boolean).length}/${results.length} pass`);
process.exit(results.every(Boolean) ? 0 : 1);
