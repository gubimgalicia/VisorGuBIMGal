// Browser E2E check for the scene session (docs/18): after a real reload the open models, where
// they are and the state of the viewer are as they were; another tab does not touch them, and
// clearing the session closes them for good.
// Usage: node session-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const ROAD = 'ifc4x3-infra-road.ifc';
const BUILDING = 'ifc4x3-building-structural.ifc';

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const { proc, wsUrl } = await launch({
  port: 9510 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9),
  profileDir: path.resolve(outDir, `profile-session-${mode}`)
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
  for (const t0 = Date.now(); Date.now() - t0 < timeout; await sleep(50)) {
    try {
      if (await ev(expr)) return;
    } catch {}
  }
  throw new Error('timeout ' + expr);
}
const STORES = `const { modelsStore } = await import('/src/ui/stores/modelsStore.ts');
  const { workspaceStore } = await import('/src/ui/stores/workspaceStore.ts');
  const { displayStore } = await import('/src/ui/stores/displayStore.ts');
  const { sectionStore } = await import('/src/ui/stores/sectionStore.ts');
  const { selectionStore } = await import('/src/ui/stores/selectionStore.ts');
  const { renderer } = await import('/src/infrastructure/composition.ts');`;
const run = (body) => ev(`(async () => { ${STORES} ${body} })()`);
const ready = (count) =>
  waitFor(`(async () => { ${STORES} const { models } = modelsStore.getState();
    return models.length === ${count} && models.every((m) => m.status === 'ready') && !workspaceStore.getState().isWorking; })()`);
const PAGE_UP = `!window.__oldPage && !!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`;

async function reload() {
  await ev(`window.__oldPage = true`);
  await cdp.send('Page.reload');
  await waitFor(PAGE_UP);
}
async function openModel(name, count) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][accept=".ifc"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.join(FIXTURES, name)] });
  await ready(count);
}
const state = () =>
  run(`const { models } = modelsStore.getState();
    const { displayRule, colorByMode } = displayStore.getState();
    const ui = workspaceStore.getState();
    const camera = renderer.getCameraPose();
    return {
      models: models.map((m) => [m.id, m.fileName, m.visible, m.georeference?.status, m.bounds.min, m.elementCount]),
      camera: [...camera.target, camera.distance, camera.azimuth, camera.elevation].map((v) => +v.toFixed(4)),
      displayRule, colorByMode, section: sectionStore.getState().section,
      selected: selectionStore.getState().selectedRef?.expressId, details: selectionStore.getState().selectedElement?.globalId,
      ui: [ui.leftTab, ui.rightTab, ui.activeDockTool, ui.showMinimap, ui.terrain, ui.terrainOpacity, ui.gisBase, ui.gisOverlays, ui.gisFolded]
    };`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const shot = async (name) => {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(path.join(outDir, `session-${mode}-${name}.png`), Buffer.from(data, 'base64'));
};

try {
  await cdp.send('Page.navigate', { url: base });
  await waitFor(PAGE_UP);
  await openModel(ROAD, 1);
  await openModel(BUILDING, 2);
  await run(`const { models } = modelsStore.getState();
    const building = models[1];
    const [expressId] = [...modelsStore.getElementBoxes(building.id).keys()].sort((a, b) => a - b);
    const { alignmentStore } = await import('/src/ui/stores/alignmentStore.ts');
    alignmentStore.loadLandXmlText('eje.xml', ${JSON.stringify(readLandXml())});
    renderer.fitToBounds(building.bounds);
    renderer.setCameraPose({ ...renderer.getCameraPose(), azimuth: 0.7, elevation: 0.4 });
    displayStore.hide({ by: 'class', type: 'IfcSlab' });
    displayStore.changeColorByMode('class');
    sectionStore.setSection((s) => ({ ...s, mode: 'plane', axis: 'z', position: building.bounds.max.z - 1 }));
    workspaceStore.setRightTab('qto');
    workspaceStore.toggleDockTool('section');
    document.querySelector('[data-testid="terrain-toggle"]').click();
    workspaceStore.setTerrainOpacity(60);
    workspaceStore.setGisBase('world-osm');
    workspaceStore.setGisOverlay('es-snczi-100', 50);
    selectionStore.setSelectedRef({ modelId: building.id, expressId });
    renderer.setSelection({ modelId: building.id, expressId });
    selectionStore.setSelectedElement(await window.__gubim_kernel__.getElementDetails({ modelId: building.id, expressId }));
    return true;`);
  await sleep(1200);
  const layer = await ev(`(() => {
    const l = document.querySelector('[data-testid="gis-layers"]');
    const row = l.querySelector('[data-layer="world-osm"]');
    const credit = row.querySelector('.gis-layer-credit');
    const hidden = credit.hidden;
    row.querySelector('button').click();
    return {
      shown: l.offsetParent !== null,
      on: l.querySelector('input[type=checkbox]').checked,
      groups: l.querySelectorAll('.gis-layer-group[open]').length,
      base: row.querySelector('input').checked,
      credit: hidden && !credit.hidden && credit.textContent.includes('OpenStreetMap')
    };
  })()`);
  check('S7 the 3D GIS button opens its layers in the side panel, each with its credits', layer.shown && layer.on && layer.groups === 3 && layer.base && layer.credit, layer);
  const folded = await ev(`(() => { const g = document.querySelector('.gis-layer-group[data-group="base"]'); g.querySelector('summary').click(); return !g.open; })()`);
  check('S8 a group of layers folds', folded, folded);
  const before = await state();
  await shot('before');

  await reload();
  await ready(2);
  await sleep(1200);
  const after = await state();
  await shot('after');
  check('S1 a reload leaves everything as it was', same(before, after), same(before, after) ? after.models.map((m) => m[1]) : { before, after });
  const axes = await run(`const { alignmentStore } = await import('/src/ui/stores/alignmentStore.ts');
    return alignmentStore.getState().entries.map((e) => e.fileName);`);
  check('S2 the LandXML alignment is back, once', axes.filter((name) => name === 'eje.xml').length === 1, axes);

  // The first model set the scene's coordinates; without it the other must not move.
  await run(`workspaceStore.setLeftTab('models'); return true;`);
  await ev(`[...document.querySelectorAll('.model-card')].find((c) => c.querySelector('.model-card-name').title === '${ROAD}')
    .querySelectorAll('.model-card-header button')[2].click(); true`);
  await ready(1);
  await sleep(800);
  await reload();
  await ready(1);
  const alone = await state();
  check('S3 closing the reference model moves nothing', same(alone.models[0][4], before.models[1][4]) && alone.models[0][3] === 'placed', alone.models);

  // Another tab at the same time starts empty, and leaves the first one's session alone.
  const second = await run(`const frame = document.createElement('iframe'); frame.src = location.href; frame.style.width = '1400px'; document.body.append(frame);
    await new Promise((r) => { frame.onload = r; });
    for (let i = 0; i < 200 && !frame.contentWindow.__gubim_dev__; i++) await new Promise((r) => setTimeout(r, 50));
    await new Promise((r) => setTimeout(r, 1500));
    const cards = frame.contentDocument.querySelectorAll('.model-card').length;
    const seen = frame.contentDocument.querySelector('[data-testid="tab-models"]').getAttribute('aria-selected') === 'true';
    const up = !!frame.contentWindow.__gubim_dev__;
    frame.remove();
    return { cards, up, seen };`);
  await reload();
  await ready(1);
  check('S4 a second tab does not take the session', second.up && second.seen && second.cards === 0, second);

  // The page before is still there for a moment, and the new one is busy for longer than what it waits for it.
  const slow = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `{
      const request = LockManager.prototype.request;
      LockManager.prototype.request = function (name, options, take) {
        if (name !== 'visor-gubim-scene') return request.apply(this, arguments);
        if (options.ifAvailable) return Promise.resolve(take(null));
        const asked = request.apply(this, arguments);
        window.__wasBusy = true;
        for (const end = performance.now() + 3600; performance.now() < end; );
        return asked;
      };
    }`
  });
  await reload();
  const back = await ready(1).then(() => true, () => false);
  check('S11 a slow start does not leave the session behind', back && (await ev('window.__wasBusy === true')), { back });
  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: slow.identifier });
  await reload();
  await ready(1);

  // The card's button works while the model is still on its way back.
  const { identifier } = await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `new MutationObserver((_, watch) => {
      const remove = document.querySelectorAll('.model-card[data-status="queued"] .model-card-header button')[2];
      if (remove) { watch.disconnect(); window.__removedQueued = true; remove.click(); }
    }).observe(document, { childList: true, subtree: true });`
  });
  await reload();
  await waitFor(`window.__removedQueued === true`);
  await sleep(2000);
  const gone = await run(`return [modelsStore.getState().models.length, renderer.getDebugStats().modelCount];`);
  check('S6 a model closed while it comes back stays closed', gone[0] === 0 && gone[1] === 0, gone);
  await cdp.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  await openModel(BUILDING, 1);
  await sleep(800);

  // A browser with no room for the views nor the issues.
  const seen = (id) => `!!document.querySelector('[data-testid="${id}"]')`;
  const addView = () => ev(`document.querySelector('.saved-view-add').click(); true`);
  const addTopic = (title) => ev(`(() => { const el = document.querySelector('.bcf-new-topic-title'); el.value = '${title}'; el.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.bcf-add-topic-btn').click(); return true; })()`);
  await run(`workspaceStore.setState({ activeDockTool: 'views', rightTab: 'bcf', rightDrawerOpen: true });`);
  await waitFor(`!!document.querySelector('.saved-view-add') && !!document.querySelector('.bcf-add-topic-btn')`);
  const quiet = !(await ev(seen('views-not-saved'))) && !(await ev(seen('bcf-not-saved')));
  await ev(`(() => { const put = (window.__put = IDBObjectStore.prototype.put); IDBObjectStore.prototype.put = function (value, key) {
    if (key === 'views' || key === 'bcf') throw new DOMException('full', 'QuotaExceededError'); return put.call(this, value, key); }; return true; })()`);
  await addView();
  await addTopic('Sin sitio');
  await waitFor(`${seen('views-not-saved')} && ${seen('bcf-not-saved')}`, 5000);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  const told = {};
  for (const locale of ['gl', 'en', 'es']) {
    await run(`workspaceStore.setLocale('${locale}');`);
    await sleep(100);
    told[locale] = await ev(`['views-not-saved', 'bcf-not-saved'].map((id) => { const el = document.querySelector('[data-testid="' + id + '"]'); const r = el.getBoundingClientRect(); return [el.textContent, r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width > 0]; })`);
  }
  await shot('not-saved-800');
  await cdp.send('Emulation.clearDeviceMetricsOverride');
  await ev(`IDBObjectStore.prototype.put = window.__put; true`);
  await addView();
  await addTopic('Con sitio');
  await waitFor(`!${seen('views-not-saved')} && !${seen('bcf-not-saved')}`, 5000);
  check('S9 views and issues that cannot be stored are told, in the three languages, until a save works',
    quiet && new Set(Object.values(told).flat().map(([text]) => text)).size === 6 && Object.values(told).flat().every(([, fits]) => fits), { quiet, told });

  // The same for the selection sets and the clash rules, each in its tab.
  const typeClearance = (value) => ev(`(() => { const el = document.querySelector('.clash-clearance-input'); el.value = '${value}'; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  const addSet = (name) => run(`const { selectionSetsStore } = await import('/src/ui/stores/selectionSetsStore.ts');
    selectionSetsStore.addSet({ name: '${name}', logic: 'all', criteria: [{ kind: 'class', value: 'IfcWall' }] }); return true;`);
  const kinds = {
    'clash-not-saved': { open: async () => { await run(`workspaceStore.setLeftTab('clash');`); await waitFor(`!!document.querySelector('.clash-clearance-input')`, 5000); }, change: (n) => typeClearance(20 + n) },
    'selset-not-saved': { open: async () => { await run(`workspaceStore.setLeftTab('search');`); await waitFor(seen('search-tab-sets'), 5000); await ev(`document.querySelector('[data-testid="search-tab-sets"]').click(); true`); }, change: (n) => addSet(`Muros ${n}`) }
  };
  const toldThere = {};
  for (const [id, { open, change }] of Object.entries(kinds)) {
    await open();
    const before = await ev(seen(id));
    await ev(`(() => { const put = (window.__put = IDBObjectStore.prototype.put); IDBObjectStore.prototype.put = function (value, key) {
      if (key === 'clash' || key === 'selectionSets') throw new DOMException('full', 'QuotaExceededError'); return put.call(this, value, key); }; return true; })()`);
    await change(1);
    await waitFor(seen(id), 5000);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 800, height: 600, deviceScaleFactor: 1, mobile: false });
    await sleep(300);
    const texts = [];
    let fits = true;
    for (const locale of ['gl', 'en', 'es']) {
      await run(`workspaceStore.setLocale('${locale}');`);
      await sleep(100);
      const [text, whole] = await ev(`(() => { const el = document.querySelector('[data-testid="${id}"]'); const r = el.getBoundingClientRect(); return [el.textContent, r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && r.width > 0]; })()`);
      texts.push(text);
      fits &&= whole;
    }
    await shot(`${id}-800`);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await ev(`IDBObjectStore.prototype.put = window.__put; true`);
    await change(2);
    await waitFor(`!${seen(id)}`, 5000);
    toldThere[id] = { before, texts, fits };
  }
  check('S10 selection sets and clash rules that cannot be stored are told too',
    Object.values(toldThere).every(({ before, texts, fits }) => !before && new Set(texts).size === 3 && fits), toldThere);

  await ev(`[...document.querySelectorAll('header button')].find((b) => /Acerca/.test(b.textContent))?.click(); true`);
  await waitFor(`!!document.querySelector('[data-testid="session-clear-btn"]')`, 5000);
  await ev(`document.querySelector('[data-testid="session-clear-btn"]').click(); true`);
  await sleep(800);
  const closed = await run(`return modelsStore.getState().models.length;`);
  await reload();
  await sleep(1000);
  const left = await run(`const { sessionPersistence } = await import('/src/infrastructure/storage/sessionDb.ts');
    return { models: modelsStore.getState().models.length, scene: await sessionPersistence.loadScene() };`);
  check('S5 clearing the session closes the models for good', closed === 0 && left.models === 0 && left.scene === null, { closed, left });
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('S0 no console errors', errors.length === 0, errors.slice(0, 5));
  const failed = results.filter((ok) => !ok).length;
  console.log(`\nsession ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}

function readLandXml() {
  return `<?xml version="1.0"?><LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Units><Metric linearUnit="meter"/></Units>
    <Alignments><Alignment name="Eje" length="100" staStart="0"><CoordGeom><Line length="100"><Start>0 0</Start><End>0 100</End></Line></CoordGeom></Alignment></Alignments></LandXML>`;
}
