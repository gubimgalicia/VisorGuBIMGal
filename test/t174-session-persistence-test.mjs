// Unit tests for P1: IndexedDB session persistence (views, BCF topics/snapshots,
// clash rules + K1 threshold, UI layout preferences, and corrupt-record safety).
// Run: node --experimental-strip-types test/t174-session-persistence-test.mjs
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

const {
  createMemorySessionBackend,
  createSessionPersistence,
  SESSION_SCHEMA_VERSION,
  sanitizeBcfPayload,
  sanitizeClashPrefsPayload,
  sanitizeUiPrefsPayload,
  sanitizeViewsPayload
} = await import('../src/infrastructure/storage/sessionDb.ts');
const { createBcfStore, createInitialBcfProject } = await import('../src/ui/stores/bcfStore.ts');
const { createClashStore } = await import('../src/ui/stores/clashStore.ts');
const { clearSessionAndReset, startSessionSync } = await import('../src/ui/stores/sessionSync.ts');
const { createViewsStore } = await import('../src/ui/stores/viewsStore.ts');
const { createWorkspaceStore } = await import('../src/ui/stores/workspaceStore.ts');

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

await test('viewsStore persists and hydrates SavedView records including camera, displayRule, and section', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const vs1 = createViewsStore();
  vs1.addView({
    id: 'view-1',
    name: 'Planta ortogonal',
    camera: {
      target: [1, 2, 3],
      distance: 15,
      azimuth: 0.4,
      elevation: 0.7,
      projection: 'orthographic'
    },
    hiddenModelIds: ['m1'],
    displayRule: { isolate: { by: 'class', type: 'IfcWall' }, hidden: [], ghost: true },
    section: {
      mode: 'plane',
      axis: 'z',
      position: 0.5,
      flip: false,
      boxMin: null,
      boxMax: null,
      face: null
    },
    selectedRef: { modelId: 'm2', expressId: 42 }
  });
  await persistence.saveViews(vs1.getState());

  const loaded = await persistence.loadAll();
  assert.ok(loaded.views !== null);
  assert.equal(loaded.views.savedViews.length, 1);
  assert.equal(loaded.views.savedViews[0].name, 'Planta ortogonal');
  assert.equal(loaded.views.savedViews[0].camera.projection, 'orthographic');
  assert.equal(loaded.views.nextIndex, 2);

  const vs2 = createViewsStore();
  vs2.hydrate(loaded.views.savedViews, loaded.views.nextIndex);
  assert.deepEqual(vs2.getState().savedViews, vs1.getState().savedViews);
  assert.equal(vs2.getState().nextIndex, 2);
});

await test('bcfStore persists topics, comments, binary PNG viewpoint snapshots, and otherFiles map', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const bcf1 = createBcfStore();
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const extraFile = new Uint8Array([1, 2, 3, 4]);

  const baseProject = createInitialBcfProject();
  baseProject.otherFiles.set('custom/extra.bin', extraFile);
  bcf1.setProject(baseProject);
  bcf1.addPendingTopic({
    guid: 'topic-p1',
    topicType: 'Clash',
    topicStatus: 'Open',
    referenceLinks: [],
    title: 'Incidencia persistida P1',
    priority: 'High',
    index: 1,
    labels: ['estructura'],
    creationDate: '2026-11-28T18:00:00Z',
    creationAuthor: 'guBIM',
    documentReferences: [],
    relatedTopics: [],
    comments: [
      { guid: 'c-1', date: '2026-11-28T18:01:00Z', author: 'guBIM', comment: 'Revisar armadura' }
    ],
    viewpoints: [
      {
        guid: 'vp-1',
        index: 1,
        camera: null,
        selection: [{ ifcGuid: '1F6umJ5H50aeL3A1As_wTm' }],
        visibility: null,
        coloring: [],
        lines: [],
        clippingPlanes: [],
        bitmaps: [],
        snapshot: { bytes: pngBytes, format: 'png' }
      }
    ],
    files: []
  });
  await persistence.saveBcf(bcf1.getState());

  const loaded = await persistence.loadAll();
  assert.ok(loaded.bcf !== null);
  assert.equal(loaded.bcf.activeTopicGuid, 'topic-p1');
  assert.equal(loaded.bcf.project.topics.length, 1);
  assert.equal(loaded.bcf.project.topics[0].title, 'Incidencia persistida P1');
  assert.deepEqual(
    Array.from(loaded.bcf.project.topics[0].viewpoints[0].snapshot?.bytes ?? []),
    Array.from(pngBytes)
  );
  assert.deepEqual(
    Array.from(loaded.bcf.project.otherFiles.get('custom/extra.bin') ?? []),
    Array.from(extraFile)
  );

  const bcf2 = createBcfStore();
  bcf2.hydrate(loaded.bcf.project, loaded.bcf.activeTopicGuid);
  assert.equal(bcf2.getState().activeTopicGuid, 'topic-p1');
  assert.equal(bcf2.getState().project.topics[0].comments[0].comment, 'Revisar armadura');
});

await test('clashStore persists rules including K1 ignoreBelowText penetration threshold', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const clash1 = createClashStore();
  clash1.setRulePrefs({
    preset: 'pipes-vs-structure',
    classA: 'IfcPipeSegment',
    classB: 'IfcBeam',
    storeyA: 'Nivel 1',
    storeyB: 'Nivel 1',
    clearanceText: '25',
    ignoreBelowText: '12.5',
    showIgnored: true,
    mergeToleranceText: '35'
  });
  await persistence.saveClashPrefs(clash1.getState());

  const loaded = await persistence.loadAll();
  assert.ok(loaded.clash !== null);
  assert.equal(loaded.clash.preset, 'pipes-vs-structure');
  assert.equal(loaded.clash.clearanceText, '25');
  assert.equal(loaded.clash.ignoreBelowText, '12.5');
  assert.equal(loaded.clash.showIgnored, true);
  assert.equal(loaded.clash.mergeToleranceText, '35');

  const clash2 = createClashStore();
  clash2.hydrate(loaded.clash);
  assert.deepEqual(clash2.getState(), clash1.getState());
});

await test('workspaceStore persists and hydrates drawer state, widths, tabs, and locale', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const ws1 = createWorkspaceStore();
  ws1.setLeftDrawerWidth(360);
  ws1.setRightDrawerWidth(280);
  ws1.setLeftTab('clash');
  ws1.setRightTab('bcf');
  ws1.toggleRightDrawer(false);
  ws1.setLocale('gl');
  ws1.setEdges(false);
  ws1.setAntialias(false);

  const s = ws1.getState();
  await persistence.saveUiPrefs({
    leftDrawerOpen: s.leftDrawerOpen,
    leftDrawerWidth: s.leftDrawerWidth,
    rightDrawerOpen: s.rightDrawerOpen,
    rightDrawerWidth: s.rightDrawerWidth,
    leftTab: s.leftTab,
    rightTab: s.rightTab,
    locale: s.locale,
    edges: s.edges,
    antialias: s.antialias
  });

  const loaded = await persistence.loadAll();
  assert.ok(loaded.ui !== null);
  const ws2 = createWorkspaceStore();
  ws2.hydratePrefs(loaded.ui);
  assert.equal(ws2.getState().leftDrawerWidth, 360);
  assert.equal(ws2.getState().rightDrawerWidth, 280);
  assert.equal(ws2.getState().leftTab, 'clash');
  assert.equal(ws2.getState().rightTab, 'bcf');
  assert.equal(ws2.getState().rightDrawerOpen, false);
  assert.equal(ws2.getState().locale, 'gl');
  assert.equal(ws2.getState().edges, false);
  assert.equal(ws2.getState().antialias, false);
  // A session saved before the view settings were remembered leaves them on.
  const ws3 = createWorkspaceStore();
  ws3.hydratePrefs({ ...loaded.ui, edges: undefined, antialias: undefined });
  assert.equal(ws3.getState().edges, true);
  assert.equal(ws3.getState().antialias, true);
  ws2.setLocale('es');
});

await test('the GIS layers survive a reload; damaged ones are dropped', async () => {
  const persistence = createSessionPersistence(createMemorySessionBackend());
  const ws = createWorkspaceStore();
  const stop = startSessionSync(persistence, { views: createViewsStore(), bcf: createBcfStore(), clash: createClashStore(), workspace: ws }, 0);
  await new Promise((resolve) => setTimeout(resolve, 20));
  ws.setGisBase('world-osm');
  ws.setGisOverlay('es-catastro', 100);
  ws.setGisOverlay('es-snczi-100', 45);
  ws.setGisOverlay('es-catastro', null);
  ws.toggleGisGroup('base');
  await new Promise((resolve) => setTimeout(resolve, 20));
  stop();
  const again = createWorkspaceStore();
  again.hydratePrefs((await persistence.loadAll()).ui);
  const { gisTerrain, gisBase, gisOverlays } = again.getState();
  assert.deepEqual({ gisTerrain, gisBase, gisOverlays }, { gisTerrain: null, gisBase: 'world-osm', gisOverlays: { 'es-snczi-100': 45 } });

  assert.deepEqual(again.getState().gisFolded, ['base']);

  const damaged = sanitizeUiPrefsPayload({ version: SESSION_SCHEMA_VERSION, data: { gisBase: 3, gisOverlays: { a: 'x', b: 900 } } });
  assert.equal(damaged.gisBase, undefined);
  again.hydratePrefs(damaged);
  assert.deepEqual(again.getState().gisOverlays, { b: 100 });
});

await test('corrupt, outdated-version, and out-of-range persisted envelopes degrade safely (R8)', () => {
  assert.equal(sanitizeViewsPayload(null), null);
  assert.equal(sanitizeViewsPayload({ version: SESSION_SCHEMA_VERSION + 99, data: { savedViews: [] } }), null);
  const partialViews = sanitizeViewsPayload({
    version: SESSION_SCHEMA_VERSION,
    data: {
      savedViews: [
        { bad: true },
        {
          id: 'ok',
          name: 'Valid',
          camera: { target: [0, 0, 0], distance: 5, azimuth: 0, elevation: 0 },
          hiddenModelIds: [],
          displayRule: { isolate: null, hidden: [], ghost: false },
          section: { mode: 'off', axis: 'z', position: 0.5, flip: false, boxMin: null, boxMax: null, face: null },
          selectedRef: null
        }
      ],
      nextIndex: -5
    }
  });
  assert.equal(partialViews?.savedViews.length, 1);
  assert.equal(partialViews?.nextIndex, 2);

  assert.equal(sanitizeBcfPayload({ version: SESSION_SCHEMA_VERSION, data: 'corrupt' }), null);

  const clashSanitized = sanitizeClashPrefsPayload({
    version: SESSION_SCHEMA_VERSION,
    data: { preset: 'not-a-preset', ignoreBelowText: 42 }
  });
  assert.equal(clashSanitized?.preset, 'all-vs-all');
  assert.equal(clashSanitized?.ignoreBelowText, '0');

  const uiSanitized = sanitizeUiPrefsPayload({
    version: SESSION_SCHEMA_VERSION,
    data: { leftDrawerWidth: 9999, rightDrawerWidth: 50, leftTab: 'bogus', rightTab: 'nope' }
  });
  assert.equal(uiSanitized?.leftDrawerWidth, 440);
  assert.equal(uiSanitized?.rightDrawerWidth, 240);
  assert.equal(uiSanitized?.leftTab, 'models');
  assert.equal(uiSanitized?.rightTab, 'props');
  assert.equal(uiSanitized?.edges, true);
  assert.equal(uiSanitized?.antialias, true);
  assert.equal(sanitizeUiPrefsPayload({ version: SESSION_SCHEMA_VERSION, data: { edges: false, antialias: 'no' } })?.edges, false);
  assert.equal(sanitizeUiPrefsPayload({ version: SESSION_SCHEMA_VERSION, data: { edges: false, antialias: 'no' } })?.antialias, true);
});

await test('getSummary reports persisted counts and clearAll wipes every stored section', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);

  await persistence.saveViews({
    savedViews: [
      {
        id: 'v1',
        name: 'V1',
        camera: { target: [0, 0, 0], distance: 10, azimuth: 0, elevation: 0 },
        hiddenModelIds: [],
        displayRule: { isolate: null, hidden: [], ghost: false },
        section: { mode: 'off', axis: 'z', position: 0.5, flip: false, boxMin: null, boxMax: null, face: null },
        selectedRef: null
      }
    ],
    nextIndex: 2
  });
  const bcf = createBcfStore();
  bcf.addPendingTopic({
    guid: 't1',
    topicType: 'Issue',
    topicStatus: 'Open',
    referenceLinks: [],
    title: 'T1',
    labels: [],
    creationDate: '2026-11-28T18:00:00Z',
    creationAuthor: 'guBIM',
    documentReferences: [],
    relatedTopics: [],
    comments: [],
    viewpoints: [],
    files: []
  });
  await persistence.saveBcf(bcf.getState());
  await persistence.saveClashPrefs(createClashStore().getState());

  const before = await persistence.getSummary();
  assert.equal(before.available, true);
  assert.equal(before.viewsCount, 1);
  assert.equal(before.bcfTopicsCount, 1);
  assert.equal(before.hasClashPrefs, true);

  await persistence.clearAll();
  const after = await persistence.getSummary();
  assert.equal(after.viewsCount, 0);
  assert.equal(after.bcfTopicsCount, 0);
  assert.equal(after.hasClashPrefs, false);
  assert.equal(after.hasUiPrefs, false);
});

await test('bcfStore updateProject falls back activeTopicGuid when active topic is deleted', () => {
  const bcf = createBcfStore();
  const mk = (guid, title) => ({
    guid,
    topicType: 'Issue',
    topicStatus: 'Open',
    referenceLinks: [],
    title,
    labels: [],
    creationDate: '2026-11-28T18:00:00Z',
    creationAuthor: 'guBIM',
    documentReferences: [],
    relatedTopics: [],
    comments: [],
    viewpoints: [],
    files: []
  });
  bcf.addPendingTopic(mk('g1', 'First'));
  bcf.addPendingTopic(mk('g2', 'Second'));
  assert.equal(bcf.getState().activeTopicGuid, 'g2');

  bcf.updateProject((prev) => ({
    ...prev,
    topics: prev.topics.filter((t) => t.guid !== 'g2')
  }));
  assert.equal(bcf.getState().activeTopicGuid, 'g1');
});

await test('startSessionSync hydrates and saves debounced edits, and clearSessionAndReset leaves storage empty', async () => {
  const backend = createMemorySessionBackend();
  const persistence = createSessionPersistence(backend);
  const storesA = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore()
  };

  const stopA = startSessionSync(persistence, storesA, 10);
  await new Promise((r) => setTimeout(r, 30));

  storesA.clash.setRulePrefs({ ignoreBelowText: '18', clearanceText: '30' });
  storesA.workspace.setLeftDrawerWidth(340);
  await new Promise((r) => setTimeout(r, 40));
  stopA();

  const storesB = {
    views: createViewsStore(),
    bcf: createBcfStore(),
    clash: createClashStore(),
    workspace: createWorkspaceStore()
  };
  const stopB = startSessionSync(persistence, storesB, 10);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(storesB.clash.getState().ignoreBelowText, '18');
  assert.equal(storesB.clash.getState().clearanceText, '30');
  assert.equal(storesB.workspace.getState().leftDrawerWidth, 340);

  await clearSessionAndReset(persistence, storesB);
  await new Promise((r) => setTimeout(r, 40));
  stopB();

  assert.equal(storesB.clash.getState().ignoreBelowText, '0');
  assert.equal(storesB.workspace.getState().leftDrawerWidth, 300);
  const summary = await persistence.getSummary();
  assert.equal(summary.viewsCount, 0);
  assert.equal(summary.bcfTopicsCount, 0);
  assert.equal(summary.hasClashPrefs, false);
  assert.equal(summary.hasUiPrefs, false);
});

console.log(`ALL ${passed} P1 IndexedDB session persistence tests passed.`);
