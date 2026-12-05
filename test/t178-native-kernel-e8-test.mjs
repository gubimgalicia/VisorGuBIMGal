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

const { decodeElementShape, decodeWireBatch } = await import('../src/infrastructure/kernel/batchWire.ts');
const { NativeKernelAdapter } = await import('../src/infrastructure/kernel/NativeKernelAdapter.ts');
const { findBatchError } = await import('../src/domain/kernel/GeometryBatch.ts');
const { KernelError } = await import('../src/domain/kernel/KernelPort.ts');

function buildWireBatchBuffer({
  q16 = true,
  u16Idx = true,
  withShape = true
} = {}) {
  const padded4 = (n) => (n + 3) & ~3;
  const positions = q16
    ? new Uint16Array([0, 0, 0, 0, 65535, 0, 0, 0, 0, 65535, 0, 0])
    : new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const normals = q16
    ? new Int16Array([0, 0, 0, 0, 0, 0])
    : new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const indices = u16Idx ? new Uint16Array([0, 1, 2]) : new Uint32Array([0, 1, 2]);
  const meshTable = new Uint32Array([42, 0, 3, 0, 3, 0xffffffff, 0]);
  const instanceTable = withShape ? new Uint32Array([77, 1, 0x112233ff, 0]) : new Uint32Array([]);
  const instanceTransforms = withShape
    ? new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0])
    : new Float32Array([]);

  const sPos = new Uint16Array([0, 0, 0, 0, 65535, 0, 0, 0, 0, 65535, 0, 0]);
  const sNorm = new Int16Array([0, 0, 0, 0, 0, 0]);
  const sIdx = new Uint16Array([0, 1, 2]);

  const shapeBytes = withShape
    ? 48 + padded4(sPos.byteLength) + padded4(sNorm.byteLength) + padded4(sIdx.byteLength)
    : 0;
  const total =
    120 +
    padded4(positions.byteLength) +
    padded4(normals.byteLength) +
    padded4(indices.byteLength) +
    meshTable.byteLength +
    instanceTable.byteLength +
    instanceTransforms.byteLength +
    shapeBytes;

  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  dv.setFloat64(0, 500000, true);
  dv.setFloat64(8, 4700000, true);
  dv.setFloat64(16, 10, true);
  [0, 0, 0, 1, 1, 0].forEach((v, i) => dv.setFloat32(24 + i * 4, v, true));
  [0, 0, 0, 1, 1, 0].forEach((v, i) => dv.setFloat32(48 + i * 4, v, true));
  let flags = 2; // HasQuantBox
  if (q16) flags |= 1;
  if (u16Idx) flags |= 4;
  dv.setUint32(72, flags, true);
  dv.setUint32(76, 1, true); // sequence
  dv.setUint32(80, 5, true); // processed
  dv.setUint32(84, 10, true); // total
  [
    positions.length,
    normals.length,
    indices.length,
    meshTable.length,
    instanceTable.length,
    instanceTransforms.length,
    withShape ? 1 : 0
  ].forEach((v, i) => dv.setUint32(88 + i * 4, v, true));

  let at = 120;
  const writeArr = (arr) => {
    u8.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), at);
    at += padded4(arr.byteLength);
  };
  writeArr(positions);
  writeArr(normals);
  writeArr(indices);
  writeArr(meshTable);
  writeArr(instanceTable);
  writeArr(instanceTransforms);

  if (withShape) {
    dv.setUint32(at, 1, true); // shapeId
    dv.setUint32(at + 4, 1 | 4 | 8, true); // Q16 | U16 | Closed
    [0, 0, 0, 1, 1, 0].forEach((v, i) => dv.setFloat32(at + 8 + i * 4, v, true));
    dv.setUint32(at + 32, sPos.length, true);
    dv.setUint32(at + 36, sNorm.length, true);
    dv.setUint32(at + 40, sIdx.length, true);
    at += 48;
    writeArr(sPos);
    writeArr(sNorm);
    writeArr(sIdx);
  }
  assert.equal(at, total);
  return buf;
}

function buildElementShapeBuffer() {
  const pos = new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const idx = new Uint32Array([0, 1, 2]);
  const edges = new Uint32Array([0, 1, 1, 2, 0, 2]);
  const buf = new ArrayBuffer(16 + pos.byteLength + idx.byteLength + edges.byteLength);
  const dv = new DataView(buf);
  dv.setUint32(0, pos.length, true);
  dv.setUint32(4, idx.length, true);
  dv.setUint32(8, edges.length, true);
  new Uint8Array(buf, 16, pos.byteLength).set(new Uint8Array(pos.buffer));
  new Uint8Array(buf, 16 + pos.byteLength, idx.byteLength).set(new Uint8Array(idx.buffer));
  new Uint8Array(buf, 16 + pos.byteLength + idx.byteLength, edges.byteLength).set(
    new Uint8Array(edges.buffer)
  );
  return buf;
}

// 1. decodeWireBatch (q16 + u16 + shapes & f32 + u32) passes contract v2 findBatchError
{
  const q16Buf = buildWireBatchBuffer({ q16: true, u16Idx: true, withShape: true });
  const { batch, processedElements, totalElements } = decodeWireBatch(q16Buf, q16Buf.byteLength, 'm1');
  assert.equal(processedElements, 5);
  assert.equal(totalElements, 10);
  assert.equal(batch.vertexFormat, 'q16');
  assert.equal(batch.shapes.length, 1);
  assert.equal(findBatchError(batch), null, `unexpected batch error: ${findBatchError(batch)}`);

  const f32Buf = buildWireBatchBuffer({ q16: false, u16Idx: false, withShape: false });
  const f32 = decodeWireBatch(f32Buf, f32Buf.byteLength, 'm2');
  assert.equal(f32.batch.vertexFormat, 'f32');
  assert.equal(findBatchError(f32.batch), null, `unexpected f32 error: ${findBatchError(f32.batch)}`);
}

// 2. decodeElementShape decodes 8-byte aligned f64 positions, indices, edges
{
  const shapeBuf = buildElementShapeBuffer();
  const mesh = decodeElementShape(shapeBuf, shapeBuf.byteLength);
  assert.deepEqual(Array.from(mesh.positions), [0, 0, 0, 1, 0, 0, 0, 1, 0]);
  assert.deepEqual(Array.from(mesh.indices), [0, 1, 2]);
  assert.deepEqual(Array.from(mesh.edges), [0, 1, 1, 2, 0, 2]);
}

// 3. NativeKernelAdapter over mock WebView2 SharedBuffer bridge
{
  const msgListeners = [];
  const sbListeners = [];
  const releasedBuffers = [];
  const releasedIds = [];
  const sentCmds = [];
  const uploads = new Map();
  let uploadSeq = 1;
  let batchServed = false;

  const emitMsg = (data) => queueMicrotask(() => msgListeners.forEach((fn) => fn({ data })));
  const emitSb = (buf, additionalData) =>
    queueMicrotask(() =>
      sbListeners.forEach((fn) =>
        fn({
          additionalData: JSON.stringify(additionalData),
          getBuffer: () => buf
        })
      )
    );

  const mockHost = {
    addEventListener(type, listener) {
      if (type === 'message') msgListeners.push(listener);
      else if (type === 'sharedbufferreceived') sbListeners.push(listener);
    },
    releaseBuffer(buf) {
      releasedBuffers.push(buf);
    },
    postMessage(msg) {
      sentCmds.push(msg.cmd);
      if (msg.cmd === 'kernel:releaseSharedBuffer') {
        releasedIds.push(msg.args.bufId);
        return;
      }
      if (msg.cmd === 'kernel:openFromToken' || msg.cmd === 'kernel:openFromUpload') {
        if (msg.args.token === 'bad-token') {
          emitMsg({ id: msg.id, ok: false, code: 'parse', error: 'STEP corrupto', offset: 123 });
          return;
        }
        emitMsg({
          id: msg.id,
          ok: true,
          result: {
            schema: 'IFC4',
            schemaIdentifier: 'IFC4',
            entityCount: 10,
            elementCount: 1,
            lengthUnitScale: 1,
            lengthUnitSource: 'ifc',
            coordinateReference: { source: 'unknown', confidence: 'none' },
            diagnostics: []
          }
        });
        return;
      }
      if (msg.cmd === 'kernel:startStream') {
        batchServed = false;
        emitMsg({ id: msg.id, ok: true, result: true });
        return;
      }
      if (msg.cmd === 'kernel:nextBatch') {
        if (!batchServed) {
          batchServed = true;
          const wire = buildWireBatchBuffer({ q16: true, u16Idx: true, withShape: true });
          emitSb(wire, {
            id: msg.id,
            ok: true,
            bufId: 77,
            byteLength: wire.byteLength,
            meta: { kind: 'batch', processedElements: 5, totalElements: 10 }
          });
        } else {
          emitMsg({
            id: msg.id,
            ok: true,
            result: { kind: 'complete', complete: { meshCount: 2, diagnostics: [] } }
          });
        }
        return;
      }
      if (msg.cmd === 'kernel:elementMesh') {
        const sb = buildElementShapeBuffer();
        emitSb(sb, { id: msg.id, ok: true, bufId: 78, byteLength: sb.byteLength, meta: { kind: 'mesh' } });
        return;
      }
      if (msg.cmd === 'kernel:detectClashes') {
        emitMsg({ event: 'kernel-progress', id: msg.id, phase: 'Fase ancha (BVH)', percent: 30 });
        emitMsg({
          id: msg.id,
          ok: true,
          result: {
            clashes: [],
            broadPhasePairs: 0,
            testedPairs: 0,
            truncated: false,
            elapsedMs: 1,
            diagnostics: []
          }
        });
        return;
      }
      if (msg.cmd === 'kernel:cacheUsage') {
        emitMsg({ id: msg.id, ok: true, result: { models: 2, bytes: 2048 } });
        return;
      }
      if (msg.cmd === 'kernel:clearCache' || msg.cmd === 'kernel:closeModel' || msg.cmd === 'kernel:discardUpload') {
        emitMsg({ id: msg.id, ok: true, result: true });
        return;
      }
      if (msg.cmd === 'kernel:spatialTree' && msg.args.modelId === 'm-crash') {
        emitMsg({ id: msg.id, ok: false, code: 'internal', error: 'Hilo nativo caído', fatal: true });
        return;
      }
      if (msg.cmd === 'kernel:spatialTree' && msg.args.modelId === 'm-flaky') {
        emitMsg({ id: msg.id, ok: false, code: 'internal', error: 'Fallo recuperable' });
      }
    }
  };

  const mockFetch = async (url, init) => {
    if (String(url).endsWith('/__kernel_upload')) {
      const id = `u-${uploadSeq++}`;
      uploads.set(id, await init.body.arrayBuffer());
      return new Response(id, { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };

  const adapter = new NativeKernelAdapter(mockHost, mockFetch);

  // openModelFromPath avoids HTTP upload/fetch
  const summary = await adapter.openModelFromPath('m1', 'f-1');
  assert.equal(summary.schema, 'IFC4');
  assert.equal(uploads.size, 0);

  // streamGeometry receives batch via SharedBuffer and releases it
  const events = [];
  for await (const ev of adapter.streamGeometry('m1')) events.push(ev);
  assert.equal(events.length, 3);
  assert.equal(events[0].type, 'batch');
  assert.equal(findBatchError(events[0].batch), null);
  assert.equal(events[1].type, 'progress');
  assert.equal(events[2].type, 'complete');
  assert.equal(events[2].meshCount, 2);
  assert.equal(releasedBuffers.length, 1);
  assert.deepEqual(releasedIds, [77]);

  // elementMesh via SharedBuffer
  const mesh = await adapter.elementMesh('m1', 42);
  assert.equal(mesh.positions.length, 9);
  assert.deepEqual(releasedIds, [77, 78]);

  // openModel (bytes upload path for samples/URLs)
  await adapter.openModel('m2', new Uint8Array([1, 2, 3, 4]).buffer);
  assert.equal(uploads.size, 1);

  // KernelError code + offset propagation
  await assert.rejects(
    () => adapter.openModelFromPath('m3', 'bad-token'),
    (err) => err instanceof KernelError && err.code === 'parse' && err.offset === 123
  );

  // detectClashes progress event forwarding
  const progress = [];
  const report = await adapter.detectClashes({ setA: [], setB: [] }, (phase, pct) =>
    progress.push([phase, pct])
  );
  assert.equal(report.broadPhasePairs, 0);
  assert.deepEqual(progress, [['Fase ancha (BVH)', 30]]);

  // cache usage & clear
  assert.deepEqual(await adapter.getCacheUsage(), { models: 2, bytes: 2048 });
  await adapter.clearCache();
  await adapter.closeModel('m1');
  await adapter.closeModel('m2');

  // Fatal per-model error notifies onModelCrash listeners and closes native model
  const crashes = [];
  const offCrash = adapter.onModelCrash((mid, err) => crashes.push([mid, err.code, err.message]));
  await adapter.openModelFromPath('m-crash', 'f-crash');
  await assert.rejects(
    () => adapter.getSpatialTree('m-crash'),
    (err) => err instanceof KernelError && err.code === 'internal'
  );
  assert.equal(crashes.length, 1);
  assert.deepEqual(crashes[0], ['m-crash', 'internal', 'Hilo nativo caído']);
  assert.equal(await adapter.getSpatialTree('m-crash'), null, 'crashed model removed from openModels');

  // An ordinary (non-fatal) internal error leaves the model open and fires no crash listener
  await adapter.openModelFromPath('m-flaky', 'f-flaky');
  await assert.rejects(
    () => adapter.getSpatialTree('m-flaky'),
    (err) => err instanceof KernelError && err.code === 'internal'
  );
  assert.equal(crashes.length, 1, 'non-fatal errors must not mark the model crashed');
  await assert.rejects(() => adapter.getSpatialTree('m-flaky'), KernelError, 'model still open');
  await adapter.closeModel('m-flaky');
  offCrash();

  // Close-during-open cancels registration and rejects with model-not-open
  const openPromise = adapter.openModelFromPath('m-race', 'f-race');
  await adapter.closeModel('m-race');
  await assert.rejects(
    () => openPromise,
    (err) => err instanceof KernelError && err.code === 'model-not-open'
  );
  assert.equal(await adapter.getSpatialTree('m-race'), null);
}

// C18: the desktop shell is told the page's language now and on every switch, once per change.
{
  const { syncHostLocale } = await import('../src/infrastructure/desktop/hostLocale.ts');
  const posted = [];
  let current = 'es';
  let listener = null;
  const stop = syncHostLocale(
    { postMessage: (m) => posted.push(m) },
    () => current,
    (fn) => {
      listener = fn;
      return () => {
        listener = null;
      };
    }
  );
  current = 'en';
  listener();
  listener(); // same language again: nothing sent
  current = 'gl';
  listener();
  assert.deepEqual(
    posted.map((m) => [m.cmd, m.args.locale]),
    [['setLocale', 'es'], ['setLocale', 'en'], ['setLocale', 'gl']]
  );
  stop();
  assert.equal(listener, null);
}

console.log('t178-native-kernel-e8: all checks passed');
