import type { SweptCollisionHit } from '../../domain/kernel/KernelPort';

/** `[minX, minY, minZ, maxX, maxY, maxZ]` in absolute model metres. */
export type FlatBox = readonly [number, number, number, number, number, number];

const POSE_STRIDE = 17;
const CAPSULE_STRIDE = 7;

const isBox = (box: readonly number[]) => box.every(Number.isFinite);

/**
 * Conservative box of everything `bounds` sweeps along `posesFlat`, to cull obstacles before
 * fetching their meshes. Same rules as `swept_bounds` in `crates/kernel-core/src/clash.rs`.
 */
export function sweptBounds(bounds: FlatBox, posesFlat: ArrayLike<number>): FlatBox | null {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  let first: number[] | null = null;
  let turns = false;
  for (let at = 0; at + POSE_STRIDE <= posesFlat.length; at += POSE_STRIDE) {
    const pose = Array.from({ length: POSE_STRIDE }, (_, i) => posesFlat[at + i]);
    if (!pose.every(Number.isFinite)) continue;
    const m = pose.slice(1);
    for (let corner = 0; corner < 8; corner++) {
      const x = bounds[corner & 1 ? 3 : 0];
      const y = bounds[corner & 2 ? 4 : 1];
      const z = bounds[corner & 4 ? 5 : 2];
      for (let axis = 0; axis < 3; axis++) {
        const v = m[axis] * x + m[4 + axis] * y + m[8 + axis] * z + m[12 + axis];
        out[axis] = Math.min(out[axis], v);
        out[3 + axis] = Math.max(out[3 + axis], v);
      }
    }
    if (!first) first = m;
    else if (!turns) turns = first.slice(0, 12).some((v, i) => Math.abs(v - m[i]) > 1e-9);
  }
  if (!isBox(out)) return null;
  // Between two poses the centre moves straight and the mesh turns about it, so it stays within
  // its own diagonal of the boxes at both ends.
  const pad = turns
    ? Math.hypot(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2])
    : 0;
  return [out[0] - pad, out[1] - pad, out[2] - pad, out[3] + pad, out[4] + pad, out[5] + pad];
}

/** Box around all the capsules of `capsulesFlat`, radius included. */
export function capsuleBounds(capsulesFlat: ArrayLike<number>): FlatBox | null {
  const out = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let at = 0; at + CAPSULE_STRIDE <= capsulesFlat.length; at += CAPSULE_STRIDE) {
    const c = Array.from({ length: CAPSULE_STRIDE }, (_, i) => capsulesFlat[at + i]);
    if (!c.every(Number.isFinite)) continue;
    const radius = Math.max(c[6], 0);
    for (let axis = 0; axis < 3; axis++) {
      out[axis] = Math.min(out[axis], c[axis] - radius, c[3 + axis] - radius);
      out[3 + axis] = Math.max(out[3 + axis], c[axis] + radius, c[3 + axis] + radius);
    }
  }
  return isBox(out) ? (out as unknown as FlatBox) : null;
}

export function boxesOverlap(a: FlatBox, b: FlatBox, tolerance: number): boolean {
  for (let axis = 0; axis < 3; axis++) {
    if (a[axis] > b[3 + axis] + tolerance || b[axis] > a[3 + axis] + tolerance) return false;
  }
  return true;
}

function bySeverity(x: SweptCollisionHit, y: SweptCollisionHit): number {
  if (x.kind !== y.kind) return x.kind === 'hard' ? -1 : 1;
  return y.penetrationM - x.penetrationM || x.gapM - y.gapM;
}

function byObstacle(x: SweptCollisionHit, y: SweptCollisionHit): number {
  const [a, b] = [x.obstacle, y.obstacle];
  if (a.modelId !== b.modelId) return a.modelId < b.modelId ? -1 : 1;
  return a.expressId - b.expressId;
}

/** Earliest collision along the path first. */
export function compareSweptHits(x: SweptCollisionHit, y: SweptCollisionHit): number {
  return x.tOrSegment - y.tOrSegment || bySeverity(x, y) || byObstacle(x, y);
}

/** Worst collision first. */
export function compareCapsuleHits(x: SweptCollisionHit, y: SweptCollisionHit): number {
  return bySeverity(x, y) || x.tOrSegment - y.tOrSegment || byObstacle(x, y);
}
