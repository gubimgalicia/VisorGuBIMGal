import type {
  Aabb6,
  ConcretePumpSpec,
  MobileCraneSpec,
  ResolvedManeuverKind,
  TiltDirection,
  TowerCraneSpec,
  Vec3Tuple
} from './constructabilityTypes';

/** Column-major 4x4 transformation matrix (16 numbers), matching `glam::DMat4::from_cols_array`. */
export type Mat4Cols = readonly [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number
];

export interface RigidPose {
  t: number;
  matrix: Mat4Cols;
}

export interface CapsuleSpec {
  p0: Vec3Tuple;
  p1: Vec3Tuple;
  radius: number;
  label: string;
}

export interface RigVisualLine {
  p0: Vec3Tuple;
  p1: Vec3Tuple;
  role: 'mast' | 'jib' | 'counter-jib' | 'boom' | 'hoist' | 'pump-boom' | 'pump-hose' | 'outrigger';
}

export interface EquipmentRigGeometry {
  capsules: CapsuleSpec[];
  capsulesFlat: number[];
  lines: RigVisualLine[];
  reachCircleCenter: Vec3Tuple;
  reachRadiusM: number;
  minRadiusM: number;
  anchorPoint: Vec3Tuple;
}

export interface ManeuverBuildOptions {
  approachHeightM: number;
  approachDistanceM: number;
  rotationDeg: number;
  directionVec: readonly [number, number];
  sampleSteps: number;
}

export interface BuiltManeuverTrajectory {
  poses: RigidPose[];
  /** Packed 17 floats per pose `[t, m0..m15]` matching `SweptMotionQuery.posesFlat`. */
  posesFlat: number[];
  sweptAabb: Aabb6;
  pivotLine?: readonly [Vec3Tuple, Vec3Tuple];
  guidePath: Vec3Tuple[];
}

export function mat4Identity(): Mat4Cols {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1
  ];
}

export function mat4Translate(tx: number, ty: number, tz: number): Mat4Cols {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    tx, ty, tz, 1
  ];
}

/** Multiplies two column-major 4x4 matrices (`A * B`). */
export function mat4Multiply(a: Mat4Cols, b: Mat4Cols): Mat4Cols {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[row] * b0 +
        a[4 + row] * b1 +
        a[8 + row] * b2 +
        a[12 + row] * b3;
    }
  }
  return out as unknown as Mat4Cols;
}

/** Rigid rotation around unit axis `axis` passing through `pivot`, by `angleRad` (right-hand rule). */
export function mat4RotateAroundPivot(
  pivot: Vec3Tuple,
  axis: Vec3Tuple,
  angleRad: number
): Mat4Cols {
  const len = Math.hypot(axis[0], axis[1], axis[2]);
  if (len < 1e-12 || Math.abs(angleRad) < 1e-12) return mat4Identity();
  const ux = axis[0] / len;
  const uy = axis[1] / len;
  const uz = axis[2] / len;
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const omc = 1 - c;

  // Rotation matrix R in column-major order
  const r00 = c + ux * ux * omc;
  const r10 = uy * ux * omc + uz * s;
  const r20 = uz * ux * omc - uy * s;

  const r01 = ux * uy * omc - uz * s;
  const r11 = c + uy * uy * omc;
  const r21 = uz * uy * omc + ux * s;

  const r02 = ux * uz * omc + uy * s;
  const r12 = uy * uz * omc - ux * s;
  const r22 = c + uz * uz * omc;

  const rot: Mat4Cols = [
    r00, r10, r20, 0,
    r01, r11, r21, 0,
    r02, r12, r22, 0,
    0, 0, 0, 1
  ];
  return mat4Multiply(
    mat4Translate(pivot[0], pivot[1], pivot[2]),
    mat4Multiply(rot, mat4Translate(-pivot[0], -pivot[1], -pivot[2]))
  );
}

export function transformPoint(m: Mat4Cols, p: Vec3Tuple): Vec3Tuple {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]
  ];
}

export function boxCenter(box: Aabb6): Vec3Tuple {
  return [(box[0] + box[3]) * 0.5, (box[1] + box[4]) * 0.5, (box[2] + box[5]) * 0.5];
}

/**
 * Returns the 8 corners of `box` transformed by `m`:
 * 0..3 bottom face `(minX,minY), (maxX,minY), (maxX,maxY), (minX,maxY)` at `minZ`,
 * 4..7 top face in the same order at `maxZ`.
 */
export function transformBoxCorners(box: Aabb6, m: Mat4Cols): Vec3Tuple[] {
  const raw: Vec3Tuple[] = [
    [box[0], box[1], box[2]],
    [box[3], box[1], box[2]],
    [box[3], box[4], box[2]],
    [box[0], box[4], box[2]],
    [box[0], box[1], box[5]],
    [box[3], box[1], box[5]],
    [box[3], box[4], box[5]],
    [box[0], box[4], box[5]]
  ];
  return raw.map((pt) => transformPoint(m, pt));
}

/** 12 wireframe edge index pairs over `transformBoxCorners()`'s 8 corners. */
export const BOX_WIREFRAME_EDGES: readonly (readonly [number, number])[] = [
  [0, 1], [1, 2], [2, 3], [3, 0], // bottom face
  [4, 5], [5, 6], [6, 7], [7, 4], // top face
  [0, 4], [1, 5], [2, 6], [3, 7]  // vertical edges
];

export function aabbOfPoints(points: readonly Vec3Tuple[]): Aabb6 {
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (const [x, y, z] of points) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (z < z0) z0 = z;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
    if (z > z1) z1 = z;
  }
  return [x0, y0, z0, x1, y1, z1];
}

export function unionAabb(a: Aabb6, b: Aabb6): Aabb6 {
  return [
    Math.min(a[0], b[0]),
    Math.min(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.max(a[3], b[3]),
    Math.max(a[4], b[4]),
    Math.max(a[5], b[5])
  ];
}

export function aabbOverlaps(a: Aabb6, b: Aabb6, margin = 0): boolean {
  return (
    a[0] <= b[3] + margin &&
    a[3] >= b[0] - margin &&
    a[1] <= b[4] + margin &&
    a[4] >= b[1] - margin &&
    a[2] <= b[5] + margin &&
    a[5] >= b[2] - margin
  );
}

/** Resolves a unit XY approach/tilt direction vector from user preference or equipment position. */
export function resolveDirectionVec(
  tiltDirection: TiltDirection | undefined,
  elementBox: Aabb6,
  equipmentBase?: Vec3Tuple | null
): readonly [number, number] {
  switch (tiltDirection) {
    case '+x':
      return [1, 0];
    case '-x':
      return [-1, 0];
    case '+y':
      return [0, 1];
    case '-y':
      return [0, -1];
    default: {
      if (equipmentBase) {
        const c = boxCenter(elementBox);
        const dx = equipmentBase[0] - c[0];
        const dy = equipmentBase[1] - c[1];
        const len = Math.hypot(dx, dy);
        if (len > 1e-3) return [dx / len, dy / len];
      }
      return [1, 0];
    }
  }
}

function tiltUpPivotAndAxis(
  box: Aabb6,
  dir: readonly [number, number]
): { pivot: Vec3Tuple; axis: Vec3Tuple; pivotLine: readonly [Vec3Tuple, Vec3Tuple] } {
  const [dx, dy] = dir;
  const cx = (box[0] + box[3]) * 0.5;
  const cy = (box[1] + box[4]) * 0.5;
  const z = box[2];
  // Axis horizontal & perpendicular to `dir`: rotating +Z toward `dir` by +theta requires axis = Z × dir = (-dy, dx, 0)
  // Check: R(axis, +pi/2) * (0, 0, 1) = (dx, dy, 0)! Let's verify via right-hand rule:
  // axis × (0,0,1) = (-dy, dx, 0) × (0,0,1) = (dx, dy, 0). Exact!
  const axis: Vec3Tuple = [-dy, dx, 0];
  // Place pivot on the bottom edge facing `dir` so the base doesn't dip below z = minZ when tilted down.
  const hx = (box[3] - box[0]) * 0.5;
  const hy = (box[4] - box[1]) * 0.5;
  const px = cx + Math.sign(dx) * (Math.abs(dx) >= Math.abs(dy) ? hx : 0);
  const py = cy + Math.sign(dy) * (Math.abs(dy) > Math.abs(dx) ? hy : 0);
  const halfSpan = Math.max(0.4, Math.hypot(hx, hy));
  const pA: Vec3Tuple = [px - axis[0] * halfSpan, py - axis[1] * halfSpan, z];
  const pB: Vec3Tuple = [px + axis[0] * halfSpan, py + axis[1] * halfSpan, z];
  return { pivot: [px, py, z], axis, pivotLine: [pA, pB] };
}

/** Evaluates the rigid 4x4 transform matrix of an installing element at any fraction `t in [0, 1]`. */
export function evaluateManeuverMatrixAtT(
  box: Aabb6,
  maneuver: ResolvedManeuverKind,
  opts: Pick<ManeuverBuildOptions, 'approachHeightM' | 'approachDistanceM' | 'rotationDeg' | 'directionVec'>,
  t: number
): Mat4Cols {
  const u = Math.max(0, Math.min(1, 1 - t));
  if (u <= 1e-9 || maneuver === 'pour-in-place') return mat4Identity();

  switch (maneuver) {
    case 'vertical-drop':
      return mat4Translate(0, 0, u * Math.max(0.5, opts.approachHeightM));
    case 'horizontal-slide': {
      const dist = u * Math.max(0.5, opts.approachDistanceM);
      return mat4Translate(opts.directionVec[0] * dist, opts.directionVec[1] * dist, 0);
    }
    case 'tilt-up': {
      const { pivot, axis } = tiltUpPivotAndAxis(box, opts.directionVec);
      const angleRad = (u * opts.rotationDeg * Math.PI) / 180;
      const rot = mat4RotateAroundPivot(pivot, axis, angleRad);
      // Crane holds the base slightly off the deck/footing while tilting upright, lowering on seating.
      const liftZ = u * Math.min(1.0, Math.max(0.5, opts.approachHeightM * 0.2));
      return mat4Multiply(mat4Translate(0, 0, liftZ), rot);
    }
    case 'swing-in': {
      const c = boxCenter(box);
      const angleRad = (u * opts.rotationDeg * Math.PI) / 180;
      // Rotate horizontally around Z through centroid, with a gentle vertical lower-in of 0.5 m.
      const rot = mat4RotateAroundPivot(c, [0, 0, 1], angleRad);
      return mat4Multiply(mat4Translate(0, 0, u * Math.min(1.5, opts.approachHeightM * 0.25)), rot);
    }
  }
}

/**
 * Generates rigid-body swept poses over `t in [0, 0.96]` (excluding resting contact at `t = 1.0`),
 * packed `posesFlat` for `KernelPort.detectSweptCollisions`, union `sweptAabb`, and 3D guide curve.
 */
export function buildManeuverTrajectory(
  box: Aabb6,
  maneuver: ResolvedManeuverKind,
  opts: ManeuverBuildOptions
): BuiltManeuverTrajectory {
  const steps = Math.max(4, Math.min(48, Math.round(opts.sampleSteps)));
  const maxT = 0.92;
  const poses: RigidPose[] = [];
  const posesFlat: number[] = [];
  let sweptAabb: Aabb6 | null = null;
  const guidePath: Vec3Tuple[] = [];
  const topCenter: Vec3Tuple = [(box[0] + box[3]) * 0.5, (box[1] + box[4]) * 0.5, box[5]];

  for (let i = 0; i <= steps; i++) {
    const t = (i / steps) * maxT;
    const matrix = evaluateManeuverMatrixAtT(box, maneuver, opts, t);
    poses.push({ t, matrix });
    posesFlat.push(t, ...matrix);
    const corners = transformBoxCorners(box, matrix);
    const poseAabb = aabbOfPoints(corners);
    sweptAabb = sweptAabb ? unionAabb(sweptAabb, poseAabb) : poseAabb;
    guidePath.push(transformPoint(matrix, topCenter));
  }
  guidePath.push(topCenter);

  let pivotLine: readonly [Vec3Tuple, Vec3Tuple] | undefined;
  if (maneuver === 'tilt-up') {
    pivotLine = tiltUpPivotAndAxis(box, opts.directionVec).pivotLine;
  } else if (maneuver === 'swing-in') {
    const c = boxCenter(box);
    pivotLine = [
      [c[0], c[1], box[2]],
      [c[0], c[1], box[5] + 0.6]
    ];
  }

  return {
    poses,
    posesFlat,
    sweptAabb: sweptAabb ?? box,
    pivotLine,
    guidePath
  };
}

export function packCapsules(capsules: readonly CapsuleSpec[]): number[] {
  const flat: number[] = [];
  for (const c of capsules) {
    flat.push(c.p0[0], c.p0[1], c.p0[2], c.p1[0], c.p1[1], c.p1[2], c.radius);
  }
  return flat;
}

export function aabbOfCapsules(capsules: readonly CapsuleSpec[], clearance = 0): Aabb6 {
  let x0 = Infinity;
  let y0 = Infinity;
  let z0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  let z1 = -Infinity;
  for (const c of capsules) {
    const pad = c.radius + clearance;
    x0 = Math.min(x0, c.p0[0] - pad, c.p1[0] - pad);
    y0 = Math.min(y0, c.p0[1] - pad, c.p1[1] - pad);
    z0 = Math.min(z0, c.p0[2] - pad, c.p1[2] - pad);
    x1 = Math.max(x1, c.p0[0] + pad, c.p1[0] + pad);
    y1 = Math.max(y1, c.p0[1] + pad, c.p1[1] + pad);
    z1 = Math.max(z1, c.p0[2] + pad, c.p1[2] + pad);
  }
  return [x0, y0, z0, x1, y1, z1];
}

/** Builds Tower Crane capsules & 3D visual wireframe aimed at `targetPoint` (or +X if idle). */
export function buildTowerCraneRig(
  crane: TowerCraneSpec,
  targetBox?: Aabb6 | null
): EquipmentRigGeometry {
  const [bx, by, bz] = crane.base;
  const mastTopZ = bz + crane.mastHeightM;
  const mastTop: Vec3Tuple = [bx, by, mastTopZ];

  let ux = 1;
  let uy = 0;
  let trolleyR = crane.jibLengthM * 0.6;
  let hookBottomZ = Math.max(bz + 2, mastTopZ - 6);

  if (targetBox) {
    const tc = boxCenter(targetBox);
    const dx = tc[0] - bx;
    const dy = tc[1] - by;
    const dist = Math.hypot(dx, dy);
    if (dist > 1e-3) {
      ux = dx / dist;
      uy = dy / dist;
    }
    trolleyR = Math.max(crane.minRadiusM, Math.min(crane.jibLengthM, dist));
    // Stop hoist cable 0.35 m above element top so resting rigging doesn't clash with the element itself
    hookBottomZ = Math.min(mastTopZ - 0.5, targetBox[5] + 0.35);
  }

  const jibTip: Vec3Tuple = [bx + ux * crane.jibLengthM, by + uy * crane.jibLengthM, mastTopZ];
  const counterTip: Vec3Tuple = [
    bx - ux * crane.counterJibLengthM,
    by - uy * crane.counterJibLengthM,
    mastTopZ
  ];
  const trolley: Vec3Tuple = [bx + ux * trolleyR, by + uy * trolleyR, mastTopZ];
  const hook: Vec3Tuple = [trolley[0], trolley[1], hookBottomZ];

  const capsules: CapsuleSpec[] = [
    { p0: [bx, by, bz], p1: mastTop, radius: Math.max(0.3, crane.mastRadiusM), label: 'mast' },
    { p0: mastTop, p1: jibTip, radius: 0.55, label: 'jib' },
    { p0: trolley, p1: hook, radius: 0.25, label: 'hoist' }
  ];

  const lines: RigVisualLine[] = [
    { p0: [bx, by, bz], p1: mastTop, role: 'mast' },
    { p0: mastTop, p1: [bx, by, mastTopZ + 3.5], role: 'mast' },
    { p0: mastTop, p1: jibTip, role: 'jib' },
    { p0: [bx, by, mastTopZ + 3.5], p1: [bx + ux * crane.jibLengthM * 0.65, by + uy * crane.jibLengthM * 0.65, mastTopZ], role: 'jib' },
    { p0: mastTop, p1: counterTip, role: 'counter-jib' },
    { p0: [bx, by, mastTopZ + 3.5], p1: counterTip, role: 'counter-jib' },
    { p0: trolley, p1: hook, role: 'hoist' }
  ];

  return {
    capsules,
    capsulesFlat: packCapsules(capsules),
    lines,
    reachCircleCenter: [bx, by, bz],
    reachRadiusM: crane.jibLengthM,
    minRadiusM: crane.minRadiusM,
    anchorPoint: [bx, by, mastTopZ + 4]
  };
}

/** Rise over radius of a boom at 60°, used whenever the boom is long enough. */
const MIN_BOOM_SLOPE = Math.sqrt(3);

/** Builds Mobile Crane angled boom & hoist capsules + 3D visual wireframe. */
export function buildMobileCraneRig(
  crane: MobileCraneSpec,
  targetBox?: Aabb6 | null
): EquipmentRigGeometry {
  const [bx, by, bz] = crane.base;
  const pivot: Vec3Tuple = [bx, by, bz + crane.boomPivotHeightM];

  let ux = 1;
  let uy = 0;
  let targetR = crane.maxRadiusM * 0.65;
  let tipZ = bz + crane.maxTipHeightM * 0.8;
  let hookBottomZ = Math.max(bz + 1.5, tipZ - 5);

  if (targetBox) {
    const tc = boxCenter(targetBox);
    const dx = tc[0] - bx;
    const dy = tc[1] - by;
    const dist = Math.hypot(dx, dy);
    if (dist > 1e-3) {
      ux = dx / dist;
      uy = dy / dist;
    }
    targetR = Math.max(crane.minRadiusM, Math.min(crane.maxRadiusM, dist));
    const maxRise = Math.sqrt(Math.max(0, crane.maxBoomLengthM * crane.maxBoomLengthM - targetR * targetR));
    // Telescopic booms work steep: that is what keeps them clear of what is already built.
    const desiredTipZ = Math.max(targetBox[5] + 4.0, pivot[2] + targetR * MIN_BOOM_SLOPE);
    tipZ = Math.min(bz + crane.maxTipHeightM, pivot[2] + maxRise, Math.max(pivot[2] + 3, desiredTipZ));
    hookBottomZ = Math.min(tipZ - 0.5, targetBox[5] + 0.35);
  }

  const boomTip: Vec3Tuple = [bx + ux * targetR, by + uy * targetR, tipZ];
  const hook: Vec3Tuple = [boomTip[0], boomTip[1], hookBottomZ];
  const halfOut = (crane.outriggerSpanM ?? 6) * 0.5;

  const capsules: CapsuleSpec[] = [
    { p0: pivot, p1: boomTip, radius: Math.max(0.25, crane.boomRadiusM), label: 'boom' },
    { p0: boomTip, p1: hook, radius: 0.25, label: 'hoist' }
  ];

  const lines: RigVisualLine[] = [
    { p0: [bx - halfOut, by - halfOut, bz], p1: [bx + halfOut, by + halfOut, bz], role: 'outrigger' },
    { p0: [bx - halfOut, by + halfOut, bz], p1: [bx + halfOut, by - halfOut, bz], role: 'outrigger' },
    { p0: [bx, by, bz], p1: pivot, role: 'mast' },
    { p0: pivot, p1: boomTip, role: 'boom' },
    { p0: boomTip, p1: hook, role: 'hoist' }
  ];

  return {
    capsules,
    capsulesFlat: packCapsules(capsules),
    lines,
    reachCircleCenter: [bx, by, bz],
    reachRadiusM: crane.maxRadiusM,
    minRadiusM: crane.minRadiusM,
    anchorPoint: [bx, by, pivot[2] + 2.5]
  };
}

/**
 * Builds an articulated 3-segment Concrete Pump placing boom + flexible vertical end-hose
 * reaching over walls/slabs to the pour point on top of `targetBox`.
 */
export function buildConcretePumpRig(
  pump: ConcretePumpSpec,
  targetBox?: Aabb6 | null
): EquipmentRigGeometry {
  const [bx, by, bz] = pump.base;
  const pedestal: Vec3Tuple = [bx, by, bz + pump.boomPivotHeightM];

  let ux = 0;
  let uy = 1;
  let distXY = pump.horizontalReachM * 0.6;
  let pourZ = bz + 3.0;

  if (targetBox) {
    const tc = boxCenter(targetBox);
    const dx = tc[0] - bx;
    const dy = tc[1] - by;
    const d = Math.hypot(dx, dy);
    if (d > 1e-3) {
      ux = dx / d;
      uy = dy / d;
    }
    distXY = Math.max(pump.minReachM, Math.min(pump.horizontalReachM, d));
    pourZ = targetBox[5] + 0.25;
  }

  const maxBoomZ = bz + pump.verticalReachM;
  const tipZ = Math.min(maxBoomZ, pourZ + pump.hoseDropLengthM);
  // Rise sharply near the pump to clear perimeter walls, then arch across to the pour tip.
  const apexZ = Math.min(maxBoomZ, Math.max(pedestal[2] + 4.5, tipZ + 3.5));
  const knee: Vec3Tuple = [bx + ux * (distXY * 0.28), by + uy * (distXY * 0.28), apexZ];
  const elbow: Vec3Tuple = [
    bx + ux * (distXY * 0.72),
    by + uy * (distXY * 0.72),
    Math.min(maxBoomZ, Math.max(tipZ + 1.2, (apexZ + tipZ) * 0.55))
  ];
  const boomTip: Vec3Tuple = [bx + ux * distXY, by + uy * distXY, tipZ];
  const hoseEnd: Vec3Tuple = [boomTip[0], boomTip[1], Math.min(tipZ - 0.3, pourZ)];

  const r = Math.max(0.2, pump.boomClearanceRadiusM);
  const capsules: CapsuleSpec[] =
    pump.pumpType === 'line-pump'
      ? [{ p0: [bx, by, bz + 0.4], p1: hoseEnd, radius: r, label: 'pump-line' }]
      : [
          { p0: pedestal, p1: knee, radius: r, label: 'pump-boom-1' },
          { p0: knee, p1: elbow, radius: r, label: 'pump-boom-2' },
          { p0: elbow, p1: boomTip, radius: r, label: 'pump-boom-3' },
          { p0: boomTip, p1: hoseEnd, radius: Math.max(0.15, r * 0.65), label: 'pump-hose' }
        ];

  const halfBase = 2.0;
  const lines: RigVisualLine[] = [
    { p0: [bx - halfBase, by - halfBase, bz], p1: [bx + halfBase, by + halfBase, bz], role: 'outrigger' },
    { p0: [bx - halfBase, by + halfBase, bz], p1: [bx + halfBase, by - halfBase, bz], role: 'outrigger' },
    { p0: [bx, by, bz], p1: pedestal, role: 'mast' }
  ];
  if (pump.pumpType === 'line-pump') {
    lines.push({ p0: [bx, by, bz + 0.4], p1: hoseEnd, role: 'pump-hose' });
  } else {
    lines.push(
      { p0: pedestal, p1: knee, role: 'pump-boom' },
      { p0: knee, p1: elbow, role: 'pump-boom' },
      { p0: elbow, p1: boomTip, role: 'pump-boom' },
      { p0: boomTip, p1: hoseEnd, role: 'pump-hose' }
    );
  }

  return {
    capsules,
    capsulesFlat: packCapsules(capsules),
    lines,
    reachCircleCenter: [bx, by, bz],
    reachRadiusM: pump.horizontalReachM,
    minRadiusM: pump.minReachM,
    anchorPoint: [bx, by, pedestal[2] + 2.5]
  };
}

/**
 * Pure-TS fallback narrow-phase swept OBB-vs-AABB test used only when `KernelPort.detectSweptCollisions`
 * is not provided (e.g., lightweight unit-test mock kernels). Real runtime uses the Rust/WASM engine.
 */
export function fallbackTestSweptBoxVsBox(
  movingBox: Aabb6,
  obstacleBox: Aabb6,
  poses: readonly RigidPose[],
  clearanceM: number
): { kind: 'hard' | 'soft'; t: number; penetrationM: number; gapM: number; point: Vec3Tuple } | null {
  let firstSoft: { kind: 'soft'; t: number; penetrationM: number; gapM: number; point: Vec3Tuple } | null = null;
  for (const pose of poses) {
    const corners = transformBoxCorners(movingBox, pose.matrix);
    const poseBox = aabbOfPoints(corners);
    if (!aabbOverlaps(poseBox, obstacleBox, clearanceM)) continue;

    // Exact SAT separating-axis check between oriented box `movingBox * matrix` and world AABB `obstacleBox`.
    const sat = obbVsAabbDistance(movingBox, pose.matrix, obstacleBox);
    if (sat.penetration > 1e-4) {
      return {
        kind: 'hard',
        t: pose.t,
        penetrationM: sat.penetration,
        gapM: 0,
        point: sat.point
      };
    }
    if (!firstSoft && clearanceM > 0 && sat.gap < clearanceM) {
      firstSoft = {
        kind: 'soft',
        t: pose.t,
        penetrationM: 0,
        gapM: sat.gap,
        point: sat.point
      };
    }
  }
  return firstSoft;
}

function obbVsAabbDistance(
  localBox: Aabb6,
  m: Mat4Cols,
  aabb: Aabb6
): { penetration: number; gap: number; point: Vec3Tuple } {
  const cLocal = boxCenter(localBox);
  const cA = transformPoint(m, cLocal);
  const eA: Vec3Tuple = [
    (localBox[3] - localBox[0]) * 0.5,
    (localBox[4] - localBox[1]) * 0.5,
    (localBox[5] - localBox[2]) * 0.5
  ];
  const axesA: Vec3Tuple[] = [
    [m[0], m[1], m[2]],
    [m[4], m[5], m[6]],
    [m[8], m[9], m[10]]
  ];
  const cB = boxCenter(aabb);
  const eB: Vec3Tuple = [
    (aabb[3] - aabb[0]) * 0.5,
    (aabb[4] - aabb[1]) * 0.5,
    (aabb[5] - aabb[2]) * 0.5
  ];
  const axesB: Vec3Tuple[] = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  const diff: Vec3Tuple = [cB[0] - cA[0], cB[1] - cA[1], cB[2] - cA[2]];

  const testAxes: Vec3Tuple[] = [...axesA, ...axesB];
  for (const a of axesA) {
    for (const b of axesB) {
      const cx = a[1] * b[2] - a[2] * b[1];
      const cy = a[2] * b[0] - a[0] * b[2];
      const cz = a[0] * b[1] - a[1] * b[0];
      const len = Math.hypot(cx, cy, cz);
      if (len > 1e-6) testAxes.push([cx / len, cy / len, cz / len]);
    }
  }

  let minOverlap = Infinity;
  let maxGap = 0;

  for (const rawAxis of testAxes) {
    const len = Math.hypot(rawAxis[0], rawAxis[1], rawAxis[2]);
    if (len < 1e-9) continue;
    const ax = rawAxis[0] / len;
    const ay = rawAxis[1] / len;
    const az = rawAxis[2] / len;

    const projA =
      eA[0] * Math.abs(axesA[0][0] * ax + axesA[0][1] * ay + axesA[0][2] * az) +
      eA[1] * Math.abs(axesA[1][0] * ax + axesA[1][1] * ay + axesA[1][2] * az) +
      eA[2] * Math.abs(axesA[2][0] * ax + axesA[2][1] * ay + axesA[2][2] * az);
    const projB = eB[0] * Math.abs(ax) + eB[1] * Math.abs(ay) + eB[2] * Math.abs(az);
    const dist = Math.abs(diff[0] * ax + diff[1] * ay + diff[2] * az);
    const overlap = projA + projB - dist;
    if (overlap < 0) {
      maxGap = Math.max(maxGap, -overlap);
    }
    if (overlap < minOverlap) minOverlap = overlap;
  }

  const point: Vec3Tuple = [
    Math.max(aabb[0], Math.min(aabb[3], cA[0])),
    Math.max(aabb[1], Math.min(aabb[4], cA[1])),
    Math.max(aabb[2], Math.min(aabb[5], cA[2]))
  ];
  if (minOverlap > 0) {
    return { penetration: minOverlap, gap: 0, point };
  }
  return { penetration: 0, gap: maxGap, point };
}

/** Pure-TS fallback capsule-vs-AABB distance check for mock kernels without WASM. */
export function fallbackTestCapsulesVsBox(
  capsules: readonly CapsuleSpec[],
  obstacleBox: Aabb6,
  clearanceM: number
): { segmentIndex: number; kind: 'hard' | 'soft'; penetrationM: number; gapM: number; point: Vec3Tuple } | null {
  for (let i = 0; i < capsules.length; i++) {
    const cap = capsules[i];
    let bestDist = Infinity;
    let bestPt: Vec3Tuple = cap.p0;
    const samples = 24;
    for (let s = 0; s <= samples; s++) {
      const f = s / samples;
      const px = cap.p0[0] + (cap.p1[0] - cap.p0[0]) * f;
      const py = cap.p0[1] + (cap.p1[1] - cap.p0[1]) * f;
      const pz = cap.p0[2] + (cap.p1[2] - cap.p0[2]) * f;
      const qx = Math.max(obstacleBox[0], Math.min(obstacleBox[3], px));
      const qy = Math.max(obstacleBox[1], Math.min(obstacleBox[4], py));
      const qz = Math.max(obstacleBox[2], Math.min(obstacleBox[5], pz));
      const d = Math.hypot(px - qx, py - qy, pz - qz);
      if (d < bestDist) {
        bestDist = d;
        bestPt = [qx, qy, qz];
      }
    }
    if (bestDist < cap.radius - 1e-4) {
      return {
        segmentIndex: i,
        kind: 'hard',
        penetrationM: cap.radius - bestDist,
        gapM: 0,
        point: bestPt
      };
    }
    if (clearanceM > 0 && bestDist < cap.radius + clearanceM) {
      return {
        segmentIndex: i,
        kind: 'soft',
        penetrationM: 0,
        gapM: Math.max(0, bestDist - cap.radius),
        point: bestPt
      };
    }
  }
  return null;
}
