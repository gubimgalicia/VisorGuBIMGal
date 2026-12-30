import type { CoordinateReference, ElementRef, ModelId } from '../../domain/models/ModelRecord';
import type {
  ClashAlignmentDxfBatch,
  ClashAlignmentDxfRequest,
  ClashAlignmentDxfSectionOutput,
  ClashDxfConflictPolicy,
  ClashDxfEditItem,
  ClashDxfRoundTripResult,
  ClashReport,
  ClashRequest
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
  type KernelErrorCode,
  type KernelPort,
  type ModelSummary,
  type ProgressHandler,
  type SpatialTree,
  type SweptCollisionReport,
  type SweptCollisionRequest
} from '../../domain/kernel/KernelPort';
import { mapToLatLng } from '../../domain/coordinates/Coordinates';
import { DESKTOP_FILE_ORIGIN } from '../files/DesktopFilePort';
import { decodeElementShape, decodeWireBatch } from './batchWire';
import {
  drawingRequest,
  frameExcludesAll,
  frameModels,
  relativeModelTransform,
  transformSlabQueryToSource,
  wireColouring,
  wireElementGroups
} from './drawingRequest';
import type { SheetDiagnostic } from './protocol';
import { t } from '../../shared/i18n';

const MASTER_DXF_CHUNK_BYTES = 16 * 1024 * 1024;
const MAX_TRIANGLES_PER_BATCH = 65536;

interface WebViewSharedBufferEvent {
  additionalData?: unknown;
  getBuffer(): ArrayBuffer;
}

export interface NativeWebViewBridge {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void;
  addEventListener(
    type: 'sharedbufferreceived',
    listener: (event: WebViewSharedBufferEvent) => void
  ): void;
  releaseBuffer?(buffer: ArrayBuffer): void;
}

function nativeBridgeOf(win: unknown): NativeWebViewBridge | null {
  if (!win || typeof win !== 'object') return null;
  const chrome = (win as { chrome?: { webview?: unknown } }).chrome;
  const webview = chrome?.webview as Partial<NativeWebViewBridge> | undefined;
  return webview && typeof webview.postMessage === 'function' && typeof webview.addEventListener === 'function'
    ? (webview as NativeWebViewBridge)
    : null;
}

function withMapPosition(reference: CoordinateReference): CoordinateReference {
  const { confidence, crsId, localToMap } = reference;
  if (confidence !== 'verified' || !crsId || !localToMap) return reference;
  const latLng = mapToLatLng(crsId, localToMap[12], localToMap[13]);
  return latLng ? { ...reference, latLng } : reference;
}

function withModelId(diagnostics: KernelDiagnostic[], modelId: ModelId): KernelDiagnostic[] {
  return diagnostics.map((diagnostic) => ({ ...diagnostic, modelId }));
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const lostModel = (modelId: ModelId): KernelDiagnostic => ({
  severity: 'warning',
  code: 'drawing-model-lost',
  message: t('infra.modelOmittedFromDrawing'),
  modelId
});

function toKernelErrorCode(code: unknown): KernelErrorCode {
  switch (code) {
    case 'parse':
    case 'unsupported-schema':
    case 'out-of-memory':
    case 'model-not-open':
    case 'drawing-not-found':
    case 'drawing-frame-empty':
    case 'internal':
      return code;
    default:
      return 'internal';
  }
}

interface BinaryReply {
  buffer: ArrayBuffer;
  byteLength: number;
  meta: Record<string, unknown>;
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  onProgress?: ProgressHandler;
  modelId?: ModelId;
}

function isModelClosedError(error: unknown): boolean {
  return error instanceof KernelError && error.code === 'model-not-open';
}

/**
 * Native x86-64 Rust kernel adapter for the Windows desktop shell (E8).
 *
 * Talks to `desktop/src/kernel_bridge.rs` over `window.chrome.webview`, receiving geometry
 * batches and binary exports via `WebView2 SharedBuffer` (with fallback to `__kernel_bin`).
 * Local IFC files opened through `DesktopFilePort` are read directly from disk in Rust via
 * `openModelFromPath`, bypassing JavaScript buffers, HTTP range reads, and the 4 GiB WASM limit.
 */
export class NativeKernelAdapter implements KernelPort {
  // Start at 1e9 so request ids never overlap with DesktopFilePort (1..999k) or tests (900k).
  private nextId = 1_000_000_000;
  private readonly pending = new Map<number, PendingCall>();
  private readonly openModels = new Set<ModelId>();
  private readonly openingModels = new Map<ModelId, { cancelled: boolean }>();
  private readonly references = new Map<ModelId, CoordinateReference>();
  private placements = new Map<ModelId, readonly number[]>();
  private readonly crashListeners = new Set<(modelId: ModelId, error: KernelError) => void>();
  private drawings: Promise<unknown> = Promise.resolve();

  private readonly host: NativeWebViewBridge | null;
  private readonly fetchImpl: typeof fetch;

  constructor(
    host: NativeWebViewBridge | null = nativeBridgeOf(typeof window !== 'undefined' ? window : undefined),
    fetchImpl: typeof fetch = (...args) => fetch(...args)
  ) {
    this.host = host;
    this.fetchImpl = fetchImpl;
    if (this.host) {
      this.host.addEventListener('message', (event) => this.onJsonMessage(event.data));
      this.host.addEventListener('sharedbufferreceived', (event) => this.onSharedBuffer(event));
    }
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__gubim_kernel_mode__ = 'native';
    }
  }

  onModelCrash(listener: (modelId: ModelId, error: KernelError) => void): () => void {
    this.crashListeners.add(listener);
    return () => this.crashListeners.delete(listener);
  }

  private handleModelCrash(modelId: ModelId, error: KernelError): void {
    if (!this.openModels.has(modelId)) return;
    this.openModels.delete(modelId);
    this.references.delete(modelId);
    this.placements.delete(modelId);
    void this.call('kernel:closeModel', { modelId }).catch(() => undefined);
    for (const listener of this.crashListeners) {
      try {
        listener(modelId, error);
      } catch (err) {
        console.error('Error in model crash listener:', err);
      }
    }
  }

  private onJsonMessage(data: unknown): void {
    if (!data || typeof data !== 'object') return;
    const msg = data as {
      id?: number;
      ok?: boolean;
      result?: unknown;
      error?: string;
      code?: string;
      offset?: number;
      fatal?: boolean;
      event?: string;
      phase?: string;
      percent?: number;
    };
    if (msg.event === 'kernel-progress' && typeof msg.id === 'number') {
      const pending = this.pending.get(msg.id);
      if (pending?.onProgress && typeof msg.phase === 'string' && typeof msg.percent === 'number') {
        pending.onProgress(msg.phase, msg.percent);
      }
      return;
    }
    if (typeof msg.id !== 'number') return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id);

    if (!msg.ok) {
      const error = new KernelError(
        toKernelErrorCode(msg.code),
        msg.error ?? t('infra.nativeKernelError'),
        typeof msg.offset === 'number' ? msg.offset : undefined
      );
      pending.reject(error);
      // `fatal` means the model's native thread died: treat it like a crashed WASM Worker.
      if (pending.modelId && msg.fatal === true) {
        this.handleModelCrash(pending.modelId, error);
      }
      return;
    }

    // SharedBuffer fallback path for older WebView2 Runtimes without ICoreWebView2_17.
    if (
      msg.result &&
      typeof msg.result === 'object' &&
      typeof (msg.result as { fallbackBinId?: unknown }).fallbackBinId === 'number'
    ) {
      const fb = msg.result as {
        fallbackBinId: number;
        byteLength: number;
        meta?: Record<string, unknown>;
      };
      void this.fetchImpl(`${DESKTOP_FILE_ORIGIN}/__kernel_bin/${fb.fallbackBinId}`)
        .then(async (resp) => {
          if (!resp.ok) throw new KernelError('internal', t('infra.bufferReadError', { status: resp.status }));
          const buffer = await resp.arrayBuffer();
          pending.resolve({
            buffer,
            byteLength: fb.byteLength ?? buffer.byteLength,
            meta: fb.meta ?? {}
          } satisfies BinaryReply);
        })
        .catch((err) => {
          pending.reject(
            err instanceof Error ? err : new KernelError('internal', String(err))
          );
        });
      return;
    }

    pending.resolve(msg.result);
  }

  private onSharedBuffer(event: WebViewSharedBufferEvent): void {
    const rawMeta = event.additionalData;
    const parsed =
      typeof rawMeta === 'string'
        ? (JSON.parse(rawMeta) as Record<string, unknown>)
        : rawMeta && typeof rawMeta === 'object'
          ? (rawMeta as Record<string, unknown>)
          : null;
    const sharedBuf = event.getBuffer();
    const bufId = parsed && typeof parsed.bufId === 'number' ? parsed.bufId : null;
    const reqId = parsed && typeof parsed.id === 'number' ? parsed.id : null;
    const byteLength =
      parsed && typeof parsed.byteLength === 'number' ? parsed.byteLength : sharedBuf.byteLength;
    const meta =
      parsed && parsed.meta && typeof parsed.meta === 'object'
        ? (parsed.meta as Record<string, unknown>)
        : {};

    let ownedCopy: ArrayBuffer;
    try {
      ownedCopy = byteLength > 0 ? sharedBuf.slice(0, byteLength) : new ArrayBuffer(0);
    } finally {
      try {
        this.host?.releaseBuffer?.(sharedBuf);
      } catch {
        // Ignore release errors if runtime already detached the buffer.
      }
      if (bufId !== null) {
        this.host?.postMessage({
          id: 0,
          cmd: 'kernel:releaseSharedBuffer',
          args: { bufId }
        });
      }
    }

    if (reqId === null) return;
    const pending = this.pending.get(reqId);
    if (!pending) return;
    this.pending.delete(reqId);
    pending.resolve({ buffer: ownedCopy, byteLength, meta } satisfies BinaryReply);
  }

  private call<T>(
    cmd: string,
    args?: Record<string, unknown>,
    onProgress?: ProgressHandler,
    modelId?: ModelId
  ): Promise<T> {
    if (!this.host) {
      return Promise.reject(new KernelError('internal', t('infra.noDesktopHost')));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        onProgress,
        modelId
      });
      this.host!.postMessage({ id, cmd, args: args ?? null });
    });
  }

  private callModel<T>(
    modelId: ModelId,
    cmd: string,
    args?: Record<string, unknown>,
    onProgress?: ProgressHandler
  ): Promise<T> {
    return this.call<T>(cmd, args, onProgress, modelId);
  }

  private async uploadBytes(bytes: ArrayBuffer | Uint8Array): Promise<string> {
    const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const resp = await this.fetchImpl(`${DESKTOP_FILE_ORIGIN}/__kernel_upload`, {
      method: 'POST',
      body: new Blob([view as Uint8Array<ArrayBuffer>])
    });
    const text = (await resp.text()).trim();
    if (!resp.ok || !text) {
      throw new KernelError('internal', text || t('infra.kernelBytesSendError', { status: resp.status }));
    }
    return text;
  }

  private finalizeOpenSummary(modelId: ModelId, raw: ModelSummary): ModelSummary {
    const coordinateReference = withMapPosition(raw.coordinateReference);
    this.openModels.add(modelId);
    this.references.set(modelId, coordinateReference);
    return {
      ...raw,
      coordinateReference,
      diagnostics: withModelId(raw.diagnostics ?? [], modelId)
    };
  }

  async openModelFromPath(
    modelId: ModelId,
    fileToken: string,
    onProgress?: ProgressHandler
  ): Promise<ModelSummary> {
    if (this.openModels.has(modelId) || this.openingModels.has(modelId)) {
      throw new KernelError('internal', t('infra.modelAlreadyOpen', { modelId }));
    }
    const openState = { cancelled: false };
    this.openingModels.set(modelId, openState);
    onProgress?.(t('infra.phaseParsingIfc'), 0);
    try {
      const raw = await this.call<ModelSummary>('kernel:openFromToken', {
        modelId,
        token: fileToken
      });
      if (openState.cancelled) {
        await this.call('kernel:closeModel', { modelId }).catch(() => undefined);
        throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
      }
      const summary = this.finalizeOpenSummary(modelId, raw);
      onProgress?.(t('infra.phaseParsingIfc'), 100);
      return summary;
    } finally {
      if (this.openingModels.get(modelId) === openState) {
        this.openingModels.delete(modelId);
      }
    }
  }

  async openModel(
    modelId: ModelId,
    bytes: ArrayBuffer,
    onProgress?: ProgressHandler
  ): Promise<ModelSummary> {
    if (this.openModels.has(modelId) || this.openingModels.has(modelId)) {
      throw new KernelError('internal', t('infra.modelAlreadyOpen', { modelId }));
    }
    const openState = { cancelled: false };
    this.openingModels.set(modelId, openState);
    onProgress?.(t('infra.phaseParsingIfc'), 0);
    try {
      const uploadId = await this.uploadBytes(bytes);
      if (openState.cancelled) {
        await this.call('kernel:discardUpload', { uploadId }).catch(() => undefined);
        throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
      }
      const raw = await this.call<ModelSummary>('kernel:openFromUpload', { modelId, uploadId });
      if (openState.cancelled) {
        await this.call('kernel:closeModel', { modelId }).catch(() => undefined);
        throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
      }
      const summary = this.finalizeOpenSummary(modelId, raw);
      onProgress?.(t('infra.phaseParsingIfc'), 100);
      return summary;
    } finally {
      if (this.openingModels.get(modelId) === openState) {
        this.openingModels.delete(modelId);
      }
    }
  }

  async placeModel(
    modelId: ModelId,
    placement: readonly number[] | null,
    reference: CoordinateReference
  ): Promise<void> {
    if (placement) {
      await this.callModel(modelId, 'kernel:placeModel', { modelId, placement: [...placement] });
      this.placements.set(modelId, placement);
    }
    this.references.set(modelId, reference);
  }

  async *streamGeometry(modelId: ModelId): AsyncIterable<GeometryEvent> {
    if (!this.openModels.has(modelId)) {
      throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
    }
    try {
      await this.callModel(modelId, 'kernel:startStream', { modelId });
      for (;;) {
        const reply = await this.callModel<
          | BinaryReply
          | { kind: 'complete'; complete: { meshCount: number; bounds?: ModelSummary['diagnostics'] extends never ? never : unknown; diagnostics: KernelDiagnostic[] } }
        >(modelId, 'kernel:nextBatch', { modelId, maxTriangles: MAX_TRIANGLES_PER_BATCH });

        if ('buffer' in reply) {
          const decoded = decodeWireBatch(reply.buffer, reply.byteLength, modelId);
          yield { type: 'batch', batch: decoded.batch };
          yield {
            type: 'progress',
            processedElements: decoded.processedElements,
            totalElements: decoded.totalElements
          };
          continue;
        }
        if (reply.kind === 'complete') {
          const c = reply.complete as {
            meshCount: number;
            bounds?: Extract<GeometryEvent, { type: 'complete' }>['bounds'];
            diagnostics: KernelDiagnostic[];
          };
          yield {
            type: 'complete',
            meshCount: c.meshCount,
            bounds: c.bounds,
            diagnostics: withModelId(c.diagnostics ?? [], modelId)
          };
          return;
        }
      }
    } catch (error) {
      if (!isModelClosedError(error)) throw error;
    }
  }

  async getElementDetails(ref: ElementRef): Promise<ElementDetails | null> {
    if (!this.openModels.has(ref.modelId)) return null;
    try {
      const details = await this.callModel<Omit<ElementDetails, 'modelId'> | null>(
        ref.modelId,
        'kernel:elementDetails',
        {
          modelId: ref.modelId,
          expressId: ref.expressId
        }
      );
      return details ? { ...details, modelId: ref.modelId } : null;
    } catch (error) {
      if (isModelClosedError(error)) return null;
      throw error;
    }
  }

  async getElementSnapshots(modelId: ModelId): Promise<ElementSnapshot[]> {
    if (!this.openModels.has(modelId)) return [];
    try {
      return await this.callModel<ElementSnapshot[]>(modelId, 'kernel:elementSnapshots', {
        modelId
      });
    } catch (error) {
      if (isModelClosedError(error)) return [];
      throw error;
    }
  }

  async getSpatialTree(modelId: ModelId): Promise<SpatialTree | null> {
    if (!this.openModels.has(modelId)) return null;
    try {
      return await this.callModel<SpatialTree | null>(modelId, 'kernel:spatialTree', { modelId });
    } catch (error) {
      if (isModelClosedError(error)) return null;
      throw error;
    }
  }

  async findElements(modelId: ModelId, query: ElementQuery): Promise<number[]> {
    if (!this.openModels.has(modelId)) return [];
    try {
      return await this.callModel<number[]>(modelId, 'kernel:findElements', {
        modelId,
        field: query.field,
        text: query.text,
        propertyName: query.propertyName ?? null
      });
    } catch (error) {
      if (isModelClosedError(error)) return [];
      throw error;
    }
  }

  async elementMesh(modelId: ModelId, expressId: number): Promise<ElementMesh | null> {
    if (!this.openModels.has(modelId)) return null;
    try {
      const reply = await this.callModel<BinaryReply | null>(modelId, 'kernel:elementMesh', {
        modelId,
        expressId
      });
      if (!reply) return null;
      return decodeElementShape(reply.buffer, reply.byteLength);
    } catch (error) {
      if (isModelClosedError(error)) return null;
      throw error;
    }
  }

  generateDrawing(
    modelIds: readonly ModelId[],
    options: DrawingOptions,
    onProgress?: ProgressHandler
  ): Promise<GeneratedDrawing> {
    const run = this.drawings.then(() => this.draw(modelIds, options, onProgress));
    this.drawings = run.catch(() => undefined);
    return run;
  }

  private async draw(
    modelIds: readonly ModelId[],
    options: DrawingOptions,
    onProgress?: ProgressHandler
  ): Promise<GeneratedDrawing> {
    const listed = modelIds.length > 0 ? modelIds : Array.from(this.openModels);
    const models = listed.map((modelId) => ({
      modelId,
      open: this.openModels.has(modelId),
      reference: this.references.get(modelId)
    }));
    const { included, crsId, diagnostics } = frameModels(options.frame, models);
    if (frameExcludesAll(models, included)) {
      const reason = diagnostics[0]?.message ?? t('infra.noModelFitsFrame');
      throw new KernelError('drawing-frame-empty', reason);
    }
    if (included.length === 0) {
      throw new KernelError('model-not-open', t('infra.noModelAvailableForDrawing'));
    }

    const indexToModelId = new Map<number, ModelId>();
    const modelInputs = included.map(({ index, modelId, localToMap }) => {
      indexToModelId.set(index, modelId);
      return {
        index,
        modelId,
        request: drawingRequest(options, localToMap),
        elementGroups: Array.from(wireElementGroups(options.colouring, modelId))
      };
    });

    const out = await this.call<{
      drawingId: DrawingId;
      keptModelIndices: number[];
      lostModelIds: ModelId[];
      modelDiagnostics: [ModelId, string][];
      sheetDiagnosticsJson: string;
    }>(
      'kernel:generateDrawing',
      {
        sheetRequest: drawingRequest(options),
        models: modelInputs,
        colouring: options.colouring ? wireColouring(options.colouring) : null
      },
      onProgress
    );

    for (const [mid, json] of out.modelDiagnostics) {
      const list = JSON.parse(json) as KernelDiagnostic[];
      diagnostics.push(...withModelId(list, mid));
    }
    for (const mid of out.lostModelIds) {
      diagnostics.push(lostModel(mid));
    }
    const keptSet = new Set(out.keptModelIndices);
    const sheetDiags = JSON.parse(out.sheetDiagnosticsJson) as SheetDiagnostic[];
    for (const { modelIndex, ...diag } of sheetDiags) {
      const mid =
        modelIndex !== undefined && keptSet.has(modelIndex)
          ? indexToModelId.get(modelIndex)
          : undefined;
      diagnostics.push(mid ? { ...diag, modelId: mid } : diag);
    }

    return { drawingId: out.drawingId, frame: options.frame, crsId, diagnostics };
  }

  async exportDrawing(drawingId: DrawingId, config: DrawingExportConfig): Promise<ExportedDrawing> {
    const svg = config.format === 'svg';
    const reply = await this.call<BinaryReply>('kernel:exportDrawing', {
      drawingId,
      svg,
      scale: config.units === 'mm' ? 1000 : 1,
      showHidden: config.showHiddenLines,
      showHatching: config.showHatching,
      comment: config.crsComment ?? null
    });
    const bytes = new Uint8Array(reply.buffer, 0, reply.byteLength);
    return svg
      ? {
          content: new TextDecoder().decode(bytes),
          mimeType: 'image/svg+xml',
          filename: `${config.fileName}.svg`
        }
      : { content: bytes, mimeType: 'application/dxf', filename: `${config.fileName}.dxf` };
  }

  async discardDrawing(drawingId: DrawingId): Promise<void> {
    await this.call('kernel:discardDrawing', { drawingId });
  }

  async createDrawingGrid(): Promise<DrawingGridId> {
    return await this.call<DrawingGridId>('kernel:createDrawingGrid');
  }

  async addDrawingToGrid(
    gridId: DrawingGridId,
    drawingId: DrawingId,
    cell: DrawingGridCell
  ): Promise<void> {
    await this.call('kernel:addDrawingToGrid', {
      gridId,
      drawingId,
      pkM: cell.pkM,
      pkLabel: cell.pkLabel,
      title: cell.title
    });
  }

  async writeDrawingGrid(
    gridId: DrawingGridId,
    options: DrawingGridOptions,
    onChunk: (chunk: Uint8Array) => Promise<void>,
    signal?: AbortSignal
  ): Promise<void> {
    await this.call('kernel:beginDrawingGrid', {
      gridId,
      columns: options.columns ?? 0,
      marginM: options.marginM ?? 1.0,
      includeHidden: options.includeHiddenLines,
      includeHatch: options.includeHatching
    });
    for (;;) {
      if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');
      const reply = await this.call<BinaryReply | null>('kernel:nextDrawingGridChunk', {
        gridId,
        targetBytes: MASTER_DXF_CHUNK_BYTES
      });
      if (!reply) break;
      await onChunk(new Uint8Array(reply.buffer, 0, reply.byteLength));
    }
  }

  async discardDrawingGrid(gridId: DrawingGridId): Promise<void> {
    await this.call('kernel:discardDrawingGrid', { gridId });
  }

  async closeModel(modelId: ModelId): Promise<void> {
    const opening = this.openingModels.get(modelId);
    if (opening) {
      opening.cancelled = true;
      this.openingModels.delete(modelId);
    }
    this.openModels.delete(modelId);
    this.references.delete(modelId);
    this.placements.delete(modelId);
    await this.call('kernel:closeModel', { modelId }).catch(() => undefined);
  }

  async detectClashes(
    request: ClashRequest,
    onProgress?: ProgressHandler
  ): Promise<ClashReport> {
    return await this.call<ClashReport>(
      'kernel:detectClashes',
      {
        setA: request.setA,
        setB: request.setB,
        clearanceM: request.clearanceM ?? 0,
        maxResults: request.maxResults ?? 5000
      },
      onProgress
    );
  }

  async detectSweptCollisions(
    request: SweptCollisionRequest,
    onProgress?: ProgressHandler
  ): Promise<SweptCollisionReport> {
    return await this.call<SweptCollisionReport>(
      'kernel:detectSweptCollisions',
      {
        sweptQueries: request.sweptQueries,
        capsuleQueries: request.capsuleQueries,
        maxHitsPerQuery: request.maxHitsPerQuery ?? 0
      },
      onProgress
    );
  }

  async exportClashAlignmentDxf(
    request: ClashAlignmentDxfRequest,
    onProgress?: ProgressHandler,
    signal?: AbortSignal
  ): Promise<ClashAlignmentDxfBatch> {
    const activeModelIds = request.modelIds.filter((id) => this.openModels.has(id));
    if (activeModelIds.length === 0 || request.sections.length === 0) {
      return { sections: [] };
    }
    if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');

    const batchId = await this.call<string>('kernel:clashBatchNew', {
      exportTimeMs: Date.now(),
      includeSvg: request.sections.length <= 1 || request.includeMasterGrid === false,
      placements: Object.fromEntries(
        activeModelIds.flatMap((id) => {
          const placement = this.placements.get(id);
          return placement ? [[id, [...placement]]] : [];
        })
      )
    });

    try {
      const outputs: ClashAlignmentDxfSectionOutput[] = [];
      const total = request.sections.length;
      const cullEps = 0.05;
      const modelIndexById = new Map<ModelId, number>();
      activeModelIds.forEach((id, idx) => modelIndexById.set(id, idx));

      for (let i = 0; i < total; i++) {
        if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');
        const sec = request.sections[i];
        const targetRef = this.references.get(sec.modelId);
        onProgress?.(
          t('infra.phaseSlicingSection', { index: i + 1, total, pk: sec.pkLabel }),
          Math.round((i / total) * 90)
        );

        const models = activeModelIds.map((modelId, modelIndex) => {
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
          return {
            modelIndex,
            modelId,
            tx: cullQuery.tx,
            ty: cullQuery.ty,
            sMin: cullQuery.sMin,
            sMax: cullQuery.sMax,
            eps: cullQuery.eps,
            transform: relTransform ?? null
          };
        });

        const defaultModelIdx = modelIndexById.get(sec.modelId) ?? 0;
        const reply = await this.call<BinaryReply>('kernel:clashBatchSliceSection', {
          batchId,
          models,
          origin: [...sec.origin],
          normal: [...sec.normal],
          depthM: sec.depthM,
          clashAModelIndices: sec.clashAIds.map((_, idx) => {
            const mid = sec.clashAModelIds?.[idx] ?? sec.modelId;
            return modelIndexById.get(mid) ?? defaultModelIdx;
          }),
          clashAIds: [...sec.clashAIds],
          clashAGuids: [...sec.clashAGuids],
          clashAOwners: sec.clashAIds.map((_, idx) => sec.clashAModelIds?.[idx] ?? sec.modelId),
          clashBModelIndices: sec.clashBIds.map((_, idx) => {
            const mid = sec.clashBModelIds?.[idx] ?? sec.modelId;
            return modelIndexById.get(mid) ?? defaultModelIdx;
          }),
          clashBIds: [...sec.clashBIds],
          clashPoints: sec.clashPoints.map((p) => [...p]),
          alignmentPoint: [...sec.alignmentPoint],
          modelId: sec.modelId,
          pkM: sec.pkM,
          pkLabel: sec.pkLabel,
          sMin: sec.sMin,
          sMax: sec.sMax,
          annotations: [...sec.annotations]
        });

        outputs.push({
          fileName: sec.fileName,
          pkM: sec.pkM,
          pkLabel: sec.pkLabel,
          dxfBytes: new Uint8Array(reply.buffer, 0, reply.byteLength),
          svg: typeof reply.meta.svg === 'string' ? reply.meta.svg : '',
          widthM: typeof reply.meta.widthM === 'number' ? reply.meta.widthM : 0,
          heightM: typeof reply.meta.heightM === 'number' ? reply.meta.heightM : 0
        });
      }

      let masterDxfBytes: Uint8Array | undefined;
      if (request.includeMasterGrid !== false && outputs.length > 0) {
        if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');
        onProgress?.(t('infra.phaseGeneratingMasterDxf'), 94);
        await this.call('kernel:clashBatchMergeBegin', {
          batchId,
          columns: request.gridColumns ?? 0,
          marginM: request.gridMarginM ?? 1.0
        });
        const collected: Uint8Array[] = [];
        for (;;) {
          if (signal?.aborted) throw new DOMException(t('infra.exportCancelled'), 'AbortError');
          const reply = await this.call<BinaryReply | null>('kernel:clashBatchMergeNext', {
            batchId,
            targetBytes: MASTER_DXF_CHUNK_BYTES
          });
          if (!reply) break;
          const chunk = new Uint8Array(reply.buffer, 0, reply.byteLength);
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
      void this.call('kernel:clashBatchDiscard', { batchId }).catch(() => undefined);
    }
  }

  async applyClashDxfRoundTrip(
    modelId: ModelId,
    dxfBytes: Uint8Array,
    options?: { conflict?: ClashDxfConflictPolicy }
  ): Promise<ClashDxfRoundTripResult> {
    const conflict = options?.conflict ?? 'ask';
    const nowMs = Date.now();
    const open = [...this.openModels];
    if (open.length === 0) {
      throw new KernelError('model-not-open', t('infra.modelNotOpen', { modelId }));
    }
    const metaModelId = extractMetaModelIdFromDxf(dxfBytes);
    const first =
      metaModelId !== null && this.openModels.has(metaModelId)
        ? metaModelId
        : this.openModels.has(modelId)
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
      const uploadId = await this.uploadBytes(dxfBytes);
      const reply = await this.callModel<BinaryReply>(target, 'kernel:applyClashDxf', {
        modelId: target,
        uploadId,
        selfModelId: target,
        openModelIds: open,
        exclude: Array.from(appliedIndices),
        conflict,
        nowMs
      });
      const patchedBytes = new Uint8Array(reply.buffer, 0, reply.byteLength);
      const diffJson = typeof reply.meta.diffJson === 'string' ? reply.meta.diffJson : '{}';
      const parsed = JSON.parse(diffJson) as Parsed;
      head ??= parsed;
      firstBytes ??= patchedBytes;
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
        patchedModels.push({ modelId: target, patchedIfcBytes: patchedBytes, applied: appliedHere });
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
    if (!this.openModels.has(modelId)) return null;
    let arr: number[] | null;
    try {
      arr = await this.callModel<number[] | null>(modelId, 'kernel:elementSlabSpan', {
        modelId,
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
    } catch (error) {
      if (isModelClosedError(error)) return null;
      throw error;
    }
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
  }

  async getCacheUsage(): Promise<{ models: number; bytes: number }> {
    return await this.call<{ models: number; bytes: number }>('kernel:cacheUsage');
  }

  async clearCache(): Promise<void> {
    await this.call('kernel:clearCache');
  }
}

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
