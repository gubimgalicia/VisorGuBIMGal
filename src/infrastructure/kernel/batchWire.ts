import type { GeometryBatch, ShapeDef, VertexFormat } from '../../domain/kernel/GeometryBatch';
import type { ElementMesh } from '../../domain/kernel/KernelPort';
import type { ModelId } from '../../domain/models/ModelRecord';

const BATCH_HEAD_BYTES = 120;
const SHAPE_HEAD_BYTES = 48;
const FLAG_Q16 = 1;
const FLAG_HAS_QUANT_BOX = 2;
const FLAG_INDICES_U16 = 4;
const FLAG_CLOSED = 8;

// Arithmetic, not `& ~3`: bitwise operators wrap to signed 32 bits at 2 GiB.
const padded4 = (len: number) => Math.ceil(len / 4) * 4;

/**
 * Decodes one binary `WireBatch` produced by `kernel_core::batch_wire::encode_wire_batch` (E8).
 * Copies once from `source` (`buffer.slice(0, byteLength)`) so the caller may immediately release
 * the underlying WebView2 `SharedBuffer`.
 */
export function decodeWireBatch(
  source: ArrayBuffer,
  byteLength: number,
  modelId: ModelId
): { batch: GeometryBatch; processedElements: number; totalElements: number } {
  if (byteLength < BATCH_HEAD_BYTES) {
    throw new Error(`WireBatch truncado (${byteLength} bytes).`);
  }
  const owned = source.slice(0, byteLength);
  const head = new DataView(owned, 0, BATCH_HEAD_BYTES);

  const origin: [number, number, number] = [
    head.getFloat64(0, true),
    head.getFloat64(8, true),
    head.getFloat64(16, true)
  ];
  const box = {
    min: [head.getFloat32(24, true), head.getFloat32(28, true), head.getFloat32(32, true)] as [
      number,
      number,
      number
    ],
    max: [head.getFloat32(36, true), head.getFloat32(40, true), head.getFloat32(44, true)] as [
      number,
      number,
      number
    ]
  };
  const flags = head.getUint32(72, true);
  const quantBox =
    flags & FLAG_HAS_QUANT_BOX
      ? {
          min: [head.getFloat32(48, true), head.getFloat32(52, true), head.getFloat32(56, true)] as [
            number,
            number,
            number
          ],
          max: [head.getFloat32(60, true), head.getFloat32(64, true), head.getFloat32(68, true)] as [
            number,
            number,
            number
          ]
        }
      : null;

  const sequence = head.getUint32(76, true);
  const processedElements = head.getUint32(80, true);
  const totalElements = head.getUint32(84, true);

  const posCount = head.getUint32(88, true);
  const normCount = head.getUint32(92, true);
  const idxCount = head.getUint32(96, true);
  const meshTableCount = head.getUint32(100, true);
  const instanceTableCount = head.getUint32(104, true);
  const instanceTransformsCount = head.getUint32(108, true);
  const shapeCount = head.getUint32(112, true);

  let at = BATCH_HEAD_BYTES;
  const take = <T extends ArrayBufferView>(
    Ctor: { new (buffer: ArrayBuffer, byteOffset: number, length: number): T; BYTES_PER_ELEMENT: number },
    count: number
  ): T => {
    const view = new Ctor(owned, at, count);
    at += padded4(count * Ctor.BYTES_PER_ELEMENT);
    return view;
  };

  const isQ16 = (flags & FLAG_Q16) !== 0;
  const isU16Idx = (flags & FLAG_INDICES_U16) !== 0;
  const vertexFormat: VertexFormat = isQ16 ? 'q16' : 'f32';

  const positions = isQ16 ? take(Uint16Array, posCount) : take(Float32Array, posCount);
  const normals = isQ16 ? take(Int16Array, normCount) : take(Float32Array, normCount);
  const indices = isU16Idx ? take(Uint16Array, idxCount) : take(Uint32Array, idxCount);
  const meshTable = take(Uint32Array, meshTableCount);
  const instanceTable = take(Uint32Array, instanceTableCount);
  const instanceTransforms = take(Float32Array, instanceTransformsCount);

  const shapes: ShapeDef[] = [];
  for (let s = 0; s < shapeCount; s++) {
    const sh = new DataView(owned, at, SHAPE_HEAD_BYTES);
    at += SHAPE_HEAD_BYTES;
    const shapeId = sh.getUint32(0, true);
    const sFlags = sh.getUint32(4, true);
    const sBox = {
      min: [sh.getFloat32(8, true), sh.getFloat32(12, true), sh.getFloat32(16, true)] as [
        number,
        number,
        number
      ],
      max: [sh.getFloat32(20, true), sh.getFloat32(24, true), sh.getFloat32(28, true)] as [
        number,
        number,
        number
      ]
    };
    const spCount = sh.getUint32(32, true);
    const snCount = sh.getUint32(36, true);
    const siCount = sh.getUint32(40, true);
    const sQ16 = (sFlags & FLAG_Q16) !== 0;
    const sU16Idx = (sFlags & FLAG_INDICES_U16) !== 0;
    shapes.push({
      shapeId,
      vertexFormat: sQ16 ? 'q16' : 'f32',
      positions: sQ16 ? take(Uint16Array, spCount) : take(Float32Array, spCount),
      normals: sQ16 ? take(Int16Array, snCount) : take(Float32Array, snCount),
      indices: sU16Idx ? take(Uint16Array, siCount) : take(Uint32Array, siCount),
      box: sBox,
      closed: (sFlags & FLAG_CLOSED) !== 0
    });
  }

  return {
    batch: {
      modelId,
      sequence,
      origin,
      box,
      vertexFormat,
      quantBox,
      positions,
      normals,
      indices,
      meshTable,
      shapes,
      instanceTable,
      instanceTransforms
    },
    processedElements,
    totalElements
  };
}

/**
 * Decodes one binary `ElementShape` produced by `kernel_core::batch_wire::encode_element_shape` (E8).
 */
export function decodeElementShape(source: ArrayBuffer, byteLength: number): ElementMesh {
  if (byteLength < 16) {
    throw new Error(`ElementShape truncado (${byteLength} bytes).`);
  }
  const owned = source.slice(0, byteLength);
  const head = new DataView(owned, 0, 16);
  const posLen = head.getUint32(0, true);
  const idxLen = head.getUint32(4, true);
  const edgeLen = head.getUint32(8, true);

  const positions = new Float64Array(owned, 16, posLen);
  const idxAt = 16 + posLen * 8;
  const indices = new Uint32Array(owned, idxAt, idxLen);
  const edgeAt = idxAt + idxLen * 4;
  const edges = new Uint32Array(owned, edgeAt, edgeLen);
  return { positions, indices, edges };
}
