// Swept rigid-body and capsule collision kernel (4D constructability):
// - built WASM ClashSession.testActiveSweptAgainstCached / testCapsulesAgainstCached
// - path culling boxes and hit ordering (sweptBounds.ts)
// - WasmKernelAdapter.detectSweptCollisions through the real kernel Worker
// - NativeKernelAdapter message shape
// Needs the built kernel (npm run kernel).
// Run: node --experimental-strip-types test/t192-swept-collision-kernel-test.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker as NodeWorker, isMainThread, parentPort, workerData } from 'node:worker_threads';

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (specifier.startsWith('.') && context.parentURL) {
        const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier);
        for (const candidate of [`${base}.ts`, `${base}.js`, path.join(base, 'index.ts')]) {
          if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
        }
      }
      // Only map conversions use proj4, and this test must also run without node_modules.
      if (specifier === 'proj4') {
        return { url: 'data:text/javascript,export default { defs() {} }', shortCircuit: true };
      }
      throw err;
    }
  },
  load(url, context, nextLoad) {
    // The Worker declares a parameter property, which plain type stripping rejects.
    if (!url.endsWith('/kernel.worker.ts')) return nextLoad(url, context);
    const source = readFileSync(fileURLToPath(url), 'utf8');
    return {
      format: 'module',
      source: stripTypeScriptTypes(source, { mode: 'transform' }),
      shortCircuit: true
    };
  }
});

if (isMainThread) await main();
else await hostBrowserWorker();

/** Runs a browser module Worker inside a node worker thread. */
async function hostBrowserWorker() {
  globalThis.self = globalThis;
  globalThis.postMessage = (message, options) => parentPort.postMessage(message, options?.transfer);
  globalThis.fetch = async (url) =>
    new Response(readFileSync(fileURLToPath(url)), { headers: { 'content-type': 'application/wasm' } });
  const early = [];
  const queue = (data) => early.push(data);
  parentPort.on('message', queue);
  await import(workerData.url);
  parentPort.off('message', queue);
  parentPort.on('message', (data) => globalThis.onmessage({ data }));
  for (const data of early) globalThis.onmessage({ data });
}

async function main() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    console.log(`PASS ${name}`);
    passed++;
  };
  const near = (actual, expected, eps = 1e-9) =>
    assert.ok(Math.abs(actual - expected) <= eps, `${actual} is not ${expected} ± ${eps}`);

  const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const pkg = path.join(REPO, 'src/infrastructure/kernel/pkg');
  const { initSync, ClashSession, Model } = await import(
    pathToFileURL(path.join(pkg, 'wasm_api.js')).href
  );
  initSync({ module: readFileSync(path.join(pkg, 'wasm_api_bg.wasm')) });

  const cuboid = ([ax, ay, az], [bx, by, bz]) => ({
    positions: new Float64Array([
      ax, ay, az, bx, ay, az, bx, by, az, ax, by, az,
      ax, ay, bz, bx, ay, bz, bx, by, bz, ax, by, bz
    ]),
    indices: new Uint32Array([
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4,
      1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7
    ])
  });
  /** Column-major translation pose. */
  const pose = (t, x, y, z) => [t, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
  const drop = (height, tEnd, steps) =>
    Array.from({ length: steps + 1 }, (_, i) => (tEnd * i) / steps).flatMap((t) =>
      pose(t, 0, 0, height * (1 - t))
    );

  const session = new ClashSession(16 * 1024 * 1024);
  const cache = (id, min, max) => {
    const mesh = cuboid(min, max);
    assert.ok(session.cacheMesh(0, id, mesh.positions, mesh.indices));
  };
  const activate = (min, max) => {
    const mesh = cuboid(min, max);
    assert.ok(session.setActiveMesh(0, 1, mesh.positions, mesh.indices));
  };
  const sweep = (id, poses, clearance = 0) =>
    session.testActiveSweptAgainstCached(0, id, new Float64Array(poses), clearance);
  const capsules = (id, flat, clearance = 0) =>
    session.testCapsulesAgainstCached(0, id, new Float64Array(flat), clearance);

  cache(10, [-2, -2, 4], [2, 2, 4.2]); // overhead slab
  cache(11, [-2, -2, -0.2], [2, 2, 0]); // supporting slab
  cache(12, [10, -5, 0], [20, 5, 12]); // building

  await test('swept methods need an active mesh and a cached obstacle', () => {
    assert.equal(sweep(10, drop(8, 0.96, 80)), undefined);
    activate([0, 0, 0], [0.4, 0.4, 3]);
    assert.equal(sweep(999, drop(8, 0.96, 80)), undefined);
    assert.equal(capsules(999, [0, 0, 0, 1, 0, 0, 1]), undefined);
    assert.equal(sweep(10, []), undefined);
    assert.equal(capsules(12, []), undefined);
  });

  await test('a drop through an overhead slab is a hard hit at first contact', () => {
    const hit = sweep(10, drop(8, 0.96, 80));
    assert.equal(hit.length, 7);
    const [kind, t, penetration, gap, , , z] = hit;
    assert.equal(kind, 1);
    assert.ok(t >= 0.475 && t < 0.5, `t = ${t}`);
    assert.ok(penetration > 0 && penetration <= 0.2 + 1e-9);
    assert.equal(gap, 0);
    assert.ok(z >= 3.9 && z <= 4.3);
  });

  await test('two sparse poses do not tunnel through the slab', () => {
    const [kind, t] = sweep(10, [...pose(0, 0, 0, 8), ...pose(1, 0, 0, 0)]);
    assert.equal(kind, 1);
    assert.ok(t >= 0.475 && t < 0.51, `t = ${t}`);
  });

  await test('resting contact is excluded, and an approach within the clearance is soft', () => {
    assert.equal(sweep(11, drop(3, 0.96, 30)), undefined);
    assert.equal(sweep(11, drop(3, 1, 30)), undefined);
    const [kind, t, penetration, gap] = sweep(11, drop(3, 0.96, 30), 0.15);
    assert.deepEqual([kind, penetration], [2, 0]);
    near(t, 0.96);
    near(gap, 0.12);
  });

  await test('boom capsules report hard and soft hits with their segment', () => {
    const mast = [0, 0, 0, 0, 0, 13, 0.8];
    const jib = (z) => [0, 0, z, 30, 0, z, 0.6];
    assert.equal(capsules(12, [...mast, ...jib(13)], 0.3), undefined);
    const soft = capsules(12, [...mast, ...jib(13)], 0.5);
    assert.deepEqual([...soft.slice(0, 3)], [1, 2, 0]);
    near(soft[3], 0.4);
    const hard = capsules(12, [...mast, ...jib(12.5)], 0.5);
    assert.deepEqual([hard[0], hard[1], hard[3]], [1, 1, 0]);
    near(hard[2], 0.1);
  });
  session.free();

  const { sweptBounds, capsuleBounds, boxesOverlap, compareSweptHits, compareCapsuleHits } =
    await import('../src/infrastructure/kernel/sweptBounds.ts');

  await test('path boxes cover the motion, including the bulge of a turn', () => {
    const box = [-5, -0.1, 0, 5, 0.1, 1];
    assert.deepEqual(sweptBounds(box, [...pose(0, 0, 0, 5), ...pose(1, 0, 0, 0)]), [-5, -0.1, 0, 5, 0.1, 6]);
    const halfTurn = [0, -1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const turned = sweptBounds(box, [...halfTurn, ...pose(1, 0, 0, 0)]);
    assert.ok(turned[1] <= -5 && turned[4] >= 5);
    assert.equal(sweptBounds(box, []), null);
    assert.equal(sweptBounds(box, pose(NaN, 0, 0, 0)), null);
    assert.deepEqual(capsuleBounds([0, 0, 0, 4, 0, 0, 0.5]), [-0.5, -0.5, -0.5, 4.5, 0.5, 0.5]);
    assert.equal(capsuleBounds([]), null);
    assert.equal(boxesOverlap([0, 0, 0, 1, 1, 1], [1.2, 0, 0, 2, 1, 1], 0.1), false);
    assert.equal(boxesOverlap([0, 0, 0, 1, 1, 1], [1.2, 0, 0, 2, 1, 1], 0.3), true);
  });

  await test('swept hits sort by time and capsule hits by severity', () => {
    const hit = (expressId, kind, tOrSegment, penetrationM, gapM) => ({
      queryId: 'q', obstacle: { modelId: 'm', expressId }, kind, tOrSegment, penetrationM, gapM, point: [0, 0, 0]
    });
    const hits = [hit(1, 'soft', 0, 0, 0.2), hit(2, 'hard', 3, 0.1, 0), hit(3, 'hard', 2, 0.4, 0), hit(4, 'soft', 1, 0, 0.1)];
    const ids = (compare) => [...hits].sort(compare).map((h) => h.obstacle.expressId);
    assert.deepEqual(ids(compareSweptHits), [1, 4, 3, 2]);
    assert.deepEqual(ids(compareCapsuleHits), [3, 2, 4, 1]);
  });

  // The adapter below runs the unmodified kernel.worker.ts in node threads.
  const live = new Set();
  globalThis.Worker = class {
    constructor(url) {
      this.thread = new NodeWorker(fileURLToPath(import.meta.url), { workerData: { url: String(url) } });
      live.add(this);
      this.thread.on('message', (data) => this.onmessage?.({ data }));
      this.thread.on('error', (error) => this.onerror?.({ message: error.message }));
    }
    postMessage(message, transfer) {
      this.thread.postMessage(message, transfer);
    }
    terminate() {
      live.delete(this);
      void this.thread.terminate();
    }
  };

  const ifc = readFileSync(path.join(REPO, 'public/samples/SimpleWall.ifc'));
  const model = new Model(new Uint8Array(ifc));
  const wall = model.findElements('class', 'wall', undefined)[0];
  const [, ax, ay, az, bx, by, bz] = model.elementBounds(new Uint32Array([wall]));
  model.free();
  const el = (modelId) => ({ modelId, expressId: wall });
  const above = [(ax + bx) / 2, (ay + by) / 2, bz + 0.3, (ax + bx) / 2, (ay + by) / 2, bz + 5, 0.1];

  await test('WasmKernelAdapter sweeps an element onto its twin in another model', async () => {
    const { WasmKernelAdapter } = await import('../src/infrastructure/kernel/WasmKernelAdapter.ts');
    const adapter = new WasmKernelAdapter();
    try {
      const bytes = () => ifc.buffer.slice(ifc.byteOffset, ifc.byteOffset + ifc.byteLength);
      await adapter.openModel('a', bytes());
      await adapter.openModel('b', bytes());
      const before = live.size;
      const progress = [];
      const report = await adapter.detectSweptCollisions(
        {
          sweptQueries: [
            {
              queryId: 's',
              movingElement: el('a'),
              posesFlat: [...pose(0, 0, 0, 10), ...pose(1, 0, 0, 0)],
              obstacles: [el('a'), el('b'), el('b'), el('closed')],
              clearanceM: 0
            },
            { queryId: 'away', movingElement: el('a'), posesFlat: pose(0, 0, 0, 50), obstacles: [el('b')], clearanceM: 0 }
          ],
          capsuleQueries: [
            { queryId: 'far', capsulesFlat: above, obstacles: [el('a')], clearanceM: 0.1 },
            { queryId: 'near', capsulesFlat: above, obstacles: [el('a'), el('b')], clearanceM: 0.25 }
          ],
          maxHitsPerQuery: 1
        },
        (_, pct) => progress.push(pct)
      );
      assert.equal(live.size, before, 'the clash Worker is terminated');
      assert.equal(progress.at(-1), 100);
      assert.deepEqual(progress, [...progress].sort((x, y) => x - y));

      assert.equal(report.sweptHits.length, 1);
      const [swept] = report.sweptHits;
      assert.deepEqual([swept.queryId, swept.obstacle, swept.kind], ['s', el('b'), 'hard']);
      const contact = 1 - (bz - az) / 10;
      assert.ok(swept.tOrSegment >= contact - 1e-9 && swept.tOrSegment < contact + 0.026);

      assert.equal(report.capsuleHits.length, 1);
      const [capsule] = report.capsuleHits;
      assert.deepEqual([capsule.queryId, capsule.obstacle, capsule.kind], ['near', el('a'), 'soft']);
      near(capsule.gapM, 0.2, 1e-6);

      const none = await adapter.detectSweptCollisions({ sweptQueries: [], capsuleQueries: [] });
      assert.deepEqual([none.sweptHits, none.capsuleHits], [[], []]);
    } finally {
      for (const worker of [...live]) worker.terminate();
    }
  });

  await test('NativeKernelAdapter forwards the request and its progress', async () => {
    const { NativeKernelAdapter } = await import('../src/infrastructure/kernel/NativeKernelAdapter.ts');
    const listeners = [];
    const reply = (data) => queueMicrotask(() => listeners.forEach((listener) => listener({ data })));
    let sent;
    const result = { sweptHits: [], capsuleHits: [], elapsedMs: 3 };
    const adapter = new NativeKernelAdapter({
      addEventListener: (type, listener) => type === 'message' && listeners.push(listener),
      releaseBuffer() {},
      postMessage(message) {
        if (message.cmd !== 'kernel:detectSweptCollisions') return;
        sent = message;
        reply({ event: 'kernel-progress', id: message.id, phase: 'p', percent: 40 });
        reply({ id: message.id, ok: true, result });
      }
    });
    const query = { queryId: 'c', capsulesFlat: above, obstacles: [el('a')], clearanceM: 0.1 };
    const progress = [];
    const report = await adapter.detectSweptCollisions(
      { sweptQueries: [], capsuleQueries: [query] },
      (_, pct) => progress.push(pct)
    );
    assert.deepEqual(sent.args, { sweptQueries: [], capsuleQueries: [query], maxHitsPerQuery: 0 });
    assert.deepEqual(report, result);
    assert.deepEqual(progress, [40]);
  });

  console.log(`\n${passed} tests passed`);
}
