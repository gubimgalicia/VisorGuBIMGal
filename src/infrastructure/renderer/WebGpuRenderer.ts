import { EDGE_ALPHA, EDGE_TANGENT, EDGE_WGSL } from './edges';
import {
  AA_ACCUMULATE_WGSL,
  AA_RESOLVE_WGSL,
  AA_SAMPLES,
  aaFxaaStrength,
  aaJitter,
  aaRefineDelay,
  jitterProjection
} from './antialias';
import type { ElementRef, ModelBounds, ModelId } from '../../domain/models/ModelRecord';
import {
  MESH_RECORD_WORDS,
  MeshField,
  findBatchError,
  vertexCountOf,
  InstanceField,
  INSTANCE_WORDS,
  type Box3,
  type GeometryBatch,
  type ShapeDef,
  type VertexFormat
} from '../../domain/kernel/GeometryBatch';
import { packInstances, planInstances, type InstanceRange } from './instances';
import {
  buildShapeLods,
  chooseLodLevel,
  computeRangeLodBounds,
  type RangeLodBounds
} from './lodSimplify';
import type {
  CameraPose,
  CameraProjection,
  ElementDisplay,
  OrthoCaptureOptions,
  PointerMode,
  RendererEventHandlers,
  RendererPort,
  SectionPlane,
  TerrainTile,
  ViewPreset
} from '../../domain/kernel/RendererPort';
import type { TerrainView } from '../../domain/gis/terrainStreamer';
import type { Ray, Vec3 } from '../../domain/measure/geometry';
import { Camera, resolveOrbitPivot, type SurfacePickSample } from './Camera';
import { CameraFlight } from './cameraFlight';
import { attachCanvasInput, PICKER_CURSOR } from './canvasInput';
import { canvasPoint, canvasRay } from './canvasView';
import { boxMayShow, markBatchesInView, rectWindow } from './frustum';
import { groupIndices } from './indexGroups';
import { RENDERER_WGSL } from './shaders';
import { WebGpuTerrainLayer } from './WebGpuTerrainLayer';
import { SECTION_FLOATS, keptSectionPlanes, writeSectionPlanes } from './sectionPlanes';
import {
  FLAG_SELECTED,
  displayFlags,
  effectiveRgba,
  refreshDisplayFlags,
  setColors,
  setDisplay,
  type DisplayState
} from './recordDisplay';
/** Geometry uploaded per frame; a batch is never split, so one always goes. */
const UPLOAD_BYTES_PER_FRAME = 2 * 1024 * 1024;

interface GpuBatchEntry {
  origin: readonly [number, number, number];
  /** The kernel's box, absolute: origin plus its least and greatest position. */
  min: Vec3;
  max: Vec3;
  /** Set each frame by markBatchesInView. */
  inView: boolean;
  recordOffsetInModel: number;
  recordCount: number;
  opaqueIndexCount: number;
  /** The first of the opaque indices, which belong to closed meshes: see `groupIndices`. */
  closedIndexCount: number;
  transparentIndexCount: number;
  /** q16 vertices decode on the GPU; f32 ones read a per-vertex record index buffer. */
  vertexFormat: VertexFormat;
  /** The grid of q16 positions, relative to origin; unused in f32. */
  quantMin: Vec3;
  quantMax: Vec3;
  indexFormat: GPUIndexFormat;
  positionBuffer: GPUBuffer;
  normalBuffer: GPUBuffer;
  /** Only f32 batches: a q16 position carries its record index. */
  recordIndexBuffer: GPUBuffer | null;
  opaqueIndexBuffer: GPUBuffer | null;
  transparentIndexBuffer: GPUBuffer | null;
  gpuBytes: number;
  /** A13: the batch's instance block (16-byte header, then 96 bytes per instance), or null. */
  instanceBuffer: GPUBuffer | null;
  instanceRanges: InstanceRange[];
  /** A14: world AABB and max linear stretch per instance range, plus active LoD level per frame. */
  rangeLodBounds: Array<RangeLodBounds | null>;
  rangeLodLevels: Uint8Array;
  /** One per shape the batch draws: its instance block and the shape's grid. */
  instanceBindGroups: Map<number, GPUBindGroup>;
  /** The batch index last written into the block's header; -1 until the first frame. */
  instanceHeader: number;
  instanceCount: number;
}

interface GpuShapeLod {
  indexBuffer: GPUBuffer;
  indexCount: number;
  errorLocal: number;
}

/** A shared shape on the GPU, kept per model until removeModel (A13). */
interface GpuShape {
  vertexFormat: VertexFormat;
  positionBuffer: GPUBuffer;
  normalBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexFormat: GPUIndexFormat;
  indexCount: number;
  closed: boolean;
  /** Exact local box of the shape (A14 uses it to compute range world bounds). */
  box: Box3;
  /** A14: coarser index buffers reusing positionBuffer/normalBuffer, ordered [LOD1, LOD2]. */
  lods: GpuShapeLod[];
  /** min, pad, max, pad: the q16 grid. */
  gridBuffer: GPUBuffer;
  gpuBytes: number;
}

/** Bytes of one instance in the block, after the 16-byte header. */
const INSTANCE_GPU_BYTES = 96;
const INSTANCE_HEADER_BYTES = 16;

/** The pipelines of one vertex format. */
interface PipelineSet {
  opaque: GPURenderPipeline;
  /** Opaque, culling back faces: closed meshes. */
  closed: GPURenderPipeline;
  transparent: GPURenderPipeline;
  ghost: GPURenderPipeline;
  pick: GPURenderPipeline;
  closedPick: GPURenderPipeline;
}

/** Bytes of one BatchGpuData in the shader: offset, meta, quantMin and quantMax. */
const BATCH_GPU_BYTES = 48;
const BATCH_GPU_WORDS = BATCH_GPU_BYTES / 4;

interface ModelEntry extends DisplayState {
  modelId: ModelId;
  numericId: number;
  visible: boolean;
  batches: GpuBatchEntry[];
  /** Maps expressId -> list of record indices (0..recordCount-1) within this model. */
  expressIdToRecords: Map<number, number[]>;
  /** A13: shapes the stream has sent, by shapeId; also the knownShapes of findBatchError. */
  shapes: Map<number, GpuShape>;
  /** Starting record index in the global GPU record buffer. */
  recordBaseOffset: number;
  /** The kernel's 'complete' bounds, set by finishModel; not valid while the model streams. */
  bounds: {
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
    valid: boolean;
  };
}

interface PreInitOp {
  kind: 'batch';
  batch: GeometryBatch;
}

export interface RendererDebugStats {
  modelCount: number;
  batchCount: number;
  recordCount: number;
  liveGpuBuffers: number;
  allocatedGpuBytes: number;
  renderCount: number;
  lastFrameCpuMs: number;
  /** Batches the last frame drew, out of batchCount: the rest were out of view or hidden. */
  drawnBatches: number;
  /** Batches the last pick drew: those whose box reaches the pixel. */
  pickedBatches: number;
  /** Frames in the antialiasing average on screen (antialias.ts); 0 with antialiasing off. */
  antialiasSamples?: number;
}

export class WebGpuRenderer implements RendererPort {
  private canvas: HTMLCanvasElement | null = null;
  private device: GPUDevice | null = null;
  private context: GPUCanvasContext | null = null;
  private canvasFormat: GPUTextureFormat = 'bgra8unorm';

  private bindGroupLayout: GPUBindGroupLayout | null = null;
  private sceneBindGroup: GPUBindGroup | null = null;
  /** f32, q16, and their instanced forms f32i, q16i. */
  private pipelines: Record<'f32' | 'q16' | 'f32i' | 'q16i', PipelineSet> | null = null;
  private instanceBindGroupLayout: GPUBindGroupLayout | null = null;

  private sceneUniformBuffer: GPUBuffer | null = null;
  private batchGpuBuffer: GPUBuffer | null = null;
  private batchGpuCapacity = 0; // in batches
  private recordGpuBuffer: GPUBuffer | null = null;
  private recordGpuCapacity = 0; // in records
  private pickReadBuffer: GPUBuffer | null = null;

  private depthTexture: GPUTexture | null = null;
  private depthTextureView: GPUTextureView | null = null;
  /** C17: the edge pass, its parameters, and its bind group for the current depth view. */
  private edges = true;
  private edgePipeline: GPURenderPipeline | null = null;
  private edgeParams: GPUBuffer | null = null;
  private edgeBindGroup: { view: GPUTextureView; group: GPUBindGroup } | null = null;
  private idTexture: GPUTexture | null = null;
  private idTextureView: GPUTextureView | null = null;
  /**
   * Antialiasing (antialias.ts). Sample n of the average draws the scene into
   * `sceneColorTextures[n % 2]`. Sample 0, every frame while the view changes, goes from there to
   * the canvas through FXAA, with no average to keep. Later samples are added to the running
   * average in `aaTexture`, which goes to the canvas; sample 1 first copies in sample 0, which the
   * other texture still holds.
   */
  private antialias = true;
  private aaSamples = 0;
  /** When the view last changed, and the wait before the next sample (see `scheduleRefine`). */
  private aaLastChange = 0;
  /**
   * The camera is moving under input: frames are drawn without antialiasing (antialias.ts) until
   * it has been still for `AA_SETTLE_MS`.
   */
  private viewMoving = false;
  private aaRefineTimer: ReturnType<typeof setTimeout> | null = null;
  private aaRefineToken = 0;
  private sceneColorTextures: GPUTexture[] = [];
  private sceneColorViews: GPUTextureView[] = [];
  private aaTexture: GPUTexture | null = null;
  private aaView: GPUTextureView | null = null;
  private aaAccumulatePipeline: GPURenderPipeline | null = null;
  private aaResolvePipeline: GPURenderPipeline | null = null;
  private aaSampler: GPUSampler | null = null;
  private aaParams: GPUBuffer | null = null;
  /** Accumulation reading each scene texture; resolve reading sample 0, and the average. */
  private aaAccumulateGroups: GPUBindGroup[] = [];
  private aaResolveGroups: { first: GPUBindGroup; average: GPUBindGroup } | null = null;

  /** Created with the first tile. */
  private terrain: WebGpuTerrainLayer | null = null;
  private terrainOpacity = 1;

  private readonly camera = new Camera();
  private readonly flight = new CameraFlight(this.camera, () => this.requestRender(true));
  /** Projection, view, then the section planes relative to the eye. */
  private readonly sceneUniformData = new Float32Array(32 + SECTION_FLOATS);
  private sectionPlanes: SectionPlane[] = [];

  private batchCpuBuffer = new ArrayBuffer(64 * BATCH_GPU_BYTES);
  private batchF32 = new Float32Array(this.batchCpuBuffer);
  private batchU32 = new Uint32Array(this.batchCpuBuffer);

  private recordCpuWords = new Uint32Array(64 * 4);
  private recordLayoutDirty = true;
  /** Records in the GPU table, and the first of them not uploaded yet. */
  private recordTotal = 0;
  private recordAppendFrom = 0;
  /** The table's last model: its new records go on the end without moving any other model. */
  private recordTail: ModelEntry | null = null;

  private models: Map<ModelId, ModelEntry> = new Map();
  private numToModelId: Map<number, ModelId> = new Map();
  private nextModelNumericId = 1;

  private preInitQueue: PreInitOp[] = [];
  /** Batches waiting for a frame: uploading each as it arrives can hold the GPU process up. */
  private uploadQueue: GeometryBatch[] = [];
  private pendingFinishBounds: Map<ModelId, ModelBounds | undefined> = new Map();

  private selectedRef: ElementRef | null = null;
  private handlers: RendererEventHandlers = {};
  private hasFramedInitialModel = false;

  private rafId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private cleanupListeners: (() => void) | null = null;
  private deviceLostBanner: HTMLDivElement | null = null;
  private isDestroyed = false;
  private isPicking = false;
  private pickQueue: Promise<unknown> = Promise.resolve();
  private pointerMode: PointerMode = 'select';
  private initGeneration = 0;

  // Telemetry for verification and performance checks
  private renderCount = 0;
  private lastFrameCpuMs = 0;
  private drawnBatches = 0;
  private pickedBatches = 0;

  setHandlers(handlers: RendererEventHandlers): void {
    this.handlers = handlers;
  }

  async initialize(canvas: HTMLCanvasElement): Promise<void> {
    const gen = ++this.initGeneration;
    this.releaseGpuDeviceAndListeners();
    this.isDestroyed = false;
    this.canvas = canvas;

    try {
      if (typeof navigator === 'undefined' || !('gpu' in navigator) || !navigator.gpu) {
        throw new Error(
          'WebGPU no está disponible en este navegador o equipo. Por favor, utiliza un navegador compatible (Chrome o Edge) con aceleración gráfica habilitada.'
        );
      }

      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) {
        throw new Error(
          'No se pudo obtener un adaptador gráfico WebGPU compatible en este equipo. Verifica que los controladores de tu tarjeta gráfica estén actualizados.'
        );
      }

      let device: GPUDevice;
      try {
        device = await adapter.requestDevice();
      } catch (err) {
        throw new Error(
          `No se pudo inicializar el dispositivo gráfico WebGPU: ${err instanceof Error ? err.message : 'Error desconocido'}`
        );
      }

      if (this.isDestroyed || gen !== this.initGeneration) {
        device.destroy();
        return;
      }

      const context = canvas.getContext('webgpu') as GPUCanvasContext | null;
      if (!context) {
        device.destroy();
        throw new Error('No se pudo crear el contexto WebGPU en el lienzo 3D.');
      }

      this.device = device;
      this.context = context;
      this.canvasFormat = navigator.gpu.getPreferredCanvasFormat();

      context.configure({
        device,
        format: this.canvasFormat,
        alphaMode: 'opaque'
      });

      void device.lost.then((info) => {
        if (this.isDestroyed || info.reason === 'destroyed') return;
        const msg = `Se perdió la conexión con el dispositivo gráfico WebGPU${info.message ? ` (${info.message})` : ''}. Recarga la página para restaurar el visor 3D.`;
        console.error(msg);
        this.showDeviceLostBanner(msg);
      });

      this.createPipelinesAndBuffers(device);
      this.setupListeners(canvas);
      this.syncCanvasSize();

      if (import.meta.env.DEV && typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_dev__ = {
          renderer: this,
          findBatchError
        };
      }

      // Drain any batches and finishModel calls that arrived before initialize resolved
      if (this.preInitQueue.length > 0) {
        const queued = this.preInitQueue.splice(0, this.preInitQueue.length);
        for (const op of queued) {
          if (op.kind === 'batch' && this.models.has(op.batch.modelId)) {
            this.uploadBatchInternal(op.batch);
          }
        }
      }

      if (this.pendingFinishBounds.size > 0) {
        const entries = Array.from(this.pendingFinishBounds.entries());
        this.pendingFinishBounds.clear();
        for (const [modelId, bounds] of entries) {
          this.finishModel(modelId, bounds);
        }
      }

      this.requestRender();
    } catch (err) {
      this.releaseGpuDeviceAndListeners();
      throw err;
    }
  }

  private createPipelinesAndBuffers(device: GPUDevice): void {
    const edgeModule = device.createShaderModule({ label: 'gubim-edge-shader', code: EDGE_WGSL });
    this.edgePipeline = device.createRenderPipeline({
      label: 'gubim-edge-pipeline',
      layout: 'auto',
      vertex: { module: edgeModule, entryPoint: 'vs_edge' },
      fragment: {
        module: edgeModule,
        entryPoint: 'fs_edge',
        targets: [
          {
            format: this.canvasFormat,
            blend: {
              color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' }
            }
          }
        ]
      },
      primitive: { topology: 'triangle-list' }
    });
    this.edgeParams = device.createBuffer({
      label: 'gubim-edge-params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.edgeBindGroup = null;

    const accumulateModule = device.createShaderModule({ label: 'gubim-aa-accumulate-shader', code: AA_ACCUMULATE_WGSL });
    this.aaAccumulatePipeline = device.createRenderPipeline({
      label: 'gubim-aa-accumulate-pipeline',
      layout: 'auto',
      vertex: { module: accumulateModule, entryPoint: 'vs_aa' },
      fragment: {
        module: accumulateModule,
        entryPoint: 'fs_accumulate',
        targets: [
          {
            format: 'rgba16float',
            // average = frame * w + average * (1 - w), w = 1 / (n + 1) set per frame
            blend: {
              color: { srcFactor: 'constant', dstFactor: 'one-minus-constant', operation: 'add' },
              alpha: { srcFactor: 'constant', dstFactor: 'one-minus-constant', operation: 'add' }
            }
          }
        ]
      },
      primitive: { topology: 'triangle-list' }
    });
    const resolveModule = device.createShaderModule({ label: 'gubim-aa-resolve-shader', code: AA_RESOLVE_WGSL });
    this.aaResolvePipeline = device.createRenderPipeline({
      label: 'gubim-aa-resolve-pipeline',
      layout: 'auto',
      vertex: { module: resolveModule, entryPoint: 'vs_aa' },
      fragment: { module: resolveModule, entryPoint: 'fs_resolve', targets: [{ format: this.canvasFormat }] },
      primitive: { topology: 'triangle-list' }
    });
    this.aaSampler = device.createSampler({
      label: 'gubim-aa-sampler',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge'
    });
    this.aaParams = device.createBuffer({
      label: 'gubim-aa-params',
      size: 16,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });
    this.aaSamples = 0;

    const shaderModule = device.createShaderModule({
      label: 'gubim-renderer-shader',
      code: RENDERER_WGSL
    });

    this.bindGroupLayout = device.createBindGroupLayout({
      label: 'gubim-scene-bgl',
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform' }
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' }
        },
        {
          binding: 2,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: 'read-only-storage' }
        }
      ]
    });

    const pipelineLayout = device.createPipelineLayout({
      label: 'gubim-pipeline-layout',
      bindGroupLayouts: [this.bindGroupLayout]
    });

    const f32Buffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 12,
        stepMode: 'vertex',
        attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 0 }]
      },
      {
        arrayStride: 12,
        stepMode: 'vertex',
        attributes: [{ format: 'float32x3', offset: 0, shaderLocation: 1 }]
      },
      {
        arrayStride: 4,
        stepMode: 'vertex',
        attributes: [{ format: 'uint32', offset: 0, shaderLocation: 2 }]
      }
    ];
    // q16: x, y, z and the record index as four u16; the normal as two snorm16.
    const q16Buffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: 8,
        stepMode: 'vertex',
        attributes: [{ format: 'uint16x4', offset: 0, shaderLocation: 0 }]
      },
      {
        arrayStride: 4,
        stepMode: 'vertex',
        attributes: [{ format: 'snorm16x2', offset: 0, shaderLocation: 1 }]
      }
    ];
    // Instanced pipelines (A13) add @group(1): the batch's instance block and the shape's grid.
    this.instanceBindGroupLayout = device.createBindGroupLayout({
      label: 'gubim-instance-bgl',
      entries: [
        { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } }
      ]
    });
    const instancedLayout = device.createPipelineLayout({
      label: 'gubim-instanced-pipeline-layout',
      bindGroupLayouts: [this.bindGroupLayout, this.instanceBindGroupLayout]
    });
    const layouts = {
      f32: { buffers: f32Buffers, suffix: '', layout: pipelineLayout },
      q16: { buffers: q16Buffers, suffix: '_q16', layout: pipelineLayout },
      // A shape has no record buffer: the instance carries the record.
      f32i: { buffers: f32Buffers.slice(0, 2), suffix: '_inst', layout: instancedLayout },
      q16i: { buffers: q16Buffers, suffix: '_inst_q16', layout: instancedLayout }
    };
    const sets = {} as Record<'f32' | 'q16' | 'f32i' | 'q16i', PipelineSet>;
    for (const format of ['f32', 'q16', 'f32i', 'q16i'] as const) {
      const { buffers: vertexBuffers, suffix, layout: variantLayout } = layouts[format];

    // Closed meshes draw without their back faces, which never show from outside them.
    const opaquePipeline = (label: string, cullMode: 'none' | 'back'): GPURenderPipeline =>
      device.createRenderPipeline({
        label: label + suffix,
        layout: variantLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'vs_main' + suffix,
          buffers: vertexBuffers
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [{ format: this.canvasFormat }]
        },
        primitive: {
          topology: 'triangle-list',
          cullMode
        },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater'
        }
      });

    // Transparent elements and ghosts blend over the opaque pass without writing depth.
    const blendedPipeline = (label: string, vertexEntryPoint: string): GPURenderPipeline =>
      device.createRenderPipeline({
        label: label + suffix,
        layout: variantLayout,
        vertex: {
          module: shaderModule,
          entryPoint: vertexEntryPoint + suffix,
          buffers: vertexBuffers
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_main',
          targets: [
            {
              format: this.canvasFormat,
              blend: {
                color: {
                  srcFactor: 'src-alpha',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add'
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add'
                }
              }
            }
          ]
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none'
        },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: false,
          depthCompare: 'greater'
        }
      });

    // Picking culls what drawing culls, so a click finds what shows.
    const pickPipeline = (label: string, cullMode: 'none' | 'back'): GPURenderPipeline =>
      device.createRenderPipeline({
        label: label + suffix,
        layout: variantLayout,
        vertex: {
          module: shaderModule,
          entryPoint: 'vs_pick' + suffix,
          buffers: vertexBuffers
        },
        fragment: {
          module: shaderModule,
          entryPoint: 'fs_pick',
          targets: [{ format: 'rgba32uint' }]
        },
        primitive: {
          topology: 'triangle-list',
          cullMode
        },
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater'
        }
      });
      sets[format] = {
        opaque: opaquePipeline('gubim-opaque-pipeline', 'none'),
        closed: opaquePipeline('gubim-closed-pipeline', 'back'),
        transparent: blendedPipeline('gubim-transparent-pipeline', 'vs_main'),
        ghost: blendedPipeline('gubim-ghost-pipeline', 'vs_ghost'),
        pick: pickPipeline('gubim-pick-pipeline', 'none'),
        closedPick: pickPipeline('gubim-closed-pick-pipeline', 'back')
      };
    }
    this.pipelines = sets;

    this.sceneUniformBuffer = device.createBuffer({
      label: 'gubim-scene-uniforms',
      size: this.sceneUniformData.byteLength,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });

    this.batchGpuCapacity = 64;
    this.batchGpuBuffer = device.createBuffer({
      label: 'gubim-batch-buffer',
      size: this.batchGpuCapacity * BATCH_GPU_BYTES,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });

    this.recordGpuCapacity = 64;
    this.recordGpuBuffer = device.createBuffer({
      label: 'gubim-record-buffer',
      size: this.recordGpuCapacity * 16,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });

    this.pickReadBuffer = device.createBuffer({
      label: 'gubim-pick-read-buffer',
      size: 256,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });

    this.recreateBindGroup();
    this.recordLayoutDirty = true;
  }

  private recreateBindGroup(): void {
    if (
      !this.device ||
      !this.bindGroupLayout ||
      !this.sceneUniformBuffer ||
      !this.batchGpuBuffer ||
      !this.recordGpuBuffer
    ) {
      return;
    }

    this.sceneBindGroup = this.device.createBindGroup({
      label: 'gubim-scene-bg',
      layout: this.bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: this.sceneUniformBuffer } },
        { binding: 1, resource: { buffer: this.batchGpuBuffer } },
        { binding: 2, resource: { buffer: this.recordGpuBuffer } }
      ]
    });
  }

  private syncCanvasSize(): void {
    if (!this.canvas || !this.device) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.max(1, Math.floor((rect.width || this.canvas.clientWidth || 800) * dpr));
    const height = Math.max(1, Math.floor((rect.height || this.canvas.clientHeight || 600) * dpr));

    if (
      this.canvas.width === width &&
      this.canvas.height === height &&
      this.depthTexture &&
      this.idTexture
    ) {
      return;
    }

    this.canvas.width = width;
    this.canvas.height = height;
    this.camera.setAspect(width / height);

    this.depthTexture?.destroy();
    this.idTexture?.destroy();
    for (const texture of this.sceneColorTextures) texture.destroy();
    this.aaTexture?.destroy();

    const device = this.device;
    this.sceneColorTextures = [0, 1].map((i) =>
      device.createTexture({
        label: `gubim-scene-color-texture-${i}`,
        size: { width, height, depthOrArrayLayers: 1 },
        format: this.canvasFormat,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
      })
    );
    this.sceneColorViews = this.sceneColorTextures.map((texture) => texture.createView());
    this.aaTexture = this.device.createTexture({
      label: 'gubim-aa-average-texture',
      size: { width, height, depthOrArrayLayers: 1 },
      format: 'rgba16float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.aaView = this.aaTexture.createView();
    this.aaAccumulateGroups = [];
    this.aaResolveGroups = null;
    const { aaAccumulatePipeline, aaResolvePipeline, aaSampler, aaParams, aaView } = this;
    if (aaAccumulatePipeline && aaResolvePipeline && aaSampler && aaParams) {
      this.aaAccumulateGroups = this.sceneColorViews.map((view, i) =>
        device.createBindGroup({
          label: `gubim-aa-accumulate-bind-group-${i}`,
          layout: aaAccumulatePipeline.getBindGroupLayout(0),
          entries: [{ binding: 0, resource: view }]
        })
      );
      const resolveFrom = (view: GPUTextureView, label: string) =>
        device.createBindGroup({
          label,
          layout: aaResolvePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: view },
            { binding: 1, resource: aaSampler },
            { binding: 2, resource: { buffer: aaParams } }
          ]
        });
      this.aaResolveGroups = {
        first: resolveFrom(this.sceneColorViews[0], 'gubim-aa-resolve-first-bind-group'),
        average: resolveFrom(aaView, 'gubim-aa-resolve-average-bind-group')
      };
    }

    this.depthTexture = this.device.createTexture({
      label: 'gubim-depth-texture',
      size: { width, height, depthOrArrayLayers: 1 },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING
    });
    this.depthTextureView = this.depthTexture.createView();

    this.idTexture = this.device.createTexture({
      label: 'gubim-id-texture',
      size: { width, height, depthOrArrayLayers: 1 },
      format: 'rgba32uint',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
    });
    this.idTextureView = this.idTexture.createView();

    this.requestRender();
  }

  private setupListeners(canvas: HTMLCanvasElement): void {
    const onResize = () => {
      this.syncCanvasSize();
    };

    window.addEventListener('resize', onResize);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.syncCanvasSize();
      });
      this.resizeObserver.observe(canvas);
      if (canvas.parentElement) {
        this.resizeObserver.observe(canvas.parentElement);
      }
    }

    const stopInput = attachCanvasInput(canvas, this.camera, {
      onPress: () => this.flight.stop(),
      onViewChange: () => this.requestRender(true),
      onHover: (at) => {
        if (this.pointerMode === 'measure') this.handlers.onPointerMove?.(at);
      },
      idleCursor: () => this.idleCursor(),
      getOrbitPivot: (cssX, cssY) => this.pickOrbitPivot(cssX, cssY),
      onClick: (cssX, cssY) => {
        if (this.pointerMode === 'measure') {
          this.handlers.onPoint?.(cssX, cssY);
          return;
        }
        void this.pick(cssX, cssY).then((hit) => {
          this.setSelection(hit);
          this.handlers.onSelect?.(hit);
        });
      }
    });

    this.cleanupListeners = () => {
      window.removeEventListener('resize', onResize);
      stopInput();
      this.flight.stop();
    };
  }

  private showDeviceLostBanner(message: string): void {
    const parent = this.canvas?.parentElement;
    if (!parent) return;
    if (this.deviceLostBanner) {
      this.deviceLostBanner.textContent = message;
      return;
    }
    const div = document.createElement('div');
    div.style.cssText =
      'position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);background:rgba(15,23,42,0.95);border:1px solid #ef4444;padding:20px;border-radius:8px;color:#f8fafc;font-size:13px;max-width:420px;text-align:center;z-index:40;';
    div.textContent = message;
    parent.appendChild(div);
    this.deviceLostBanner = div;
  }

  private getOrCreateModel(modelId: ModelId): ModelEntry {
    let model = this.models.get(modelId);
    if (!model) {
      const numericId = this.nextModelNumericId++;
      model = {
        modelId,
        numericId,
        visible: true,
        batches: [],
        recordWords: [],
        baseRgba: [],
        colorOverrides: new Map(),
        expressIdToRecords: new Map(),
        shapes: new Map(),
        displayEntries: new Map(),
        displayOthers: 'default',
        displayMayGhost: false,
        recordBaseOffset: 0,
        bounds: {
          minX: Infinity,
          minY: Infinity,
          minZ: Infinity,
          maxX: -Infinity,
          maxY: -Infinity,
          maxZ: -Infinity,
          valid: false
        }
      };
      this.models.set(modelId, model);
      this.numToModelId.set(numericId, modelId);
    }
    return model;
  }

  addModel(modelId: ModelId): void {
    this.getOrCreateModel(modelId);
  }

  addBatch(batch: GeometryBatch): void {
    this.getOrCreateModel(batch.modelId);
    if (!this.device) {
      this.preInitQueue.push({ kind: 'batch', batch });
      return;
    }
    this.uploadQueue.push(batch);
    this.requestRender();
  }

  /** Uploads queued batches up to the frame's budget, and asks for another frame if some are left. */
  private uploadQueuedBatches(): void {
    let bytes = 0;
    while (this.uploadQueue.length > 0 && bytes < UPLOAD_BYTES_PER_FRAME) {
      const batch = this.uploadQueue.shift()!;
      this.uploadBatchInternal(batch);
      bytes += batch.positions.byteLength + batch.normals.byteLength + batch.indices.byteLength;
    }
    if (this.uploadQueue.length > 0) this.requestRender();
  }

  private uploadBatchInternal(batch: GeometryBatch): void {
    if (!this.device) return;
    const model = this.getOrCreateModel(batch.modelId);
    const { positions, normals, indices, meshTable, origin } = batch;

    const q16 = batch.vertexFormat === 'q16';
    const vertexCount = vertexCountOf(batch.vertexFormat, positions);
    const recordCount = meshTable.length / MESH_RECORD_WORDS;
    const instanceCount = batch.instanceTable.length / INSTANCE_WORDS;
    // A batch may hold only instances (A13); one with neither draws nothing.
    if (recordCount === 0 && instanceCount === 0) {
      return;
    }

    const recordOffsetInModel = model.recordWords.length / 4;
    // f32 vertices need their record index beside them; q16 ones carry it.
    const localRecordIndexArray = q16 ? null : new Uint32Array(vertexCount);

    const ox = origin[0];
    const oy = origin[1];
    const oz = origin[2];

    for (let r = 0; r < recordCount; r++) {
      const base = r * MESH_RECORD_WORDS;
      const expressId = meshTable[base + MeshField.expressId] >>> 0;
      const firstVertex = meshTable[base + MeshField.firstVertex] >>> 0;
      const vCount = meshTable[base + MeshField.vertexCount] >>> 0;
      const rgba = meshTable[base + MeshField.rgba] >>> 0;
      const rawFlags = meshTable[base + MeshField.flags] >>> 0;

      localRecordIndexArray?.fill(r, firstVertex, firstVertex + vCount);

      const isSelected =
        this.selectedRef !== null &&
        this.selectedRef.modelId === model.modelId &&
        this.selectedRef.expressId === expressId;

      const stateFlags =
        ((rawFlags & 0x7) |
          displayFlags(model, expressId, rawFlags) |
          (isSelected ? FLAG_SELECTED : 0)) >>>
        0;

      const recIdxInModel = recordOffsetInModel + r;
      model.baseRgba!.push(rgba);
      model.recordWords.push(expressId, model.numericId >>> 0, effectiveRgba(model, expressId, rgba), stateFlags);

      let list = model.expressIdToRecords.get(expressId);
      if (!list) {
        list = [];
        model.expressIdToRecords.set(expressId, list);
      }
      list.push(recIdxInModel);
    }

    // A13: each instance gets a record after the batch's own, in draw order.
    const plan = planInstances(batch.instanceTable);
    plan.order.forEach((index, at) => {
      const row = index * INSTANCE_WORDS;
      const expressId = batch.instanceTable[row + InstanceField.expressId] >>> 0;
      const rgba = batch.instanceTable[row + InstanceField.rgba] >>> 0;
      const rawFlags = batch.instanceTable[row + InstanceField.flags] >>> 0;
      const isSelected =
        this.selectedRef !== null && this.selectedRef.modelId === model.modelId && this.selectedRef.expressId === expressId;
      const stateFlags =
        ((rawFlags & 0x7) | displayFlags(model, expressId, rawFlags) | (isSelected ? FLAG_SELECTED : 0)) >>> 0;
      model.baseRgba!.push(rgba);
      model.recordWords.push(expressId, model.numericId >>> 0, effectiveRgba(model, expressId, rgba), stateFlags);
      let list = model.expressIdToRecords.get(expressId);
      if (!list) {
        list = [];
        model.expressIdToRecords.set(expressId, list);
      }
      list.push(recordOffsetInModel + recordCount + at);
    });
    const totalRecords = recordCount + instanceCount;

    const posByteLen = Math.max(4, positions.byteLength);
    const positionBuffer = this.device.createBuffer({
      size: posByteLen,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    this.device.queue.writeBuffer(
      positionBuffer,
      0,
      positions.buffer,
      positions.byteOffset,
      positions.byteLength
    );

    const normByteLen = Math.max(4, normals.byteLength);
    const normalBuffer = this.device.createBuffer({
      size: normByteLen,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    this.device.queue.writeBuffer(
      normalBuffer,
      0,
      normals.buffer,
      normals.byteOffset,
      normals.byteLength
    );

    let recordIndexBuffer: GPUBuffer | null = null;
    if (localRecordIndexArray) {
      recordIndexBuffer = this.device.createBuffer({
        size: Math.max(4, localRecordIndexArray.byteLength),
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
      });
      this.device.queue.writeBuffer(
        recordIndexBuffer,
        0,
        localRecordIndexArray.buffer,
        localRecordIndexArray.byteOffset,
        localRecordIndexArray.byteLength
      );
    }

    const groups = groupIndices(indices, meshTable);
    const indexFormat: GPUIndexFormat = indices instanceof Uint16Array ? 'uint16' : 'uint32';
    const indexBuffer = (values: Uint32Array | Uint16Array): GPUBuffer | null => {
      if (values.length === 0 || !this.device) return null;
      // writeBuffer moves whole 4-byte words: an odd count of 16-bit indices gets one more.
      const source = values.byteLength % 4 === 0 ? values : padToWord(values);
      const buffer = this.device.createBuffer({
        size: source.byteLength,
        usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
      });
      this.device.queue.writeBuffer(buffer, 0, source.buffer, source.byteOffset, source.byteLength);
      return buffer;
    };
    const opaqueIndexBuffer = indexBuffer(groups.opaque);
    const transparentIndexBuffer = indexBuffer(groups.transparent);
    const indexGpuBytes = (opaqueIndexBuffer?.size ?? 0) + (transparentIndexBuffer?.size ?? 0);

    for (const shape of batch.shapes) this.uploadShape(model, shape);
    let instanceBuffer: GPUBuffer | null = null;
    const instanceBindGroups = new Map<number, GPUBindGroup>();
    if (instanceCount > 0 && this.instanceBindGroupLayout) {
      // The header's batch index is written by updateGpuSceneTables, which knows it.
      const data = packInstances(batch, plan, recordCount, 'webgpu', INSTANCE_HEADER_BYTES);
      instanceBuffer = this.device.createBuffer({
        size: data.byteLength,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.device.queue.writeBuffer(instanceBuffer, 0, data, 0, data.byteLength);
      for (const range of plan.ranges) {
        const shape = model.shapes.get(range.shapeId);
        if (!shape || instanceBindGroups.has(range.shapeId)) continue;
        instanceBindGroups.set(
          range.shapeId,
          this.device.createBindGroup({
            label: 'gubim-instance-bg',
            layout: this.instanceBindGroupLayout,
            entries: [
              { binding: 0, resource: { buffer: instanceBuffer } },
              { binding: 1, resource: { buffer: shape.gridBuffer } }
            ]
          })
        );
      }
    }

    const gpuBytes =
      positionBuffer.size + normalBuffer.size + (recordIndexBuffer?.size ?? 0) + indexGpuBytes + (instanceBuffer?.size ?? 0);

    const rangeLodBounds = computeRangeLodBounds(
      [ox, oy, oz],
      batch.instanceTransforms,
      plan,
      (shapeId) => model.shapes.get(shapeId)?.box
    );
    const rangeLodLevels = new Uint8Array(plan.ranges.length);

    const { min, max } = batch.box;
    const grid = batch.quantBox ?? batch.box;
    model.batches.push({
      origin: [ox, oy, oz],
      min: [ox + min[0], oy + min[1], oz + min[2]],
      max: [ox + max[0], oy + max[1], oz + max[2]],
      inView: true,
      vertexFormat: batch.vertexFormat,
      quantMin: [grid.min[0], grid.min[1], grid.min[2]],
      quantMax: [grid.max[0], grid.max[1], grid.max[2]],
      indexFormat,
      recordOffsetInModel,
      recordCount: totalRecords,
      opaqueIndexCount: groups.opaque.length,
      closedIndexCount: groups.closedCount,
      transparentIndexCount: groups.transparent.length,
      positionBuffer,
      normalBuffer,
      recordIndexBuffer,
      opaqueIndexBuffer,
      transparentIndexBuffer,
      gpuBytes,
      instanceBuffer,
      instanceRanges: plan.ranges,
      rangeLodBounds,
      rangeLodLevels,
      instanceBindGroups,
      instanceHeader: -1,
      instanceCount
    });

    // Records of the table's last model are appended; anything else moves models, so rebuild.
    if (
      !this.recordLayoutDirty &&
      model === this.recordTail &&
      model.recordBaseOffset + recordOffsetInModel === this.recordTotal
    ) {
      this.recordTotal += totalRecords;
    } else {
      this.recordLayoutDirty = true;
    }
  }

  /** A shape the stream sends once, kept on the GPU for the model's lifetime (A13). */
  private uploadShape(model: ModelEntry, shape: ShapeDef): void {
    if (!this.device || model.shapes.has(shape.shapeId)) return;
    const device = this.device;
    const upload = (data: Float32Array | Uint16Array | Int16Array | Uint32Array, usage: number): GPUBuffer => {
      // writeBuffer moves whole 4-byte words: only 16-bit indices can fall short.
      const source = data.byteLength % 4 === 0 ? data : padToWord(data as Uint16Array);
      const buffer = device.createBuffer({ size: Math.max(4, source.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
      if (source.byteLength > 0) device.queue.writeBuffer(buffer, 0, source.buffer, source.byteOffset, source.byteLength);
      return buffer;
    };
    const grid = new Float32Array(8);
    grid.set(shape.box.min, 0);
    grid.set(shape.box.max, 4);
    const gridBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(gridBuffer, 0, grid.buffer, 0, 32);
    const positionBuffer = upload(shape.positions, GPUBufferUsage.VERTEX);
    const normalBuffer = upload(shape.normals, GPUBufferUsage.VERTEX);
    const indexBuffer = upload(shape.indices, GPUBufferUsage.INDEX);
    let lodBytes = 0;
    const lods: GpuShapeLod[] = buildShapeLods(shape).map((lod) => {
      const lodBuf = upload(lod.indices, GPUBufferUsage.INDEX);
      lodBytes += lodBuf.size;
      return { indexBuffer: lodBuf, indexCount: lod.indices.length, errorLocal: lod.errorLocal };
    });
    model.shapes.set(shape.shapeId, {
      vertexFormat: shape.vertexFormat,
      positionBuffer,
      normalBuffer,
      indexBuffer,
      indexFormat: shape.indices instanceof Uint16Array ? 'uint16' : 'uint32',
      indexCount: shape.indices.length,
      closed: shape.closed,
      box: shape.box,
      lods,
      gridBuffer,
      gpuBytes: positionBuffer.size + normalBuffer.size + indexBuffer.size + gridBuffer.size + lodBytes
    });
  }

  /**
   * Draws a batch's instances for one pass, range by range: each range is one shape, opaque or
   * transparent, in one call. Closed shapes cull back faces while no section plane is set.
   * Picking always uses LOD0 (full detail); main/ghost passes select coarse LoD per range.
   */
  private drawInstances(
    pass: GPURenderPassEncoder,
    model: ModelEntry,
    batch: GpuBatchEntry,
    kind: 'opaque' | 'transparent' | 'ghost' | 'pick'
  ): void {
    if (!this.pipelines || batch.instanceRanges.length === 0) return;
    for (let rangeIdx = 0; rangeIdx < batch.instanceRanges.length; rangeIdx++) {
      const range = batch.instanceRanges[rangeIdx];
      if (kind === 'opaque' && range.transparent) continue;
      if (kind === 'transparent' && !range.transparent) continue;
      const shape = model.shapes.get(range.shapeId);
      const group = batch.instanceBindGroups.get(range.shapeId);
      if (!shape || !group) continue;
      const lodLevel = kind === 'pick' ? 0 : batch.rangeLodLevels[rangeIdx];
      const lod = lodLevel > 0 ? shape.lods[lodLevel - 1] : null;
      const set = this.pipelines[shape.vertexFormat === 'q16' ? 'q16i' : 'f32i'];
      // Coarse LoD levels draw without backface culling to avoid holes on decimated open/curved shapes.
      const cull = !lod && shape.closed && !range.transparent && this.sectionPlanes.length === 0;
      const pipeline =
        kind === 'ghost'
          ? set.ghost
          : kind === 'transparent'
            ? set.transparent
            : kind === 'pick'
              ? cull
                ? set.closedPick
                : set.pick
              : cull
                ? set.closed
                : set.opaque;
      pass.setPipeline(pipeline);
      pass.setBindGroup(1, group);
      pass.setVertexBuffer(0, shape.positionBuffer);
      pass.setVertexBuffer(1, shape.normalBuffer);
      pass.setIndexBuffer(lod ? lod.indexBuffer : shape.indexBuffer, shape.indexFormat);
      pass.drawIndexed(lod ? lod.indexCount : shape.indexCount, range.count, 0, 0, range.first);
    }
  }

  finishModel(modelId: ModelId, bounds: ModelBounds | undefined): void {
    if (!this.device) {
      this.pendingFinishBounds.set(modelId, bounds);
      return;
    }

    const model = this.models.get(modelId);
    if (model && bounds) {
      model.bounds.minX = bounds.min.x;
      model.bounds.minY = bounds.min.y;
      model.bounds.minZ = bounds.min.z;
      model.bounds.maxX = bounds.max.x;
      model.bounds.maxY = bounds.max.y;
      model.bounds.maxZ = bounds.max.z;
      model.bounds.valid = true;
    }

    if (!this.hasFramedInitialModel && model && model.visible && model.bounds.valid) {
      this.hasFramedInitialModel = true;
      this.fitToView();
    } else {
      this.requestRender();
    }
  }

  removeModel(modelId: ModelId): void {
    this.preInitQueue = this.preInitQueue.filter(
      (op) => !(op.kind === 'batch' && op.batch.modelId === modelId)
    );
    this.uploadQueue = this.uploadQueue.filter((batch) => batch.modelId !== modelId);
    this.pendingFinishBounds.delete(modelId);

    const model = this.models.get(modelId);
    if (!model) return;

    for (const b of model.batches) {
      b.positionBuffer.destroy();
      b.normalBuffer.destroy();
      b.recordIndexBuffer?.destroy();
      b.opaqueIndexBuffer?.destroy();
      b.transparentIndexBuffer?.destroy();
      b.instanceBuffer?.destroy();
    }
    model.batches.length = 0;
    for (const shape of model.shapes.values()) destroyShape(shape);
    model.shapes.clear();

    this.numToModelId.delete(model.numericId);
    this.models.delete(modelId);

    if (this.selectedRef?.modelId === modelId) {
      this.selectedRef = null;
    }

    if (this.models.size === 0) {
      this.hasFramedInitialModel = false;
      this.shrinkDynamicBuffersIfEmpty();
    }

    this.recordLayoutDirty = true;
    this.requestRender();
  }

  private shrinkDynamicBuffersIfEmpty(): void {
    if (!this.device) return;
    let rebind = false;

    if (this.batchGpuCapacity > 64) {
      this.batchGpuBuffer?.destroy();
      this.batchGpuCapacity = 64;
      this.batchGpuBuffer = this.device.createBuffer({
        label: 'gubim-batch-buffer',
        size: this.batchGpuCapacity * BATCH_GPU_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.batchCpuBuffer = new ArrayBuffer(64 * BATCH_GPU_BYTES);
      this.batchF32 = new Float32Array(this.batchCpuBuffer);
      this.batchU32 = new Uint32Array(this.batchCpuBuffer);
      rebind = true;
    }

    if (this.recordGpuCapacity > 64) {
      this.recordGpuBuffer?.destroy();
      this.recordGpuCapacity = 64;
      this.recordGpuBuffer = this.device.createBuffer({
        label: 'gubim-record-buffer',
        size: this.recordGpuCapacity * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.recordCpuWords = new Uint32Array(64 * 4);
      rebind = true;
    }

    if (rebind) {
      this.recreateBindGroup();
    }
  }

  setModelVisibility(modelId: ModelId, visible: boolean): void {
    const model = this.models.get(modelId);
    if (!model) return;
    if (model.visible === visible) return;
    model.visible = visible;
    this.requestRender();
  }

  setElementVisibility(refs: readonly ElementRef[], visible: boolean): void {
    let anyChanged = false;
    for (const ref of refs) {
      const model = this.models.get(ref.modelId);
      if (!model) continue;
      model.displayEntries.set(ref.expressId, visible ? 'visible' : 'hidden');
      const recIndices = model.expressIdToRecords.get(ref.expressId);
      if (!recIndices || recIndices.length === 0) continue;

      for (const rIdx of recIndices) {
        if (refreshDisplayFlags(model, rIdx)) {
          this.writeSingleRecordStateToGpu(model.recordBaseOffset + rIdx, model, rIdx);
          anyChanged = true;
        }
      }
    }

    if (anyChanged) {
      this.requestRender();
    }
  }

  setElementDisplay(
    modelId: ModelId,
    others: ElementDisplay,
    entries: ReadonlyMap<number, ElementDisplay>
  ): void {
    const model = this.models.get(modelId);
    if (!model) return;
    setDisplay(model, others, entries);

    let anyChanged = false;
    const recordCount = model.recordWords.length / 4;
    for (let rIdx = 0; rIdx < recordCount; rIdx++) {
      if (refreshDisplayFlags(model, rIdx)) anyChanged = true;
    }
    // One upload of the whole table next frame, not one write per record.
    if (anyChanged) {
      this.recordLayoutDirty = true;
      this.requestRender();
    }
  }

  setElementColors(modelId: ModelId, colors: ReadonlyMap<number, number>): void {
    const model = this.models.get(modelId);
    if (!model) return;
    if (setColors(model, colors)) {
      this.recordLayoutDirty = true;
      this.requestRender();
    }
  }

  setSectionPlanes(planes: readonly SectionPlane[]): void {
    this.sectionPlanes = keptSectionPlanes(planes);
    this.requestRender();
  }

  /** Whether any record may be a ghost, so the ghost pass has something to draw. */
  private mayHaveGhosts(): boolean {
    for (const model of this.models.values()) {
      if (model.visible && model.displayMayGhost) return true;
    }
    return false;
  }

  setSelection(ref: ElementRef | null): void {
    const prev = this.selectedRef;
    if (
      prev === ref ||
      (prev !== null &&
        ref !== null &&
        prev.modelId === ref.modelId &&
        prev.expressId === ref.expressId)
    ) {
      return;
    }

    this.selectedRef = ref ? { modelId: ref.modelId, expressId: ref.expressId, globalId: ref.globalId } : null;

    if (prev) {
      this.updateElementSelectionFlag(prev.modelId, prev.expressId, false);
    }
    if (ref) {
      this.updateElementSelectionFlag(ref.modelId, ref.expressId, true);
    }

    this.requestRender();
  }

  private updateElementSelectionFlag(modelId: ModelId, expressId: number, selected: boolean): void {
    const model = this.models.get(modelId);
    if (!model) return;
    const recIndices = model.expressIdToRecords.get(expressId);
    if (!recIndices) return;

    for (const rIdx of recIndices) {
      const wordIdx = rIdx * 4 + 3;
      const prevFlags = model.recordWords[wordIdx];
      const nextFlags = selected
        ? ((prevFlags | FLAG_SELECTED) >>> 0)
        : ((prevFlags & ~FLAG_SELECTED) >>> 0);
      if (prevFlags !== nextFlags) {
        model.recordWords[wordIdx] = nextFlags;
        this.writeSingleRecordStateToGpu(model.recordBaseOffset + rIdx, model, rIdx);
      }
    }
  }

  private writeSingleRecordStateToGpu(
    globalRecordIndex: number,
    model: ModelEntry,
    modelRecordIndex: number
  ): void {
    if (!this.device || !this.recordGpuBuffer || this.recordLayoutDirty) return;
    const cpuBase = globalRecordIndex * 4;
    const modelBase = modelRecordIndex * 4;
    if (cpuBase + 4 > this.recordCpuWords.length) return;

    this.recordCpuWords[cpuBase] = model.recordWords[modelBase];
    this.recordCpuWords[cpuBase + 1] = model.recordWords[modelBase + 1];
    this.recordCpuWords[cpuBase + 2] = model.recordWords[modelBase + 2];
    this.recordCpuWords[cpuBase + 3] = model.recordWords[modelBase + 3];

    this.device.queue.writeBuffer(
      this.recordGpuBuffer,
      globalRecordIndex * 16,
      this.recordCpuWords.buffer,
      cpuBase * 4,
      16
    );
  }

  private computeVisibleBounds(): ModelBounds | null {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let found = false;

    for (const model of this.models.values()) {
      if (!model.visible || !model.bounds.valid) continue;
      if (model.bounds.minX < minX) minX = model.bounds.minX;
      if (model.bounds.minY < minY) minY = model.bounds.minY;
      if (model.bounds.minZ < minZ) minZ = model.bounds.minZ;
      if (model.bounds.maxX > maxX) maxX = model.bounds.maxX;
      if (model.bounds.maxY > maxY) maxY = model.bounds.maxY;
      if (model.bounds.maxZ > maxZ) maxZ = model.bounds.maxZ;
      found = true;
    }

    if (!found) {
      for (const model of this.models.values()) {
        if (!model.bounds.valid) continue;
        if (model.bounds.minX < minX) minX = model.bounds.minX;
        if (model.bounds.minY < minY) minY = model.bounds.minY;
        if (model.bounds.minZ < minZ) minZ = model.bounds.minZ;
        if (model.bounds.maxX > maxX) maxX = model.bounds.maxX;
        if (model.bounds.maxY > maxY) maxY = model.bounds.maxY;
        if (model.bounds.maxZ > maxZ) maxZ = model.bounds.maxZ;
        found = true;
      }
    }

    if (!found) return null;
    return {
      min: { x: minX, y: minY, z: minZ },
      max: { x: maxX, y: maxY, z: maxZ }
    };
  }

  setViewPreset(preset: ViewPreset): void {
    const bounds = this.computeVisibleBounds();
    this.camera.setPreset(preset, bounds);
    this.requestRender();
  }

  fitToView(fly = false): void {
    const bounds = this.computeVisibleBounds();
    if (bounds) {
      this.fit(bounds, false, fly);
    }
    this.requestRender();
  }

  fitToBounds(bounds: ModelBounds, keepAngles = false): void {
    this.fit(bounds, keepAngles, keepAngles);
    this.requestRender();
  }

  private fit(bounds: ModelBounds, keepAngles: boolean, fly: boolean): void {
    const place = (): void => this.camera.fitToBounds(bounds, keepAngles);
    if (fly) this.flight.to(place);
    else place();
  }

  getCameraPose(): CameraPose {
    return this.camera.getPose();
  }

  setCameraPose(pose: CameraPose): void {
    this.camera.setPose(pose);
    this.requestRender();
  }

  getProjection(): CameraProjection {
    return this.camera.getProjection();
  }

  setProjection(projection: CameraProjection): void {
    if (this.camera.getProjection() === projection) return;
    this.camera.setProjection(projection);
    this.requestRender();
  }

  setEdges(on: boolean): void {
    if (this.edges === on) return;
    this.edges = on;
    this.requestRender();
  }

  getEdges(): boolean {
    return this.edges;
  }

  walkAt(eye: { x: number; y: number; z: number } | null): void {
    if (eye === null) {
      this.camera.releaseEyeLock();
    } else {
      this.camera.walkAt(eye.x, eye.y, eye.z);
    }
    this.requestRender();
  }

  getEyeLock(): number | null {
    return this.camera.getEyeLock();
  }

  /** C17: darkens the creases and outlines of the opaque geometry drawn so far (edges.ts). */
  private drawEdges(encoder: GPUCommandEncoder, colorView: GPUTextureView, depthView: GPUTextureView): void {
    if (!this.device || !this.edgePipeline || !this.edgeParams || !this.canvas) return;
    const { scale, relative } = this.camera.edgeDepthScale(this.canvas.height);
    this.device.queue.writeBuffer(this.edgeParams, 0, new Float32Array([EDGE_TANGENT * scale, relative ? 1 : 0, EDGE_ALPHA, 0]));
    if (this.edgeBindGroup?.view !== depthView) {
      this.edgeBindGroup = {
        view: depthView,
        group: this.device.createBindGroup({
          label: 'gubim-edge-bind-group',
          layout: this.edgePipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: depthView },
            { binding: 1, resource: { buffer: this.edgeParams } }
          ]
        })
      };
    }
    const pass = encoder.beginRenderPass({
      label: 'gubim-edge-pass',
      colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }]
    });
    pass.setPipeline(this.edgePipeline);
    pass.setBindGroup(0, this.edgeBindGroup.group);
    pass.draw(3);
    pass.end();
  }

  /**
   * Something changed: the next frame starts the antialiasing average again. `motion` is the
   * camera moving under input, drawn small until it stops (antialias.ts).
   */
  private requestRender(motion = false): void {
    this.noteChange(motion);
    this.scheduleFrame();
  }

  private noteChange(motion: boolean): void {
    this.aaSamples = 0;
    if (motion) this.viewMoving = true;
    this.aaLastChange = performance.now();
    this.cancelRefine();
  }

  /** Draws on the next animation frame, then whatever the view still needs (`afterFrame`). */
  private scheduleFrame(): void {
    if (this.isDestroyed || !this.device || this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.renderFrame();
      this.afterFrame();
    });
  }

  /** After a moving frame, the still one once the camera stops; after a still one, the next sample. */
  private afterFrame(): void {
    if (this.viewMoving || (this.antialias && this.aaSamples < AA_SAMPLES)) this.scheduleRefine();
  }

  /**
   * The next frame of a still view, once it has been still for `AA_SETTLE_MS` (antialias.ts) and
   * the GPU has drawn everything before it: the first antialiased frame after a move, or the next
   * sample. A change in between cancels it and draws at once; while the view keeps
   * changing, the timer is cancelled before it fires, so moving costs nothing here.
   */
  private scheduleRefine(): void {
    const token = ++this.aaRefineToken;
    const live = (): boolean => token === this.aaRefineToken && !this.isDestroyed;
    const draw = (): void => {
      if (live()) this.scheduleFrame();
    };
    const settle = (): void => {
      this.aaRefineTimer = null;
      const device = this.device;
      if (!live() || !device) return;
      const wait = aaRefineDelay(performance.now(), this.aaLastChange);
      if (wait > 0) {
        this.aaRefineTimer = setTimeout(settle, wait);
        return;
      }
      if (this.viewMoving) {
        this.viewMoving = false;
        // Without antialiasing a moving frame is already the still one.
        if (!this.antialias) return;
      }
      device.queue.onSubmittedWorkDone().then(draw, draw);
    };
    settle();
  }

  private cancelRefine(): void {
    this.aaRefineToken++;
    if (this.aaRefineTimer !== null) clearTimeout(this.aaRefineTimer);
    this.aaRefineTimer = null;
  }

  /** Antialiasing on or off (on by default). Off, the scene draws straight to the canvas. */
  setAntialias(on: boolean): void {
    if (this.antialias === on) return;
    this.antialias = on;
    this.requestRender();
  }

  getAntialias(): boolean {
    return this.antialias;
  }

  /**
   * Frames in the antialiasing average now on screen; `AA_SAMPLES` once the view is complete.
   * For tests and benchmarks: `restartAntialias` makes the next frame sample 0 again.
   */
  getAntialiasSamples(): number {
    return this.antialias ? this.aaSamples : 0;
  }

  restartAntialias(): void {
    this.aaSamples = 0;
  }

  /**
   * Sample 0 goes from its scene texture to `canvasView` through full FXAA. A later sample n is
   * added to the average with weight 1 / (n + 1) (sample 1 first copies in sample 0), and the
   * average goes to the canvas through FXAA, fading out as samples come in.
   */
  private resolveAntialias(encoder: GPUCommandEncoder, canvasView: GPUTextureView, sample: number): void {
    const groups = this.aaResolveGroups;
    if (
      !this.device ||
      !this.aaView ||
      !this.aaParams ||
      !this.aaAccumulatePipeline ||
      !this.aaResolvePipeline ||
      this.aaAccumulateGroups.length !== 2 ||
      !groups
    ) {
      return;
    }
    this.device.queue.writeBuffer(this.aaParams, 0, new Float32Array([aaFxaaStrength(sample + 1), 0, 0, 0]));
    if (sample > 0) {
      const accumulate = encoder.beginRenderPass({
        label: 'gubim-aa-accumulate-pass',
        colorAttachments: [{ view: this.aaView, loadOp: 'load', storeOp: 'store' }]
      });
      accumulate.setPipeline(this.aaAccumulatePipeline);
      const add = (group: GPUBindGroup, weight: number) => {
        accumulate.setBindGroup(0, group);
        accumulate.setBlendConstant({ r: weight, g: weight, b: weight, a: weight });
        accumulate.draw(3);
      };
      if (sample === 1) add(this.aaAccumulateGroups[0], 1);
      add(this.aaAccumulateGroups[sample % 2], 1 / (sample + 1));
      accumulate.end();
    }

    const resolve = encoder.beginRenderPass({
      label: 'gubim-aa-resolve-pass',
      colorAttachments: [{ view: canvasView, loadOp: 'clear', clearValue: { r: 0, g: 0, b: 0, a: 1 }, storeOp: 'store' }]
    });
    resolve.setPipeline(this.aaResolvePipeline);
    resolve.setBindGroup(0, sample === 0 ? groups.first : groups.average);
    resolve.draw(3);
    resolve.end();
  }

  private updateGpuSceneTables(): number {
    if (!this.device || !this.sceneUniformBuffer) return 0;

    // 1. Upload records appended to the last model, or rebuild the table if models moved
    if (!this.recordLayoutDirty && this.recordAppendFrom < this.recordTotal) {
      const tail = this.recordTail;
      if (!tail || !this.recordGpuBuffer || this.recordTotal > this.recordGpuCapacity) {
        this.recordLayoutDirty = true;
      } else {
        const from = this.recordAppendFrom;
        const words = tail.recordWords;
        const dstStart = tail.recordBaseOffset * 4;
        for (let i = (from - tail.recordBaseOffset) * 4; i < words.length; i++) {
          this.recordCpuWords[dstStart + i] = words[i];
        }
        this.device.queue.writeBuffer(
          this.recordGpuBuffer,
          from * 16,
          this.recordCpuWords.buffer,
          from * 16,
          (this.recordTotal - from) * 16
        );
        this.recordAppendFrom = this.recordTotal;
      }
    }

    if (this.recordLayoutDirty) {
      let totalRecords = 0;
      let tail: ModelEntry | null = null;
      for (const model of this.models.values()) {
        model.recordBaseOffset = totalRecords;
        totalRecords += model.recordWords.length / 4;
        tail = model;
      }

      const requiredCapacity = Math.max(64, totalRecords);
      if (requiredCapacity > this.recordGpuCapacity || !this.recordGpuBuffer) {
        let nextCap = Math.max(64, this.recordGpuCapacity);
        while (nextCap < requiredCapacity) nextCap *= 2;
        this.recordGpuBuffer?.destroy();
        this.recordGpuCapacity = nextCap;
        this.recordGpuBuffer = this.device.createBuffer({
          label: 'gubim-record-buffer',
          size: this.recordGpuCapacity * 16,
          usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
        });
        this.recordCpuWords = new Uint32Array(this.recordGpuCapacity * 4);
        this.recreateBindGroup();
      } else if (this.recordCpuWords.length < requiredCapacity * 4) {
        this.recordCpuWords = new Uint32Array(this.recordGpuCapacity * 4);
      }

      for (const model of this.models.values()) {
        const dstStart = model.recordBaseOffset * 4;
        const words = model.recordWords;
        for (let i = 0; i < words.length; i++) {
          this.recordCpuWords[dstStart + i] = words[i];
        }
      }

      if (totalRecords > 0 && this.recordGpuBuffer) {
        this.device.queue.writeBuffer(
          this.recordGpuBuffer,
          0,
          this.recordCpuWords.buffer,
          0,
          totalRecords * 16
        );
      }
      this.recordTotal = totalRecords;
      this.recordAppendFrom = totalRecords;
      this.recordTail = tail;
      this.recordLayoutDirty = false;
    }

    // 2. Write camera projection + rotation-only view matrix, and the sections for this eye
    const eye = this.camera.getEye();
    this.camera.writeUniforms(this.sceneUniformData);
    writeSectionPlanes(this.sectionPlanes, eye, this.sceneUniformData, 32);
    this.device.queue.writeBuffer(
      this.sceneUniformBuffer,
      0,
      this.sceneUniformData.buffer,
      0,
      this.sceneUniformData.byteLength
    );

    // 3. Compute (batch.origin - camera.eye) in f64 on CPU, convert to f32, and write in ONE writeBuffer
    let totalBatches = 0;
    for (const model of this.models.values()) {
      totalBatches += model.batches.length;
    }

    if (totalBatches === 0) return 0;

    if (totalBatches > this.batchGpuCapacity || !this.batchGpuBuffer) {
      let nextCap = Math.max(64, this.batchGpuCapacity);
      while (nextCap < totalBatches) nextCap *= 2;
      this.batchGpuBuffer?.destroy();
      this.batchGpuCapacity = nextCap;
      this.batchGpuBuffer = this.device.createBuffer({
        label: 'gubim-batch-buffer',
        size: this.batchGpuCapacity * BATCH_GPU_BYTES,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      });
      this.batchCpuBuffer = new ArrayBuffer(this.batchGpuCapacity * BATCH_GPU_BYTES);
      this.batchF32 = new Float32Array(this.batchCpuBuffer);
      this.batchU32 = new Uint32Array(this.batchCpuBuffer);
      this.recreateBindGroup();
    }

    const eyeX = eye[0];
    const eyeY = eye[1];
    const eyeZ = eye[2];

    let bIdx = 0;
    for (const model of this.models.values()) {
      const visMask = model.visible ? 0x80000000 : 0;
      const modelRecBase = model.recordBaseOffset;

      for (const batch of model.batches) {
        const base = bIdx * BATCH_GPU_WORDS;
        // Subtract in f64 on CPU, then store as f32
        this.batchF32[base] = batch.origin[0] - eyeX;
        this.batchF32[base + 1] = batch.origin[1] - eyeY;
        this.batchF32[base + 2] = batch.origin[2] - eyeZ;

        const recordBase = (modelRecBase + batch.recordOffsetInModel) & 0x7fffffff;
        this.batchU32[base + 3] = (recordBase | visMask) >>> 0;
        // quantMin at word 4 and quantMax at word 8: a vec3 aligns to 16 bytes.
        this.batchF32[base + 4] = batch.quantMin[0];
        this.batchF32[base + 5] = batch.quantMin[1];
        this.batchF32[base + 6] = batch.quantMin[2];
        if (batch.instanceBuffer && batch.instanceHeader !== bIdx) {
          this.device.queue.writeBuffer(batch.instanceBuffer, 0, new Uint32Array([bIdx]));
          batch.instanceHeader = bIdx;
        }
        this.batchF32[base + 8] = batch.quantMax[0];
        this.batchF32[base + 9] = batch.quantMax[1];
        this.batchF32[base + 10] = batch.quantMax[2];
        bIdx++;
      }
    }

    this.device.queue.writeBuffer(this.batchGpuBuffer, 0, this.batchCpuBuffer, 0, totalBatches * BATCH_GPU_BYTES);
    return totalBatches;
  }

  renderFrame(): void {
    if (
      this.isDestroyed ||
      !this.device ||
      !this.context ||
      !this.pipelines ||
      !this.sceneBindGroup ||
      !this.depthTextureView
    ) {
      return;
    }

    const t0 = performance.now();
    const pipelines = this.pipelines;
    this.uploadQueuedBatches();
    this.updateGpuSceneTables();
    const eye = this.camera.getEye();
    this.drawnBatches = markBatchesInView(this.models.values(), this.camera.frustum(), eye);
    const lodPixelScale = this.camera.lodPixelScale(this.canvas?.height ?? 1);
    for (const model of this.models.values()) {
      if (!model.visible) continue;
      for (const batch of model.batches) {
        if (!batch.inView || batch.instanceRanges.length === 0) continue;
        for (let i = 0; i < batch.instanceRanges.length; i++) {
          const shape = model.shapes.get(batch.instanceRanges[i].shapeId);
          batch.rangeLodLevels[i] =
            shape && shape.lods.length > 0
              ? chooseLodLevel(shape.lods, batch.rangeLodBounds[i], eye, lodPixelScale, batch.rangeLodLevels[i])
              : 0;
        }
      }
    }

    // A moving frame draws straight to the canvas without antialiasing (antialias.ts says why at
    // full size); a still one is this frame's place in the average, with its sub-pixel shift (none
    // for sample 0).
    if (this.aaSamples >= AA_SAMPLES) this.aaSamples = 0;
    const antialias =
      this.antialias && !this.viewMoving && this.sceneColorViews.length === 2 && !!this.aaResolveGroups;
    const aaSample = antialias ? this.aaSamples : 0;
    const [jx, jy] = aaJitter(aaSample);
    if (this.canvas && this.sceneUniformBuffer && (jx !== 0 || jy !== 0)) {
      jitterProjection(this.sceneUniformData, 0, jx, jy, this.canvas.width, this.canvas.height);
      this.device.queue.writeBuffer(this.sceneUniformBuffer, 0, this.sceneUniformData.buffer, 0, 64);
    }

    const canvasView = this.context.getCurrentTexture().createView();
    const colorView = antialias ? this.sceneColorViews[aaSample % 2] : canvasView;
    const encoder = this.device.createCommandEncoder();

    let pass = encoder.beginRenderPass({
      label: 'gubim-main-render-pass',
      colorAttachments: [
        {
          view: colorView,
          clearValue: { r: 0.06, g: 0.07, b: 0.09, a: 1.0 },
          loadOp: 'clear',
          storeOp: 'store'
        }
      ],
      depthStencilAttachment: {
        view: this.depthTextureView,
        depthClearValue: 0.0,
        depthLoadOp: 'clear',
        depthStoreOp: 'store'
      }
    });

    pass.setBindGroup(0, this.sceneBindGroup);

    // Pass 1: Opaque geometry
    let batchIdx = 0;
    let hasTransparent = false;

    for (const model of this.models.values()) {
      if (!model.visible) {
        batchIdx += model.batches.length;
        continue;
      }
      for (const batch of model.batches) {
        if (!batch.inView) {
          batchIdx++;
          continue;
        }
        if (batch.transparentIndexCount > 0 || batch.instanceRanges.some((range) => range.transparent)) {
          hasTransparent = true;
        }
        if (batch.opaqueIndexCount > 0 && batch.opaqueIndexBuffer) {
          const set = pipelines[batch.vertexFormat];
          setVertexBuffers(pass, batch);
          this.drawOpaque(pass, batch, batchIdx, set.closed, set.opaque);
        }
        this.drawInstances(pass, model, batch, 'opaque');
        batchIdx++;
      }
    }

    // C17: the edges read the opaque depth, so they need a pass of their own; then the scene
    // goes on over what is there.
    if (this.edges && this.edgePipeline && this.depthTextureView) {
      pass.end();
      this.drawEdges(encoder, colorView, this.depthTextureView);
      pass = encoder.beginRenderPass({
        label: 'gubim-main-render-pass-after-edges',
        colorAttachments: [{ view: colorView, loadOp: 'load', storeOp: 'store' }],
        depthStencilAttachment: {
          view: this.depthTextureView,
          depthLoadOp: 'load',
          depthStoreOp: 'store'
        }
      });
      pass.setBindGroup(0, this.sceneBindGroup);
    }

    // After the edges, which would outline every hill, and before what is seen through.
    if (this.terrain) {
      this.terrain.draw(pass, eye, this.terrainOpacity);
      pass.setBindGroup(0, this.sceneBindGroup);
    }

    // Pass 2: Transparent geometry
    if (hasTransparent) {
      batchIdx = 0;
      for (const model of this.models.values()) {
        if (!model.visible) {
          batchIdx += model.batches.length;
          continue;
        }
        for (const batch of model.batches) {
          if (batch.inView && batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            pass.setPipeline(pipelines[batch.vertexFormat].transparent);
            setVertexBuffers(pass, batch);
            pass.setIndexBuffer(batch.transparentIndexBuffer, batch.indexFormat);
            pass.drawIndexed(batch.transparentIndexCount, 1, 0, 0, batchIdx);
          }
          if (batch.inView) this.drawInstances(pass, model, batch, 'transparent');
          batchIdx++;
        }
      }
    }

    // Pass 3: Ghosts, faint over everything else, whether their element is opaque or not
    if (this.mayHaveGhosts()) {
      batchIdx = 0;
      for (const model of this.models.values()) {
        if (!model.visible) {
          batchIdx += model.batches.length;
          continue;
        }
        for (const batch of model.batches) {
          if (!batch.inView) {
            batchIdx++;
            continue;
          }
          pass.setPipeline(pipelines[batch.vertexFormat].ghost);
          setVertexBuffers(pass, batch);
          if (batch.opaqueIndexCount > 0 && batch.opaqueIndexBuffer) {
            pass.setIndexBuffer(batch.opaqueIndexBuffer, batch.indexFormat);
            pass.drawIndexed(batch.opaqueIndexCount, 1, 0, 0, batchIdx);
          }
          if (batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            pass.setIndexBuffer(batch.transparentIndexBuffer, batch.indexFormat);
            pass.drawIndexed(batch.transparentIndexCount, 1, 0, 0, batchIdx);
          }
          this.drawInstances(pass, model, batch, 'ghost');
          batchIdx++;
        }
      }
    }

    pass.end();
    if (antialias) {
      this.resolveAntialias(encoder, canvasView, aaSample);
      this.aaSamples = aaSample + 1;
    }
    this.device.queue.submit([encoder.finish()]);

    this.renderCount++;
    this.lastFrameCpuMs = performance.now() - t0;
    this.handlers.onFrame?.();
  }

  addTerrainTile(key: string, tile: TerrainTile): void {
    if (!this.device || !this.sceneUniformBuffer) return;
    this.terrain ??= new WebGpuTerrainLayer(this.device, this.sceneUniformBuffer, this.canvasFormat);
    this.terrain.add(key, tile);
    // Nothing on screen changes yet, so a still view keeps its antialiasing.
    this.scheduleFrame();
  }

  removeTerrainTile(key: string): void {
    this.terrain?.remove(key);
  }

  setDrawnTerrain(keys: readonly string[]): void {
    this.terrain?.setDrawn(keys);
    this.requestRender(this.viewMoving);
  }

  setTerrainOpacity(opacity: number): void {
    this.terrainOpacity = Math.min(1, Math.max(0, opacity));
    this.requestRender();
  }

  getTerrainView(): TerrainView | null {
    if (!this.device || !this.canvas) return null;
    const eye = this.camera.getEye();
    const frustum = this.camera.frustum();
    // CSS pixels: a dense screen does not need four times the tiles.
    const { scale, perspective } = this.camera.lodPixelScale(this.canvas.clientHeight || 1);
    return { eye, pixelScale: scale, perspective, mayShow: (min, max) => boxMayShow(frustum, min, max, eye) };
  }

  clearTerrain(): void {
    this.terrain?.clear();
    this.requestRender();
  }

  /**
   * Draws a batch's opaque indices, its vertex buffers already set: those of closed meshes
   * through `closed`, which culls back faces, and the rest through `open`. A section plane may
   * open a closed mesh up, so while one is set every index goes through `open`.
   */
  private drawOpaque(
    pass: GPURenderPassEncoder,
    batch: GpuBatchEntry,
    batchIdx: number,
    closed: GPURenderPipeline,
    open: GPURenderPipeline
  ): void {
    if (batch.opaqueIndexCount === 0 || !batch.opaqueIndexBuffer) return;
    const culled = this.sectionPlanes.length === 0 ? batch.closedIndexCount : 0;
    pass.setIndexBuffer(batch.opaqueIndexBuffer, batch.indexFormat);
    if (culled > 0) {
      pass.setPipeline(closed);
      pass.drawIndexed(culled, 1, 0, 0, batchIdx);
    }
    if (batch.opaqueIndexCount > culled) {
      pass.setPipeline(open);
      pass.drawIndexed(batch.opaqueIndexCount - culled, 1, culled, 0, batchIdx);
    }
  }

  /** One at a time, in order: each waits for the last to read back. */
  pick(cssX: number, cssY: number): Promise<ElementRef | null> {
    return this.pickHit(cssX, cssY).then((hit) => hit.ref);
  }

  private pickHit(
    cssX: number,
    cssY: number
  ): Promise<{ ref: ElementRef | null; sample: SurfacePickSample }> {
    const result = this.pickQueue.then(() => this.pickOnce(cssX, cssY));
    this.pickQueue = result.catch(() => ({ ref: null, sample: { hit: null } }));
    return result;
  }

  private async pickOrbitPivot(cssX: number, cssY: number): Promise<Vec3 | null> {
    if (!this.canvas || !this.device) return null;
    const rect = this.canvas.getBoundingClientRect();
    const width = this.canvas.clientWidth || rect.width;
    const height = this.canvas.clientHeight || rect.height;
    if (!width || !height) return null;
    const ndcX = (2 * cssX) / width - 1;
    const ndcY = 1 - (2 * cssY) / height;
    const hit = await this.pickHit(cssX, cssY);
    return resolveOrbitPivot(
      this.camera,
      ndcX,
      ndcY,
      hit.sample,
      this.models.values(),
      this.sectionPlanes
    );
  }

  setPointerMode(mode: PointerMode): void {
    this.pointerMode = mode;
    if (this.canvas) this.canvas.style.cursor = this.idleCursor();
  }

  private idleCursor(): string {
    return this.pointerMode === 'measure' ? 'crosshair' : PICKER_CURSOR;
  }

  rayAt(x: number, y: number): Ray | null {
    return this.canvas && this.device ? canvasRay(this.camera, this.canvas, x, y) : null;
  }

  project(point: Vec3): { x: number; y: number } | null {
    return this.canvas && this.device ? canvasPoint(this.camera, this.canvas, point) : null;
  }

  /**
   * Renders an offscreen transparent-background orthographic top-down PNG (`data:image/png;base64,...`)
   * without touching the visible swapchain or camera pose (G1 GIS zenithal overlay).
   */
  captureOrthoTopDown(options: OrthoCaptureOptions): Promise<string | null> {
    const task = this.pickQueue.then(() => this.captureOrthoTopDownOnce(options));
    this.pickQueue = task.catch(() => null);
    return task;
  }

  private async captureOrthoTopDownOnce(options: OrthoCaptureOptions): Promise<string | null> {
    if (
      this.isDestroyed ||
      !this.device ||
      !this.pipelines ||
      !this.sceneBindGroup ||
      typeof document === 'undefined'
    ) {
      return null;
    }
    const width = Math.max(16, Math.min(2048, Math.round(options.width)));
    const height = Math.max(16, Math.min(2048, Math.round(options.height)));
    const targetModelId = options.modelId;
    if (targetModelId && !this.models.has(targetModelId)) return null;

    const prevPose = this.camera.getPose();
    const prevEyeLock = this.camera.getEyeLock();
    const prevEye = prevEyeLock !== null ? this.camera.getEye() : null;
    const prevAspect = this.canvas ? this.canvas.width / Math.max(1, this.canvas.height) : 1;
    const prevSectionPlanes = this.sectionPlanes;
    let restored = false;
    const restoreCameraAndTables = () => {
      if (restored) return;
      restored = true;
      this.camera.setPose(prevPose);
      this.camera.setAspect(prevAspect);
      if (prevEyeLock !== null && prevEye) {
        this.camera.walkAt(prevEye[0], prevEye[1], prevEyeLock);
      }
      this.sectionPlanes = prevSectionPlanes;
      if (!this.isDestroyed && this.device) {
        this.updateGpuSceneTables();
      }
    };

    const colorTex = this.device.createTexture({
      label: 'gubim-gis-ortho-color',
      size: { width, height },
      format: this.canvasFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
    });
    const depthTex = this.device.createTexture({
      label: 'gubim-gis-ortho-depth',
      size: { width, height },
      format: 'depth32float',
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    const bytesPerRow = Math.ceil((width * 4) / 256) * 256;
    const readBuffer = this.device.createBuffer({
      label: 'gubim-gis-ortho-readback',
      size: bytesPerRow * height,
      usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
    });

    try {
      this.camera.setOrthoTopDown(
        options.target,
        options.halfWidthM,
        options.halfHeightM,
        options.azimuthRad
      );
      this.sectionPlanes = [];
      this.uploadQueuedBatches();
      this.updateGpuSceneTables();
      const eye = this.camera.getEye();
      markBatchesInView(this.models.values(), this.camera.frustum(), eye);
      const lodPixelScale = this.camera.lodPixelScale(height);

      const pipelines = this.pipelines;
      const colorView = colorTex.createView();
      const depthView = depthTex.createView();
      const encoder = this.device.createCommandEncoder();

      const pass = encoder.beginRenderPass({
        label: 'gubim-gis-ortho-pass',
        colorAttachments: [
          {
            view: colorView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store'
          }
        ],
        depthStencilAttachment: {
          view: depthView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store'
        }
      });
      pass.setBindGroup(0, this.sceneBindGroup);

      const shouldDrawModel = (m: ModelEntry) =>
        targetModelId ? m.modelId === targetModelId : m.visible;

      let batchIdx = 0;
      let hasTransparent = false;
      for (const model of this.models.values()) {
        if (!shouldDrawModel(model)) {
          batchIdx += model.batches.length;
          continue;
        }
        for (const batch of model.batches) {
          if (!batch.inView) {
            batchIdx++;
            continue;
          }
          for (let i = 0; i < batch.instanceRanges.length; i++) {
            const shape = model.shapes.get(batch.instanceRanges[i].shapeId);
            batch.rangeLodLevels[i] =
              shape && shape.lods.length > 0
                ? chooseLodLevel(shape.lods, batch.rangeLodBounds[i], eye, lodPixelScale, 0)
                : 0;
          }
          if (batch.transparentIndexCount > 0 || batch.instanceRanges.some((range) => range.transparent)) {
            hasTransparent = true;
          }
          if (batch.opaqueIndexCount > 0 && batch.opaqueIndexBuffer) {
            const set = pipelines[batch.vertexFormat];
            setVertexBuffers(pass, batch);
            this.drawOpaque(pass, batch, batchIdx, set.closed, set.opaque);
          }
          this.drawInstances(pass, model, batch, 'opaque');
          batchIdx++;
        }
      }

      if (hasTransparent) {
        batchIdx = 0;
        for (const model of this.models.values()) {
          if (!shouldDrawModel(model)) {
            batchIdx += model.batches.length;
            continue;
          }
          for (const batch of model.batches) {
            if (batch.inView && batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
              pass.setPipeline(pipelines[batch.vertexFormat].transparent);
              setVertexBuffers(pass, batch);
              pass.setIndexBuffer(batch.transparentIndexBuffer, batch.indexFormat);
              pass.drawIndexed(batch.transparentIndexCount, 1, 0, 0, batchIdx);
            }
            if (batch.inView) this.drawInstances(pass, model, batch, 'transparent');
            batchIdx++;
          }
        }
      }

      pass.end();
      encoder.copyTextureToBuffer(
        { texture: colorTex },
        { buffer: readBuffer, bytesPerRow, rowsPerImage: height },
        { width, height, depthOrArrayLayers: 1 }
      );
      this.device.queue.submit([encoder.finish()]);
      // Restore camera synchronously before awaiting GPU readback so user input never sees the scratch pose.
      restoreCameraAndTables();

      await readBuffer.mapAsync(GPUMapMode.READ);
      const mapped = new Uint8Array(readBuffer.getMappedRange());
      const rgba = new Uint8ClampedArray(width * height * 4);
      const isBgra = this.canvasFormat.startsWith('bgra');
      for (let y = 0; y < height; y++) {
        const srcOff = y * bytesPerRow;
        const dstOff = y * width * 4;
        if (isBgra) {
          for (let x = 0; x < width; x++) {
            const s = srcOff + x * 4;
            const d = dstOff + x * 4;
            rgba[d] = mapped[s + 2];
            rgba[d + 1] = mapped[s + 1];
            rgba[d + 2] = mapped[s];
            rgba[d + 3] = mapped[s + 3];
          }
        } else {
          rgba.set(mapped.subarray(srcOff, srcOff + width * 4), dstOff);
        }
      }
      readBuffer.unmap();

      const outCanvas = document.createElement('canvas');
      outCanvas.width = width;
      outCanvas.height = height;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) return null;
      ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
      return outCanvas.toDataURL('image/png');
    } catch {
      return null;
    } finally {
      restoreCameraAndTables();
      colorTex.destroy();
      depthTex.destroy();
      readBuffer.destroy();
    }
  }

  /**
   * Offscreen GPU ID-and-depth picking at CSS coordinates (cssX, cssY) relative to the canvas.
   * Returns the picked ElementRef { modelId, expressId } (or null on background) together with
   * the Reverse-Z surface depth sample.
   */
  /**
   * Picks at a CSS point and at points offset from it, in one pass over the rectangle that holds
   * them all, read back with one mapped copy (A15). One result per offset, in order.
   */
  private async pickRect(
    cssX: number,
    cssY: number,
    offsets: ReadonlyArray<readonly [number, number]>
  ): Promise<Array<{ ref: ElementRef | null; sample: SurfacePickSample }>> {
    const none = () => offsets.map(() => ({ ref: null, sample: { hit: null } as SurfacePickSample }));
    if (
      this.isDestroyed ||
      this.isPicking ||
      !this.device ||
      !this.canvas ||
      !this.pipelines ||
      !this.sceneBindGroup ||
      !this.idTexture ||
      !this.idTextureView ||
      !this.depthTextureView ||
      !this.pickReadBuffer
    ) {
      return none();
    }

    const rect = this.canvas.getBoundingClientRect();
    const scaleX = rect.width > 0 ? this.canvas.width / rect.width : 1;
    const scaleY = rect.height > 0 ? this.canvas.height / rect.height : 1;
    const canvasWidth = this.canvas.width;
    const canvasHeight = this.canvas.height;
    const probes = offsets.map(([dx, dy]) => ({
      x: Math.max(0, Math.min(canvasWidth - 1, Math.floor((cssX + dx) * scaleX))),
      y: Math.max(0, Math.min(canvasHeight - 1, Math.floor((cssY + dy) * scaleY)))
    }));
    const rx = Math.min(...probes.map((p) => p.x));
    const ry = Math.min(...probes.map((p) => p.y));
    const w = Math.max(...probes.map((p) => p.x)) - rx + 1;
    const h = Math.max(...probes.map((p) => p.y)) - ry + 1;
    // copyTextureToBuffer needs rows a multiple of 256 bytes apart; a texel is 16.
    const bytesPerRow = Math.ceil((w * 16) / 256) * 256;
    if (this.device && this.pickReadBuffer && this.pickReadBuffer.size < bytesPerRow * h) {
      this.pickReadBuffer.destroy();
      this.pickReadBuffer = this.device.createBuffer({
        label: 'gubim-pick-read-buffer',
        size: bytesPerRow * h,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
      });
    }
    const readBuffer = this.pickReadBuffer;
    if (!readBuffer) return none();

    this.isPicking = true;
    const pipelines = this.pipelines;
    try {
      this.updateGpuSceneTables();

      const encoder = this.device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        label: 'gubim-pick-render-pass',
        colorAttachments: [
          {
            view: this.idTextureView,
            clearValue: { r: 0, g: 0, b: 0, a: 0 },
            loadOp: 'clear',
            storeOp: 'store'
          }
        ],
        depthStencilAttachment: {
          view: this.depthTextureView,
          depthClearValue: 0.0,
          depthLoadOp: 'clear',
          depthStoreOp: 'store'
        }
      });

      pass.setScissorRect(rx, ry, w, h);
      pass.setBindGroup(0, this.sceneBindGroup);

      // Only batches whose box reaches the pixel can draw in it.
      const pixelView = this.camera.frustum(rectWindow(rx, ry, w, h, canvasWidth, canvasHeight));
      const eye = this.camera.getEye();
      this.pickedBatches = 0;
      let batchIdx = 0;
      for (const model of this.models.values()) {
        if (!model.visible) {
          batchIdx += model.batches.length;
          continue;
        }
        for (const batch of model.batches) {
          if (!boxMayShow(pixelView, batch.min, batch.max, eye)) {
            batchIdx++;
            continue;
          }
          this.pickedBatches++;
          const set = pipelines[batch.vertexFormat];
          setVertexBuffers(pass, batch);
          this.drawOpaque(pass, batch, batchIdx, set.closedPick, set.pick);
          if (batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            pass.setPipeline(set.pick);
            pass.setIndexBuffer(batch.transparentIndexBuffer, batch.indexFormat);
            pass.drawIndexed(batch.transparentIndexCount, 1, 0, 0, batchIdx);
          }
          this.drawInstances(pass, model, batch, 'pick');
          batchIdx++;
        }
      }

      pass.end();

      encoder.copyTextureToBuffer(
        { texture: this.idTexture, origin: { x: rx, y: ry, z: 0 } },
        { buffer: readBuffer, offset: 0, bytesPerRow },
        { width: w, height: h, depthOrArrayLayers: 1 }
      );

      this.device.queue.submit([encoder.finish()]);

      const size = bytesPerRow * h;
      await readBuffer.mapAsync(GPUMapMode.READ, 0, size);
      const mapped = readBuffer.getMappedRange(0, size).slice(0);
      readBuffer.unmap();
      const u32 = new Uint32Array(mapped);
      const f32 = new Float32Array(mapped);

      return probes.map((probe) => {
        const at = ((probe.y - ry) * bytesPerRow) / 4 + (probe.x - rx) * 4;
        const modelNum = u32[at];
        const expressId = u32[at + 1];
        if (modelNum === 0 || expressId === 0) return { ref: null, sample: { hit: false } as SurfacePickSample };
        const modelId = this.numToModelId.get(modelNum);
        if (!modelId) return { ref: null, sample: { hit: false } as SurfacePickSample };
        return { ref: { modelId, expressId }, sample: { hit: true, depth: f32[at + 2] } as SurfacePickSample };
      });
    } catch (err) {
      console.warn('Pick error:', err);
      return none();
    } finally {
      this.isPicking = false;
    }
  }

  private async pickOnce(cssX: number, cssY: number): Promise<{ ref: ElementRef | null; sample: SurfacePickSample }> {
    return (await this.pickRect(cssX, cssY, [[0, 0]]))[0];
  }

  /** The first offset, in order, whose pixel shows an element, from one pick pass (A15). */
  pickFirst(
    cssX: number,
    cssY: number,
    offsets: ReadonlyArray<readonly [number, number]>
  ): Promise<{ ref: ElementRef; offset: readonly [number, number] } | null> {
    const result = this.pickQueue.then(async () => {
      const hits = await this.pickRect(cssX, cssY, offsets);
      const at = hits.findIndex((hit) => hit.ref !== null);
      return at < 0 ? null : { ref: hits[at].ref as ElementRef, offset: offsets[at] };
    });
    this.pickQueue = result.catch(() => null);
    return result;
  }

  /** Used by dev-only harness tests to orbit/inspect camera and GPU resource metrics. */
  orbitCamera(dx: number, dy: number): void {
    this.camera.orbit(dx, dy);
    this.noteChange(true);
    this.renderFrame();
    this.afterFrame();
  }

  async waitForGpuIdle(): Promise<void> {
    if (this.device) {
      await this.device.queue.onSubmittedWorkDone();
    }
  }

  getDebugStats(): RendererDebugStats {
    let batchCount = 0;
    let recordCount = 0;
    let liveGpuBuffers = 0;
    let allocatedGpuBytes = this.terrain?.gpuBytes ?? 0;

    if (this.sceneUniformBuffer) {
      liveGpuBuffers++;
      allocatedGpuBytes += this.sceneUniformBuffer.size;
    }
    if (this.batchGpuBuffer) {
      liveGpuBuffers++;
      allocatedGpuBytes += this.batchGpuBuffer.size;
    }
    if (this.recordGpuBuffer) {
      liveGpuBuffers++;
      allocatedGpuBytes += this.recordGpuBuffer.size;
    }
    if (this.pickReadBuffer) {
      liveGpuBuffers++;
      allocatedGpuBytes += this.pickReadBuffer.size;
    }

    for (const model of this.models.values()) {
      batchCount += model.batches.length;
      recordCount += model.recordWords.length / 4;
      for (const b of model.batches) {
        liveGpuBuffers += b.recordIndexBuffer ? 3 : 2; // position, normal, and in f32 the record index
        if (b.instanceBuffer) liveGpuBuffers++;
        if (b.opaqueIndexBuffer) liveGpuBuffers++;
        if (b.transparentIndexBuffer) liveGpuBuffers++;
        allocatedGpuBytes += b.gpuBytes;
      }
    }

    return {
      modelCount: this.models.size,
      batchCount,
      recordCount,
      liveGpuBuffers,
      allocatedGpuBytes,
      renderCount: this.renderCount,
      lastFrameCpuMs: this.lastFrameCpuMs,
      drawnBatches: this.drawnBatches,
      pickedBatches: this.pickedBatches,
      antialiasSamples: this.getAntialiasSamples()
    };
  }

  private releaseGpuDeviceAndListeners(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.cancelRefine();

    if (this.cleanupListeners) {
      this.cleanupListeners();
      this.cleanupListeners = null;
    }

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    if (this.deviceLostBanner) {
      this.deviceLostBanner.remove();
      this.deviceLostBanner = null;
    }

    for (const model of this.models.values()) {
      for (const b of model.batches) {
        b.positionBuffer.destroy();
        b.normalBuffer.destroy();
        b.recordIndexBuffer?.destroy();
        b.opaqueIndexBuffer?.destroy();
        b.transparentIndexBuffer?.destroy();
        b.instanceBuffer?.destroy();
      }
      model.batches.length = 0;
      for (const shape of model.shapes.values()) destroyShape(shape);
      model.shapes.clear();
      model.recordWords.length = 0;
      model.expressIdToRecords.clear();
    }

    this.terrain?.clear();
    this.terrain = null;

    this.sceneUniformBuffer?.destroy();
    this.sceneUniformBuffer = null;

    this.batchGpuBuffer?.destroy();
    this.batchGpuBuffer = null;
    this.batchGpuCapacity = 0;

    this.recordGpuBuffer?.destroy();
    this.recordGpuBuffer = null;
    this.recordGpuCapacity = 0;

    this.pickReadBuffer?.destroy();
    this.pickReadBuffer = null;

    this.depthTexture?.destroy();
    this.depthTexture = null;
    this.edgeParams?.destroy();
    this.edgeParams = null;
    this.edgePipeline = null;
    this.edgeBindGroup = null;
    this.depthTextureView = null;

    this.idTexture?.destroy();
    this.idTexture = null;
    this.idTextureView = null;

    for (const texture of this.sceneColorTextures) texture.destroy();
    this.sceneColorTextures = [];
    this.sceneColorViews = [];
    this.aaTexture?.destroy();
    this.aaTexture = null;
    this.aaView = null;
    this.aaParams?.destroy();
    this.aaParams = null;
    this.aaAccumulatePipeline = null;
    this.aaResolvePipeline = null;
    this.aaSampler = null;
    this.aaAccumulateGroups = [];
    this.aaResolveGroups = null;

    try {
      this.context?.unconfigure();
    } catch {
      // ignore unconfigure errors on teardown
    }
    this.context = null;

    try {
      this.device?.destroy();
    } catch {
      // ignore device destroy errors
    }
    this.device = null;

    this.bindGroupLayout = null;
    this.sceneBindGroup = null;
    this.pipelines = null;
  }

  destroy(): void {
    this.isDestroyed = true;
    this.initGeneration++;
    this.preInitQueue.length = 0;
    this.uploadQueue.length = 0;
    this.pendingFinishBounds.clear();
    this.hasFramedInitialModel = false;
    this.releaseGpuDeviceAndListeners();
    this.models.clear();
    this.numToModelId.clear();
  }
}

/** Binds a batch's vertex buffers for its format: q16 has no record index buffer. */
function setVertexBuffers(pass: GPURenderPassEncoder, batch: GpuBatchEntry): void {
  pass.setVertexBuffer(0, batch.positionBuffer);
  pass.setVertexBuffer(1, batch.normalBuffer);
  if (batch.recordIndexBuffer) pass.setVertexBuffer(2, batch.recordIndexBuffer);
}

/** A copy of 16-bit indices one longer, so their bytes fill whole 4-byte words. */
function padToWord(values: Uint32Array | Uint16Array): Uint16Array {
  const padded = new Uint16Array(values.length + 1);
  padded.set(values);
  return padded;
}

/** Frees a shape's buffers (including coarse LoD index buffers). */
function destroyShape(shape: GpuShape): void {
  shape.positionBuffer.destroy();
  shape.normalBuffer.destroy();
  shape.indexBuffer.destroy();
  for (const lod of shape.lods) lod.indexBuffer.destroy();
  shape.gridBuffer.destroy();
}
