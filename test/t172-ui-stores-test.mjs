// T-172 (U0): Framework-agnostic UI store unit tests, tokens.css contract, and hexagonal checks.
// Usage: node --experimental-strip-types test/t172-ui-stores-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Resolve extensionless relative imports and directory imports under Node ESM.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) {
            return nextResolve(pathToFileURL(candidate).href, context);
          }
        }
      }
      throw err;
    }
  }
});

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { createStore } = await import('../src/ui/stores/createStore.ts');
const { createWorkspaceStore, clampGisHeightToViewport } = await import(
  '../src/ui/stores/workspaceStore.ts'
);
const { createModelsStore } = await import('../src/ui/stores/modelsStore.ts');
const { createSelectionStore } = await import('../src/ui/stores/selectionStore.ts');
const { createDisplayStore } = await import('../src/ui/stores/displayStore.ts');
const { createSectionStore } = await import('../src/ui/stores/sectionStore.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test('createStore notifies subscribers and skips no-op identity and shallow-equal partial updates', () => {
  const store = createStore(() => ({ count: 0, label: 'a' }));
  const seen = [];
  const stop = store.subscribe((s) => seen.push(s.count));

  store.setState({ count: 0 }); // shallow-equal partial -> no notification
  store.setState({ count: 1 });
  store.setState({ count: 1, label: 'a' }); // still unchanged -> no notification
  store.setState((prev) => prev); // identity -> no notification
  store.setState((prev) => ({ ...prev, count: prev.count + 2 }));
  store.reset();
  stop();
  store.setState({ count: 99 });

  assert.deepEqual(seen, [1, 3, 0]);
  assert.equal(store.getState().count, 99);
});

test('selectionStore.setHoveredRef deduplicates repeated null and identical ElementRef updates', () => {
  const ss = createSelectionStore();
  let calls = 0;
  ss.subscribe(() => {
    calls += 1;
  });

  // Detached method reference (as passed directly to React props / useEffect deps)
  const { setHoveredRef } = ss;
  setHoveredRef(null);
  setHoveredRef({ modelId: 'm1', expressId: 10 });
  setHoveredRef({ modelId: 'm1', expressId: 10 });
  setHoveredRef({ modelId: 'm1', expressId: 11 });
  setHoveredRef(null);
  setHoveredRef(null);

  assert.equal(calls, 3);
});

test('workspaceStore manages rail toggle, drawer width clamping, dock popover, and walkStorey', () => {
  const ws = createWorkspaceStore();
  assert.equal(ws.getState().leftTab, 'models');
  assert.equal(ws.getState().leftDrawerOpen, true);

  // Clicking active rail tab collapses left drawer; clicking another opens it.
  ws.toggleLeftRailTab('models');
  assert.equal(ws.getState().leftDrawerOpen, false);
  ws.toggleLeftRailTab('tree');
  assert.equal(ws.getState().leftTab, 'tree');
  assert.equal(ws.getState().leftDrawerOpen, true);

  // Drawer width & GIS height clamping
  ws.setLeftDrawerWidth(100);
  assert.equal(ws.getState().leftDrawerWidth, 240);
  ws.setRightDrawerWidth(999);
  assert.equal(ws.getState().rightDrawerWidth, 440);
  ws.setGisHeight(50);
  assert.equal(ws.getState().gisHeight, 140);
  ws.setGisHeight(520);
  assert.equal(ws.getState().gisHeight, 520);
  ws.setGisHeight(5000);
  assert.equal(ws.getState().gisHeight, 1200);

  // GIS height against the centre area: the 3D view keeps 100 px, a short area gets a smaller
  // limit (53f04a5 allowed 800 px there), the map keeps its 140 px minimum.
  assert.equal(clampGisHeightToViewport(500, 700), 500);
  assert.equal(clampGisHeightToViewport(900, 700), 600);
  assert.equal(clampGisHeightToViewport(800, 200), 140);
  assert.equal(clampGisHeightToViewport(800, 240), 140);
  assert.equal(clampGisHeightToViewport(50, 700), 140);
  assert.equal(clampGisHeightToViewport(900, 0), 900); // not laid out yet: store limits only
  assert.equal(clampGisHeightToViewport(5000, 0), 1200);
  assert.equal(clampGisHeightToViewport(Number.NaN, 700), 260);

  // Single active dock tool toggles cleanly
  ws.toggleDockTool('section');
  assert.equal(ws.getState().activeDockTool, 'section');
  ws.toggleDockTool('measure');
  assert.equal(ws.getState().activeDockTool, 'measure');
  ws.toggleDockTool('measure');
  assert.equal(ws.getState().activeDockTool, null);

  // Walking a storey opens the minimap automatically
  assert.equal(ws.getState().showMinimap, false);
  ws.setWalkStorey({ name: 'Planta 1', level: 3.2 });
  assert.equal(ws.getState().showMinimap, true);
  assert.equal(ws.getState().walkStorey?.name, 'Planta 1');
});

test('modelsStore tracks federation, visibility, crash state, and sidecar cleanup', () => {
  const ms = createModelsStore();
  const source = { name: 'A.ifc', size: 100, arrayBuffer: async () => new ArrayBuffer(0) };
  ms.setSource('m1', source);
  ms.upsertModel({
    id: 'm1',
    fileName: 'A.ifc',
    fileSize: 100,
    status: 'ready',
    visible: true,
    units: 'm',
    elementCount: 10,
    meshCount: 10
  });
  ms.setBatchMeta('m1', new Map([[1, { name: 'Wall', type: 'IfcWall' }]]));

  assert.equal(ms.toggleModelVisibility('m1'), false);
  assert.equal(ms.getState().models[0].visible, false);

  ms.markCrashed('m1', 'Worker OOM');
  assert.equal(ms.getState().models[0].status, 'error');
  assert.equal(ms.getState().models[0].errorMessage, 'Worker OOM');
  assert.equal(ms.getSource('m1'), source);

  ms.removeModel('m1');
  assert.equal(ms.getState().models.length, 0);
  assert.equal(ms.getSource('m1'), undefined);
  assert.equal(ms.getBatchMeta('m1'), undefined);
});

test('selectionStore caches GlobalIds and forgets closed models cleanly', () => {
  const ss = createSelectionStore();
  ss.setSelectedRef({ modelId: 'm1', expressId: 42 });
  ss.cacheGuid({ modelId: 'm1', expressId: 42 }, '2O2Fr$t4X7Zf8NOew3FNr2');
  ss.cacheGuid({ modelId: 'm2', expressId: 7 }, '0BTBFw6f90Nfh9rP1dlXr2');

  assert.equal(ss.getCachedGuid({ modelId: 'm1', expressId: 42 }), '2O2Fr$t4X7Zf8NOew3FNr2');
  assert.deepEqual(ss.getCachedRef('2O2Fr$t4X7Zf8NOew3FNr2'), {
    modelId: 'm1',
    expressId: 42,
    globalId: '2O2Fr$t4X7Zf8NOew3FNr2'
  });

  const cleared = ss.forgetModel('m1');
  assert.equal(cleared, true);
  assert.equal(ss.getState().selectedRef, null);
  assert.equal(ss.getCachedGuid({ modelId: 'm1', expressId: 42 }), undefined);
  assert.equal(ss.getCachedRef('2O2Fr$t4X7Zf8NOew3FNr2'), undefined);
  assert.equal(ss.getCachedGuid({ modelId: 'm2', expressId: 7 }), '0BTBFw6f90Nfh9rP1dlXr2');
});

test('displayStore isolates, hides without duplicates, and restores previous color state after override', () => {
  const ds = createDisplayStore();
  ds.hide({ by: 'class', type: 'IfcSpace' });
  ds.hide({ by: 'class', type: 'IfcSpace' });
  assert.equal(ds.getState().displayRule.hidden.length, 1);

  ds.toggleGhost();
  assert.equal(ds.getState().displayRule.ghost, true);

  ds.changeColorByMode('property');
  ds.setColorByPropName('FireRating');
  ds.applyColorOverride(
    {
      colorsByModel: new Map([['m1', new Map([[10, 0xff0000ff]])]]),
      legend: [{ label: 'Choque A', hex: '#ef4444', rgba: 0xff0000ff, count: 1 }]
    },
    'clash'
  );
  assert.equal(ds.getState().colorOverrideMode, 'clash');

  ds.clearColorOverride();
  assert.equal(ds.getState().colorOverrideMode, null);
  assert.equal(ds.getState().colorByMode, 'property');
  assert.equal(ds.getState().colorByPropName, 'FireRating');
});

test('sectionStore keeps pickFace and heightPick mutually exclusive', () => {
  const sc = createSectionStore();
  sc.setPickingFace(true);
  assert.equal(sc.getState().isPickingFace, true);
  assert.equal(sc.getState().heightPick, null);

  sc.setHeightPick('top');
  assert.equal(sc.getState().isPickingFace, false);
  assert.equal(sc.getState().heightPick, 'top');

  sc.recordPickedHeight('top', 4.5, 123);
  assert.equal(sc.getState().heightPick, null);
  assert.deepEqual(sc.getState().pickedHeight, { target: 'top', z: 4.5, seq: 123 });
});

test('viewsStore adds, deletes, hydrates, and strips removed models', () => {
  const vs = createViewsStore();
  vs.addView({
    id: 'v1',
    name: 'Vista 1',
    camera: { target: [0, 0, 0], distance: 10, azimuth: 0, elevation: 0.5, projection: 'perspective' },
    hiddenModelIds: ['m1', 'm2'],
    displayRule: { isolate: null, hidden: [], ghost: false },
    section: { mode: 'off', axis: 'z', ratio: 0.5, flip: false, box: { min: [0, 0, 0], max: [1, 1, 1] }, face: null },
    selectedRef: { modelId: 'm1', expressId: 5 }
  });
  assert.equal(vs.getState().savedViews.length, 1);
  assert.equal(vs.getState().nextIndex, 2);

  vs.forgetModel('m1');
  assert.equal(vs.getState().savedViews[0].selectedRef, null);
  assert.deepEqual(vs.getState().savedViews[0].hiddenModelIds, ['m2']);

  vs.deleteView('v1');
  assert.equal(vs.getState().savedViews.length, 0);
});

test('Wave 2 tokens.css defines required layout & surface tokens and index.css imports it', () => {
  const tokensCss = readFileSync(path.join(REPO, 'src/ui/styles/tokens.css'), 'utf8');
  const indexCss = readFileSync(path.join(REPO, 'src/ui/styles/index.css'), 'utf8');
  assert.match(indexCss, /@import\s+['"]\.\/tokens\.css['"];/);
  for (const token of [
    '--surface-canvas',
    '--surface-rail',
    '--surface-panel',
    '--topbar-height',
    '--rail-width',
    '--dock-height',
    '--font-numeric',
    ':focus-visible'
  ]) {
    assert.ok(tokensCss.includes(token), `tokens.css must define ${token}`);
  }
});

test('Hexagonal cleanup: Header.tsx, BcfPanel.tsx, and SectionDxfPanel.tsx receive filePort via props', () => {
  for (const rel of [
    'src/ui/components/Header.tsx',
    'src/ui/components/BcfPanel.tsx',
    'src/ui/components/SectionDxfPanel.tsx'
  ]) {
    const src = readFileSync(path.join(REPO, rel), 'utf8');
    assert.doesNotMatch(
      src,
      /infrastructure\/composition/,
      `${rel} must not import infrastructure/composition directly`
    );
  }
});

test('Wave 2 SolidJS migration: React removed, SolidJS configured, and BottomDock/WorkspaceShell CSS Modules present', () => {
  const pkg = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
  const allDeps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
  for (const removed of ['react', 'react-dom', '@types/react', '@types/react-dom', '@vitejs/plugin-react', 'lucide-react']) {
    assert.equal(removed in allDeps, false, `${removed} should be removed after SolidJS migration`);
  }
  assert.ok('solid-js' in allDeps, 'solid-js must be installed');
  assert.ok('vite-plugin-solid' in allDeps, 'vite-plugin-solid must be installed');
  assert.ok('lucide-solid' in allDeps, 'lucide-solid must be installed');
  assert.ok(existsSync(path.join(REPO, 'src/ui/components/BottomDock.tsx')));
  assert.ok(existsSync(path.join(REPO, 'src/ui/components/BottomDock.module.css')));
  assert.ok(existsSync(path.join(REPO, 'src/ui/styles/WorkspaceShell.module.css')));
  assert.ok(existsSync(path.join(REPO, 'src/ui/components/icons.ts')));
});

console.log(`ALL ${passed} U0 store & design-token tests passed.`);
