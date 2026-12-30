// Unit tests for the scene session: the open models and the state of the viewer, kept and put back
// after a reload (docs/18). Each "page" is a new set of stores over the same storage.
// Run: node --experimental-strip-types test/t207-scene-session-test.mjs
import assert from 'node:assert/strict';
import { registerTsResolve } from '../scripts/lib/ts-resolve.mjs';

registerTsResolve();
const { createMemorySessionBackend, createSessionPersistence } = await import('../src/infrastructure/storage/sessionDb.ts');
const { createSceneSession } = await import('../src/ui/stores/sceneSession.ts');
const { createModelsStore } = await import('../src/ui/stores/modelsStore.ts');
const { createDisplayStore } = await import('../src/ui/stores/displayStore.ts');
const { createSectionStore } = await import('../src/ui/stores/sectionStore.ts');
const { createSelectionStore } = await import('../src/ui/stores/selectionStore.ts');
const { createAlignmentStore } = await import('../src/ui/stores/alignmentStore.ts');
const { createSchedule4dStore } = await import('../src/ui/stores/schedule4dStore.ts');

globalThis.window = new EventTarget();
globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
const marks = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: { getItem: (k) => marks.get(k) ?? null, setItem: (k, v) => marks.set(k, v), removeItem: (k) => marks.delete(k) }
});
// The lock is the browser's own: node would hold it across the pages of one test.
Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {} });

let passed = 0;
async function test(name, fn) {
  marks.clear();
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}
/** Node's structuredClone does not copy a File, as a browser's database does. */
function memoryBackend() {
  const inner = createMemorySessionBackend();
  const files = new Map();
  return {
    available: true,
    get: async (key) => files.get(key) ?? inner.get(key),
    put: async (key, value) => (value instanceof File ? void files.set(key, value) : inner.put(key, value)),
    delete: async (key) => (files.delete(key), inner.delete(key)),
    keys: async () => [...files.keys(), ...(await inner.keys())],
    clear: async () => (files.clear(), inner.clear())
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 380));
const at = (e) => ({ crsId: 'EPSG:25830', localToMap: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, e, 4000000, 0, 1] });
const CAMERA = { target: [1, 2, 3], distance: 40, azimuth: 0.5, elevation: 0.25, projection: 'perspective' };

/** A page whose files are placed by the number in their text. */
function page(backend, extra = {}) {
  const models = createModelsStore();
  const display = createDisplayStore();
  const section = createSectionStore();
  const selection = createSelectionStore();
  const alignments = createAlignmentStore();
  const schedule4d = createSchedule4dStore();
  let measurements = [];
  const listeners = new Set();
  const log = { loaded: [], camera: null, notKept: [] };
  const load = async (source, id) => {
    const text = new TextDecoder().decode(await source.arrayBuffer());
    log.loaded.push(source.name);
    models.setSource(id, source);
    const settings = models.getState().models.find((m) => m.id === id)?.georeference?.settings ?? { enabled: true };
    const previous = models.getState().models.find((m) => m.id === id);
    const placed = models.placeModel(id, at(Number(text)), settings);
    models.upsertModel({
      id, fileName: source.name, fileSize: source.size, status: 'ready', visible: previous?.visible ?? true,
      units: 'm', elementCount: 1, meshCount: 1, coordinateReference: placed.reference,
      georeference: { settings, status: placed.status, asksCrs: false }
    });
  };
  const session = createSceneSession({
    persistence: createSessionPersistence(backend),
    models, display, section, selection, alignments, schedule4d,
    measure: {
      getState: () => ({ measurements }),
      subscribe: (l) => (listeners.add(l), () => listeners.delete(l)),
      restore: (saved) => { measurements = saved; }
    },
    getCamera: () => log.camera,
    setCamera: (pose) => { log.camera = pose; },
    load,
    select: async (ref) => selection.setSelectedRef(ref),
    onNotKept: (name) => log.notKept.push(name),
    ...extra
  });
  const open = (name, e, id = name) => load(new File([String(e)], name), id);
  const measureOne = () => {
    measurements = [{ id: 7, kind: 'distance', points: [[0, 0, 0], [1, 0, 0]] }];
    for (const l of listeners) l();
  };
  return { session, models, display, section, selection, alignments, log, load, open, measureOne, measurements: () => measurements };
}
const names = (p) => p.models.getState().models.map((m) => m.fileName);
const model = (p, id) => p.models.getState().models.find((m) => m.id === id);

await test('a reload puts back the models, in order, and the state of the viewer', async () => {
  const backend = memoryBackend();
  const a = page(backend);
  assert.equal(await a.session.start(null, false), false);
  await a.open('uno.ifc', 1000);
  await a.open('dos.ifc', 1250);
  a.models.setModelVisibility('dos.ifc', false);
  a.display.hide({ by: 'class', type: 'IfcSlab' });
  a.display.changeColorByMode('storey');
  a.section.setSection((s) => ({ ...s, mode: 'plane', position: 2.5 }));
  a.selection.setSelectedRef({ modelId: 'uno.ifc', expressId: 42 });
  a.measureOne();
  a.log.camera = CAMERA;
  a.session.changed();
  await settled();
  a.session.stop();

  const b = page(backend);
  assert.equal(await b.session.start(null, false), true);
  assert.deepEqual(names(b), ['uno.ifc', 'dos.ifc']);
  assert.deepEqual(b.models.getState().models.map((m) => [m.status, m.visible]), [['ready', true], ['ready', false]]);
  assert.deepEqual(b.display.getState().displayRule, a.display.getState().displayRule);
  assert.equal(b.display.getState().colorByMode, 'storey');
  assert.deepEqual(b.section.getState().section, a.section.getState().section);
  assert.equal(b.selection.getState().selectedRef.expressId, 42);
  assert.deepEqual(b.measurements(), a.measurements());
  assert.deepEqual(b.log.camera, CAMERA);
  b.session.stop();
});

await test('models stay in place when the one that set the scene was closed', async () => {
  const backend = memoryBackend();
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('referencia.ifc', 1000);
  await a.open('otro.ifc', 1250);
  a.models.removeModel('referencia.ifc');
  await settled();
  a.session.stop();
  assert.deepEqual((await backend.keys()).filter((k) => k.startsWith('file:')), ['file:otro.ifc']);

  const b = page(backend);
  await b.session.start(null, false);
  assert.equal(model(b, 'otro.ifc').georeference.status, 'placed');
  assert.equal(model(b, 'otro.ifc').coordinateReference.localToMap[12], 1000);
  // Once that one is closed too, the next model starts a scene of its own.
  b.models.removeModel('otro.ifc');
  await b.open('nuevo.ifc', 9000);
  assert.equal(model(b, 'nuevo.ifc').coordinateReference.localToMap[12], 9000);
  b.session.stop();
});

await test('a link to another model leaves the saved scene alone until something is opened', async () => {
  const backend = memoryBackend();
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('mio.ifc', 1000);
  await settled();
  a.session.stop();

  const failed = page(backend);
  assert.equal(await failed.session.start('https://example.org/x.ifc', false), false);
  await settled();
  failed.session.stop();
  const again = page(backend);
  assert.equal(await again.session.start(null, false), true, 'a link that did not load loses nothing');
  again.session.stop();

  const linked = page(backend);
  await linked.session.start('https://example.org/x.ifc', false);
  await linked.open('x.ifc', 5);
  await settled();
  linked.session.stop();
  const reloaded = page(backend);
  assert.equal(await reloaded.session.start('https://example.org/x.ifc', false), true);
  assert.deepEqual(names(reloaded), ['x.ifc']);
  reloaded.session.stop();
});

await test('a restore that killed the tab is not repeated on its own', async () => {
  const backend = memoryBackend();
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('enorme.ifc', 1000);
  await settled();
  a.session.stop();

  marks.set('visor-gubim-restoring', '1');
  const b = page(backend);
  await b.session.start(null, false);
  assert.deepEqual(b.log.loaded, []);
  assert.equal(model(b, 'enorme.ifc').status, 'error');
  assert.ok(b.models.getSource('enorme.ifc'), 'it can be tried again by hand');
  await settled();
  b.session.stop();
  const c = page(backend);
  await c.session.start(null, false);
  assert.deepEqual(c.log.loaded, ['enorme.ifc']);
  c.session.stop();
});

await test('a model with no room is told once and does not break the rest', async () => {
  const inner = memoryBackend();
  const backend = {
    ...inner,
    put: async (key, value) => {
      if (key === 'file:grande.ifc') throw new DOMException('full', 'QuotaExceededError');
      await inner.put(key, value);
    }
  };
  const warn = console.warn;
  console.warn = () => {};
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('grande.ifc', 1000);
  await a.open('normal.ifc', 1250);
  await settled();
  a.models.setModelVisibility('normal.ifc', false);
  await settled();
  a.session.stop();
  console.warn = warn;
  assert.deepEqual(a.log.notKept, ['grande.ifc']);
  const b = page(backend);
  await b.session.start(null, false);
  assert.deepEqual(names(b), ['normal.ifc']);
  assert.equal(model(b, 'normal.ifc').coordinateReference.localToMap[12], 1000);
  b.session.stop();
});

await test('on the desktop the shell keeps the path and the page only an id', async () => {
  const backend = memoryBackend();
  const native = (name, nativeToken) => ({ name, size: 4, nativeToken, arrayBuffer: async () => new TextEncoder().encode('1000').buffer });
  const a = page(backend, { keepFile: async (s) => (s.nativeToken === 'f-1' ? 'g-9' : null) });
  await a.session.start(null, false);
  await a.load(native('obra.ifc', 'f-1'), 'm1');
  await settled();
  a.session.stop();
  assert.deepEqual(await backend.keys(), ['scene']);

  const away = page(backend, { openKept: async () => { throw new Error('no drive'); } });
  await away.session.start(null, false);
  assert.equal(model(away, 'm1').status, 'error');
  await settled();
  away.session.stop();

  const asked = [];
  const b = page(backend, { openKept: async (id) => (asked.push(id), native('obra.ifc', 'f-7')) });
  await b.session.start(null, false);
  assert.deepEqual(asked, ['g-9'], 'a file that was not there is asked for again');
  assert.equal(model(b, 'm1').status, 'ready');
  b.session.stop();
});

await test('forgetting closes the door until something is opened again', async () => {
  const backend = memoryBackend();
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('uno.ifc', 1000);
  await settled();
  a.models.removeModel('uno.ifc');
  await a.session.forget();
  await backend.clear();
  a.session.changed();
  await settled();
  assert.deepEqual(await backend.keys(), []);
  await a.open('dos.ifc', 1000);
  await settled();
  assert.deepEqual((await backend.keys()).sort(), ['file:dos.ifc', 'scene']);
  a.session.stop();
});

await test('a second model opened while the first file is still being stored is not lost', async () => {
  const inner = memoryBackend();
  let releaseFirst;
  let firstStarted;
  const firstWriting = new Promise((resolve) => { firstStarted = resolve; });
  const backend = {
    ...inner,
    put: async (key, value) => {
      if (key === 'file:uno.ifc') {
        firstStarted();
        await new Promise((resolve) => { releaseFirst = resolve; });
      }
      await inner.put(key, value);
    }
  };
  const a = page(backend);
  await a.session.start(null, false);
  await a.open('uno.ifc', 1000);
  // Wait for save() to start storing uno.ifc, then open dos.ifc before the write completes.
  await firstWriting;
  await a.open('dos.ifc', 1250);
  releaseFirst();
  await settled();
  await settled();
  a.session.stop();

  const b = page(backend);
  assert.equal(await b.session.start(null, false), true);
  assert.deepEqual(names(b), ['uno.ifc', 'dos.ifc']);
  b.session.stop();
});

console.log(`${passed} passed`);
