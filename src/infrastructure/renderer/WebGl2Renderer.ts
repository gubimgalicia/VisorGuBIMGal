import { EDGE_ALPHA, EDGE_FRAGMENT_GLSL, EDGE_TANGENT, EDGE_VERTEX_GLSL } from './edges';
import {
  AA_ACCUMULATE_GLSL,
  AA_RESOLVE_GLSL,
  AA_SAMPLES,
  AA_VERTEX_GLSL,
  aaFxaaStrength,
  aaJitter,
  aaRefineDelay,
  jitterProjection,
  movingRenderSize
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
import {
  MAX_SECTION_PLANES,
  type CameraPose,
  type CameraProjection,
  type ElementDisplay,
  type OrthoCaptureOptions,
  type TerrainTile,
  type PointerMode,
  type RendererEventHandlers,
  type RendererPort,
  type SectionPlane,
  type ViewPreset
} from '../../domain/kernel/RendererPort';
import type { Ray, Vec3 } from '../../domain/measure/geometry';
import { Camera, resolveOrbitPivot, type SurfacePickSample } from './Camera';
import { CameraFlight } from './cameraFlight';
import { attachCanvasInput, PICKER_CURSOR } from './canvasInput';
import { canvasPoint, canvasRay } from './canvasView';
import { boxMayShow, markBatchesInView, rectWindow } from './frustum';
import type { TerrainView } from '../../domain/gis/terrainStreamer';
import { TerrainLayer } from './TerrainLayer';
import { chooseDepthMode, withDepthMode, type DepthMode } from './glDepth';
import { waitForSync } from './glSync';
import { groupIndices } from './indexGroups';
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
import type { RendererDebugStats } from './WebGpuRenderer';

const RECORD_TEX_WIDTH = 2048;
/** Geometry uploaded per frame; a batch is never split, so one always goes. */
const UPLOAD_BYTES_PER_FRAME = 2 * 1024 * 1024;

interface GlBatchEntry {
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
  vertexFormat: VertexFormat;
  /** The grid of q16 positions, relative to origin; unused in f32. */
  quantMin: Vec3;
  quantMax: Vec3;
  /** gl.UNSIGNED_SHORT or gl.UNSIGNED_INT, and its size in bytes. */
  indexType: number;
  indexBytes: number;
  /** q16 only: its own vertex array, with no record index attribute (docs/09 section 2). */
  vao: WebGLVertexArrayObject | null;
  positionBuffer: WebGLBuffer;
  normalBuffer: WebGLBuffer;
  /** f32 only: a q16 position carries its record index. */
  recordIndexBuffer: WebGLBuffer | null;
  /** A13: 88 bytes per instance in draw order, ranges by shape, and a vertex array per shape. */
  instanceBuffer: WebGLBuffer | null;
  instanceRanges: InstanceRange[];
  /** A14: world AABB and max linear stretch per instance range, plus active LoD level per frame. */
  rangeLodBounds: Array<RangeLodBounds | null>;
  rangeLodLevels: Uint8Array;
  instanceVaos: Map<number, WebGLVertexArrayObject>;
  instanceCount: number;
  opaqueIndexBuffer: WebGLBuffer | null;
  transparentIndexBuffer: WebGLBuffer | null;
  gpuBytes: number;
}

interface ModelEntry extends DisplayState {
  modelId: ModelId;
  numericId: number;
  visible: boolean;
  batches: GlBatchEntry[];
  /** A13: shapes the stream has sent, by shapeId. */
  shapes: Map<number, GlShape>;
  /** Maps expressId -> list of record indices (0..recordCount-1) within this model. */
  expressIdToRecords: Map<number, number[]>;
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

interface ProgramUniforms {
  u_proj: WebGLUniformLocation | null;
  u_view: WebGLUniformLocation | null;
  u_batchOffset: WebGLUniformLocation | null;
  u_recordBase: WebGLUniformLocation | null;
  u_modelVisible: WebGLUniformLocation | null;
  u_recordTexture: WebGLUniformLocation | null;
  /** Main program only. */
  u_ghostPass: WebGLUniformLocation | null;
  u_sections: WebGLUniformLocation | null;
  /** q16 programs only. */
  u_quantMin: WebGLUniformLocation | null;
  u_quantMax: WebGLUniformLocation | null;
}

/** A linked program and where its uniforms are. */
interface ProgramInfo {
  program: WebGLProgram;
  uniforms: ProgramUniforms;
}

const F32_ATTRIBUTES = `layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uint a_recordIdx;`;

// q16: x, y, z on the batch's grid and the record index as four u16, and an octahedral normal
// read as normalized shorts. No sign(): sign(0) is 0, and the fold needs +1 or -1.
const Q16_ATTRIBUTES = `layout(location = 0) in uvec4 a_q;
layout(location = 1) in vec2 a_oct;
uniform vec3 u_quantMin;
uniform vec3 u_quantMax;

vec3 octNormal(vec2 e) {
  vec3 n = vec3(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) {
    vec2 signs = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (vec2(1.0) - abs(n.yx)) * signs;
  }
  return normalize(n);
}`;

const Q16_DECODE = `void main() {
  vec3 a_position = u_quantMin + vec3(a_q.xyz) / 65535.0 * (u_quantMax - u_quantMin);
  vec3 a_normal = octNormal(a_oct);
  uint a_recordIdx = a_q.w;`;

/** The q16 variant of a vertex shader written for f32 attributes. */
/** A shared shape on the GPU, kept per model until removeModel (A13). */
interface GlShapeLod {
  indexBuffer: WebGLBuffer;
  indexCount: number;
  errorLocal: number;
}

interface GlShape {
  vertexFormat: VertexFormat;
  positionBuffer: WebGLBuffer;
  normalBuffer: WebGLBuffer;
  indexBuffer: WebGLBuffer;
  indexType: number;
  indexCount: number;
  closed: boolean;
  box: Box3;
  lods: GlShapeLod[];
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  gpuBytes: number;
}

/** Bytes per instance: 3 vec4 rows at 0, 16, 32; record at 48. The normal matrix is derived. */
const GL_INSTANCE_BYTES = 52;

/**
 * The instanced variant of a vertex shader written for f32 attributes (A13): the shape's vertex,
 * its matrix rows, its normal rows and its record as per-instance attributes, placed in the
 * prologue so the body reads a_position, a_normal and a_recordIdx as before.
 */
function instancedVariant(source: string, q16: boolean): string {
  if (!source.includes(F32_ATTRIBUTES) || !source.includes('void main() {')) {
    throw new Error('vertex shader without the f32 attribute block');
  }
  const vertex = q16
    ? `layout(location = 0) in uvec4 a_q;
layout(location = 1) in vec2 a_oct;`
    : `layout(location = 0) in vec3 a_shapePosition;
layout(location = 1) in vec3 a_shapeNormal;`;
  const attributes = `${vertex}
layout(location = 2) in vec4 a_row0;
layout(location = 3) in vec4 a_row1;
layout(location = 4) in vec4 a_row2;
layout(location = 5) in uint a_instanceRecord;
// The shape's grid, for q16 shapes.
uniform vec3 u_quantMin;
uniform vec3 u_quantMax;

vec3 octNormal(vec2 e) {
  vec3 n = vec3(e.x, e.y, 1.0 - abs(e.x) - abs(e.y));
  if (n.z < 0.0) {
    vec2 signs = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (vec2(1.0) - abs(n.yx)) * signs;
  }
  return normalize(n);
}`;
  const local = q16
    ? `  vec3 shapeLocal = u_quantMin + vec3(a_q.xyz) / 65535.0 * (u_quantMax - u_quantMin);
  vec3 shapeNormal = octNormal(a_oct);`
    : `  vec3 shapeLocal = a_shapePosition;
  vec3 shapeNormal = a_shapeNormal;`;
  const prologue = `void main() {
${local}
  vec4 shapePoint = vec4(shapeLocal, 1.0);
  vec3 a_position = vec3(dot(a_row0, shapePoint), dot(a_row1, shapePoint), dot(a_row2, shapePoint));
  // Normalised after the inverse transpose: a shape scaled from mm to m would come out 1000 long.
  // mat3 of the rows is the transpose of the linear part, so its inverse is the inverse transpose.
  vec3 a_normal = normalize(inverse(mat3(a_row0.xyz, a_row1.xyz, a_row2.xyz)) * shapeNormal);
  uint a_recordIdx = a_instanceRecord;`;
  return source.replace(F32_ATTRIBUTES, attributes).replace('void main() {', prologue);
}

function q16Variant(source: string): string {
  if (!source.includes(F32_ATTRIBUTES) || !source.includes('void main() {')) {
    throw new Error('vertex shader without the f32 attribute block');
  }
  return source.replace(F32_ATTRIBUTES, Q16_ATTRIBUTES).replace('void main() {', Q16_DECODE);
}

// Section planes relative to the eye: a point p is kept when dot(xyz, p) <= w.
const SECTION_GLSL = `uniform vec4 u_sections[${MAX_SECTION_PLANES}];

bool sectioned(vec3 relPos) {
  for (int i = 0; i < ${MAX_SECTION_PLANES}; i++) {
    if (dot(u_sections[i].xyz, relPos) > u_sections[i].w) return true;
  }
  return false;
}`;

// Depth, see glDepth.ts. With clip control, clip z is already reverse-Z in 0..w. Without it,
// clipping needs -w..w, so z is remapped for that alone and the fragment writes the depth.
const DEPTH_VS_OUT = `#ifdef FRAG_DEPTH
out vec2 v_clipZW;
#endif`;
const DEPTH_VS_MAIN = `#ifdef FRAG_DEPTH
  v_clipZW = clipPos.zw;
  clipPos.z = clipPos.z * 2.0 - clipPos.w;
#endif`;
const DEPTH_FS_IN = `#ifdef FRAG_DEPTH
in vec2 v_clipZW;
#endif`;
const DEPTH_FS_MAIN = `#ifdef FRAG_DEPTH
  gl_FragDepth = v_clipZW.x / v_clipZW.y;
#endif`;

const VS_MAIN = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uint a_recordIdx;

uniform mat4 u_proj;
uniform mat4 u_view;
uniform vec3 u_batchOffset;
uniform uint u_recordBase;
uniform bool u_modelVisible;
uniform usampler2D u_recordTexture;
// The ghost pass draws only ghosts (bit 32u), faint; the other passes draw everything else.
uniform bool u_ghostPass;

out vec4 v_color;
out vec3 v_viewNormal;
out float v_worldUpZ;
out vec3 v_relPos;
${DEPTH_VS_OUT}

void main() {
  int recIdx = int(u_recordBase + a_recordIdx);
  ivec2 texCoord = ivec2(recIdx % ${RECORD_TEX_WIDTH}, recIdx / ${RECORD_TEX_WIDTH});
  uvec4 rec = texelFetch(u_recordTexture, texCoord, 0);

  uint stateFlags = rec.w;
  bool isGhost = (stateFlags & 32u) != 0u;
  bool isVisible = u_modelVisible && ((stateFlags & 8u) != 0u) && (isGhost == u_ghostPass);

  if (!isVisible) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    v_color = vec4(0.0);
    v_viewNormal = vec3(0.0, 0.0, 1.0);
    v_worldUpZ = 0.0;
    v_relPos = vec3(0.0);
    return;
  }

  vec3 relPos = u_batchOffset + a_position;
  vec4 viewPos = u_view * vec4(relPos, 1.0);
  vec4 clipPos = u_proj * viewPos;
  ${DEPTH_VS_MAIN}
  gl_Position = clipPos;
  v_relPos = relPos;

  v_viewNormal = (u_view * vec4(a_normal, 0.0)).xyz;
  v_worldUpZ = a_normal.z;

  bool isSelected = (stateFlags & 16u) != 0u;
  if (u_ghostPass) {
    v_color = vec4(0.70, 0.76, 0.84, 0.12);
  } else if (isSelected) {
    v_color = vec4(0.22, 0.58, 0.96, 1.0);
  } else {
    uint rgba = rec.z;
    float r = float((rgba >> 24u) & 0xffu) / 255.0;
    float g = float((rgba >> 16u) & 0xffu) / 255.0;
    float b = float((rgba >> 8u) & 0xffu) / 255.0;
    float a = float(rgba & 0xffu) / 255.0;
    v_color = vec4(r, g, b, a);
  }
}
`;

const FS_MAIN = `#version 300 es
precision highp float;

in vec4 v_color;
in vec3 v_viewNormal;
in float v_worldUpZ;
in vec3 v_relPos;
${DEPTH_FS_IN}

${SECTION_GLSL}

out vec4 fragColor;

void main() {
  if (sectioned(v_relPos)) discard;
  ${DEPTH_FS_MAIN}
  float nLen = length(v_viewNormal);
  vec3 vNorm = (nLen > 1e-5) ? (v_viewNormal / nLen) : vec3(0.0, 0.0, 1.0);

  vec3 keyDir = normalize(vec3(0.45, 0.65, 0.60));
  vec3 fillDir = normalize(vec3(-0.55, -0.25, 0.80));

  float skyAmb = mix(0.34, 0.48, clamp(v_worldUpZ * 0.5 + 0.5, 0.0, 1.0));
  float diffKey = abs(dot(vNorm, keyDir)) * 0.46;
  float diffFill = abs(dot(vNorm, fillDir)) * 0.16;

  float lighting = clamp(skyAmb + diffKey + diffFill, 0.0, 1.15);
  vec3 litRgb = clamp(v_color.rgb * lighting, vec3(0.0), vec3(1.0));
  fragColor = vec4(litRgb, v_color.a);
}
`;

const VS_PICK = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

layout(location = 0) in vec3 a_position;
layout(location = 1) in vec3 a_normal;
layout(location = 2) in uint a_recordIdx;

uniform mat4 u_proj;
uniform mat4 u_view;
uniform vec3 u_batchOffset;
uniform uint u_recordBase;
uniform bool u_modelVisible;
uniform usampler2D u_recordTexture;

flat out uvec2 v_pickId;
out vec3 v_relPos;
${DEPTH_VS_OUT}

void main() {
  int recIdx = int(u_recordBase + a_recordIdx);
  ivec2 texCoord = ivec2(recIdx % ${RECORD_TEX_WIDTH}, recIdx / ${RECORD_TEX_WIDTH});
  uvec4 rec = texelFetch(u_recordTexture, texCoord, 0);

  uint stateFlags = rec.w;
  bool isVisible = u_modelVisible && ((stateFlags & 8u) != 0u) && ((stateFlags & 32u) == 0u);

  if (!isVisible) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    v_pickId = uvec2(0u, 0u);
    v_relPos = vec3(0.0);
    return;
  }

  vec3 relPos = u_batchOffset + a_position;
  vec4 viewPos = u_view * vec4(relPos, 1.0);
  vec4 clipPos = u_proj * viewPos;
  ${DEPTH_VS_MAIN}
  gl_Position = clipPos;
  v_relPos = relPos;

  // rec.y is modelNumericId, rec.x is expressId
  v_pickId = uvec2(rec.y, rec.x);
}
`;

const FS_PICK = `#version 300 es
precision highp float;
precision highp int;

flat in uvec2 v_pickId;
in vec3 v_relPos;
${DEPTH_FS_IN}

${SECTION_GLSL}

out uvec4 fragPick;

void main() {
  if (sectioned(v_relPos)) discard;
  ${DEPTH_FS_MAIN}
#ifdef FRAG_DEPTH
  float pickDepth = v_clipZW.x / v_clipZW.y;
#else
  float pickDepth = gl_FragCoord.z;
#endif
  fragPick = uvec4(v_pickId.x, v_pickId.y, floatBitsToUint(pickDepth), 1u);
}
`;

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('No se pudo crear el objeto shader WebGL2');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Error al compilar shader WebGL2: ${info}`);
  }
  return shader;
}

function createProgram(
  gl: WebGL2RenderingContext,
  vsSource: string,
  fsSource: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) throw new Error('No se pudo crear el programa WebGL2');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`Error al enlazar programa WebGL2: ${info}`);
  }
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  return program;
}

export class WebGl2Renderer implements RendererPort {
  private canvas: HTMLCanvasElement | null = null;
  private gl: WebGL2RenderingContext | null = null;

  private mainProgram: WebGLProgram | null = null;
  private mainUniforms!: ProgramUniforms;
  private mainQ16: ProgramInfo | null = null;
  private pickQ16: ProgramInfo | null = null;
  /** A13: instanced programs for f32 and q16 shapes. */
  private mainInstF32: ProgramInfo | null = null;
  private mainInstQ16: ProgramInfo | null = null;
  private pickInstF32: ProgramInfo | null = null;
  private pickInstQ16: ProgramInfo | null = null;
  /** The program last bound with useProgram, to skip rebinding it. */
  private boundProgram: WebGLProgram | null = null;

  private pickProgram: WebGLProgram | null = null;
  private pickUniforms!: ProgramUniforms;

  private recordTexture: WebGLTexture | null = null;
  private recordTexHeight = 0;
  private recordCpuWords = new Uint32Array(RECORD_TEX_WIDTH * 1 * 4);
  private recordLayoutDirty = true;
  /** Records in the record texture, and the first of them not uploaded yet. */
  private recordTotal = 0;
  private recordAppendFrom = 0;
  /** The table's last model: its new records go on the end without moving any other model. */
  private recordTail: ModelEntry | null = null;

  private pickFramebuffer: WebGLFramebuffer | null = null;
  private pickColorTexture: WebGLTexture | null = null;
  private pickDepthRenderbuffer: WebGLRenderbuffer | null = null;

  /** The scene draws here for its float depth buffer, then goes to the canvas (antialiased). */
  private sceneFramebuffer: WebGLFramebuffer | null = null;
  /**
   * The scene's colour, textures so the antialiasing passes can read them: sample n of the average
   * draws into `sceneColorTextures[n % 2]` (see `resolveAntialias`), the one attached now is
   * `sceneColorAttached`.
   */
  private sceneColorTextures: WebGLTexture[] = [];
  private sceneColorAttached = 0;
  /** The scene's depth, a texture so the edge pass (C17) can read it. */
  private sceneDepthTexture: WebGLTexture | null = null;
  /** The scene's colour without its depth: the edge pass draws here while reading the depth. */
  private edgeFramebuffer: WebGLFramebuffer | null = null;
  private edgeProgram: WebGLProgram | null = null;
  /** No attributes: the edge triangle comes from gl_VertexID. */
  private edgeVao: WebGLVertexArrayObject | null = null;
  private edgeUniforms: { depth: WebGLUniformLocation | null; limit: WebGLUniformLocation | null; relative: WebGLUniformLocation | null; alpha: WebGLUniformLocation | null; extent: WebGLUniformLocation | null } | null = null;
  private edges = true;
  /**
   * Antialiasing (antialias.ts): the running average of the jittered frames, in half floats when
   * the context can draw to them, its framebuffer, and the two full-screen programs.
   */
  private antialias = true;
  private aaSamples = 0;
  /** When the view last changed, and the wait before the next sample (see `scheduleRefine`). */
  private aaLastChange = 0;
  /**
   * The camera is moving under input: frames are drawn small and without antialiasing
   * (antialias.ts) until it has been still for `AA_SETTLE_MS`.
   */
  private viewMoving = false;
  /** Device pixels per CSS pixel of the canvas (capped at 2), for the size of moving frames. */
  private pixelRatio = 1;
  private aaRefineTimer: ReturnType<typeof setTimeout> | null = null;
  private aaRefineToken = 0;
  private aaTexture: WebGLTexture | null = null;
  private aaFramebuffer: WebGLFramebuffer | null = null;
  private aaFloat = false;
  private aaAccumulateProgram: WebGLProgram | null = null;
  private aaResolveProgram: WebGLProgram | null = null;
  private aaUniforms: { frame: WebGLUniformLocation | null; image: WebGLUniformLocation | null; strength: WebGLUniformLocation | null } | null = null;
  /** Size the framebuffers above were allocated at; a new context starts with none. */
  private framebufferSize: [number, number] = [0, 0];
  /** Kept for checks through the dev hook. */
  private depthMode: DepthMode = 'frag-depth';
  /** Created with the first tile. */
  private terrain: TerrainLayer | null = null;
  private terrainOpacity = 1;

  private readonly camera = new Camera();
  private readonly flight = new CameraFlight(this.camera, () => this.requestRender(true));
  /** Projection, view, then the section planes relative to the eye. */
  private readonly sceneUniformData = new Float32Array(32 + SECTION_FLOATS);
  private sectionPlanes: SectionPlane[] = [];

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
    this.releaseGlResourcesAndListeners();
    this.isDestroyed = false;
    this.canvas = canvas;

    let gl: WebGL2RenderingContext | null = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: false,
        // The scene has its own depth buffer.
        depth: false,
        stencil: false,
        antialias: false,
        powerPreference: 'high-performance'
      });
    } catch {
      gl = null;
    }

    if (!gl) {
      this.releaseGlResourcesAndListeners();
      throw new Error(
        'WebGL2 no está disponible en este navegador o equipo. Por favor, utiliza un navegador compatible con aceleración gráfica habilitada.'
      );
    }

    if (this.isDestroyed || gen !== this.initGeneration) {
      return;
    }

    this.gl = gl;

    try {
      this.createProgramsAndBuffers(gl);
      this.setupListeners(canvas);
      this.syncCanvasSize();

      const onContextLost = (e: Event) => {
        e.preventDefault();
        const msg =
          'Se perdió el contexto gráfico WebGL2. Recarga la página para restaurar el visor 3D.';
        console.error(msg);
        this.showDeviceLostBanner(msg);
      };
      canvas.addEventListener('webglcontextlost', onContextLost);
      const prevCleanup = this.cleanupListeners;
      this.cleanupListeners = () => {
        prevCleanup?.();
        canvas.removeEventListener('webglcontextlost', onContextLost);
      };

      if (import.meta.env.DEV && typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_dev__ = {
          renderer: this,
          findBatchError
        };
      }

      // Drain queued operations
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
      this.releaseGlResourcesAndListeners();
      throw err;
    }
  }

  private createProgramsAndBuffers(gl: WebGL2RenderingContext): void {
    const mode = chooseDepthMode(gl);
    this.depthMode = mode;
    this.boundProgram = null;
    this.mainProgram = createProgram(gl, withDepthMode(VS_MAIN, mode), withDepthMode(FS_MAIN, mode));
    this.mainUniforms = {
      u_proj: gl.getUniformLocation(this.mainProgram, 'u_proj'),
      u_view: gl.getUniformLocation(this.mainProgram, 'u_view'),
      u_batchOffset: gl.getUniformLocation(this.mainProgram, 'u_batchOffset'),
      u_recordBase: gl.getUniformLocation(this.mainProgram, 'u_recordBase'),
      u_modelVisible: gl.getUniformLocation(this.mainProgram, 'u_modelVisible'),
      u_recordTexture: gl.getUniformLocation(this.mainProgram, 'u_recordTexture'),
      u_ghostPass: gl.getUniformLocation(this.mainProgram, 'u_ghostPass'),
      u_sections: gl.getUniformLocation(this.mainProgram, 'u_sections'),
      u_quantMin: null,
      u_quantMax: null
    };
    const variantProgram = (vsSource: string, fs: string): ProgramInfo => {
      const program = createProgram(gl, withDepthMode(vsSource, mode), withDepthMode(fs, mode));
      const at = (name: string) => gl.getUniformLocation(program, name);
      return {
        program,
        uniforms: {
          u_proj: at('u_proj'),
          u_view: at('u_view'),
          u_batchOffset: at('u_batchOffset'),
          u_recordBase: at('u_recordBase'),
          u_modelVisible: at('u_modelVisible'),
          u_recordTexture: at('u_recordTexture'),
          u_ghostPass: at('u_ghostPass'),
          u_sections: at('u_sections'),
          u_quantMin: at('u_quantMin'),
          u_quantMax: at('u_quantMax')
        }
      };
    };
    this.mainQ16 = variantProgram(q16Variant(VS_MAIN), FS_MAIN);
    this.pickQ16 = variantProgram(q16Variant(VS_PICK), FS_PICK);
    this.mainInstF32 = variantProgram(instancedVariant(VS_MAIN, false), FS_MAIN);
    this.mainInstQ16 = variantProgram(instancedVariant(VS_MAIN, true), FS_MAIN);
    this.pickInstF32 = variantProgram(instancedVariant(VS_PICK, false), FS_PICK);
    this.pickInstQ16 = variantProgram(instancedVariant(VS_PICK, true), FS_PICK);

    this.pickProgram = createProgram(gl, withDepthMode(VS_PICK, mode), withDepthMode(FS_PICK, mode));
    this.pickUniforms = {
      u_proj: gl.getUniformLocation(this.pickProgram, 'u_proj'),
      u_view: gl.getUniformLocation(this.pickProgram, 'u_view'),
      u_batchOffset: gl.getUniformLocation(this.pickProgram, 'u_batchOffset'),
      u_recordBase: gl.getUniformLocation(this.pickProgram, 'u_recordBase'),
      u_modelVisible: gl.getUniformLocation(this.pickProgram, 'u_modelVisible'),
      u_recordTexture: gl.getUniformLocation(this.pickProgram, 'u_recordTexture'),
      u_ghostPass: null,
      u_sections: gl.getUniformLocation(this.pickProgram, 'u_sections'),
      u_quantMin: null,
      u_quantMax: null
    };

    this.recordTexHeight = 1;
    this.recordTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.recordTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA32UI,
      RECORD_TEX_WIDTH,
      this.recordTexHeight,
      0,
      gl.RGBA_INTEGER,
      gl.UNSIGNED_INT,
      null
    );

    this.pickFramebuffer = gl.createFramebuffer();
    this.pickColorTexture = gl.createTexture();
    this.pickDepthRenderbuffer = gl.createRenderbuffer();
    this.sceneFramebuffer = gl.createFramebuffer();
    this.sceneColorTextures = [0, 1].map(() => gl.createTexture());
    this.sceneDepthTexture = gl.createTexture();
    this.edgeFramebuffer = gl.createFramebuffer();
    this.edgeVao = gl.createVertexArray();
    this.edgeProgram = createProgram(gl, EDGE_VERTEX_GLSL, EDGE_FRAGMENT_GLSL);
    this.edgeUniforms = {
      depth: gl.getUniformLocation(this.edgeProgram, 'u_depth'),
      limit: gl.getUniformLocation(this.edgeProgram, 'u_limit'),
      extent: gl.getUniformLocation(this.edgeProgram, 'u_extent'),
      relative: gl.getUniformLocation(this.edgeProgram, 'u_relative'),
      alpha: gl.getUniformLocation(this.edgeProgram, 'u_alpha')
    };
    // Half floats keep the running average exact to well under one 8-bit step over all samples.
    this.aaFloat = gl.getExtension('EXT_color_buffer_float') !== null;
    this.aaTexture = gl.createTexture();
    this.aaFramebuffer = gl.createFramebuffer();
    this.aaAccumulateProgram = createProgram(gl, AA_VERTEX_GLSL, AA_ACCUMULATE_GLSL);
    this.aaResolveProgram = createProgram(gl, AA_VERTEX_GLSL, AA_RESOLVE_GLSL);
    this.aaUniforms = {
      frame: gl.getUniformLocation(this.aaAccumulateProgram, 'u_frame'),
      image: gl.getUniformLocation(this.aaResolveProgram, 'u_image'),
      strength: gl.getUniformLocation(this.aaResolveProgram, 'u_strength')
    };
    this.aaSamples = 0;
    this.framebufferSize = [0, 0];

    // Enable vertex attribute arrays once on the active context
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);

    this.recordLayoutDirty = true;
  }

  private syncCanvasSize(): void {
    if (!this.canvas || !this.gl) return;
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.pixelRatio = dpr;
    const width = Math.max(1, Math.floor((rect.width || this.canvas.clientWidth || 800) * dpr));
    const height = Math.max(1, Math.floor((rect.height || this.canvas.clientHeight || 600) * dpr));

    const [allocatedWidth, allocatedHeight] = this.framebufferSize;
    if (
      this.canvas.width === width &&
      this.canvas.height === height &&
      allocatedWidth === width &&
      allocatedHeight === height
    ) {
      return;
    }

    this.canvas.width = width;
    this.canvas.height = height;
    this.camera.setAspect(width / height);
    this.framebufferSize = [width, height];

    const gl = this.gl;
    if (this.sceneFramebuffer && this.sceneColorTextures.length === 2 && this.sceneDepthTexture && this.edgeFramebuffer) {
      // Linear: FXAA filters sample 0 straight from here.
      for (const texture of this.sceneColorTextures) allocateColorTexture(gl, texture, gl.RGBA8, width, height, gl.LINEAR);
      this.sceneColorAttached = 0;
      gl.bindTexture(gl.TEXTURE_2D, this.sceneDepthTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.DEPTH_COMPONENT32F, width, height, 0, gl.DEPTH_COMPONENT, gl.FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.edgeFramebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneColorTextures[0], 0);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFramebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneColorTextures[0], 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.sceneDepthTexture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    if (this.aaTexture && this.aaFramebuffer) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.aaFramebuffer);
      if (this.aaFloat) {
        allocateColorTexture(gl, this.aaTexture, gl.RGBA16F, width, height, gl.LINEAR);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.aaTexture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) this.aaFloat = false;
      }
      if (!this.aaFloat) {
        allocateColorTexture(gl, this.aaTexture, gl.RGBA8, width, height, gl.LINEAR);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.aaTexture, 0);
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    if (this.pickFramebuffer && this.pickColorTexture && this.pickDepthRenderbuffer) {
      gl.bindTexture(gl.TEXTURE_2D, this.pickColorTexture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA32UI,
        width,
        height,
        0,
        gl.RGBA_INTEGER,
        gl.UNSIGNED_INT,
        null
      );

      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepthRenderbuffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, width, height);

      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFramebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        this.pickColorTexture,
        0
      );
      gl.framebufferRenderbuffer(
        gl.FRAMEBUFFER,
        gl.DEPTH_ATTACHMENT,
        gl.RENDERBUFFER,
        this.pickDepthRenderbuffer
      );
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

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
    if (!this.gl) {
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
    if (!this.gl) return;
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

    const gl = this.gl;
    // Uploads must not touch a q16 batch's vertex array.
    gl.bindVertexArray(null);

    const posByteLen = Math.max(4, positions.byteLength);
    const positionBuffer = gl.createBuffer();
    if (!positionBuffer) throw new Error('Error al crear buffer de posiciones WebGL2');
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

    const normByteLen = Math.max(4, normals.byteLength);
    const normalBuffer = gl.createBuffer();
    if (!normalBuffer) throw new Error('Error al crear buffer de normales WebGL2');
    gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, normals, gl.STATIC_DRAW);

    let recordIndexBuffer: WebGLBuffer | null = null;
    let recIdxByteLen = 0;
    let vao: WebGLVertexArrayObject | null = null;
    if (localRecordIndexArray) {
      recIdxByteLen = Math.max(4, localRecordIndexArray.byteLength);
      recordIndexBuffer = gl.createBuffer();
      if (!recordIndexBuffer) throw new Error('Error al crear buffer de índices de registro WebGL2');
      gl.bindBuffer(gl.ARRAY_BUFFER, recordIndexBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, localRecordIndexArray, gl.STATIC_DRAW);
    } else {
      // Its own vertex array: integer positions with the record index, normalized normals, and
      // no attribute 2, so nothing points at a record buffer it does not have.
      vao = gl.createVertexArray();
      if (!vao) throw new Error('Error al crear vertex array WebGL2');
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, normalBuffer);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 2, gl.SHORT, true, 0, 0);
      gl.bindVertexArray(null);
    }

    const groups = groupIndices(indices, meshTable);
    const indexBuffer = (values: Uint32Array | Uint16Array, what: string): WebGLBuffer | null => {
      if (values.length === 0) return null;
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error(`Error al crear buffer de índices ${what} WebGL2`);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, values, gl.STATIC_DRAW);
      return buffer;
    };
    const opaqueIndexBuffer = indexBuffer(groups.opaque, 'opacos');
    const transparentIndexBuffer = indexBuffer(groups.transparent, 'transparentes');
    const indexGpuBytes = groups.opaque.byteLength + groups.transparent.byteLength;

    for (const shape of batch.shapes) this.uploadShape(model, shape);
    let instanceBuffer: WebGLBuffer | null = null;
    const instanceVaos = new Map<number, WebGLVertexArrayObject>();
    let instanceBytes = 0;
    if (instanceCount > 0) {
      const data = packInstances(batch, plan, recordCount, 'webgl2');
      instanceBytes = data.byteLength;
      instanceBuffer = gl.createBuffer();
      if (!instanceBuffer) throw new Error('Error al crear buffer de instancias WebGL2');
      gl.bindBuffer(gl.ARRAY_BUFFER, instanceBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      for (const range of plan.ranges) {
        const shape = model.shapes.get(range.shapeId);
        if (!shape || instanceVaos.has(range.shapeId)) continue;
        const vao = gl.createVertexArray();
        if (!vao) throw new Error('Error al crear vertex array de instancias WebGL2');
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, shape.positionBuffer);
        gl.enableVertexAttribArray(0);
        if (shape.vertexFormat === 'q16') gl.vertexAttribIPointer(0, 4, gl.UNSIGNED_SHORT, 0, 0);
        else gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, shape.normalBuffer);
        gl.enableVertexAttribArray(1);
        if (shape.vertexFormat === 'q16') gl.vertexAttribPointer(1, 2, gl.SHORT, true, 0, 0);
        else gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
        for (let location = 2; location <= 5; location++) {
          gl.enableVertexAttribArray(location);
          gl.vertexAttribDivisor(location, 1);
        }
        pointInstances(gl, instanceBuffer, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, shape.indexBuffer);
        gl.bindVertexArray(null);
        instanceVaos.set(range.shapeId, vao);
      }
    }

    const gpuBytes = posByteLen + normByteLen + recIdxByteLen + indexGpuBytes + instanceBytes;

    const rangeLodBounds = computeRangeLodBounds(
      [ox, oy, oz],
      batch.instanceTransforms,
      plan,
      (shapeId) => model.shapes.get(shapeId)?.box
    );
    const rangeLodLevels = new Uint8Array(plan.ranges.length);

    const { min, max } = batch.box;
    const grid = batch.quantBox ?? batch.box;
    const u16 = indices instanceof Uint16Array;
    model.batches.push({
      origin: [ox, oy, oz],
      min: [ox + min[0], oy + min[1], oz + min[2]],
      max: [ox + max[0], oy + max[1], oz + max[2]],
      inView: true,
      vertexFormat: batch.vertexFormat,
      quantMin: [grid.min[0], grid.min[1], grid.min[2]],
      quantMax: [grid.max[0], grid.max[1], grid.max[2]],
      indexType: u16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
      indexBytes: u16 ? 2 : 4,
      vao,
      instanceBuffer,
      instanceRanges: plan.ranges,
      rangeLodBounds,
      rangeLodLevels,
      instanceVaos,
      instanceCount,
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
      gpuBytes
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

  finishModel(modelId: ModelId, bounds: ModelBounds | undefined): void {
    if (!this.gl) {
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

    if (this.gl) {
      for (const b of model.batches) {
        this.gl.deleteBuffer(b.positionBuffer);
        this.gl.deleteBuffer(b.normalBuffer);
        if (b.recordIndexBuffer) this.gl.deleteBuffer(b.recordIndexBuffer);
        if (b.vao) this.gl.deleteVertexArray(b.vao);
        if (b.instanceBuffer) this.gl.deleteBuffer(b.instanceBuffer);
        for (const vao of b.instanceVaos.values()) this.gl.deleteVertexArray(vao);
        if (b.opaqueIndexBuffer) this.gl.deleteBuffer(b.opaqueIndexBuffer);
        if (b.transparentIndexBuffer) this.gl.deleteBuffer(b.transparentIndexBuffer);
      }
      for (const shape of model.shapes.values()) deleteShape(this.gl, shape);
      model.shapes.clear();
    }
    model.batches.length = 0;

    this.numToModelId.delete(model.numericId);
    this.models.delete(modelId);

    if (this.selectedRef?.modelId === modelId) {
      this.selectedRef = null;
    }

    if (this.models.size === 0) {
      this.hasFramedInitialModel = false;
    }

    this.recordLayoutDirty = true;
    this.requestRender();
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

    this.selectedRef = ref
      ? { modelId: ref.modelId, expressId: ref.expressId, globalId: ref.globalId }
      : null;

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
    if (!this.gl || !this.recordTexture || this.recordLayoutDirty) return;
    const cpuBase = globalRecordIndex * 4;
    const modelBase = modelRecordIndex * 4;
    if (cpuBase + 4 > this.recordCpuWords.length) return;

    this.recordCpuWords[cpuBase] = model.recordWords[modelBase];
    this.recordCpuWords[cpuBase + 1] = model.recordWords[modelBase + 1];
    this.recordCpuWords[cpuBase + 2] = model.recordWords[modelBase + 2];
    this.recordCpuWords[cpuBase + 3] = model.recordWords[modelBase + 3];

    const x = globalRecordIndex % RECORD_TEX_WIDTH;
    const y = Math.floor(globalRecordIndex / RECORD_TEX_WIDTH);
    const singleTexel = this.recordCpuWords.subarray(cpuBase, cpuBase + 4);

    this.gl.bindTexture(this.gl.TEXTURE_2D, this.recordTexture);
    this.gl.texSubImage2D(
      this.gl.TEXTURE_2D,
      0,
      x,
      y,
      1,
      1,
      this.gl.RGBA_INTEGER,
      this.gl.UNSIGNED_INT,
      singleTexel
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

  /**
   * C17: darkens the creases and outlines of the opaque geometry drawn so far (edges.ts). Reads
   * the scene's depth while drawing into its colour alone, then puts the scene back as it was.
   */
  private drawEdges(gl: WebGL2RenderingContext, width: number, height: number): void {
    if (!this.edgeProgram || !this.edgeUniforms || !this.edgeFramebuffer || !this.sceneDepthTexture) return;
    const { scale, relative } = this.camera.edgeDepthScale(height);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.edgeFramebuffer);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.useProgram(this.edgeProgram);
    this.boundProgram = this.edgeProgram;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneDepthTexture);
    gl.uniform1i(this.edgeUniforms.depth, 1);
    gl.uniform1f(this.edgeUniforms.limit, EDGE_TANGENT * scale);
    gl.uniform1i(this.edgeUniforms.relative, relative ? 1 : 0);
    gl.uniform1f(this.edgeUniforms.alpha, EDGE_ALPHA);
    gl.uniform2i(this.edgeUniforms.extent, width, height);
    gl.bindVertexArray(this.edgeVao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
    // The depth texture must not stay bound while it is the scene's depth attachment.
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.disable(gl.BLEND);
    gl.enable(gl.DEPTH_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFramebuffer);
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
    if (this.isDestroyed || !this.gl || this.rafId !== null) return;
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null;
      this.renderFrame();
      this.afterFrame();
    });
  }

  /** After a moving frame, the full one once the camera stops; after a still one, the next sample. */
  private afterFrame(): void {
    if (this.viewMoving || (this.antialias && this.aaSamples < AA_SAMPLES)) this.scheduleRefine();
  }

  /** Moving frames differ from the still one: smaller, or without the antialiasing. */
  private movingFrameDiffers(): boolean {
    if (this.antialias || !this.canvas) return this.antialias;
    const [width, height] = movingRenderSize(this.canvas.width, this.canvas.height, this.pixelRatio);
    return width !== this.canvas.width || height !== this.canvas.height;
  }

  /**
   * The next frame of a still view, once it has been still for `AA_SETTLE_MS` (antialias.ts) and
   * the GPU has drawn everything before it: the full-resolution frame after a move, or the next
   * antialiasing sample. A change in between cancels it and draws at once; while the view keeps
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
      const gl = this.gl;
      if (!live() || !gl) return;
      const wait = aaRefineDelay(performance.now(), this.aaLastChange);
      if (wait > 0) {
        this.aaRefineTimer = setTimeout(settle, wait);
        return;
      }
      if (this.viewMoving) {
        this.viewMoving = false;
        // Nothing to redraw when a moving frame is already the still one (a 1x screen, no AA).
        if (!this.movingFrameDiffers()) return;
      }
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      if (sync) void waitForSync(gl, sync, 1000).then(draw);
      else draw();
    };
    settle();
  }

  private cancelRefine(): void {
    this.aaRefineToken++;
    if (this.aaRefineTimer !== null) clearTimeout(this.aaRefineTimer);
    this.aaRefineTimer = null;
  }

  /** Antialiasing on or off (on by default). Off, the frame is copied to the canvas as drawn. */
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

  /** Points the scene's colour attachment (and the edge pass's) at scene texture `index`. */
  private attachSceneColor(gl: WebGL2RenderingContext, index: number): void {
    if (this.sceneColorAttached === index || this.sceneColorTextures.length !== 2) return;
    const texture = this.sceneColorTextures[index];
    for (const framebuffer of [this.edgeFramebuffer, this.sceneFramebuffer]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
    }
    this.sceneColorAttached = index;
  }

  /**
   * Sample 0 goes from its scene texture to the canvas through full FXAA. A later sample n is
   * added to the average with weight 1 / (n + 1) (sample 1 first copies in sample 0, which the
   * other scene texture still holds), and the average goes to the canvas through FXAA, fading out
   * as samples come in.
   */
  private resolveAntialias(gl: WebGL2RenderingContext, sample: number): void {
    if (!this.aaFramebuffer || !this.aaAccumulateProgram || !this.aaResolveProgram || !this.aaUniforms) return;
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    gl.bindVertexArray(this.edgeVao);
    gl.activeTexture(gl.TEXTURE1);

    if (sample > 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.aaFramebuffer);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE_MINUS_CONSTANT_ALPHA);
      this.useProgram(gl, this.aaAccumulateProgram);
      gl.uniform1i(this.aaUniforms.frame, 1);
      const add = (texture: WebGLTexture, weight: number) => {
        gl.blendColor(0, 0, 0, weight);
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      };
      if (sample === 1) add(this.sceneColorTextures[0], 1);
      add(this.sceneColorTextures[sample % 2], 1 / (sample + 1));
      gl.disable(gl.BLEND);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.useProgram(gl, this.aaResolveProgram);
    gl.bindTexture(gl.TEXTURE_2D, sample === 0 ? this.sceneColorTextures[0] : this.aaTexture);
    gl.uniform1i(this.aaUniforms.image, 1);
    gl.uniform1f(this.aaUniforms.strength, aaFxaaStrength(sample + 1));
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindVertexArray(null);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
  }

  private updateGpuSceneTables(): number {
    if (!this.gl) return 0;

    // 1. Upload records appended to the last model, or rebuild the texture if models moved
    if (!this.recordLayoutDirty && this.recordAppendFrom < this.recordTotal) {
      const tail = this.recordTail;
      if (!tail || !this.recordTexture || this.recordTotal > RECORD_TEX_WIDTH * this.recordTexHeight) {
        this.recordLayoutDirty = true;
      } else {
        const from = this.recordAppendFrom;
        const words = tail.recordWords;
        const dstStart = tail.recordBaseOffset * 4;
        for (let i = (from - tail.recordBaseOffset) * 4; i < words.length; i++) {
          this.recordCpuWords[dstStart + i] = words[i];
        }
        // Whole rows from the one holding the first new record.
        const firstRow = Math.floor(from / RECORD_TEX_WIDTH);
        const rows = Math.ceil(this.recordTotal / RECORD_TEX_WIDTH) - firstRow;
        this.gl.bindTexture(this.gl.TEXTURE_2D, this.recordTexture);
        this.gl.texSubImage2D(
          this.gl.TEXTURE_2D,
          0,
          0,
          firstRow,
          RECORD_TEX_WIDTH,
          rows,
          this.gl.RGBA_INTEGER,
          this.gl.UNSIGNED_INT,
          this.recordCpuWords.subarray(firstRow * RECORD_TEX_WIDTH * 4, (firstRow + rows) * RECORD_TEX_WIDTH * 4)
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

      const requiredHeight = Math.max(1, Math.ceil(totalRecords / RECORD_TEX_WIDTH));
      if (requiredHeight > this.recordTexHeight || !this.recordTexture) {
        if (this.recordTexture) {
          this.gl.deleteTexture(this.recordTexture);
        }
        this.recordTexture = this.gl.createTexture();
        this.gl.bindTexture(this.gl.TEXTURE_2D, this.recordTexture);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MIN_FILTER, this.gl.NEAREST);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_MAG_FILTER, this.gl.NEAREST);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_S, this.gl.CLAMP_TO_EDGE);
        this.gl.texParameteri(this.gl.TEXTURE_2D, this.gl.TEXTURE_WRAP_T, this.gl.CLAMP_TO_EDGE);

        // Doubled, so a streaming model appends for most batches instead of rebuilding.
        const maxHeight = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number;
        this.recordTexHeight = Math.max(requiredHeight, Math.min(this.recordTexHeight * 2, maxHeight));
        this.recordCpuWords = new Uint32Array(RECORD_TEX_WIDTH * this.recordTexHeight * 4);
        this.gl.texImage2D(
          this.gl.TEXTURE_2D,
          0,
          this.gl.RGBA32UI,
          RECORD_TEX_WIDTH,
          this.recordTexHeight,
          0,
          this.gl.RGBA_INTEGER,
          this.gl.UNSIGNED_INT,
          null
        );
      } else if (this.recordCpuWords.length < RECORD_TEX_WIDTH * this.recordTexHeight * 4) {
        this.recordCpuWords = new Uint32Array(RECORD_TEX_WIDTH * this.recordTexHeight * 4);
      }

      for (const model of this.models.values()) {
        const dstStart = model.recordBaseOffset * 4;
        const words = model.recordWords;
        for (let i = 0; i < words.length; i++) {
          this.recordCpuWords[dstStart + i] = words[i];
        }
      }

      if (totalRecords > 0 && this.recordTexture) {
        this.gl.bindTexture(this.gl.TEXTURE_2D, this.recordTexture);
        this.gl.texSubImage2D(
          this.gl.TEXTURE_2D,
          0,
          0,
          0,
          RECORD_TEX_WIDTH,
          requiredHeight,
          this.gl.RGBA_INTEGER,
          this.gl.UNSIGNED_INT,
          this.recordCpuWords.subarray(0, RECORD_TEX_WIDTH * requiredHeight * 4)
        );
      }
      this.recordTotal = totalRecords;
      this.recordAppendFrom = totalRecords;
      this.recordTail = tail;
      this.recordLayoutDirty = false;
    }

    // 2. Write camera projection + rotation-only view matrix, and the sections for this eye
    this.camera.writeUniforms(this.sceneUniformData);
    writeSectionPlanes(this.sectionPlanes, this.camera.getEye(), this.sceneUniformData, 32);

    let totalBatches = 0;
    for (const model of this.models.values()) {
      totalBatches += model.batches.length;
    }
    return totalBatches;
  }

  renderFrame(): void {
    if (this.isDestroyed || !this.gl || !this.mainProgram || !this.canvas) {
      return;
    }

    const t0 = performance.now();
    this.uploadQueuedBatches();
    this.updateGpuSceneTables();
    this.drawnBatches = markBatchesInView(this.models.values(), this.camera.frustum(), this.camera.getEye());

    const gl = this.gl;
    const { width, height } = this.canvas;
    // A moving frame draws small, in the corner of the targets, and without antialiasing; a still
    // one at full size, as this frame's place in the average with its sub-pixel shift (none for
    // sample 0).
    const [drawWidth, drawHeight] = this.viewMoving
      ? movingRenderSize(width, height, this.pixelRatio)
      : [width, height];
    const antialias = this.antialias && !this.viewMoving;
    if (this.aaSamples >= AA_SAMPLES) this.aaSamples = 0;
    const aaSample = antialias ? this.aaSamples : 0;
    const [jx, jy] = aaJitter(aaSample);
    jitterProjection(this.sceneUniformData, 0, jx, jy, width, height);
    this.attachSceneColor(gl, aaSample % 2);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFramebuffer);
    gl.viewport(0, 0, drawWidth, drawHeight);
    // A pick that failed half way may have left it on, and it limits clears and the copy.
    gl.disable(gl.SCISSOR_TEST);

    // The transparent pass ends with depth writes off, and clearing obeys the depth mask,
    // so turn writes back on first or the next frame keeps this one's depth and draws nothing.
    gl.disable(gl.BLEND);
    gl.depthMask(true);

    gl.clearColor(0.06, 0.07, 0.09, 1.0);
    gl.clearDepth(0.0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.GREATER);
    gl.disable(gl.CULL_FACE);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.recordTexture);
    const mainPrograms = this.programs('main');
    for (const info of mainPrograms) this.setFrameUniforms(gl, info, 0);

    const eye = this.camera.getEye();
    const lodPixelScale = this.camera.lodPixelScale(height);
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

    // Pass 1: Opaque geometry
    let hasTransparent = false;

    for (const model of this.models.values()) {
      if (!model.visible) continue;

      for (const batch of model.batches) {
        if (!batch.inView) continue;
        if (batch.transparentIndexCount > 0 || batch.instanceRanges.some((range) => range.transparent)) {
          hasTransparent = true;
        }
        if (batch.opaqueIndexCount > 0 && batch.opaqueIndexBuffer) {
          this.bindBatch(gl, model, batch, eye, 'main');
          this.drawOpaque(gl, batch);
        }
        this.drawInstances(gl, model, batch, eye, 'opaque');
      }
    }

    if (this.edges) this.drawEdges(gl, drawWidth, drawHeight);

    // After the edges, which would outline every hill, and before what is seen through.
    this.boundProgram = this.terrain?.draw(this.sceneUniformData, eye, this.terrainOpacity) ?? this.boundProgram;

    // Pass 2: Transparent geometry
    if (hasTransparent) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);

      for (const model of this.models.values()) {
        if (!model.visible) continue;

        for (const batch of model.batches) {
          if (batch.inView && batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            this.bindBatch(gl, model, batch, eye, 'main');
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.transparentIndexBuffer);
            gl.drawElements(gl.TRIANGLES, batch.transparentIndexCount, batch.indexType, 0);
          }
          if (batch.inView) this.drawInstances(gl, model, batch, eye, 'transparent');
        }
      }
    }

    // Pass 3: Ghosts, faint over everything else, whether their element is opaque or not
    if (this.mayHaveGhosts()) {
      gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      for (const info of mainPrograms) this.setGhostPass(gl, info, 1);

      for (const model of this.models.values()) {
        if (!model.visible) continue;

        for (const batch of model.batches) {
          if (!batch.inView) continue;
          this.bindBatch(gl, model, batch, eye, 'main');
          if (batch.opaqueIndexCount > 0 && batch.opaqueIndexBuffer) {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.opaqueIndexBuffer);
            gl.drawElements(gl.TRIANGLES, batch.opaqueIndexCount, batch.indexType, 0);
          }
          if (batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.transparentIndexBuffer);
            gl.drawElements(gl.TRIANGLES, batch.transparentIndexCount, batch.indexType, 0);
          }
          this.drawInstances(gl, model, batch, eye, 'ghost');
        }
      }
      for (const info of mainPrograms) this.setGhostPass(gl, info, 0);
    }
    gl.bindVertexArray(null);

    if (antialias) {
      gl.viewport(0, 0, width, height);
      this.resolveAntialias(gl, aaSample);
      this.aaSamples = aaSample + 1;
    } else {
      // The clear covered the whole texture, so a stretched edge blends in background at most.
      const stretched = drawWidth !== width || drawHeight !== height;
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.sceneFramebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      gl.blitFramebuffer(0, 0, drawWidth, drawHeight, 0, 0, width, height, gl.COLOR_BUFFER_BIT, stretched ? gl.LINEAR : gl.NEAREST);
      gl.viewport(0, 0, width, height);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.renderCount++;
    this.lastFrameCpuMs = performance.now() - t0;
    this.handlers.onFrame?.();
  }

  addTerrainTile(key: string, tile: TerrainTile): void {
    if (!this.gl) return;
    this.terrain ??= new TerrainLayer(this.gl, this.depthMode, createProgram);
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
    if (!this.gl || !this.canvas) return null;
    const eye = this.camera.getEye();
    const frustum = this.camera.frustum();
    // CSS pixels: a dense screen does not need four times the tiles.
    const { scale, perspective } = this.camera.lodPixelScale(this.canvas.height / this.pixelRatio);
    return { eye, pixelScale: scale, perspective, mayShow: (min, max) => boxMayShow(frustum, min, max, eye) };
  }

  clearTerrain(): void {
    this.terrain?.clear();
    this.requestRender();
  }

  /** One at a time, in order: each waits for the last to read back. */
  pick(cssX: number, cssY: number): Promise<ElementRef | null> {
    const result = this.pickQueue.then(async () => (await this.pickOnce(cssX, cssY)).ref);
    this.pickQueue = result.catch(() => null);
    return result;
  }

  private async pickOrbitPivot(cssX: number, cssY: number): Promise<Vec3 | null> {
    if (!this.canvas || !this.gl) return null;
    const rect = this.canvas.getBoundingClientRect();
    const width = this.canvas.clientWidth || rect.width;
    const height = this.canvas.clientHeight || rect.height;
    if (!width || !height) return null;
    const ndcX = (2 * cssX) / width - 1;
    const ndcY = 1 - (2 * cssY) / height;
    const queued = this.pickQueue.then(() => this.pickOnce(cssX, cssY));
    this.pickQueue = queued.catch(() => null);
    const hit = await queued;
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
    return this.canvas && this.gl ? canvasRay(this.camera, this.canvas, x, y) : null;
  }

  project(point: Vec3): { x: number; y: number } | null {
    return this.canvas && this.gl ? canvasPoint(this.camera, this.canvas, point) : null;
  }

  /**
   * Renders an offscreen transparent-background orthographic top-down PNG (`data:image/png;base64,...`)
   * without touching the visible canvas or camera pose (G1 GIS zenithal overlay).
   */
  captureOrthoTopDown(options: OrthoCaptureOptions): Promise<string | null> {
    const task = this.pickQueue.then(() => this.captureOrthoTopDownOnce(options));
    this.pickQueue = task.catch(() => null);
    return task;
  }

  private async captureOrthoTopDownOnce(options: OrthoCaptureOptions): Promise<string | null> {
    if (
      this.isDestroyed ||
      !this.gl ||
      !this.mainProgram ||
      typeof document === 'undefined'
    ) {
      return null;
    }
    const width = Math.max(16, Math.min(2048, Math.round(options.width)));
    const height = Math.max(16, Math.min(2048, Math.round(options.height)));
    const targetModelId = options.modelId;
    if (targetModelId && !this.models.has(targetModelId)) return null;

    const gl = this.gl;
    const prevPose = this.camera.getPose();
    const prevEyeLock = this.camera.getEyeLock();
    const prevEye = prevEyeLock !== null ? this.camera.getEye() : null;
    const prevAspect = this.canvas ? this.canvas.width / Math.max(1, this.canvas.height) : 1;
    const prevSectionPlanes = this.sectionPlanes;

    const fbo = gl.createFramebuffer();
    const colorTex = gl.createTexture();
    const depthRb = gl.createRenderbuffer();
    if (!fbo || !colorTex || !depthRb) {
      if (fbo) gl.deleteFramebuffer(fbo);
      if (colorTex) gl.deleteTexture(colorTex);
      if (depthRb) gl.deleteRenderbuffer(depthRb);
      return null;
    }

    try {
      gl.bindTexture(gl.TEXTURE_2D, colorTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindTexture(gl.TEXTURE_2D, null);

      gl.bindRenderbuffer(gl.RENDERBUFFER, depthRb);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT32F, width, height);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRb);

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

      gl.viewport(0, 0, width, height);
      gl.disable(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.clearColor(0, 0, 0, 0);
      gl.clearDepth(0.0);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GREATER);
      gl.disable(gl.CULL_FACE);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.recordTexture);
      const mainPrograms = this.programs('main');
      for (const info of mainPrograms) this.setFrameUniforms(gl, info, 0);

      const shouldDrawModel = (m: ModelEntry) =>
        targetModelId ? m.modelId === targetModelId : m.visible;

      let hasTransparent = false;
      for (const model of this.models.values()) {
        if (!shouldDrawModel(model)) continue;
        for (const batch of model.batches) {
          if (!batch.inView) continue;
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
            this.bindBatch(gl, model, batch, eye, 'main');
            this.drawOpaque(gl, batch);
          }
          this.drawInstances(gl, model, batch, eye, 'opaque');
        }
      }

      if (hasTransparent) {
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.depthMask(false);
        for (const model of this.models.values()) {
          if (!shouldDrawModel(model)) continue;
          for (const batch of model.batches) {
            if (batch.inView && batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
              this.bindBatch(gl, model, batch, eye, 'main');
              gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.transparentIndexBuffer);
              gl.drawElements(gl.TRIANGLES, batch.transparentIndexCount, batch.indexType, 0);
            }
            if (batch.inView) this.drawInstances(gl, model, batch, eye, 'transparent');
          }
        }
      }

      const raw = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      gl.bindVertexArray(null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);

      // Flip rows vertically (WebGL origin is bottom-left; Canvas 2D is top-left).
      const flipped = new Uint8ClampedArray(width * height * 4);
      const rowBytes = width * 4;
      for (let y = 0; y < height; y++) {
        const src = (height - 1 - y) * rowBytes;
        flipped.set(raw.subarray(src, src + rowBytes), y * rowBytes);
      }

      const outCanvas = document.createElement('canvas');
      outCanvas.width = width;
      outCanvas.height = height;
      const ctx = outCanvas.getContext('2d');
      if (!ctx) return null;
      ctx.putImageData(new ImageData(flipped, width, height), 0, 0);
      return outCanvas.toDataURL('image/png');
    } catch {
      return null;
    } finally {
      this.camera.setPose(prevPose);
      this.camera.setAspect(prevAspect);
      if (prevEyeLock !== null && prevEye) {
        this.camera.walkAt(prevEye[0], prevEye[1], prevEyeLock);
      }
      this.sectionPlanes = prevSectionPlanes;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(colorTex);
      gl.deleteRenderbuffer(depthRb);
      if (!this.isDestroyed) {
        this.updateGpuSceneTables();
      }
    }
  }

  /** The f32 and q16 programs of a kind: main draws, pick picks. */
  private programs(kind: 'main' | 'pick'): ProgramInfo[] {
    const list: ProgramInfo[] = [];
    if (kind === 'main' && this.mainProgram) list.push({ program: this.mainProgram, uniforms: this.mainUniforms });
    if (kind === 'pick' && this.pickProgram) list.push({ program: this.pickProgram, uniforms: this.pickUniforms });
    const others = kind === 'main' ? [this.mainQ16, this.mainInstF32, this.mainInstQ16] : [this.pickQ16, this.pickInstF32, this.pickInstQ16];
    for (const info of others) if (info) list.push(info);
    return list;
  }

  private useProgram(gl: WebGL2RenderingContext, program: WebGLProgram): void {
    if (this.boundProgram === program) return;
    gl.useProgram(program);
    this.boundProgram = program;
  }

  /** Camera, sections, the record texture's unit and, in a main program, the ghost pass. */
  private setFrameUniforms(gl: WebGL2RenderingContext, info: ProgramInfo, ghostPass: number | null): void {
    this.useProgram(gl, info.program);
    gl.uniformMatrix4fv(info.uniforms.u_proj, false, this.sceneUniformData.subarray(0, 16));
    gl.uniformMatrix4fv(info.uniforms.u_view, false, this.sceneUniformData.subarray(16, 32));
    gl.uniform4fv(info.uniforms.u_sections, this.sceneUniformData.subarray(32));
    gl.uniform1i(info.uniforms.u_recordTexture, 0);
    if (ghostPass !== null) gl.uniform1i(info.uniforms.u_ghostPass, ghostPass);
  }

  private setGhostPass(gl: WebGL2RenderingContext, info: ProgramInfo, ghostPass: number): void {
    this.useProgram(gl, info.program);
    gl.uniform1i(info.uniforms.u_ghostPass, ghostPass);
  }

  /**
   * Binds the program of a batch's format and sets its per-batch uniforms and vertex inputs: a
   * q16 batch its own vertex array, an f32 batch the default one with three attributes.
   */
  private bindBatch(
    gl: WebGL2RenderingContext,
    model: ModelEntry,
    batch: GlBatchEntry,
    eye: Vec3,
    kind: 'main' | 'pick'
  ): void {
    const q16 = batch.vertexFormat === 'q16';
    const info = q16
      ? kind === 'main'
        ? this.mainQ16
        : this.pickQ16
      : kind === 'main'
        ? { program: this.mainProgram, uniforms: this.mainUniforms }
        : { program: this.pickProgram, uniforms: this.pickUniforms };
    if (!info?.program) return;
    this.useProgram(gl, info.program);
    const u = info.uniforms;
    gl.uniform1i(u.u_modelVisible, 1);
    gl.uniform3f(u.u_batchOffset, batch.origin[0] - eye[0], batch.origin[1] - eye[1], batch.origin[2] - eye[2]);
    gl.uniform1ui(u.u_recordBase, model.recordBaseOffset + batch.recordOffsetInModel);
    if (q16) {
      gl.uniform3f(u.u_quantMin, batch.quantMin[0], batch.quantMin[1], batch.quantMin[2]);
      gl.uniform3f(u.u_quantMax, batch.quantMax[0], batch.quantMax[1], batch.quantMax[2]);
      gl.bindVertexArray(batch.vao);
      return;
    }
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.positionBuffer);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.normalBuffer);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.recordIndexBuffer);
    gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, 0, 0);
  }

  /** A shape the stream sends once, kept for the model's lifetime (A13). */
  private uploadShape(model: ModelEntry, shape: ShapeDef): void {
    const gl = this.gl;
    if (!gl || model.shapes.has(shape.shapeId)) return;
    gl.bindVertexArray(null);
    const upload = (target: number, data: ArrayBufferView): WebGLBuffer => {
      const buffer = gl.createBuffer();
      if (!buffer) throw new Error('Error al crear buffer de forma WebGL2');
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    const u16 = shape.indices instanceof Uint16Array;
    let lodBytes = 0;
    const lods: GlShapeLod[] = buildShapeLods(shape).map((lod) => {
      lodBytes += lod.indices.byteLength;
      return {
        indexBuffer: upload(gl.ELEMENT_ARRAY_BUFFER, lod.indices),
        indexCount: lod.indices.length,
        errorLocal: lod.errorLocal
      };
    });
    model.shapes.set(shape.shapeId, {
      vertexFormat: shape.vertexFormat,
      positionBuffer: upload(gl.ARRAY_BUFFER, shape.positions),
      normalBuffer: upload(gl.ARRAY_BUFFER, shape.normals),
      indexBuffer: upload(gl.ELEMENT_ARRAY_BUFFER, shape.indices),
      indexType: u16 ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT,
      indexCount: shape.indices.length,
      closed: shape.closed,
      box: shape.box,
      lods,
      min: shape.box.min,
      max: shape.box.max,
      gpuBytes: shape.positions.byteLength + shape.normals.byteLength + shape.indices.byteLength + lodBytes
    });
  }

  /**
   * Draws a batch's instances for one pass, range by range: one shape, opaque or transparent,
   * in one call. WebGL2 has no base instance, so each range points the instance attributes at its
   * first instance. Closed shapes cull back faces while no section plane is set.
   * Picking always uses LOD0 (full detail); main/ghost passes select coarse LoD per range.
   */
  private drawInstances(
    gl: WebGL2RenderingContext,
    model: ModelEntry,
    batch: GlBatchEntry,
    eye: Vec3,
    kind: 'opaque' | 'transparent' | 'ghost' | 'pick'
  ): void {
    if (batch.instanceRanges.length === 0 || !batch.instanceBuffer) return;
    for (let rangeIdx = 0; rangeIdx < batch.instanceRanges.length; rangeIdx++) {
      const range = batch.instanceRanges[rangeIdx];
      if (kind === 'opaque' && range.transparent) continue;
      if (kind === 'transparent' && !range.transparent) continue;
      const shape = model.shapes.get(range.shapeId);
      const vao = batch.instanceVaos.get(range.shapeId);
      if (!shape || !vao) continue;
      const lodLevel = kind === 'pick' ? 0 : batch.rangeLodLevels[rangeIdx];
      const lod = lodLevel > 0 ? shape.lods[lodLevel - 1] : null;
      const q16 = shape.vertexFormat === 'q16';
      const info = kind === 'pick' ? (q16 ? this.pickInstQ16 : this.pickInstF32) : q16 ? this.mainInstQ16 : this.mainInstF32;
      if (!info) continue;
      this.useProgram(gl, info.program);
      const u = info.uniforms;
      gl.uniform1i(u.u_modelVisible, 1);
      gl.uniform3f(u.u_batchOffset, batch.origin[0] - eye[0], batch.origin[1] - eye[1], batch.origin[2] - eye[2]);
      gl.uniform1ui(u.u_recordBase, model.recordBaseOffset + batch.recordOffsetInModel);
      gl.uniform3f(u.u_quantMin, shape.min[0], shape.min[1], shape.min[2]);
      gl.uniform3f(u.u_quantMax, shape.max[0], shape.max[1], shape.max[2]);
      gl.bindVertexArray(vao);
      if (shape.lods.length > 0) {
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lod ? lod.indexBuffer : shape.indexBuffer);
      }
      pointInstances(gl, batch.instanceBuffer, range.first * GL_INSTANCE_BYTES);
      const cull = !lod && shape.closed && !range.transparent && kind !== 'ghost' && this.sectionPlanes.length === 0;
      if (cull) gl.enable(gl.CULL_FACE);
      gl.drawElementsInstanced(gl.TRIANGLES, lod ? lod.indexCount : shape.indexCount, shape.indexType, 0, range.count);
      if (cull) gl.disable(gl.CULL_FACE);
    }
    gl.bindVertexArray(null);
  }

  /**
   * Draws a batch's opaque indices, its vertex attributes already set: those of closed meshes
   * without their back faces, which never show from outside them, and the rest whole. A section
   * plane may open a closed mesh up, so while one is set every index is drawn whole. Leaves face
   * culling off.
   */
  private drawOpaque(gl: WebGL2RenderingContext, batch: GlBatchEntry): void {
    if (batch.opaqueIndexCount === 0 || !batch.opaqueIndexBuffer) return;
    const culled = this.sectionPlanes.length === 0 ? batch.closedIndexCount : 0;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.opaqueIndexBuffer);
    if (culled > 0) {
      gl.enable(gl.CULL_FACE);
      gl.drawElements(gl.TRIANGLES, culled, batch.indexType, 0);
      gl.disable(gl.CULL_FACE);
    }
    if (batch.opaqueIndexCount > culled) {
      gl.drawElements(gl.TRIANGLES, batch.opaqueIndexCount - culled, batch.indexType, culled * batch.indexBytes);
    }
  }

  /**
   * Picks at a CSS point and at points offset from it, in one pass over the rectangle that holds
   * them all (A15). The pixels come back through a pixel pack buffer and a fence, so the main
   * thread does not wait for the GPU. One result per offset, in order.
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
      !this.gl ||
      !this.canvas ||
      !this.pickProgram ||
      !this.pickFramebuffer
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
    // GL rows count from the bottom.
    const glRy = canvasHeight - ry - h;

    this.isPicking = true;
    try {
      this.updateGpuSceneTables();

      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickFramebuffer);
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);

      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(rx, glRy, w, h);

      // Clearing obeys the depth mask, which the transparent pass leaves off.
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.clearBufferuiv(gl.COLOR, 0, new Uint32Array([0, 0, 0, 0]));
      gl.clearBufferfv(gl.DEPTH, 0, new Float32Array([0.0]));

      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.GREATER);
      gl.disable(gl.CULL_FACE);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.recordTexture);
      for (const info of this.programs('pick')) this.setFrameUniforms(gl, info, null);

      const eye = this.camera.getEye();
      // Only batches whose box reaches the pixel can draw in it.
      const pixelView = this.camera.frustum(rectWindow(rx, ry, w, h, canvasWidth, canvasHeight));
      this.pickedBatches = 0;

      for (const model of this.models.values()) {
        if (!model.visible) continue;

        for (const batch of model.batches) {
          if (!boxMayShow(pixelView, batch.min, batch.max, eye)) continue;
          this.pickedBatches++;
          this.bindBatch(gl, model, batch, eye, 'pick');

          // Picking culls what drawing culls, so a click finds what shows.
          this.drawOpaque(gl, batch);
          if (batch.transparentIndexCount > 0 && batch.transparentIndexBuffer) {
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, batch.transparentIndexBuffer);
            gl.drawElements(gl.TRIANGLES, batch.transparentIndexCount, batch.indexType, 0);
          }
          this.drawInstances(gl, model, batch, eye, 'pick');
        }
      }
      gl.bindVertexArray(null);

      // Into a pixel pack buffer: readPixels returns at once, and a fence says when it is done.
      // A new small buffer each time: reusing one makes Chrome drop its read-back copy.
      const pack = gl.createBuffer();
      if (!pack) return none();
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
      gl.bufferData(gl.PIXEL_PACK_BUFFER, w * h * 16, gl.STREAM_READ);
      gl.readPixels(rx, glRy, w, h, gl.RGBA_INTEGER, gl.UNSIGNED_INT, 0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      gl.disable(gl.SCISSOR_TEST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const ready = !!sync && (await waitForSync(gl, sync, 2000)) && this.gl === gl;
      const pixels = new Uint32Array(w * h * 4);
      if (ready) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      }
      gl.deleteBuffer(pack);
      if (!ready) return none();
      const depths = new Float32Array(pixels.buffer);

      return probes.map((probe) => {
        const at = ((canvasHeight - 1 - probe.y - glRy) * w + (probe.x - rx)) * 4;
        const modelNum = pixels[at];
        const expressId = pixels[at + 1];
        if (modelNum === 0 || expressId === 0) return { ref: null, sample: { hit: false } as SurfacePickSample };
        const modelId = this.numToModelId.get(modelNum);
        if (!modelId) return { ref: null, sample: { hit: false } as SurfacePickSample };
        return { ref: { modelId, expressId }, sample: { hit: true, depth: depths[at + 2] } as SurfacePickSample };
      });
    } catch (err) {
      console.warn('Pick error in WebGL2:', err);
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

  orbitCamera(dx: number, dy: number): void {
    this.camera.orbit(dx, dy);
    this.noteChange(true);
    this.renderFrame();
    this.afterFrame();
  }

  async waitForGpuIdle(): Promise<void> {
    const gl = this.gl;
    if (!gl) return;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    if (sync) await waitForSync(gl, sync, 2000);
  }

  getDebugStats(): RendererDebugStats {
    let batchCount = 0;
    let recordCount = 0;
    let liveGpuBuffers = 0;
    let allocatedGpuBytes = this.terrain?.gpuBytes ?? 0;

    for (const model of this.models.values()) {
      batchCount += model.batches.length;
      recordCount += model.recordWords.length / 4;
      for (const b of model.batches) {
        liveGpuBuffers += b.recordIndexBuffer ? 3 : 2;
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

  private releaseGlResourcesAndListeners(): void {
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

    this.terrain?.dispose();
    this.terrain = null;

    if (this.gl) {
      for (const model of this.models.values()) {
        for (const b of model.batches) {
          this.gl.deleteBuffer(b.positionBuffer);
          this.gl.deleteBuffer(b.normalBuffer);
          if (b.recordIndexBuffer) this.gl.deleteBuffer(b.recordIndexBuffer);
          if (b.vao) this.gl.deleteVertexArray(b.vao);
          if (b.instanceBuffer) this.gl.deleteBuffer(b.instanceBuffer);
          for (const vao of b.instanceVaos.values()) this.gl.deleteVertexArray(vao);
          if (b.opaqueIndexBuffer) this.gl.deleteBuffer(b.opaqueIndexBuffer);
          if (b.transparentIndexBuffer) this.gl.deleteBuffer(b.transparentIndexBuffer);
        }
        for (const shape of model.shapes.values()) deleteShape(this.gl, shape);
        model.shapes.clear();
        model.batches.length = 0;
        model.recordWords.length = 0;
        model.expressIdToRecords.clear();
      }

      if (this.mainProgram) {
        this.gl.deleteProgram(this.mainProgram);
        this.mainProgram = null;
      }
      if (this.pickProgram) {
        this.gl.deleteProgram(this.pickProgram);
        this.pickProgram = null;
      }
      const variants = [this.mainQ16, this.pickQ16, this.mainInstF32, this.mainInstQ16, this.pickInstF32, this.pickInstQ16];
      for (const info of variants) if (info) this.gl.deleteProgram(info.program);
      this.mainQ16 = null;
      this.pickQ16 = null;
      this.mainInstF32 = null;
      this.mainInstQ16 = null;
      this.pickInstF32 = null;
      this.pickInstQ16 = null;
      this.boundProgram = null;
      if (this.recordTexture) {
        this.gl.deleteTexture(this.recordTexture);
        this.recordTexture = null;
      }
      if (this.pickFramebuffer) {
        this.gl.deleteFramebuffer(this.pickFramebuffer);
        this.pickFramebuffer = null;
      }

      if (this.pickColorTexture) {
        this.gl.deleteTexture(this.pickColorTexture);
        this.pickColorTexture = null;
      }
      if (this.pickDepthRenderbuffer) {
        this.gl.deleteRenderbuffer(this.pickDepthRenderbuffer);
        this.pickDepthRenderbuffer = null;
      }
      if (this.sceneFramebuffer) {
        this.gl.deleteFramebuffer(this.sceneFramebuffer);
        this.sceneFramebuffer = null;
      }
      for (const texture of this.sceneColorTextures) this.gl.deleteTexture(texture);
      this.sceneColorTextures = [];
      if (this.aaTexture) {
        this.gl.deleteTexture(this.aaTexture);
        this.aaTexture = null;
      }
      if (this.aaFramebuffer) {
        this.gl.deleteFramebuffer(this.aaFramebuffer);
        this.aaFramebuffer = null;
      }
      if (this.aaAccumulateProgram) {
        this.gl.deleteProgram(this.aaAccumulateProgram);
        this.aaAccumulateProgram = null;
      }
      if (this.aaResolveProgram) {
        this.gl.deleteProgram(this.aaResolveProgram);
        this.aaResolveProgram = null;
      }
      this.aaUniforms = null;
      if (this.edgeFramebuffer) {
        this.gl.deleteFramebuffer(this.edgeFramebuffer);
        this.edgeFramebuffer = null;
      }
      if (this.edgeProgram) {
        this.gl.deleteProgram(this.edgeProgram);
        this.edgeProgram = null;
      }
      if (this.edgeVao) {
        this.gl.deleteVertexArray(this.edgeVao);
        this.edgeVao = null;
      }
      if (this.sceneDepthTexture) {
        this.gl.deleteTexture(this.sceneDepthTexture);
        this.sceneDepthTexture = null;
      }
    }
    this.framebufferSize = [0, 0];

    this.gl = null;
  }

  destroy(): void {
    this.isDestroyed = true;
    this.initGeneration++;
    this.preInitQueue.length = 0;
    this.uploadQueue.length = 0;
    this.pendingFinishBounds.clear();
    this.hasFramedInitialModel = false;
    this.releaseGlResourcesAndListeners();
    this.models.clear();
    this.numToModelId.clear();
  }
}

/** (Re)allocates `texture` as a `width` x `height` colour target of `format`, clamped, with `filter`. */
function allocateColorTexture(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  format: number,
  width: number,
  height: number,
  filter: number
): void {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  const half = format === gl.RGBA16F;
  gl.texImage2D(gl.TEXTURE_2D, 0, format, width, height, 0, gl.RGBA, half ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindTexture(gl.TEXTURE_2D, null);
}

/** Points the per-instance attributes (locations 2 to 8) at `offset` in the instance buffer. */
function pointInstances(gl: WebGL2RenderingContext, buffer: WebGLBuffer, offset: number): void {
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, GL_INSTANCE_BYTES, offset);
  gl.vertexAttribPointer(3, 4, gl.FLOAT, false, GL_INSTANCE_BYTES, offset + 16);
  gl.vertexAttribPointer(4, 4, gl.FLOAT, false, GL_INSTANCE_BYTES, offset + 32);
  gl.vertexAttribIPointer(5, 1, gl.UNSIGNED_INT, GL_INSTANCE_BYTES, offset + 48);
}

/** Frees a shape's buffers (including coarse LoD index buffers). */
function deleteShape(gl: WebGL2RenderingContext, shape: GlShape): void {
  gl.deleteBuffer(shape.positionBuffer);
  gl.deleteBuffer(shape.normalBuffer);
  gl.deleteBuffer(shape.indexBuffer);
  for (const lod of shape.lods) gl.deleteBuffer(lod.indexBuffer);
}
