import type { ElementRef, ModelId } from '../../domain/models/ModelRecord';
import type {
  ClashAlignmentDxfBatch,
  ClashAlignmentDxfRequest,
  ClashAlignmentDxfSectionOutput,
  ClashDxfEditItem,
  ClashDxfConflictPolicy,
  ClashDxfRoundTripResult,
  ClashReport,
  ClashRequest,
  ClashResultItem
} from '../../domain/clash/ClashTypes';
import {
  buildRoundTripAuditCsv,
  extractMetaModelIdFromDxf,
  type DxfRoundTripDiffResult
} from '../../domain/clash/clashRoundTrip';
import type { ElementSnapshot } from '../../domain/compare/modelDiff';
import type { DrawingExportConfig, DrawingOptions } from '../../domain/drawings/DrawingTypes';
import {
  KernelError,
  type DrawingGridCell,
  type DrawingGridId,
  type DrawingGridOptions,
  type DrawingId,
  type ElementDetails,
  type ElementMesh,
  type ElementQuery,
  type ExportedDrawing,
  type GeneratedDrawing,
  type GeometryEvent,
  type KernelDiagnostic,
  type KernelPort,
  type ModelSummary,
  type ProgressHandler,
  type SpatialTree,
  type SweptCollisionHit,
  type SweptCollisionReport,
  type SweptCollisionRequest
} from '../../domain/kernel/KernelPort';
import { mapToLatLng } from '../../domain/coordinates/Coordinates';
import type { CoordinateReference } from '../../domain/models/ModelRecord';
import { isFatalWorkerErrorCode } from '../../domain/kernel/kernelErrors';
import { cacheUsage, clearCache } from './geometryCache';
import {
  drawingRequest,
  frameExcludesAll,
  frameModels,
  relativeModelTransform,
  transformSlabQueryToSource,
  wireColouring,
  wireElementGroups
} from './drawingRequest';
import {
  boxesOverlap,
  capsuleBounds,
  compareCapsuleHits,
  compareSweptHits,
  sweptBounds,
  type FlatBox
} from './sweptBounds';
import type { SheetDiagnostic, StreamStep, WorkerRequest, WorkerResponse } from './protocol';
import { getLocale, subscribeLocale, t } from '../../shared/i18n';

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

const isClosed = (error: unknown) => error instanceof KernelError && error.code === 'model-not-open';

/** Size the slicer Worker aims for in each piece of the streamed master grid DXF. */
const MASTER_DXF_CHUNK_BYTES = 16 * 1024 * 1024;

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/**
 * One Worker, with its own WASM instance, per model. A crash stays inside its model, and
 * closing a model returns all its memory, which a shared instance could never do: WASM
 * memory only grows.
 */
class ModelWorker {
  private worker = new Worker(new URL('./kernel.worker.ts', import.meta.url), { type: 'module' });
  private nextRequest = 0;
  private pending = new Map<number, Pending>();
  private closed = false;
  private readonly onFatalError?: (error: KernelError) => void;
  private readonly stopLocaleSync: () => void;

  constructor(onFatalError?: (error: KernelError) => void) {
    this.onFatalError = onFatalError;
    // The Worker has its own copy of the catalogues: it follows the page's language (C18).
    const sendLocale = () => void this.call({ op: 'set-locale', locale: getLocale() }).catch(() => {});
    sendLocale();
    this.stopLocaleSync = subscribeLocale(sendLocale);
    this.worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      this.pending.delete(data.id);
      if (data.ok) {
        pending.resolve(data.value);
      } else {
        const error = new KernelError(data.code, data.message, data.offset);
        pending.reject(error);
        if (!this.closed && isFatalWorkerErrorCode(data.code)) {
          this.onFatalError?.(error);
        }
      }
    };
    this.worker.onerror = (event) => {
      const error = new KernelError('internal', event.message || t('infra.kernelStopped'));
      this.rejectAll(error);
      if (!this.closed) {
        this.onFatalError?.(error);
      }
    };
  }

  private rejectAll(error: Error): void {
    this.pending.forEach(({ reject }) => reject(error));
    this.pending.clear();
  }

  call<T>(request: WorkerRequest, transfer: Transferable[] = []): Promise<T> {
    // A terminated Worker never answers: anyone still walking a stream or a relay must hear so.
    if (this.closed) {
      return Promise.reject(new KernelError('model-not-open', t('infra.modelClosed')));
    }
    const id = this.nextRequest++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as Pending['resolve'], reject });
      this.worker.postMessage({ id, request }, transfer);
    });
  }

  /** Simulates or propagates a fatal Worker crash, rejecting pending calls and notifying listeners. */
  crash(error: KernelError): void {
    this.rejectAll(error);
    if (!this.closed) {
      this.onFatalError?.(error);
    }
  }

  /** Stops at once, even in the middle of evaluating an element. */
  terminate(): void {
    this.closed = true;
    this.stopLocaleSync();
    this.worker.terminate();
    this.rejectAll(new KernelError('model-not-open', t('infra.modelClosed')));
  }
}

/** A verified map conversion is surveyed, while IfcSite is often approximate: docs/05 section 2. */
function withMapPosition(reference: CoordinateReference): CoordinateReference {
  const { confidence, crsId, localToMap } = reference;
  if (confidence !== 'verified' || !crsId || !localToMap) return reference;
  const latLng = mapToLatLng(crsId, localToMap[12], localToMap[13]);
  return latLng ? { ...reference, latLng } : reference;
}

const lostModel = (modelId: ModelId): KernelDiagnostic => ({
  severity: 'warning',
  code: 'drawing-model-lost',
  message: t('infra.modelOmittedFromDrawing'),
  modelId
});

/** Our Rust kernel. Every model and every drawing has its own Worker and WASM instance. */
export class WasmKernelAdapter implements KernelPort {
  private workers = new Map<ModelId, ModelWorker>();
  private references = new Map<ModelId, CoordinateReference>();
  private placements = new Map<ModelId, readonly number[]>();
  private sheets = new Map<DrawingId, ModelWorker>();
  private grids = new Map<DrawingGridId, ModelWorker>();
  private nextGrid = 0;
  private crashListeners = new Set<(modelId: ModelId, error: KernelError) => void>();
  private nextDrawing = 0;
  private drawings: Promise<unknown> = Promise.resolve();

  onModelCrash(listener: (modelId: ModelId, error: KernelError) => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }

  private handleWorkerCrash(modelId: ModelId, worker: ModelWorker, error: KernelError): void {
    if (this.workers.get(modelId) !== worker) return;
    worker.terminate();
    this.workers.delete(modelId);
    this.references.delete(modelId);
    this.placements.delete(modelId);
    for (const listener of this.crashListeners) {
      try {
        listener(modelId, error);
      } catch (err) {
        console.error('Error in model crash listener:', err);
      }
    }
  }

  /** Terminates a model's Worker as if it crashed, for E2E verification of Worker crash recovery. */
  crashModelForTest(
    modelId: ModelId,
    message = t('infra.kernelStoppedWorker')
  ): void {
    const worker = this.workers.get(modelId);
    if (!worker) return;
    worker.crash(new KernelError('internal', message));
  }

  private workerOf(modelId: ModelId): ModelWorker {
    const worker = this.workers.get(modelId);
    if (!worker) throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
    return worker;
  }

  async openModel(
    modelId: ModelId,
    bytes: ArrayBuffer,
    onProgress?: ProgressHandler
  ): Promise<ModelSummary> {
    if (this.workers.has(modelId)) {
      throw new KernelError('internal', t('infra.modelAlreadyOpen', { modelId }));
    }
    const worker: ModelWorker = new ModelWorker((error) => {
      this.handleWorkerCrash(modelId, worker, error);
    });
    this.workers.set(modelId, worker);
    onProgress?.(t('infra.phaseParsingIfc'), 0);
    try {
      const opened = await worker.call<ModelSummary>({ op: 'open', modelId, bytes }, [bytes]);
      const coordinateReference = withMapPosition(opened.coordinateReference);
      this.references.set(modelId, coordinateReference);
      onProgress?.(t('infra.phaseParsingIfc'), 100);
      return { ...opened, coordinateReference };
    } catch (error) {
      await this.closeModel(modelId);
      throw error;
    }
  }

  async placeModel(
    modelId: ModelId,
    placement: readonly number[] | null,
    reference: CoordinateReference
  ): Promise<void> {
    if (placement) {
      await this.workerOf(modelId).call({ op: 'place', placement: [...placement] });
      this.placements.set(modelId, placement);
    }
    this.references.set(modelId, reference);
  }

  async *streamGeometry(modelId: ModelId): AsyncIterable<GeometryEvent> {
    const worker = this.workerOf(modelId);
    try {
      await worker.call({ op: 'start-stream' });
      for (;;) {
        const step = await worker.call<StreamStep>({ op: 'next-batch' });
        if ('complete' in step) {
          yield step.complete;
          return;
        }
        yield { type: 'batch', batch: step.batch };
        yield {
          type: 'progress',
          processedElements: step.processedElements,
          totalElements: step.totalElements
        };
      }
    } catch (error) {
      if (!isClosed(error)) throw error;
    }
  }

  async getElementDetails(ref: ElementRef): Promise<ElementDetails | null> {
    const { modelId, expressId } = ref;
    const worker = this.workers.get(modelId);
    if (!worker) return null;
    try {
      const details = await worker.call<Omit<ElementDetails, 'modelId'> | null>({
        op: 'details',
        expressId
      });
      return details && { ...details, modelId };
    } catch (error) {
      if (isClosed(error)) return null;
      throw error;
    }
  }

  async getElementSnapshots(modelId: ModelId): Promise<ElementSnapshot[]> {
    const worker = this.workers.get(modelId);
    if (!worker) return [];
    try {
      return await worker.call<ElementSnapshot[]>({ op: 'snapshots' });
    } catch (error) {
      if (isClosed(error)) return [];
      throw error;
    }
  }

  async getSpatialTree(modelId: ModelId): Promise<SpatialTree | null> {
    const worker = this.workers.get(modelId);
    if (!worker) return null;
    try {
      return await worker.call<SpatialTree | null>({ op: 'tree' });
    } catch (error) {
      if (isClosed(error)) return null;
      throw error;
    }
  }

  async findElements(modelId: ModelId, query: ElementQuery): Promise<number[]> {
    const worker = this.workers.get(modelId);
    if (!worker) return [];
    try {
      return await worker.call<number[]>({ op: 'find', query });
    } catch (error) {
      if (isClosed(error)) return [];
      throw error;
    }
  }

  async elementMesh(modelId: ModelId, expressId: number): Promise<ElementMesh | null> {
    const worker = this.workers.get(modelId);
    if (!worker) return null;
    try {
      return await worker.call<ElementMesh | null>({ op: 'mesh', expressId });
    } catch (error) {
      if (isClosed(error)) return null;
      throw error;
    }
  }

  /** One at a time: a model holds one drawing state. Failures must not stop the queue. */
  generateDrawing(
    modelIds: readonly ModelId[],
    options: DrawingOptions,
    onProgress?: ProgressHandler
  ): Promise<GeneratedDrawing> {
    const run = this.drawings.then(() => this.draw(modelIds, options, onProgress));
    this.drawings = run.catch(() => undefined);
    return run;
  }

  /** Pulls a model's chunks into the sheet. A failure on the model's side loses that model only. */
  private async relay(
    worker: ModelWorker,
    sheet: ModelWorker,
    index: number,
    request: number[],
    colouring: { labels: string[]; colours: number[]; elementGroups: Uint32Array }
  ): Promise<KernelDiagnostic[] | null> {
    try {
      await worker.call({ op: 'draw-start', request, ...colouring });
    } catch {
      return null;
    }
    for (;;) {
      let chunk: ArrayBuffer | null;
      try {
        chunk = await worker.call<ArrayBuffer | null>({ op: 'draw-next' });
      } catch {
        await sheet.call({ op: 'sheet-drop', modelIndex: index });
        return null;
      }
      if (!chunk) break;
      // Waiting here is the backpressure: nothing piles up in the message queue.
      await sheet.call({ op: 'sheet-add', modelIndex: index, chunk }, [chunk]);
    }
    try {
      return await worker.call<KernelDiagnostic[]>({ op: 'draw-finish' });
    } catch {
      await sheet.call({ op: 'sheet-drop', modelIndex: index });
      return null;
    }
  }

  private async draw(
    modelIds: readonly ModelId[],
    options: DrawingOptions,
    onProgress?: ProgressHandler
  ): Promise<GeneratedDrawing> {
    const listed = modelIds.length > 0 ? modelIds : Array.from(this.workers.keys());
    const models = listed.map((modelId) => ({
      modelId,
      open: this.workers.has(modelId),
      reference: this.references.get(modelId)
    }));
    const { included, crsId, diagnostics } = frameModels(options.frame, models);
    if (frameExcludesAll(models, included)) {
      const reason = diagnostics[0]?.message ?? t('infra.noModelFitsFrame');
      throw new KernelError('drawing-frame-empty', reason);
    }

    const sheet = new ModelWorker();
    try {
      const groups = wireColouring(options.colouring);
      await sheet.call({ op: 'sheet-new', request: drawingRequest(options), ...groups });
      const kept = new Map<number, ModelId>();
      for (const [done, { index, modelId, localToMap }] of included.entries()) {
        onProgress?.(t('infra.phaseSlicingModels'), Math.round((done / included.length) * 90));
        const worker = this.workers.get(modelId);
        const request = drawingRequest(options, localToMap);
        const colouring = { ...groups, elementGroups: wireElementGroups(options.colouring, modelId) };
        const found = worker ? await this.relay(worker, sheet, index, request, colouring) : null;
        if (found) {
          kept.set(index, modelId);
          diagnostics.push(...found.map((diagnostic) => ({ ...diagnostic, modelId })));
        } else {
          diagnostics.push(lostModel(modelId));
        }
      }
      // A model that finished its relay can still close while the next one runs.
      for (const [index, modelId] of kept) {
        if (!this.workers.has(modelId)) {
          await sheet.call({ op: 'sheet-drop', modelIndex: index });
          kept.delete(index);
          diagnostics.push(lostModel(modelId));
        }
      }
      if (kept.size === 0) {
        throw new KernelError('model-not-open', t('infra.noModelAvailableForDrawing'));
      }

      onProgress?.(t('infra.phaseGeneratingDrawing'), 95);
      const report = await sheet.call<SheetDiagnostic[]>({ op: 'sheet-generate' });
      for (const { modelIndex, ...diagnostic } of report) {
        const modelId = modelIndex === undefined ? undefined : kept.get(modelIndex);
        diagnostics.push(modelId ? { ...diagnostic, modelId } : diagnostic);
      }
      onProgress?.(t('infra.phaseGeneratingDrawing'), 100);

      const drawingId = `drawing-${this.nextDrawing++}`;
      this.sheets.set(drawingId, sheet);
      return { drawingId, frame: options.frame, crsId, diagnostics };
    } catch (error) {
      sheet.terminate();
      throw error;
    }
  }

  async exportDrawing(drawingId: DrawingId, config: DrawingExportConfig): Promise<ExportedDrawing> {
    const sheet = this.sheets.get(drawingId);
    if (!sheet) throw new KernelError('drawing-not-found', t('infra.drawingNotFound'));
    const svg = config.format === 'svg';
    const bytes = await sheet.call<Uint8Array>({
      op: 'sheet-export',
      svg,
      scale: config.units === 'mm' ? 1000 : 1,
      showHidden: config.showHiddenLines,
      showHatching: config.showHatching,
      comment: config.crsComment
    });
    return svg
      ? {
          content: new TextDecoder().decode(bytes),
          mimeType: 'image/svg+xml',
          filename: `${config.fileName}.svg`
        }
      : { content: bytes, mimeType: 'application/dxf', filename: `${config.fileName}.dxf` };
  }

  async discardDrawing(drawingId: DrawingId): Promise<void> {
    this.sheets.get(drawingId)?.terminate();
    this.sheets.delete(drawingId);
  }

  /** The grid has a Worker of its own, since each drawing's Worker ends with the drawing. */
  async createDrawingGrid(): Promise<DrawingGridId> {
    const grid = new ModelWorker();
    try {
      await grid.call({ op: 'grid-new' });
    } catch (error) {
      grid.terminate();
      throw error;
    }
    const gridId = `grid-${this.nextGrid++}`;
    this.grids.set(gridId, grid);
    return gridId;
  }

  async addDrawingToGrid(gridId: DrawingGridId, drawingId: DrawingId, cell: DrawingGridCell): Promise<void> {
    const grid = this.grids.get(gridId);
    if (!grid) throw new KernelError('internal', t('infra.gridNotFound'));
    const sheet = this.sheets.get(drawingId);
    if (!sheet) throw new KernelError('drawing-not-found', t('infra.drawingNotFound'));
    const bytes = await sheet.call<Uint8Array>({ op: 'sheet-grid-cell' });
    await grid.call(
      { op: 'grid-add', cell: bytes, pkM: cell.pkM, pkLabel: cell.pkLabel, title: cell.title },
      [bytes.buffer as ArrayBuffer]
    );
  }

  async writeDrawingGrid(
    gridId: DrawingGridId,
    options: DrawingGridOptions,
    onChunk: (chunk: Uint8Array) => Promise<void>,
    signal?: AbortSignal
  ): Promise<void> {
    const grid = this.grids.get(gridId);
    if (!grid) throw new KernelError('internal', t('infra.gridNotFound'));
    await grid.call({
      op: 'grid-begin',
      columns: options.columns ?? 0,
      marginM: options.marginM ?? 1.0,
      includeHidden: options.includeHiddenLines,
      includeHatch: options.includeHatching
    });
    for (;;) {
      if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');
      const chunk = await grid.call<Uint8Array | undefined>({
        op: 'grid-next',
        targetBytes: MASTER_DXF_CHUNK_BYTES
      });
      if (!chunk) break;
      await onChunk(chunk);
    }
  }

  async discardDrawingGrid(gridId: DrawingGridId): Promise<void> {
    this.grids.get(gridId)?.terminate();
    this.grids.delete(gridId);
  }

  async closeModel(modelId: ModelId): Promise<void> {
    this.workers.get(modelId)?.terminate();
    this.workers.delete(modelId);
    this.references.delete(modelId);
    this.placements.delete(modelId);
  }

  /** The browser's geometry cache (origin private file system), shared by every model Worker. */
  async getCacheUsage(): Promise<{ models: number; bytes: number }> {
    return await cacheUsage();
  }

  async clearCache(): Promise<void> {
    await clearCache();
  }

  async detectClashes(
    request: ClashRequest,
    onProgress?: ProgressHandler
  ): Promise<ClashReport> {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const clearanceM =
      Number.isFinite(request.clearanceM) && request.clearanceM > 0 ? request.clearanceM : 0;
    const maxResults =
      request.maxResults !== undefined && request.maxResults > 0
        ? Math.floor(request.maxResults)
        : 5000;
    const diagnostics: KernelDiagnostic[] = [];

    // Collect deduplicated requested expressIds per open model.
    const modelIndexById = new Map<ModelId, number>();
    const modelIds: ModelId[] = [];
    const wantedByModel = new Map<ModelId, Set<number>>();
    const registerSpec = (modelId: ModelId, expressIds: readonly number[]) => {
      if (expressIds.length === 0) return;
      if (!this.workers.has(modelId)) {
        if (!diagnostics.some((d) => d.code === 'clash-model-not-open' && d.modelId === modelId)) {
          diagnostics.push({
            severity: 'warning',
            code: 'clash-model-not-open',
            message: t('infra.modelOmittedFromClash'),
            modelId
          });
        }
        return;
      }
      if (!modelIndexById.has(modelId)) {
        modelIndexById.set(modelId, modelIds.length);
        modelIds.push(modelId);
      }
      let set = wantedByModel.get(modelId);
      if (!set) {
        set = new Set<number>();
        wantedByModel.set(modelId, set);
      }
      for (const id of expressIds) set.add(id);
    };

    for (const s of request.setA) registerSpec(s.modelId, s.expressIds);
    for (const s of request.setB) registerSpec(s.modelId, s.expressIds);

    if (modelIds.length === 0) {
      return {
        clashes: [],
        broadPhasePairs: 0,
        testedPairs: 0,
        truncated: false,
        elapsedMs: 0,
        diagnostics
      };
    }

    // Phase 1: compact f64 AABBs per open model (52 B/element).
    onProgress?.(t('infra.phaseComputingBounds'), 5);
    const boundsByModel = new Map<ModelId, Map<number, [number, number, number, number, number, number]>>();
    for (const [idx, modelId] of modelIds.entries()) {
      const worker = this.workers.get(modelId);
      if (!worker) continue;
      const ids = Array.from(wantedByModel.get(modelId) ?? []).sort((a, b) => a - b);
      const idBuf = new Uint32Array(ids);
      let flat: Float64Array;
      try {
        flat = await worker.call<Float64Array>(
          { op: 'clash-bounds', expressIds: idBuf },
          [idBuf.buffer]
        );
      } catch (err) {
        if (isClosed(err)) continue;
        throw err;
      }
      const map = new Map<number, [number, number, number, number, number, number]>();
      for (let i = 0; i + 6 < flat.length; i += 7) {
        map.set(flat[i], [
          flat[i + 1],
          flat[i + 2],
          flat[i + 3],
          flat[i + 4],
          flat[i + 5],
          flat[i + 6]
        ]);
      }
      boundsByModel.set(modelId, map);
      onProgress?.(t('infra.phaseComputingBounds'), 5 + Math.round(((idx + 1) / modelIds.length) * 20));
    }

    interface BroadRef {
      modelId: ModelId;
      modelIdx: number;
      expressId: number;
      box: [number, number, number, number, number, number];
    }

    const packSide = (specs: readonly { modelId: ModelId; expressIds: readonly number[] }[]) => {
      const items: BroadRef[] = [];
      const seen = new Set<string>();
      for (const spec of specs) {
        const modelIdx = modelIndexById.get(spec.modelId);
        const boxes = boundsByModel.get(spec.modelId);
        if (modelIdx === undefined || !boxes) continue;
        for (const expressId of spec.expressIds) {
          const box = boxes.get(expressId);
          if (!box) continue;
          const key = `${modelIdx}:${expressId}`;
          if (seen.has(key)) continue;
          seen.add(key);
          items.push({ modelId: spec.modelId, modelIdx, expressId, box });
        }
      }
      const flat = new Float64Array(items.length * 8);
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const o = i * 8;
        flat[o] = it.modelIdx;
        flat[o + 1] = it.expressId;
        flat[o + 2] = it.box[0];
        flat[o + 3] = it.box[1];
        flat[o + 4] = it.box[2];
        flat[o + 5] = it.box[3];
        flat[o + 6] = it.box[4];
        flat[o + 7] = it.box[5];
      }
      return { items, flat };
    };

    const sideA = packSide(request.setA);
    const sideB = packSide(request.setB);
    if (sideA.items.length === 0 || sideB.items.length === 0) {
      const elapsedMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      );
      return {
        clashes: [],
        broadPhasePairs: 0,
        testedPairs: 0,
        truncated: false,
        elapsedMs,
        diagnostics
      };
    }

    // Phase 2 & 3: dedicated short-lived ClashWorker (16 MiB bounded LRU cache), terminated in finally.
    const clashWorker = new ModelWorker();
    const MAX_CACHE_BYTES = 16 * 1024 * 1024;
    try {
      await clashWorker.call({ op: 'clash-new', maxCacheBytes: MAX_CACHE_BYTES });
      onProgress?.(t('infra.phaseBroadPhase'), 30);
      const rawPairs = await clashWorker.call<Uint32Array>(
        { op: 'clash-broad', aFlat: sideA.flat, bFlat: sideB.flat, clearanceM },
        [sideA.flat.buffer, sideB.flat.buffer]
      );
      const broadPhasePairs = rawPairs.length / 2;
      if (broadPhasePairs === 0) {
        const elapsedMs = Math.round(
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
        );
        return {
          clashes: [],
          broadPhasePairs: 0,
          testedPairs: 0,
          truncated: false,
          elapsedMs,
          diagnostics
        };
      }

      // Choose the larger unique side as the outer streaming loop, and cache the smaller side.
      const uniqueA = new Set<number>();
      const uniqueB = new Set<number>();
      for (let i = 0; i < rawPairs.length; i += 2) {
        uniqueA.add(rawPairs[i]);
        uniqueB.add(rawPairs[i + 1]);
      }
      const outerIsA = uniqueA.size > uniqueB.size;

      interface GroupedPair {
        refA: BroadRef;
        refB: BroadRef;
        cached: BroadRef;
      }
      const groups = new Map<string, { outer: BroadRef; pairs: GroupedPair[] }>();
      for (let i = 0; i < rawPairs.length; i += 2) {
        const refA = sideA.items[rawPairs[i]];
        const refB = sideB.items[rawPairs[i + 1]];
        const outer = outerIsA ? refA : refB;
        const cached = outerIsA ? refB : refA;
        const key = `${outer.modelIdx}:${outer.expressId}`;
        let group = groups.get(key);
        if (!group) {
          group = { outer, pairs: [] };
          groups.set(key, group);
        }
        group.pairs.push({ refA, refB, cached });
      }

      type RawMeshPayload = { positions: Float64Array; indices: Uint32Array } | null;
      type TestReply =
        | { status: 'miss' }
        | { status: 'none' }
        | { status: 'hit'; data: Float64Array };

      const fetchRawMesh = async (ref: BroadRef): Promise<RawMeshPayload> => {
        const w = this.workers.get(ref.modelId);
        if (!w) return null;
        try {
          return await w.call<RawMeshPayload>({ op: 'clash-mesh', expressId: ref.expressId });
        } catch (err) {
          if (isClosed(err)) return null;
          throw err;
        }
      };

      const sentToCache = new Set<string>();
      const emptyMeshes = new Set<string>();
      const clashes: ClashResultItem[] = [];
      let testedPairs = 0;
      let truncated = false;

      const ensureCached = async (ref: BroadRef, forceRefetch = false): Promise<boolean> => {
        const key = `${ref.modelIdx}:${ref.expressId}`;
        if (emptyMeshes.has(key)) return false;
        if (!forceRefetch && sentToCache.has(key)) return true;
        const raw = await fetchRawMesh(ref);
        if (!raw || raw.indices.length === 0) {
          emptyMeshes.add(key);
          return false;
        }
        const ok = await clashWorker.call<boolean>(
          {
            op: 'clash-cache',
            modelIndex: ref.modelIdx,
            expressId: ref.expressId,
            positions: raw.positions,
            indices: raw.indices
          },
          [raw.positions.buffer, raw.indices.buffer]
        );
        if (ok) {
          sentToCache.add(key);
        } else {
          emptyMeshes.add(key);
        }
        return ok;
      };

      let donePairs = 0;
      let lastPct = 30;
      for (const { outer, pairs } of groups.values()) {
        if (truncated) break;
        const outerKey = `${outer.modelIdx}:${outer.expressId}`;
        if (emptyMeshes.has(outerKey)) {
          donePairs += pairs.length;
          continue;
        }
        const outerRaw = await fetchRawMesh(outer);
        if (!outerRaw || outerRaw.indices.length === 0) {
          emptyMeshes.add(outerKey);
          donePairs += pairs.length;
          continue;
        }
        const activeOk = await clashWorker.call<boolean>(
          {
            op: 'clash-set-active',
            modelIndex: outer.modelIdx,
            expressId: outer.expressId,
            positions: outerRaw.positions,
            indices: outerRaw.indices
          },
          [outerRaw.positions.buffer, outerRaw.indices.buffer]
        );
        if (!activeOk) {
          donePairs += pairs.length;
          continue;
        }

        for (const pair of pairs) {
          if (clashes.length >= maxResults) {
            truncated = true;
            break;
          }
          const ok = await ensureCached(pair.cached, false);
          if (!ok) {
            donePairs++;
            continue;
          }
          let reply = await clashWorker.call<TestReply>({
            op: 'clash-test',
            cachedModel: pair.cached.modelIdx,
            cachedId: pair.cached.expressId,
            clearanceM
          });
          if (reply.status === 'miss') {
            // LRU evicted this entry: re-fetch once and retry.
            const recached = await ensureCached(pair.cached, true);
            if (!recached) {
              donePairs++;
              continue;
            }
            reply = await clashWorker.call<TestReply>({
              op: 'clash-test',
              cachedModel: pair.cached.modelIdx,
              cachedId: pair.cached.expressId,
              clearanceM
            });
          }
          testedPairs++;
          donePairs++;
          if (reply.status === 'hit') {
            const d = reply.data;
            const kind = d[0] === 1 ? 'hard' : 'soft';
            const volumeM3 = Number.isFinite(d[3]) ? d[3] : undefined;
            clashes.push({
              elementA: { modelId: pair.refA.modelId, expressId: pair.refA.expressId },
              elementB: { modelId: pair.refB.modelId, expressId: pair.refB.expressId },
              kind,
              penetrationM: d[1],
              gapM: d[2],
              volumeM3,
              point: [d[4], d[5], d[6]],
              bounds: {
                min: { x: d[7], y: d[8], z: d[9] },
                max: { x: d[10], y: d[11], z: d[12] }
              }
            });
          }
        }

        const pct = 30 + Math.round((donePairs / broadPhasePairs) * 69);
        if (pct > lastPct) {
          lastPct = pct;
          onProgress?.(t('infra.phaseCheckingClashes'), pct);
        }
      }

      clashes.sort((x, y) => {
        if (x.kind !== y.kind) return x.kind === 'hard' ? -1 : 1;
        if (x.kind === 'hard') {
          if (y.penetrationM !== x.penetrationM) return y.penetrationM - x.penetrationM;
        } else if (x.gapM !== y.gapM) {
          return x.gapM - y.gapM;
        }
        return (
          x.elementA.modelId.localeCompare(y.elementA.modelId) ||
          x.elementA.expressId - y.elementA.expressId ||
          x.elementB.modelId.localeCompare(y.elementB.modelId) ||
          x.elementB.expressId - y.elementB.expressId
        );
      });

      onProgress?.(t('infra.phaseCheckingClashes'), 100);
      const elapsedMs = Math.round(
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt
      );
      return {
        clashes,
        broadPhasePairs,
        testedPairs,
        truncated,
        elapsedMs,
        diagnostics
      };
    } finally {
      clashWorker.terminate();
    }
  }

  /**
   * Elements of models that are not open, or without geometry, are left out. Hits come grouped
   * by query, in request order: earliest first for swept motion, worst first for capsules.
   */
  async detectSweptCollisions(
    request: SweptCollisionRequest,
    onProgress?: ProgressHandler
  ): Promise<SweptCollisionReport> {
    const startedAt = performance.now();
    const maxHits =
      request.maxHitsPerQuery !== undefined && request.maxHitsPerQuery > 0
        ? Math.max(1, Math.floor(request.maxHitsPerQuery))
        : Infinity;
    const clearanceOf = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
    const keyOf = (ref: ElementRef) => `${ref.modelId}:${ref.expressId}`;
    const report = (sweptHits: SweptCollisionHit[], capsuleHits: SweptCollisionHit[]) => ({
      sweptHits,
      capsuleHits,
      elapsedMs: Math.round(performance.now() - startedAt)
    });

    // Phase 1: compact f64 AABBs, to fetch only the meshes a path or a capsule can reach.
    const wantedByModel = new Map<ModelId, Set<number>>();
    const want = (ref: ElementRef) => {
      if (!this.workers.has(ref.modelId)) return;
      let ids = wantedByModel.get(ref.modelId);
      if (!ids) wantedByModel.set(ref.modelId, (ids = new Set()));
      ids.add(ref.expressId);
    };
    for (const query of request.sweptQueries) {
      want(query.movingElement);
      query.obstacles.forEach(want);
    }
    for (const query of request.capsuleQueries) query.obstacles.forEach(want);
    if (wantedByModel.size === 0) return report([], []);

    onProgress?.(t('infra.phaseComputingBounds'), 5);
    const modelIndexById = new Map([...wantedByModel.keys()].map((id, idx) => [id, idx]));
    const boxes = new Map<string, FlatBox>();
    for (const [modelId, ids] of wantedByModel) {
      const expressIds = new Uint32Array(ids).sort();
      try {
        const flat = await this.workers
          .get(modelId)
          ?.call<Float64Array>({ op: 'clash-bounds', expressIds }, [expressIds.buffer]);
        for (let i = 0; flat && i + 6 < flat.length; i += 7) {
          boxes.set(keyOf({ modelId, expressId: flat[i] }), [
            flat[i + 1],
            flat[i + 2],
            flat[i + 3],
            flat[i + 4],
            flat[i + 5],
            flat[i + 6]
          ]);
        }
      } catch (err) {
        if (!isClosed(err)) throw err;
      }
    }

    const reachable = (
      box: FlatBox | null,
      obstacles: readonly ElementRef[],
      clearanceM: number,
      exclude?: string
    ): ElementRef[] => {
      if (!box) return [];
      const unique = new Map(obstacles.map((ref) => [keyOf(ref), ref]));
      if (exclude !== undefined) unique.delete(exclude);
      return [...unique].flatMap(([key, ref]) => {
        const other = boxes.get(key);
        return other && boxesOverlap(box, other, clearanceM) ? [ref] : [];
      });
    };
    const swept = request.sweptQueries.map((query) => {
      const clearanceM = clearanceOf(query.clearanceM);
      const movingKey = keyOf(query.movingElement);
      const box = boxes.get(movingKey);
      const path = box ? sweptBounds(box, query.posesFlat) : null;
      return { query, clearanceM, obstacles: reachable(path, query.obstacles, clearanceM, movingKey) };
    });
    const capsules = request.capsuleQueries.map((query) => {
      const clearanceM = clearanceOf(query.clearanceM);
      const box = capsuleBounds(query.capsulesFlat);
      return { query, clearanceM, obstacles: reachable(box, query.obstacles, clearanceM) };
    });
    const totalPairs = [...swept, ...capsules].reduce((sum, q) => sum + q.obstacles.length, 0);
    if (totalPairs === 0) {
      onProgress?.(t('infra.phaseCheckingClashes'), 100);
      return report([], []);
    }

    // Phase 2: dedicated short-lived ClashWorker (16 MiB bounded LRU cache), terminated in finally.
    type RawMeshPayload = { positions: Float64Array; indices: Uint32Array } | null;
    type TestReply = { status: 'miss' | 'none' } | { status: 'hit'; data: Float64Array };
    const clashWorker = new ModelWorker();
    try {
      await clashWorker.call({ op: 'clash-new', maxCacheBytes: 16 * 1024 * 1024 });
      const emptyMeshes = new Set<string>();

      /** Moves an element's mesh from its model Worker to the clash Worker. */
      const sendMesh = async (op: 'clash-cache' | 'clash-set-active', ref: ElementRef) => {
        const key = keyOf(ref);
        if (emptyMeshes.has(key)) return false;
        let raw: RawMeshPayload = null;
        try {
          raw =
            (await this.workers
              .get(ref.modelId)
              ?.call<RawMeshPayload>({ op: 'clash-mesh', expressId: ref.expressId })) ?? null;
        } catch (err) {
          if (!isClosed(err)) throw err;
        }
        const ok =
          raw !== null &&
          raw.indices.length > 0 &&
          (await clashWorker.call<boolean>(
            {
              op,
              modelIndex: modelIndexById.get(ref.modelId) ?? 0,
              expressId: ref.expressId,
              positions: raw.positions,
              indices: raw.indices
            },
            [raw.positions.buffer, raw.indices.buffer]
          ));
        if (!ok) emptyMeshes.add(key);
        return ok;
      };

      /** Tests one obstacle, sending its mesh first if the cache lacks or has evicted it. */
      const testObstacle = async (
        ref: ElementRef,
        test: (cachedModel: number, cachedId: number) => WorkerRequest
      ): Promise<Float64Array | null> => {
        const message = test(modelIndexById.get(ref.modelId) ?? 0, ref.expressId);
        let reply = await clashWorker.call<TestReply>(message);
        if (reply.status === 'miss' && (await sendMesh('clash-cache', ref))) {
          reply = await clashWorker.call<TestReply>(message);
        }
        return reply.status === 'hit' ? reply.data : null;
      };

      let donePairs = 0;
      let lastPct = 5;
      const advance = (pairs: number) => {
        donePairs += pairs;
        const pct = 5 + Math.floor((donePairs / totalPairs) * 94);
        if (pct > lastPct) {
          lastPct = pct;
          onProgress?.(t('infra.phaseCheckingClashes'), pct);
        }
      };

      const sweptHits: SweptCollisionHit[] = [];
      for (const { query, clearanceM, obstacles } of swept) {
        if (obstacles.length === 0) continue;
        if (!(await sendMesh('clash-set-active', query.movingElement))) {
          advance(obstacles.length);
          continue;
        }
        const posesFlat = Float64Array.from(query.posesFlat);
        const hits: SweptCollisionHit[] = [];
        for (const obstacle of obstacles) {
          const d = await testObstacle(obstacle, (cachedModel, cachedId) => ({
            op: 'clash-test-swept',
            cachedModel,
            cachedId,
            posesFlat,
            clearanceM
          }));
          if (d) {
            hits.push({
              queryId: query.queryId,
              obstacle: { modelId: obstacle.modelId, expressId: obstacle.expressId },
              kind: d[0] === 1 ? 'hard' : 'soft',
              tOrSegment: d[1],
              penetrationM: d[2],
              gapM: d[3],
              point: [d[4], d[5], d[6]]
            });
          }
          advance(1);
        }
        sweptHits.push(...hits.sort(compareSweptHits).slice(0, maxHits));
      }

      const capsuleHits: SweptCollisionHit[] = [];
      for (const { query, clearanceM, obstacles } of capsules) {
        const capsulesFlat = Float64Array.from(query.capsulesFlat);
        const hits: SweptCollisionHit[] = [];
        for (const obstacle of obstacles) {
          const d = await testObstacle(obstacle, (cachedModel, cachedId) => ({
            op: 'clash-test-capsules',
            cachedModel,
            cachedId,
            capsulesFlat,
            clearanceM
          }));
          if (d) {
            hits.push({
              queryId: query.queryId,
              obstacle: { modelId: obstacle.modelId, expressId: obstacle.expressId },
              kind: d[1] === 1 ? 'hard' : 'soft',
              tOrSegment: d[0],
              penetrationM: d[2],
              gapM: d[3],
              point: [d[4], d[5], d[6]]
            });
          }
          advance(1);
        }
        capsuleHits.push(...hits.sort(compareCapsuleHits).slice(0, maxHits));
      }

      onProgress?.(t('infra.phaseCheckingClashes'), 100);
      return report(sweptHits, capsuleHits);
    } finally {
      clashWorker.terminate();
    }
  }

  async exportClashAlignmentDxf(
    request: ClashAlignmentDxfRequest,
    onProgress?: ProgressHandler,
    signal?: AbortSignal
  ): Promise<ClashAlignmentDxfBatch> {
    const activeModelIds = request.modelIds.filter((id) => this.workers.has(id));
    if (activeModelIds.length === 0 || request.sections.length === 0) {
      return { sections: [] };
    }

    const slicerWorker = new ModelWorker();
    const onAbort = () => slicerWorker.terminate();
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      if (signal?.aborted) {
        throw new DOMException(t('infra.exportCancelled'), 'AbortError');
      }

      await slicerWorker.call({
        op: 'clash-batch-new',
        exportTimeMs: Date.now(),
        includeSvg: request.sections.length <= 1 || request.includeMasterGrid === false
      });
      for (const modelId of activeModelIds) {
        const placement = this.placements.get(modelId);
        if (placement) await slicerWorker.call({ op: 'clash-batch-place', modelId, placement: [...placement] });
      }
      const outputs: ClashAlignmentDxfSectionOutput[] = [];
      const total = request.sections.length;
      const cullEps = 0.05;
      const modelIndexById = new Map<ModelId, number>();
      activeModelIds.forEach((id, idx) => modelIndexById.set(id, idx));

      for (let i = 0; i < total; i++) {
        if (signal?.aborted) {
          throw new DOMException(t('infra.exportCancelled'), 'AbortError');
        }
        const sec = request.sections[i];
        const targetRef = this.references.get(sec.modelId);
        onProgress?.(t('infra.phaseSlicingSection', { index: i + 1, total, pk: sec.pkLabel }), Math.round((i / total) * 90));

        for (let mIdx = 0; mIdx < activeModelIds.length; mIdx++) {
          const modelId = activeModelIds[mIdx];
          const modelWorker = this.workers.get(modelId);
          if (!modelWorker) continue;

          const relTransform =
            modelId === sec.modelId
              ? undefined
              : relativeModelTransform(this.references.get(modelId), targetRef);
          const cullQuery = relTransform
            ? transformSlabQueryToSource(
                sec.normal[0],
                sec.normal[1],
                sec.sMin,
                sec.sMax,
                cullEps,
                relTransform
              )
            : {
                tx: sec.normal[0],
                ty: sec.normal[1],
                sMin: sec.sMin,
                sMax: sec.sMax,
                eps: cullEps
              };

          let culledIds: Uint32Array;
          try {
            culledIds = await modelWorker.call<Uint32Array>({
              op: 'clash-cull-slab',
              tx: cullQuery.tx,
              ty: cullQuery.ty,
              sMin: cullQuery.sMin,
              sMax: cullQuery.sMax,
              eps: cullQuery.eps
            });
          } catch (err) {
            if (isClosed(err)) continue;
            throw err;
          }
          if (culledIds.length === 0) continue;

          let chunk: ArrayBuffer;
          try {
            chunk = await modelWorker.call<ArrayBuffer>(
              { op: 'clash-slab-chunk', expressIds: culledIds, transform: relTransform },
              [culledIds.buffer as ArrayBuffer]
            );
          } catch (err) {
            if (isClosed(err)) continue;
            throw err;
          }
          if (chunk.byteLength === 0) continue;

          await slicerWorker.call(
            { op: 'clash-batch-add', modelIndex: mIdx, chunk },
            [chunk]
          );
        }

        const defaultModelIdx = modelIndexById.get(sec.modelId) ?? 0;
        const clashAModelIndices = new Uint32Array(
          sec.clashAIds.map((_, idx) => {
            const mid = sec.clashAModelIds?.[idx] ?? sec.modelId;
            return modelIndexById.get(mid) ?? defaultModelIdx;
          })
        );
        const clashAIds = new Uint32Array(sec.clashAIds);
        const clashBModelIndices = new Uint32Array(
          sec.clashBIds.map((_, idx) => {
            const mid = sec.clashBModelIds?.[idx] ?? sec.modelId;
            return modelIndexById.get(mid) ?? defaultModelIdx;
          })
        );
        const clashBIds = new Uint32Array(sec.clashBIds);
        const clashPointsFlat = new Float64Array(sec.clashPoints.length * 3);
        for (let p = 0; p < sec.clashPoints.length; p++) {
          clashPointsFlat[p * 3] = sec.clashPoints[p][0];
          clashPointsFlat[p * 3 + 1] = sec.clashPoints[p][1];
          clashPointsFlat[p * 3 + 2] = sec.clashPoints[p][2];
        }

        const res = await slicerWorker.call<{
          dxfBytes: Uint8Array;
          svg: string;
          widthM: number;
          heightM: number;
        }>(
          {
            op: 'clash-batch-finish',
            origin: sec.origin,
            normal: sec.normal,
            depthM: sec.depthM,
            clashAModelIndices,
            clashAIds,
            clashAGuids: [...sec.clashAGuids],
            clashAOwners: sec.clashAIds.map((_, idx) => sec.clashAModelIds?.[idx] ?? sec.modelId),
            clashBModelIndices,
            clashBIds,
            clashPointsFlat,
            alignmentPoint: sec.alignmentPoint,
            modelId: sec.modelId,
            pkM: sec.pkM,
            pkLabel: sec.pkLabel,
            sMin: sec.sMin,
            sMax: sec.sMax,
            annotations: [...sec.annotations]
          },
          [
            clashAModelIndices.buffer as ArrayBuffer,
            clashAIds.buffer as ArrayBuffer,
            clashBModelIndices.buffer as ArrayBuffer,
            clashBIds.buffer as ArrayBuffer,
            clashPointsFlat.buffer as ArrayBuffer
          ]
        );

        outputs.push({
          fileName: sec.fileName,
          pkM: sec.pkM,
          pkLabel: sec.pkLabel,
          dxfBytes: res.dxfBytes,
          svg: res.svg,
          widthM: res.widthM,
          heightM: res.heightM
        });
      }

      let masterDxfBytes: Uint8Array | undefined;
      if (request.includeMasterGrid !== false && outputs.length > 0) {
        if (signal?.aborted) {
          throw new DOMException(t('infra.exportCancelled'), 'AbortError');
        }
        onProgress?.(t('infra.phaseGeneratingMasterDxf'), 94);
        // Streamed out in pieces: the master grid of a long bridge outgrows any single wasm32
        // buffer, and is better never held whole on this side either.
        await slicerWorker.call({
          op: 'clash-batch-merge-begin',
          columns: request.gridColumns ?? 0,
          marginM: request.gridMarginM ?? 1.0
        });
        const collected: Uint8Array[] = [];
        for (;;) {
          if (signal?.aborted) {
            throw new DOMException(t('infra.exportCancelled'), 'AbortError');
          }
          const chunk = await slicerWorker.call<Uint8Array | undefined>({
            op: 'clash-batch-merge-next',
            targetBytes: MASTER_DXF_CHUNK_BYTES
          });
          if (!chunk) break;
          if (request.onMasterDxfChunk) {
            await request.onMasterDxfChunk(chunk);
          } else {
            collected.push(chunk);
          }
        }
        if (!request.onMasterDxfChunk) {
          masterDxfBytes = concatBytes(collected);
        }
      }

      onProgress?.(t('infra.phaseDxfReady'), 100);
      return { sections: outputs, masterDxfBytes };
    } finally {
      signal?.removeEventListener('abort', onAbort);
      slicerWorker.terminate();
    }
  }

  async applyClashDxfRoundTrip(
    modelId: ModelId,
    dxfBytes: Uint8Array,
    options?: { conflict?: ClashDxfConflictPolicy }
  ): Promise<ClashDxfRoundTripResult> {
    const conflict = options?.conflict ?? 'ask';
    const nowMs = Date.now();
    // The DXF goes to every open model. Each model takes only its own edits: an element
    // exported from an open model goes back to that model, and one exported in an earlier
    // session (model ids are per session) only to the product carrying its GlobalId. The
    // model the section names goes first, and an edit applied there is excluded elsewhere.
    const open = [...this.workers.keys()];
    if (open.length === 0) {
      throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
    }
    const metaModelId = extractMetaModelIdFromDxf(dxfBytes);
    const first =
      metaModelId !== null && this.workers.has(metaModelId)
        ? metaModelId
        : this.workers.has(modelId)
          ? modelId
          : open[0];
    const order = [first, ...open.filter((id) => id !== first)];

    type Parsed = DxfRoundTripDiffResult & { metadataComplete?: boolean };
    const appliedIndices = new Set<number>();
    const best = new Map<number, { edit: ClashDxfEditItem; rank: number }>();
    const patchedModels: { modelId: ModelId; patchedIfcBytes: Uint8Array; applied: number }[] = [];
    let head: Parsed | null = null;
    let firstBytes: Uint8Array | null = null;
    for (const target of order) {
      const worker = this.workerOf(target);
      const payload = new Uint8Array(dxfBytes);
      const exclude = Uint32Array.from(appliedIndices);
      const res = await worker.call<{ patchedIfcBytes: Uint8Array; diffJson: string }>(
        {
          op: 'clash-roundtrip-apply',
          dxfBytes: payload,
          selfModelId: target,
          openModelIds: open,
          exclude,
          conflict,
          nowMs
        },
        [payload.buffer as ArrayBuffer, exclude.buffer as ArrayBuffer]
      );
      const parsed = JSON.parse(res.diffJson) as Parsed;
      head ??= parsed;
      firstBytes ??= res.patchedIfcBytes;
      let appliedHere = 0;
      parsed.edits.forEach((edit, position) => {
        const index = typeof edit.index === 'number' ? edit.index : position;
        if (edit.status === 'applied') {
          appliedIndices.add(index);
          appliedHere++;
        }
        const rank = roundTripOutcomeRank(edit);
        const prev = best.get(index);
        if (!prev || rank < prev.rank) best.set(index, { edit: { ...edit, modelId: target }, rank });
      });
      if (appliedHere > 0) {
        patchedModels.push({ modelId: target, patchedIfcBytes: res.patchedIfcBytes, applied: appliedHere });
      }
    }
    if (!head) throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));

    const edits = [...best.entries()].sort((x, y) => x[0] - y[0]).map(([, v]) => v.edit);
    const applied = edits.filter((e) => e.status === 'applied').length;
    const skipped = edits.length - applied;
    const primary = patchedModels[0];
    const targetModelId = primary?.modelId ?? first;
    const pkM = typeof head.pkM === 'number' ? head.pkM : Number.NaN;
    const resolvedDiff: DxfRoundTripDiffResult = { ...head, pkM, modelId: targetModelId, edits };
    const auditCsv = buildRoundTripAuditCsv(resolvedDiff);
    return {
      modelId: targetModelId,
      pkM,
      applied,
      skipped,
      edits,
      patchedIfcBytes: primary?.patchedIfcBytes ?? firstBytes ?? new Uint8Array(),
      auditCsv,
      metadataComplete: head.metadataComplete,
      patchedModels
    };
  }

  async elementSlabSpan(
    modelId: ModelId,
    expressId: number,
    tangentXY: readonly [number, number],
    clashPoint: readonly [number, number, number],
    config?: {
      longitudinalMinExtentM?: number;
      longitudinalAspectRatio?: number;
      maxTransverseSlabM?: number;
    }
  ) {
    const worker = this.workers.get(modelId);
    if (!worker) return null;
    try {
      const arr = await worker.call<Float64Array | null>({
        op: 'clash-element-slab',
        expressId,
        tx: tangentXY[0],
        ty: tangentXY[1],
        px: clashPoint[0],
        py: clashPoint[1],
        pz: clashPoint[2],
        longMinExtentM: config?.longitudinalMinExtentM ?? 0.15,
        longAspectRatio: config?.longitudinalAspectRatio ?? 2.5,
        maxTransverseSlabM: config?.maxTransverseSlabM ?? 0.25
      });
      if (!arr || arr.length < 7) return null;
      return {
        orientation: (arr[0] === 1 ? 'longitudinal' : 'transverse') as 'transverse' | 'longitudinal',
        sMin: arr[1],
        sMax: arr[2],
        sClash: arr[3],
        depthM: Math.max(0, arr[2] - arr[1]),
        deltaSA: arr[4],
        widthPerpM: arr[5],
        heightPerpM: arr[6]
      };
    } catch (err) {
      if (isClosed(err)) return null;
      throw err;
    }
  }
}

/**
 * Which model's answer to report for an edit no model applied: an applied edit first, then a
 * reason given by the model the edit belongs to (`already-applied`, `invalid-points`, ...),
 * then GlobalId and lookup misses, then models that were never meant to take it.
 */
function roundTripOutcomeRank(edit: ClashDxfEditItem): number {
  if (edit.status === 'applied') return 0;
  switch (edit.reason) {
    case 'guid-mismatch':
    case 'guid-missing':
      return 2;
    case 'not-found':
    case 'not-a-product':
      return 3;
    case 'other-model':
      return 4;
    case null:
    case undefined:
    case 'internal':
      return 5;
    default:
      return 1;
  }
}
