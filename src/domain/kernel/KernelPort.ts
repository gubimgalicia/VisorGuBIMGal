import type {
  AttributeValue,
  CoordinateReference,
  ElementRef,
  MaterialInfo,
  ModelBounds,
  ModelId,
  SelectedElementDetails
} from '../models/ModelRecord';
import type { DrawingExportConfig, DrawingFrame, DrawingOptions } from '../drawings/DrawingTypes';
import type {
  ClashAlignmentDxfBatch,
  ClashAlignmentDxfRequest,
  ClashDxfConflictPolicy,
  ClashDxfRoundTripResult,
  ClashReport,
  ClashRequest
} from '../clash/ClashTypes';
import type { ElementSnapshot } from '../compare/modelDiff';
import type { GeometryBatch } from './GeometryBatch';

export type { AttributeValue };

export type Vec3d = readonly [number, number, number];

export type ProgressHandler = (phase: string, percent: number) => void;

export type SchemaId = 'IFC2X3' | 'IFC4' | 'IFC4X3';

/**
 * A problem that does not stop the operation. With `expressId` it concerns that element,
 * without it the model `modelId`, and without either a whole drawing. `code` comes from an
 * open set: show unknown ones as they are.
 */
export interface KernelDiagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  modelId?: ModelId;
  expressId?: number;
}

export type KernelErrorCode =
  | 'parse'
  | 'unsupported-schema'
  | 'out-of-memory'
  | 'model-not-open'
  | 'drawing-not-found'
  | 'drawing-frame-empty'
  | 'internal';

/** Thrown for failures of a whole operation. Per-element problems are diagnostics instead. */
export class KernelError extends Error {
  readonly code: KernelErrorCode;
  /** Byte offset in the IFC file, for 'parse'. */
  readonly offset?: number;

  constructor(code: KernelErrorCode, message: string, offset?: number) {
    super(message);
    this.name = 'KernelError';
    this.code = code;
    this.offset = offset;
  }
}

export interface IfcAlignmentHorizontalSegmentData {
  /** IFC 4.3 PredefinedType: 'LINE', 'CIRCULARARC', 'CLOTHOID', etc. */
  kind: string;
  /** Model-local start point [x, y] in metres. */
  start: [number, number];
  /** Model-local start tangent angle in radians CCW from +X. */
  startDirection: number;
  /** Signed start radius in metres (0 = straight; >0 CCW, <0 CW). */
  startRadius: number;
  /** Signed end radius in metres (0 = straight; >0 CCW, <0 CW). */
  endRadius: number;
  /** Segment arc length in metres (> 0). */
  length: number;
}

export interface IfcAlignmentVerticalSegmentData {
  /** IFC 4.3 PredefinedType: 'CONSTANTGRADIENT', 'PARABOLICARC', 'CIRCULARARC', 'CLOTHOID'. */
  kind: string;
  /** Distance along the horizontal alignment from start of layout (metres). */
  startDistAlong: number;
  /** Horizontal length of the vertical segment (metres, > 0). */
  horizontalLength: number;
  /** Model-local start elevation Z in metres. */
  startHeight: number;
  /** Start longitudinal grade dz/ds (dimensionless). */
  startGradient: number;
  /** End longitudinal grade dz/ds (dimensionless). */
  endGradient: number;
  /** Optional signed vertical radius of curvature in metres. */
  radiusOfCurvature?: number;
}

export interface IfcAlignmentVerticalData {
  expressId: number;
  name?: string;
  description?: string;
  segments: IfcAlignmentVerticalSegmentData[];
}

export interface IfcAlignmentData {
  expressId: number;
  name: string;
  description?: string;
  /** Start station (PK) in metres resolved from nested IfcReferent (Pset_Stationing). */
  staStart: number;
  horizontalSegments: IfcAlignmentHorizontalSegmentData[];
  verticalProfiles: IfcAlignmentVerticalData[];
}

export interface ModelSummary {
  schema: SchemaId;
  /** The FILE_SCHEMA text as written, e.g. 'IFC4X3_ADD2'. */
  schemaIdentifier: string;
  /** Every entity in the file. */
  entityCount: number;
  /** IfcProduct instances with a Representation, excluding IfcFeatureElementSubtraction. */
  elementCount: number;
  /** Metres per file length unit, resolved from IfcProject.UnitsInContext. */
  lengthUnitScale: number;
  /** 'default' means the file declared no length unit and metres were assumed. */
  lengthUnitSource: 'ifc' | 'default';
  coordinateReference: CoordinateReference;
  diagnostics: KernelDiagnostic[];
  /** Extracted IFC 4.3 IfcAlignment axes, when present in the model. */
  alignments?: IfcAlignmentData[];
}

export type GeometryEvent =
  | { type: 'batch'; batch: GeometryBatch }
  | { type: 'progress'; processedElements: number; totalElements: number }
  | {
      type: 'complete';
      /** meshTable records, not elements. */
      meshCount: number;
      /** Absolute model coordinates of everything not HiddenByDefault. Undefined if nothing is. */
      bounds?: ModelBounds;
      diagnostics: KernelDiagnostic[];
    };

export interface SpatialElement {
  expressId: number;
  type: string;
  name?: string;
  /** 'references' is IfcRelReferencedInSpatialStructure: the element also appears at its container. */
  via: 'contains' | 'references';
}

export interface SpatialNode {
  expressId: number;
  /** IfcProject, IfcSite, IfcBuilding, IfcBuildingStorey, IfcSpace... */
  type: string;
  name?: string;
  longName?: string;
  /** Metres, for storeys: the `Elevation` attribute, relative to the building and often absent. */
  elevation?: number;
  /**
   * Metres, for storeys: the height of the storey's own placement in model coordinates, the level
   * its floor is drawn at. Plans project down to it by default.
   */
  level?: number;
  /** Ascending expressId. */
  children: SpatialNode[];
  /** Ascending expressId. Excludes IfcFeatureElementSubtraction. */
  elements: SpatialElement[];
}

export interface SpatialTree {
  root: SpatialNode;
  /** Products with no 'contains' relation, ascending expressId. */
  unassigned: SpatialElement[];
}

export type ElementDetails = Omit<SelectedElementDetails, 'modelName' | 'attributes'> & {
  /** Keyed by EXPRESS attribute name. */
  attributes: Record<string, AttributeValue>;
  materials: MaterialInfo[];
};

/**
 * A search over the elements of `elementCount`. 'any' tries name, class, GlobalId and property
 * values; 'property' looks at the values of the element's properties and quantities, its type's
 * included, as the properties panel shows them (booleans as true and false).
 */
export interface ElementQuery {
  field: 'any' | 'name' | 'class' | 'globalId' | 'property';
  /** Trimmed, then matched as a substring, ignoring case except in a GlobalId. */
  text: string;
  /**
   * For 'property' only: just the properties of this name, ignoring case. With it an empty
   * `text` finds every element that has such a property; without it, empty finds nothing.
   */
  propertyName?: string;
}

/**
 * One element's triangles, for measuring: the surface the stream draws, every mesh of the
 * element in one. Absolute model coordinates in metres (IFC Z-up) as f64, three per vertex;
 * corners within a micrometre are one vertex, so neighbouring triangles share indices.
 */
export interface ElementMesh {
  positions: Float64Array;
  indices: Uint32Array;
  /**
   * The edges a user sees, as pairs of vertex indices, low first: borders, and creases where
   * the surface turns more than 20 degrees. None inside a flat face or across a curved one.
   */
  edges: Uint32Array;
}

export type DrawingId = string;

export interface GeneratedDrawing {
  drawingId: DrawingId;
  frame: DrawingFrame;
  /** The verified CRS shared by every included model, for a 'map' frame. */
  crsId?: string;
  diagnostics: KernelDiagnostic[];
}

export type DrawingGridId = string;

/** How one drawing is placed in a combined grid: sorted by `pkM`, titled with `title`. */
export interface DrawingGridCell {
  pkM: number;
  pkLabel: string;
  title: string;
}

export interface DrawingGridOptions {
  includeHiddenLines: boolean;
  includeHatching: boolean;
  /** Fixed number of columns; omitted for an automatic, roughly square grid. */
  columns?: number;
  /** Gap between cell frames, metres (default 1). */
  marginM?: number;
}

export interface ExportedDrawing {
  /** SVG is text. DXF is encoded bytes: pass them to Blob as they are. */
  content: string | Uint8Array;
  mimeType: string;
  filename: string;
}

/**
 * Rigid-body swept collision query for one moving element along a sequence of poses.
 * `posesFlat` packs 17 `f64` values per pose: `[t, m0..m15]`, where `m0..m15` is a column-major
 * 4x4 rigid transform (`glam::DMat4::from_cols_array`) moving vertices from final installed pose
 * (`t = 1`) to the intermediate pose at trajectory fraction `t in [0, 1]`.
 */
export interface SweptMotionQuery {
  queryId: string;
  movingElement: ElementRef;
  posesFlat: number[];
  obstacles: ElementRef[];
  clearanceM: number;
}

/**
 * Capsule-vs-mesh collision query for site equipment rigs (crane mast/jib/boom/hoist or
 * articulated concrete pump boom + end-hose).
 * `capsulesFlat` packs 7 `f64` values per segment: `[p0x, p0y, p0z, p1x, p1y, p1z, radiusM]`.
 */
export interface CapsuleObstacleQuery {
  queryId: string;
  capsulesFlat: number[];
  obstacles: ElementRef[];
  clearanceM: number;
}

export interface SweptCollisionRequest {
  sweptQueries: SweptMotionQuery[];
  capsuleQueries: CapsuleObstacleQuery[];
  maxHitsPerQuery?: number;
}

export interface SweptCollisionHit {
  queryId: string;
  obstacle: ElementRef;
  kind: 'hard' | 'soft';
  /** Trajectory fraction `t in [0, 1]` for swept motion, or 0-based segment index for capsules. */
  tOrSegment: number;
  penetrationM: number;
  gapM: number;
  point: readonly [number, number, number];
}

export interface SweptCollisionReport {
  sweptHits: SweptCollisionHit[];
  capsuleHits: SweptCollisionHit[];
  elapsedMs: number;
}

/**
 * Everything the app may ask of the kernel. Implementations run off the main thread, so
 * every method is asynchronous. Nothing here exposes kernel internals.
 */
export interface KernelPort {
  /** Takes ownership of `bytes`: the buffer is transferred and detached for the caller. */
  openModel(
    modelId: ModelId,
    bytes: ArrayBuffer,
    onProgress?: ProgressHandler
  ): Promise<ModelSummary>;

  /**
   * Opens an IFC directly from a host-registered file token/path inside the native desktop kernel
   * without reading the file into JavaScript memory (E8, desktop only).
   */
  openModelFromPath?(
    modelId: ModelId,
    fileToken: string,
    onProgress?: ProgressHandler
  ): Promise<ModelSummary>;

  /**
   * Places the model in the scene, before `streamGeometry`: everything the kernel gives from then
   * on is in scene coordinates. `placement` is a column-major 4x4 from the model's own metres to
   * the scene's, or null to leave it as it is. `reference` is the scene's, for drawings.
   */
  placeModel(
    modelId: ModelId,
    placement: readonly number[] | null,
    reference: CoordinateReference
  ): Promise<void>;

  /**
   * A stream that runs to its end emits exactly one 'complete' event. closeModel ends it early
   * with no error and no 'complete', which is how the two cases differ.
   */
  streamGeometry(modelId: ModelId): AsyncIterable<GeometryEvent>;

  getElementDetails(ref: ElementRef): Promise<ElementDetails | null>;

  /**
   * One snapshot per product the geometry stream draws, ascending expressId, with the same
   * property values the properties panel shows. The input of `diffModels`.
   */
  getElementSnapshots(modelId: ModelId): Promise<ElementSnapshot[]>;

  getSpatialTree(modelId: ModelId): Promise<SpatialTree | null>;

  /** Ascending expressIds of the matching elements; empty when the model is not open. */
  findElements(modelId: ModelId, query: ElementQuery): Promise<number[]>;

  /** Null when the stream draws nothing for the element or the model is not open. */
  elementMesh(modelId: ModelId, expressId: number): Promise<ElementMesh | null>;

  /**
   * Cuts the given models together in the frame named by `options`, so hidden lines work
   * across models. An empty list means every open model, in opening order. The same models
   * in the same order give identical bytes. Rejects only when no model is left: docs/05 section 5.
   */
  generateDrawing(
    modelIds: readonly ModelId[],
    options: DrawingOptions,
    onProgress?: ProgressHandler
  ): Promise<GeneratedDrawing>;

  /** Serialises only. SVG output is safe to inject: see docs/05 section 5. */
  exportDrawing(drawingId: DrawingId, config: DrawingExportConfig): Promise<ExportedDrawing>;

  /** Drawings outlive the models they came from until this is called. Idempotent. */
  discardDrawing(drawingId: DrawingId): Promise<void>;

  /**
   * Starts a combined DXF of several drawings: one framed, titled cell per drawing, laid out in
   * a grid in PK order like the clash master grid. Only the drawings' 2D results are kept.
   */
  createDrawingGrid?(): Promise<DrawingGridId>;

  /** Copies a generated drawing's 2D result into the grid. Call it before `discardDrawing`. */
  addDrawingToGrid?(gridId: DrawingGridId, drawingId: DrawingId, cell: DrawingGridCell): Promise<void>;

  /**
   * Writes the combined DXF to `onChunk` in pieces (a long batch outgrows any single buffer),
   * each handed over before the next is made. The grid is spent afterwards.
   */
  writeDrawingGrid?(
    gridId: DrawingGridId,
    options: DrawingGridOptions,
    onChunk: (chunk: Uint8Array) => Promise<void>,
    signal?: AbortSignal
  ): Promise<void>;

  /** Frees the grid. Idempotent. */
  discardDrawingGrid?(gridId: DrawingGridId): Promise<void>;

  /** Frees everything held for the model. Calling it twice is harmless. */
  closeModel(modelId: ModelId): Promise<void>;

  /** Notifies when an open model's Worker crashes or traps after or during evaluation. */
  onModelCrash?(listener: (modelId: ModelId, error: KernelError) => void): () => void;

  /**
   * Runs hard/soft clash detection across one or more open models inside Workers, without
   * holding full meshes on the main thread (C22, docs/11_clash.md).
   */
  detectClashes?(request: ClashRequest, onProgress?: ProgressHandler): Promise<ClashReport>;

  /**
   * Runs exact `f64` narrow-phase swept rigid-body collision checks and equipment capsule-vs-mesh
   * collision checks against cached obstacle BVHs in the Rust/WASM or native desktop kernel.
   */
  detectSweptCollisions?(
    request: SweptCollisionRequest,
    onProgress?: ProgressHandler
  ): Promise<SweptCollisionReport>;

  /**
   * Sequentially slices culled 3D slabs into normalized `(0,0)` clash DXF sections + SVG previews
   * + non-overlapping master grid DXF in a single Worker (F4, docs/12_clash_alignment_dxf.md).
   */
  exportClashAlignmentDxf?(
    request: ClashAlignmentDxfRequest,
    onProgress?: ProgressHandler,
    signal?: AbortSignal
  ): Promise<ClashAlignmentDxfBatch>;

  /**
   * Parses an edited clash DXF (Level 1 `MOVE` and Level 2 `EDIT_A_*` polyline rebend),
   * surgically patches the open model's STEP bytes in the Worker, and returns the patched IFC
   * bytes plus the audit CSV log (F5, docs/12_clash_alignment_dxf.md). `conflict` handles
   * elements another section edited after this DXF was exported (default `ask`: left alone
   * with `edit-conflict`, so the caller can ask the user and apply again).
   */
  applyClashDxfRoundTrip?(
    modelId: ModelId,
    dxfBytes: Uint8Array,
    options?: { conflict?: ClashDxfConflictPolicy }
  ): Promise<ClashDxfRoundTripResult>;

  /**
   * Computes Element A's slab span inside the ModelWorker using `clash_detector::compute_element_a_slab`
   * without transferring Element A's vertex buffer to the main thread (F2/F4).
   */
  elementSlabSpan?(
    modelId: ModelId,
    expressId: number,
    tangentXY: readonly [number, number],
    clashPoint: readonly [number, number, number],
    config?: {
      longitudinalMinExtentM?: number;
      longitudinalAspectRatio?: number;
      maxTransverseSlabM?: number;
    }
  ): Promise<{
    orientation: 'transverse' | 'longitudinal';
    sMin: number;
    sMax: number;
    sClash: number;
    depthM: number;
    deltaSA: number;
    widthPerpM: number;
    heightPerpM: number;
  } | null>;

  /** Geometry cache usage when managed by the host kernel (E8 local disk cache). */
  getCacheUsage?(): Promise<{ models: number; bytes: number }>;

  /** Clears the host-managed geometry cache (E8 local disk cache). */
  clearCache?(): Promise<void>;
}
