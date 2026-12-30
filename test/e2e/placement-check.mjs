// Browser E2E check for placing each model by its own georeference (docs/17). The expected place
// comes from the two IfcMapConversion lines of the files, not from the app's code.
// Usage: node placement-check.mjs <gpu|gl2|none> <baseUrl> <outDir>
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, connect, sleep, applyMode, forgetSession } from './cdp.mjs';

const [mode = 'gpu', base = 'http://127.0.0.1:5173/', outDir = './out'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures');
const ROAD = 'ifc4x3-infra-road.ifc';
const BUILDING = 'ifc4x3-building-structural.ifc';

const conversion = (name) => {
  const text = readFileSync(path.join(FIXTURES, name), 'utf8');
  const [e, n, h, c, s] = /IFCMAPCONVERSION\(#\d+,#\d+,([^)]*)\)/.exec(text)[1].split(',').map(Number);
  return { e, n, h, c, s };
};
const road = conversion(ROAD);
const building = conversion(BUILDING);
/** The road is not rotated, so its coordinates are the map's less its origin. */
const expectedAt = ([x, y, z]) => [
  building.e - road.e + building.c * x - building.s * y,
  building.n - road.n + building.s * x + building.c * y,
  building.h - road.h + z
];
const near = (a, b, eps = 2e-3) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < eps);

const results = [];
const check = (id, ok, detail) => {
  results.push(!!ok);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${JSON.stringify(detail)}`);
};
const { proc, wsUrl } = await launch({
  port: 9490 + ({ gpu: 1, gl2: 2, none: 3 }[mode] ?? 9),
  profileDir: path.resolve(outDir, `profile-placement-${mode}`)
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
  const model = (name) => modelsStore.getState().models.find((m) => m.fileName === name);`;
const run = (body) => ev(`(async () => { ${STORES} ${body} })()`);

async function openPage() {
  await ev(`window.__oldPage = true`);
  await forgetSession(cdp.send, base);
  await cdp.send('Page.navigate', { url: base });
  await waitFor(`!window.__oldPage && !!window.__gubim_dev__ && !!document.querySelector('input[type=file][accept=".ifc"]')`);
}
async function openModel(name) {
  const { root } = await cdp.send('DOM.getDocument');
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file][accept=".ifc"]' });
  await cdp.send('DOM.setFileInputFiles', { nodeId, files: [path.join(FIXTURES, name)] });
  await waitFor(`(async () => { ${STORES} return model('${name}')?.status === 'ready' && !workspaceStore.getState().isWorking; })()`);
}
/** Where the model is, by what the renderer got, what the kernel answers and the box of the stream. */
const where = (name) =>
  run(`const m = model('${name}');
    const ids = [...modelsStore.getElementBoxes(m.id).keys()].sort((a, b) => a - b);
    const mesh = await window.__gubim_kernel__.elementMesh(m.id, ids[0]);
    const { min, max } = m.bounds;
    return { status: m.georeference.status, vertex: Array.from(mesh.positions.slice(0, 3)), min: [min.x, min.y, min.z],
      max: [max.x, max.y, max.z], toMap: m.coordinateReference.localToMap?.slice(12, 15), id: ids[0], modelId: m.id };`);
/** Flips the switch on the model's card, and waits until the models are loaded again. */
async function flip(name, status) {
  await run(`workspaceStore.setLeftTab('models'); return true;`);
  const box = `[...document.querySelectorAll('.model-card')].find((c) => c.querySelector('.model-card-name').title === '${name}')?.querySelector('[data-testid="georeference-enabled"]')`;
  await waitFor(`!!${box} && !${box}.disabled`);
  await ev(`${box}.click(); true`);
  await waitFor(`(async () => { ${STORES} return model('${name}').georeference.status === '${status}' && !workspaceStore.getState().isWorking; })()`);
}

try {
  await openPage();
  await openModel(BUILDING);
  const own = await where(BUILDING);
  check('G1 a model alone keeps its own coordinates', own.status === 'reference' && own.min[2] < -1, own);

  await openPage();
  await openModel(ROAD);
  await openModel(BUILDING);
  const placed = await where(BUILDING);
  check('G2 the second model lands where the IFC says', placed.status === 'placed' && near(placed.vertex, expectedAt(own.vertex)), { got: placed.vertex, expected: expectedAt(own.vertex) });
  check('G3 its underside meets the road', Math.abs(placed.min[2]) < 0.01, placed.min);
  check('G4 both share the road’s way to the map', near(placed.toMap, [road.e, road.n, road.h]), placed.toMap);

  const dxf = await run(`const m = model('${BUILDING}');
    const box = modelsStore.getElementBoxes(m.id).get(${placed.id});
    const { globalId } = await window.__gubim_kernel__.getElementDetails({ modelId: m.id, expressId: ${placed.id} });
    const at = [0, 1, 2].map((axis) => (box[axis] + box[axis + 3]) / 2);
    const out = await window.__gubim_kernel__.exportClashAlignmentDxf({ includeMasterGrid: false,
      modelIds: modelsStore.getState().models.map((x) => x.id),
      sections: [{ fileName: 's.dxf', modelId: model('${ROAD}').id, pkM: 0, pkLabel: '0+000', origin: at, normal: [1, 0, 0], depthM: 4,
        sMin: at[0] - 2, sMax: at[0] + 2, clashAIds: [${placed.id}], clashAGuids: [globalId], clashAModelIds: [m.id], clashBIds: [], clashPoints: [], alignmentPoint: at, annotations: [] }] });
    const text = new TextDecoder().decode(out.sections[0].dxfBytes);
    return { header: /GUBIM_META3/.test(text), placedModel: text.includes('GUBIM_PLACE model=' + m.id) };`);
  check('G5 the clash DXF records where the model was placed', dxf.header && dxf.placedModel, dxf);

  // Geometry is cached the second time a file is opened in one place, and replayed from the third.
  const rounds = [];
  for (let round = 0; round < 3; round++) {
    await flip(BUILDING, 'off');
    const off = await where(BUILDING);
    await flip(BUILDING, 'placed');
    const on = await where(BUILDING);
    rounds.push(near(off.vertex, own.vertex) && near(off.min, own.min) && near(on.vertex, placed.vertex) && near(on.min, placed.min) && near(on.max, placed.max));
  }
  check('G6 the switch never mixes cached geometry', rounds.every(Boolean), rounds);

  await flip(ROAD, 'off');
  const [roadOff, alone] = [await where(ROAD), await where(BUILDING)];
  check('G7 without the reference, the other model takes its place', alone.status === 'reference' && near(alone.min, own.min) && near(roadOff.toMap, [building.e, building.n, building.h]), { alone: alone.status, roadToMap: roadOff.toMap });

  // The button flies: it leaves from where the camera is, and pressing on the view stops it there.
  const flight = await run(`const R = window.__gubim_dev__.renderer;
    const pose = () => { const { target, distance } = R.getCameraPose(); return [...target, distance]; };
    const frame = () => new Promise(requestAnimationFrame);
    const m = model('${BUILDING}');
    const away = { target: [500, 500, 0], distance: 40, azimuth: 1, elevation: 0.5 };
    const button = [...document.querySelectorAll('.model-card')].find((c) => c.querySelector('.model-card-name').title === m.fileName).querySelector('.model-center-btn');
    const canvas = document.querySelector('canvas');
    const press = (type) => canvas.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, button: 0 }));
    R.setCameraPose(away);
    const start = pose();
    button.click();
    const leaving = pose();
    press('pointerdown'); press('pointercancel');
    for (let i = 0; i < 5; i++) await frame();
    const stopped = pose();
    button.click();
    const seen = [];
    for (const t0 = performance.now(); performance.now() - t0 < 20000; ) {
      await frame();
      seen.push(pose());
      if (seen.length > 3 && String(seen.at(-1)) !== String(start) && String(seen.at(-1)) === String(seen.at(-3))) break;
    }
    const { min, max } = m.bounds;
    return { start, leaving, stopped, end: pose(), frames: seen.length, middle: [(min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2] };`);
  check('G8 centring a model flies there, and a press stops it', near(flight.leaving, flight.start) && near(flight.stopped, flight.start) && near(flight.end.slice(0, 3), flight.middle), flight);
} catch (err) {
  check('HARNESS', false, String(err?.stack ?? err));
} finally {
  check('G0 no console errors', errors.length === 0, errors.slice(0, 5));
  const failed = results.filter((ok) => !ok).length;
  console.log(`\nplacement ${mode}: ${results.length - failed}/${results.length} pass`);
  process.exitCode = failed ? 1 : 0;
  cdp.close();
  proc.kill();
}
