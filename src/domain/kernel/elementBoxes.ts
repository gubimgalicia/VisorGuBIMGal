import {
  INSTANCE_WORDS,
  MESH_RECORD_WORDS,
  MeshField,
  Q16_GRID,
  TRANSFORM_FLOATS,
  type Box3,
  type GeometryBatch
} from './GeometryBatch';

/**
 * Each element's box in absolute model coordinates, as `[minX, minY, minZ, maxX, maxY, maxZ]`,
 * gathered from the geometry stream as it passes. Lets the viewer ask which elements lie at a
 * point without asking the kernel, which keeps no such index.
 */
export type ElementBoxes = Map<number, Float64Array>;

/** Shape boxes by `shapeId`: a shape travels once, in the first batch that uses it. */
export type ShapeBoxes = Map<number, Box3>;

function grow(boxes: ElementBoxes, expressId: number, x: number, y: number, z: number): void {
  let box = boxes.get(expressId);
  if (!box) {
    box = new Float64Array([x, y, z, x, y, z]);
    boxes.set(expressId, box);
    return;
  }
  if (x < box[0]) box[0] = x;
  if (y < box[1]) box[1] = y;
  if (z < box[2]) box[2] = z;
  if (x > box[3]) box[3] = x;
  if (y > box[4]) box[4] = y;
  if (z > box[5]) box[5] = z;
}

/** Adds one batch's elements to `boxes`. Elements split across batches grow their box. */
export function accumulateElementBoxes(batch: GeometryBatch, boxes: ElementBoxes, shapes: ShapeBoxes): void {
  const [ox, oy, oz] = batch.origin;
  const { meshTable, positions, quantBox } = batch;
  const q16 = batch.vertexFormat === 'q16';
  const stride = q16 ? 4 : 3;
  const qMin = quantBox?.min ?? [0, 0, 0];
  const qStep = quantBox
    ? [0, 1, 2].map((axis) => (quantBox.max[axis] - quantBox.min[axis]) / Q16_GRID)
    : [0, 0, 0];
  for (let record = 0; record + MESH_RECORD_WORDS <= meshTable.length; record += MESH_RECORD_WORDS) {
    const expressId = meshTable[record + MeshField.expressId] >>> 0;
    if (expressId === 0) continue;
    const first = meshTable[record + MeshField.firstVertex];
    const end = first + meshTable[record + MeshField.vertexCount];
    if (end <= first) continue;
    // The record's least and greatest raw values first, then one conversion: a model streams
    // millions of vertices through here, on the main thread.
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    for (let at = first * stride, stop = end * stride; at < stop; at += stride) {
      const x = positions[at];
      const y = positions[at + 1];
      const z = positions[at + 2];
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (z < z0) z0 = z;
      if (z > z1) z1 = z;
    }
    if (q16) {
      // position = min + q / Q16_GRID * (max - min): increasing in q, so the extremes map over.
      grow(boxes, expressId, ox + qMin[0] + x0 * qStep[0], oy + qMin[1] + y0 * qStep[1], oz + qMin[2] + z0 * qStep[2]);
      grow(boxes, expressId, ox + qMin[0] + x1 * qStep[0], oy + qMin[1] + y1 * qStep[1], oz + qMin[2] + z1 * qStep[2]);
    } else {
      grow(boxes, expressId, ox + x0, oy + y0, oz + z0);
      grow(boxes, expressId, ox + x1, oy + y1, oz + z1);
    }
  }

  for (const shape of batch.shapes) shapes.set(shape.shapeId, shape.box);
  const { instanceTable, instanceTransforms: m } = batch;
  for (let i = 0; (i + 1) * INSTANCE_WORDS <= instanceTable.length; i++) {
    const expressId = instanceTable[i * INSTANCE_WORDS] >>> 0;
    const box = shapes.get(instanceTable[i * INSTANCE_WORDS + 1] >>> 0);
    if (expressId === 0 || !box) continue;
    const at = i * TRANSFORM_FLOATS;
    // The 8 corners of the shape's box under its column-major 3x4 matrix.
    for (let k = 0; k < 8; k++) {
      const px = k & 1 ? box.max[0] : box.min[0];
      const py = k & 2 ? box.max[1] : box.min[1];
      const pz = k & 4 ? box.max[2] : box.min[2];
      grow(
        boxes,
        expressId,
        ox + m[at] * px + m[at + 3] * py + m[at + 6] * pz + m[at + 9],
        oy + m[at + 1] * px + m[at + 4] * py + m[at + 7] * pz + m[at + 10],
        oz + m[at + 2] * px + m[at + 5] * py + m[at + 8] * pz + m[at + 11]
      );
    }
  }
}

/** The elements of `candidates` whose box holds `point`, widened by `tolerance` on each side. */
export function elementsAt(
  boxes: ElementBoxes,
  point: readonly [number, number, number],
  tolerance: number,
  candidates: Iterable<number> = boxes.keys()
): number[] {
  const [x, y, z] = point;
  const found: number[] = [];
  for (const expressId of candidates) {
    const b = boxes.get(expressId);
    if (
      b &&
      x >= b[0] - tolerance &&
      y >= b[1] - tolerance &&
      z >= b[2] - tolerance &&
      x <= b[3] + tolerance &&
      y <= b[4] + tolerance &&
      z <= b[5] + tolerance
    ) {
      found.push(expressId);
    }
  }
  return found;
}
