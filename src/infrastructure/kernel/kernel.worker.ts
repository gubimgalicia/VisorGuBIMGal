import { isLocaleId, setLocale, t } from '../../shared/i18n';
import type { ModelId } from '../../domain/models/ModelRecord';
import type { GeometryBatch } from '../../domain/kernel/GeometryBatch';
import type {
  ElementMesh,
  KernelDiagnostic,
  KernelErrorCode,
  ModelSummary
} from '../../domain/kernel/KernelPort';
import type { StreamStep, WorkerRequest, WorkerResponse } from './protocol';
import { batchTransfer, readBatchView } from './batchView';
import init, { allocationFailed, ClashBatchSlicer, ClashSession, Model, SectionGrid, Sheet } from './pkg/wasm_api';
import {
  CACHE_FORMAT,
  CacheCorrupt,
  CacheReader,
  CacheWriter,
  cacheFolder,
  cacheKey,
  cacheName,
  evict,
  seenBefore,
  sha256,
  syncHandle,
  type CacheIdentity,
  type SyncAccessHandle
} from './geometryCache';

/** Large enough to avoid chatter, small enough that the app stays responsive. */
const MAX_TRIANGLES_PER_BATCH = 65536;

class RequestError extends Error {
  readonly code: KernelErrorCode;
  readonly offset?: number;
  constructor(code: KernelErrorCode, message: string, offset?: number) {
    super(message);
    this.code = code;
    this.offset = offset;
  }
}

/** A chunk that keeps the relay light. An element is never split, so some run larger. */
const MAX_TRIANGLES_PER_CHUNK = 65536;

/**
 * The kernel's identity for the geometry cache: its WASM binary, the cache layout and the batch
 * size, hashed, so any change to what a stream would hold misses. `null` turns the cache off.
 */
let kernelIdentity: Uint8Array | null = null;

const ready = (async () => {
  const response = await fetch(new URL('./pkg/wasm_api_bg.wasm', import.meta.url));
  // A copy to hash: the response itself compiles as it streams, which keeps the browser's cache
  // of the compiled code.
  const binary = response.clone().arrayBuffer();
  await init({ module_or_path: response });
  try {
    const wasm = await binary;
    const salt = new TextEncoder().encode(`cache ${CACHE_FORMAT}, batch ${MAX_TRIANGLES_PER_BATCH}`);
    const salted = new Uint8Array(wasm.byteLength + salt.length);
    salted.set(new Uint8Array(wasm));
    salted.set(salt, wasm.byteLength);
    kernelIdentity = await sha256(salted);
  } catch {
    kernelIdentity = null;
  }
})();

/** A model replayed from the cache has no `Model` until something needs one: then its bytes open it. */
let open: {
  modelId: ModelId;
  model: Model | null;
  bytes: Uint8Array | null;
  placement: Float64Array | null;
  summary: string;
  /** Where its first stream would be cached. */
  slot: CacheSlot | null;
} | null = null;
let sheet: Sheet | null = null;
let clashSession: ClashSession | null = null;
let clashBatch: ClashBatchSlicer | null = null;
let sectionGrid: SectionGrid | null = null;
let sequence = 0;
/** The cache being replayed, until its stream ends. */
let replay: { reader: CacheReader; handle: SyncAccessHandle; folder: FileSystemDirectoryHandle; name: string } | null =
  null;
/** The cache being written, until the spatial tree ends it. `complete` once its stream has ended. */
let writing: {
  writer: CacheWriter;
  handle: SyncAccessHandle;
  folder: FileSystemDirectoryHandle;
  name: string;
  complete: boolean;
} | null = null;
/** The spatial tree's JSON, kept from the cache or from the stream's end; `undefined` until then. */
let tree: string | null | undefined;

function current(): { modelId: ModelId; model: Model } {
  if (!open) throw new RequestError('model-not-open', t('infra.modelNotOpenPlain'));
  if (!open.model) {
    open.model = new Model(open.bytes ?? new Uint8Array());
    open.bytes = null;
    if (open.placement) setPlacement(open.model, open.placement);
  }
  return { modelId: open.modelId, model: open.model };
}

function setPlacement(model: Model, placement: Float64Array): void {
  if (!model.setPlacement(placement)) throw new RequestError('internal', t('infra.invalidPlacement'));
}

/** Drops a cache file this Worker holds, after a failure. Loading carries on without it. */
function abandon(cache: { handle: SyncAccessHandle; folder: FileSystemDirectoryHandle; name: string }): void {
  try {
    cache.handle.close();
  } catch {
    // Already closed.
  }
  void cache.folder.removeEntry(cache.name).catch(() => undefined);
}

/**
 * Where this open's cache would be, by the file's key, and the whole file's hash, taken only for
 * a cache to read or to write: it holds this thread about a fifth of a second per 77 MB, which a
 * file opened once never pays.
 */
interface CacheSlot {
  folder: FileSystemDirectoryHandle;
  name: string;
  /** The file's cache key and the kernel's identity, which `name` joins. */
  key: Uint8Array;
  kernel: Uint8Array;
  identity: () => Promise<CacheIdentity | null>;
}

/** The slot of the same file placed by a matrix: its geometry differs, so its cache does too. */
async function placedSlot(slot: CacheSlot, placement: Float64Array): Promise<CacheSlot | null> {
  const salted = (hash: Uint8Array) => {
    const bytes = new Uint8Array(hash.length + placement.byteLength);
    bytes.set(hash);
    bytes.set(new Uint8Array(placement.buffer, placement.byteOffset, placement.byteLength), hash.length);
    return sha256(bytes);
  };
  try {
    const key = await salted(slot.key);
    const identity = async () => {
      const own = await slot.identity();
      return own && { file: await salted(own.file), kernel: own.kernel };
    };
    return { ...slot, key, name: cacheName(key, slot.kernel), identity };
  } catch {
    return null;
  }
}

async function cacheSlot(data: Uint8Array<ArrayBuffer>): Promise<CacheSlot | null> {
  const kernel = kernelIdentity;
  const folder = kernel && (await cacheFolder());
  if (!kernel || !folder) return null;
  let key: Uint8Array;
  try {
    key = await cacheKey(data);
  } catch {
    return null;
  }
  let hashing: Promise<CacheIdentity | null> | null = null;
  const identity = () =>
    (hashing ??= sha256(data).then(
      (file) => ({ file, kernel }),
      () => null
    ));
  return { folder, name: cacheName(key, kernel), key, kernel, identity };
}

/** The finished cache of this file for this kernel, if there is one and it reads. */
async function cached({ folder, name, identity: hashing }: CacheSlot): Promise<typeof replay> {
  let handle: SyncAccessHandle;
  try {
    handle = await syncHandle(await folder.getFileHandle(name));
  } catch {
    // None, or another Worker has it open.
    return null;
  }
  const identity = await hashing();
  if (!identity) {
    handle.close();
    return null;
  }
  try {
    const reader = CacheReader.open(handle, identity, Date.now());
    if (reader) return { reader, handle, folder, name };
  } catch {
    // Damaged: dropped below, and the model loads in full.
  }
  // Damaged, unfinished, or another file's of the same key.
  abandon({ handle, folder, name });
  return null;
}

/** Starts writing this file's cache the second time it is opened, or `null`: see `seenBefore`. */
async function startCache({ folder, name, identity: hashing }: CacheSlot, summary: string): Promise<typeof writing> {
  if (!(await seenBefore(folder, name))) return null;
  const identity = await hashing();
  if (!identity) return null;
  let handle: SyncAccessHandle;
  try {
    handle = await syncHandle(await folder.getFileHandle(name, { create: true }));
  } catch {
    return null;
  }
  try {
    handle.truncate(0);
    const writer = new CacheWriter(handle, identity);
    writer.summary(summary);
    return { writer, handle, folder, name, complete: false };
  } catch {
    abandon({ handle, folder, name });
    return null;
  }
}

/** Kernel errors arrive as `code|offset|message`. See `open_error` in wasm-api. */
function toRequestError(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  const text = error instanceof Error ? error.message : String(error);
  // A trap leaves the instance unusable: later calls must not reach it.
  if (error instanceof WebAssembly.RuntimeError) {
    open = null;
    sheet = null;
    clashSession = null;
    clashBatch = null;
    return allocationFailed()
      ? new RequestError('out-of-memory', t('infra.outOfMemory'))
      : new RequestError('internal', `El kernel se ha detenido: ${text}`);
  }
  const [code, offset, ...message] = text.split('|');
  if ((code === 'parse' || code === 'unsupported-schema') && message.length > 0) {
    return new RequestError(code, message.join('|'), offset ? Number(offset) : undefined);
  }
  if (error instanceof RangeError || /memory/i.test(text)) {
    return new RequestError('out-of-memory', text);
  }
  return new RequestError('internal', text);
}

function withModelId(diagnostics: KernelDiagnostic[], modelId: ModelId): KernelDiagnostic[] {
  return diagnostics.map((diagnostic) => ({ ...diagnostic, modelId }));
}

function summaryOf(json: string, modelId: ModelId): ModelSummary {
  const summary = JSON.parse(json) as ModelSummary;
  return { ...summary, diagnostics: withModelId(summary.diagnostics, modelId) };
}

/** Replays the file's cache if there is one; otherwise parses it, and caches what it streams. */
async function openModel(modelId: ModelId, bytes: ArrayBuffer): Promise<ModelSummary> {
  const data = new Uint8Array(bytes);
  const slot = await cacheSlot(data);
  const hit = slot && (await cached(slot));
  if (hit) {
    replay = hit;
    const summary = hit.reader.summary();
    open = { modelId, model: null, bytes: data, placement: null, summary, slot };
    tree = hit.reader.tree();
    return summaryOf(summary, modelId);
  }
  const model = new Model(data);
  tree = undefined;
  const summary = model.summaryJson();
  open = { modelId, model, bytes: null, placement: null, summary, slot };
  return summaryOf(summary, modelId);
}

/**
 * Places the opened model, before its first stream. An unplaced cache being replayed is closed and
 * kept: it still serves the same file on its own.
 */
async function placeModel(placement: Float64Array): Promise<void> {
  if (!open) throw new RequestError('model-not-open', t('infra.modelNotOpenPlain'));
  if (open.model) setPlacement(open.model, placement);
  open.placement = placement;
  tree = undefined;
  replay?.handle.close();
  replay = null;
  open.slot = open.slot && (await placedSlot(open.slot, placement));
  replay = open.slot && (await cached(open.slot));
  if (replay) tree = replay.reader.tree();
}

/** Only the first stream of an open is cached: a second would write its batches again. */
async function startStream(): Promise<void> {
  sequence = 0;
  const slot = open?.slot;
  if (open) open.slot = null;
  if (replay) {
    replay.reader.rewind();
    return;
  }
  if (writing) {
    abandon(writing);
    writing = null;
  }
  if (open && slot) writing = await startCache(slot, open.summary);
  current().model.startStream();
}

/** A step of the replayed stream. The replay ends with it, so a later stream parses the file. */
function replayStep(modelId: ModelId, cache: NonNullable<typeof replay>): { value: StreamStep; transfer: Transferable[] } {
  let step;
  try {
    step = cache.reader.step();
  } catch (error) {
    replay = null;
    abandon(cache);
    if (error instanceof CacheCorrupt) {
      throw new RequestError('internal', t('infra.cacheCorrupt'));
    }
    throw error;
  }
  if (step.kind === 'complete') {
    replay = null;
    cache.handle.close();
    const complete = JSON.parse(step.json);
    return {
      value: { complete: { type: 'complete', ...complete, diagnostics: withModelId(complete.diagnostics, modelId) } },
      transfer: []
    };
  }
  const batch = { ...step.batch, modelId };
  return {
    value: { batch, processedElements: step.processedElements, totalElements: step.totalElements },
    transfer: batchTransfer(batch)
  };
}

/** Runs a write to the cache. A failure drops the cache, never the stream. */
function toCache(write: (cache: NonNullable<typeof writing>) => void): void {
  if (!writing) return;
  const cache = writing;
  try {
    write(cache);
  } catch {
    writing = null;
    abandon(cache);
  }
}

/**
 * Ends the cache with the spatial tree, which the app asks for once the stream is done: built
 * then, as without a cache, so the model shows as loaded no later than before. Its flushes take
 * about a second on a large model, so it runs after the tree is answered.
 */
function finishCache(json: string | null): void {
  toCache((cache) => {
    if (!cache.complete) return;
    cache.writer.tree(json);
    cache.writer.finish(Date.now());
    cache.handle.close();
    writing = null;
    void evict(cache.folder, cache.name, Date.now()).catch(() => undefined);
  });
}

/** Each `take` hands over a fresh buffer, so transferring it leaves WASM memory alone. */
function readBatch(modelId: ModelId, model: Model): GeometryBatch | null {
  const view = model.nextBatch(MAX_TRIANGLES_PER_BATCH);
  if (!view) return null;
  try {
    sequence += 1;
    return readBatchView(view, modelId, sequence);
  } finally {
    view.free();
  }
}

function nextBatch(): { value: StreamStep; transfer: Transferable[] } {
  if (open && replay) return replayStep(open.modelId, replay);
  const { modelId, model } = current();
  const batch = readBatch(modelId, model);
  if (batch) {
    const value = { batch, processedElements: model.processedElements(), totalElements: model.totalElements() };
    // Before the transfer, which leaves the arrays empty here.
    toCache((cache) => cache.writer.batch(batch, value.processedElements, value.totalElements));
    return { value, transfer: batchTransfer(batch) };
  }
  const json = model.finishStream();
  const complete = JSON.parse(json);
  const diagnostics = withModelId(complete.diagnostics, modelId);
  const value: StreamStep = { complete: { type: 'complete', ...complete, diagnostics } };
  toCache((cache) => {
    cache.writer.complete(json);
    cache.complete = true;
  });
  return { value, transfer: [] };
}

function elementMesh(expressId: number): { value: ElementMesh | null; transfer: Transferable[] } {
  const view = current().model.elementMesh(expressId);
  if (!view) return { value: null, transfer: [] };
  try {
    const mesh = { positions: view.takePositions(), indices: view.takeIndices(), edges: view.takeEdges() };
    const transfer = [mesh.positions.buffer, mesh.indices.buffer, mesh.edges.buffer] as Transferable[];
    return { value: mesh, transfer };
  } finally {
    view.free();
  }
}

function currentSheet(): Sheet {
  if (!sheet) throw new RequestError('drawing-not-found', t('infra.drawingMissing'));
  return sheet;
}

function currentSectionGrid(): SectionGrid {
  if (!sectionGrid) throw new RequestError('internal', t('infra.sectionGridMissing'));
  return sectionGrid;
}

function currentClash(): ClashSession {
  if (!clashSession) throw new RequestError('internal', t('infra.clashSessionMissing'));
  return clashSession;
}

function currentClashBatch(): ClashBatchSlicer {
  if (!clashBatch) throw new RequestError('internal', t('infra.clashSheetMissing'));
  return clashBatch;
}

function rawElementMesh(expressId: number): { value: { positions: Float64Array; indices: Uint32Array } | null; transfer: Transferable[] } {
  const view = current().model.rawElementMesh(expressId);
  if (!view) return { value: null, transfer: [] };
  try {
    const positions = view.takePositions();
    const indices = view.takeIndices();
    return {
      value: { positions, indices },
      transfer: [positions.buffer, indices.buffer] as Transferable[]
    };
  } finally {
    view.free();
  }
}

function nextChunk(): { value: unknown; transfer: Transferable[] } {
  const chunk = current().model.nextDrawingChunk(MAX_TRIANGLES_PER_CHUNK);
  return chunk
    ? { value: chunk.buffer, transfer: [chunk.buffer as ArrayBuffer] }
    : { value: null, transfer: [] };
}

function exportSheet(
  request: Extract<WorkerRequest, { op: 'sheet-export' }>
): { value: unknown; transfer: Transferable[] } {
  const { svg, scale, showHidden, showHatching, comment } = request;
  const bytes = currentSheet().export(svg, scale, showHidden, showHatching, comment);
  if (!bytes) throw new RequestError('drawing-not-found', t('infra.drawingNotReady'));
  return { value: bytes, transfer: [bytes.buffer as ArrayBuffer] };
}

async function handle(request: WorkerRequest): Promise<{ value: unknown; transfer: Transferable[] }> {
  switch (request.op) {
    case 'set-locale':
      // The page's language, for the messages this Worker builds (C18).
      if (isLocaleId(request.locale)) setLocale(request.locale);
      return { value: undefined, transfer: [] };
    case 'draw-start':
      current().model.startDrawing(
        new Float64Array(request.request),
        request.labels,
        new Uint32Array(request.colours),
        request.elementGroups
      );
      return { value: undefined, transfer: [] };
    case 'draw-next':
      return nextChunk();
    case 'draw-finish':
      return { value: JSON.parse(current().model.finishDrawing()), transfer: [] };
    case 'sheet-new':
      sheet = new Sheet(new Float64Array(request.request), request.labels, new Uint32Array(request.colours));
      return { value: undefined, transfer: [] };
    case 'sheet-add':
      currentSheet().addChunk(request.modelIndex, new Uint8Array(request.chunk));
      return { value: undefined, transfer: [] };
    case 'sheet-drop':
      currentSheet().dropModel(request.modelIndex);
      return { value: undefined, transfer: [] };
    case 'sheet-generate':
      return { value: JSON.parse(currentSheet().generate()), transfer: [] };
    case 'sheet-export':
      return exportSheet(request);
    case 'sheet-grid-cell': {
      const cell = currentSheet().gridCell();
      if (!cell) throw new RequestError('drawing-not-found', t('infra.drawingNotReady'));
      return { value: cell, transfer: [cell.buffer as ArrayBuffer] };
    }
    case 'grid-new':
      sectionGrid?.free();
      sectionGrid = new SectionGrid();
      return { value: undefined, transfer: [] };
    case 'grid-add':
      if (!currentSectionGrid().addCell(request.cell, request.pkM, request.pkLabel, request.title)) {
        throw new RequestError('internal', t('infra.gridAddFailed'));
      }
      return { value: undefined, transfer: [] };
    case 'grid-begin':
      currentSectionGrid().begin(request.columns, request.marginM, request.includeHidden, request.includeHatch);
      return { value: undefined, transfer: [] };
    case 'grid-next': {
      // `undefined` once the combined DXF is complete.
      const chunk = currentSectionGrid().nextChunk(request.targetBytes);
      return chunk
        ? { value: chunk, transfer: [chunk.buffer as ArrayBuffer] }
        : { value: undefined, transfer: [] };
    }
    case 'open':
      return { value: await openModel(request.modelId, request.bytes), transfer: [] };
    case 'place':
      await placeModel(new Float64Array(request.placement));
      return { value: undefined, transfer: [] };
    case 'start-stream':
      await startStream();
      return { value: undefined, transfer: [] };
    case 'next-batch':
      return nextBatch();
    case 'details': {
      const json = current().model.elementDetailsJson(request.expressId);
      return { value: json ? JSON.parse(json) : null, transfer: [] };
    }
    case 'snapshots':
      return { value: JSON.parse(current().model.elementSnapshotsJson()), transfer: [] };
    case 'tree': {
      if (tree === undefined) {
        const json = current().model.spatialTreeJson() ?? null;
        tree = json;
        setTimeout(() => finishCache(json), 0);
      }
      return { value: tree ? JSON.parse(tree) : null, transfer: [] };
    }
    case 'find': {
      const { field, text, propertyName } = request.query;
      const ids = current().model.findElements(field, text, propertyName);
      return { value: Array.from(ids), transfer: [] };
    }
    case 'mesh':
      return elementMesh(request.expressId);
    case 'clash-bounds': {
      const bounds = current().model.elementBounds(request.expressIds);
      return { value: bounds, transfer: [bounds.buffer as ArrayBuffer] };
    }
    case 'clash-mesh':
      return rawElementMesh(request.expressId);
    case 'clash-new':
      clashSession?.free();
      clashSession = new ClashSession(request.maxCacheBytes);
      return { value: undefined, transfer: [] };
    case 'clash-broad': {
      const pairs = currentClash().broadPhase(request.aFlat, request.bFlat, request.clearanceM);
      return { value: pairs, transfer: [pairs.buffer as ArrayBuffer] };
    }
    case 'clash-cache': {
      const ok = currentClash().cacheMesh(
        request.modelIndex,
        request.expressId,
        request.positions,
        request.indices
      );
      return { value: ok, transfer: [] };
    }
    case 'clash-set-active': {
      const ok = currentClash().setActiveMesh(
        request.modelIndex,
        request.expressId,
        request.positions,
        request.indices
      );
      return { value: ok, transfer: [] };
    }
    case 'clash-test': {
      const session = currentClash();
      if (!session.hasCached(request.cachedModel, request.cachedId)) {
        return { value: { status: 'miss' as const }, transfer: [] };
      }
      const hit = session.testActiveAgainstCached(
        request.cachedModel,
        request.cachedId,
        request.clearanceM
      );
      if (!hit) return { value: { status: 'none' as const }, transfer: [] };
      return { value: { status: 'hit' as const, data: hit }, transfer: [hit.buffer as ArrayBuffer] };
    }
    case 'clash-test-swept':
    case 'clash-test-capsules': {
      const session = currentClash();
      const { cachedModel, cachedId, clearanceM } = request;
      if (!session.hasCached(cachedModel, cachedId)) {
        return { value: { status: 'miss' as const }, transfer: [] };
      }
      const hit =
        request.op === 'clash-test-swept'
          ? session.testActiveSweptAgainstCached(cachedModel, cachedId, request.posesFlat, clearanceM)
          : session.testCapsulesAgainstCached(cachedModel, cachedId, request.capsulesFlat, clearanceM);
      if (!hit) return { value: { status: 'none' as const }, transfer: [] };
      return { value: { status: 'hit' as const, data: hit }, transfer: [hit.buffer as ArrayBuffer] };
    }
    case 'clash-cull-slab': {
      const ids = current().model.cullElementsBySlab(
        request.tx,
        request.ty,
        request.sMin,
        request.sMax,
        request.eps
      );
      return { value: ids, transfer: [ids.buffer as ArrayBuffer] };
    }
    case 'clash-slab-chunk': {
      const xf = request.transform ? new Float64Array(request.transform) : undefined;
      const chunk = current().model.slabChunkForElements(request.expressIds, xf);
      return { value: chunk.buffer, transfer: [chunk.buffer as ArrayBuffer] };
    }
    case 'clash-batch-new':
      clashBatch?.free();
      clashBatch = new ClashBatchSlicer();
      clashBatch.setExportTime(request.exportTimeMs);
      if (typeof request.includeSvg === 'boolean') {
        clashBatch.setIncludeSvg(request.includeSvg);
      }
      return { value: undefined, transfer: [] };
    case 'clash-batch-place':
      currentClashBatch().setPlacement(request.modelId, new Float64Array(request.placement));
      return { value: undefined, transfer: [] };
    case 'clash-batch-add': {
      const ok = currentClashBatch().addSectionChunk(request.modelIndex, new Uint8Array(request.chunk));
      return { value: ok, transfer: [] };
    }
    case 'clash-batch-finish': {
      const out = currentClashBatch().finishSection(
        request.origin[0],
        request.origin[1],
        request.origin[2],
        request.normal[0],
        request.normal[1],
        request.normal[2],
        request.depthM,
        request.clashAModelIndices,
        request.clashAIds,
        request.clashAGuids,
        request.clashAOwners,
        request.clashBModelIndices,
        request.clashBIds,
        request.clashPointsFlat,
        request.alignmentPoint[0],
        request.alignmentPoint[1],
        request.alignmentPoint[2],
        request.modelId,
        request.pkM,
        request.pkLabel,
        request.sMin,
        request.sMax,
        request.annotations
      );
      try {
        const dxfBytes = out.dxfBytes();
        const svg = out.svg();
        const widthM = out.widthM();
        const heightM = out.heightM();
        return {
          value: { dxfBytes, svg, widthM, heightM },
          transfer: [dxfBytes.buffer as ArrayBuffer]
        };
      } finally {
        out.free();
      }
    }
    case 'clash-batch-merge': {
      const dxfBytes = currentClashBatch().mergeMasterDxf(request.columns, request.marginM);
      return { value: dxfBytes, transfer: [dxfBytes.buffer as ArrayBuffer] };
    }
    case 'clash-batch-merge-begin':
      currentClashBatch().beginMasterDxf(request.columns, request.marginM);
      return { value: undefined, transfer: [] };
    case 'clash-batch-merge-next': {
      // `undefined` once the master grid DXF is complete.
      const chunk = currentClashBatch().nextMasterDxfChunk(request.targetBytes);
      return chunk
        ? { value: chunk, transfer: [chunk.buffer as ArrayBuffer] }
        : { value: undefined, transfer: [] };
    }
    case 'clash-roundtrip-apply': {
      const out = current().model.applyClashDxf(
        request.dxfBytes,
        request.selfModelId,
        request.openModelIds,
        request.exclude,
        request.conflict,
        request.nowMs
      );
      try {
        const patchedIfcBytes = out.patchedIfcBytes();
        const diffJson = out.diffJson();
        return {
          value: { patchedIfcBytes, diffJson },
          transfer: [patchedIfcBytes.buffer as ArrayBuffer]
        };
      } finally {
        out.free();
      }
    }
    case 'clash-element-slab': {
      const span = current().model.elementSlabSpan(
        request.expressId,
        request.tx,
        request.ty,
        request.px,
        request.py,
        request.pz,
        request.longMinExtentM,
        request.longAspectRatio,
        request.maxTransverseSlabM
      );
      if (!span) return { value: null, transfer: [] };
      return { value: span, transfer: [span.buffer as ArrayBuffer] };
    }
  }
}

self.onmessage = async (event: MessageEvent<{ id: number; request: WorkerRequest }>) => {
  const { id, request } = event.data;
  try {
    await ready;
    const { value, transfer } = await handle(request);
    const response: WorkerResponse = { id, ok: true, value };
    self.postMessage(response, { transfer });
  } catch (error) {
    const { code, message, offset } = toRequestError(error);
    const response: WorkerResponse = { id, ok: false, code, message, offset };
    self.postMessage(response);
  }
};
