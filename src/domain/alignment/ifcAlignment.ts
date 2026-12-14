import type { IfcAlignmentData, IfcAlignmentVerticalData } from '../kernel/KernelPort';
import type { CoordinateReference } from '../models/ModelRecord';
import {
  applyAffine2DPoint,
  applyAffine2DUnitVector,
  computeSegmentBounds,
  emptyBounds,
  evaluateVerticalProfile,
  extractAffine2DFromLocalToMap,
  integrateClothoidLocal,
  type Affine2D,
  type AlignmentSegment,
  type AlignmentWarning,
  type CurveSegment,
  type HorizontalAlignment,
  type LineSegment,
  type SpiralSegment,
  type TurnDirection,
  type Vec2,
  type VerticalProfile,
  type VerticalProfileSegment,
  type VerticalProfileVertex
} from './landXml';

export interface IfcAlignmentConversionResult {
  alignments: HorizontalAlignment[];
  /** Matching IFC `IfcAlignment` expressId for each entry in `alignments`. */
  expressIds: number[];
  warnings: AlignmentWarning[];
}

function mapVerticalKind(
  rawKind: string,
  g0: number,
  g1: number
): VerticalProfileSegment['kind'] {
  switch (rawKind.trim().toUpperCase()) {
    case 'CONSTANTGRADIENT':
      return 'constantGradient';
    case 'PARABOLICARC':
      return 'parabolicArc';
    case 'CIRCULARARC':
      return 'circularArc';
    case 'CLOTHOID':
      return 'clothoid';
    default:
      return Math.abs(g1 - g0) > 1e-12 ? 'parabolicArc' : 'constantGradient';
  }
}

function convertVerticalProfile(
  rawProfile: IfcAlignmentVerticalData,
  index: number,
  staStartOffset: number,
  horizScale: number,
  scaleZ: number,
  shiftZ: number
): VerticalProfile | null {
  const gradeScale = horizScale > 1e-12 ? scaleZ / horizScale : 1;
  const segments: VerticalProfileSegment[] = [];

  for (const s of rawProfile.segments) {
    const length = s.horizontalLength * horizScale;
    if (!Number.isFinite(length) || length <= 1e-9) continue;
    const staStart = staStartOffset + s.startDistAlong * horizScale;
    const staEnd = staStart + length;
    const startHeight = scaleZ * s.startHeight + shiftZ;
    const startGradient = s.startGradient * gradeScale;
    const endGradient = s.endGradient * gradeScale;
    if (
      !Number.isFinite(staStart) ||
      !Number.isFinite(startHeight) ||
      !Number.isFinite(startGradient) ||
      !Number.isFinite(endGradient)
    ) {
      continue;
    }
    const radius =
      s.radiusOfCurvature !== undefined && Number.isFinite(s.radiusOfCurvature)
        ? s.radiusOfCurvature * horizScale
        : undefined;
    segments.push({
      kind: mapVerticalKind(s.kind, startGradient, endGradient),
      staStart,
      staEnd,
      length,
      startHeight,
      startGradient,
      endGradient,
      ...(radius !== undefined ? { radius } : {})
    });
  }

  if (segments.length === 0) return null;
  segments.sort((a, b) => a.staStart - b.staStart);

  const profile: VerticalProfile = {
    name: rawProfile.name?.trim() || `Profile_${index + 1}`,
    desc: rawProfile.description?.trim() || undefined,
    staStart: segments[0].staStart,
    staEnd: segments[segments.length - 1].staEnd,
    minElevation: Infinity,
    maxElevation: -Infinity,
    vertices: [],
    segments
  };

  let minElevation = Infinity;
  let maxElevation = -Infinity;
  const recordZ = (z: number) => {
    if (!Number.isFinite(z)) return;
    if (z < minElevation) minElevation = z;
    if (z > maxElevation) maxElevation = z;
  };

  const vertices: VerticalProfileVertex[] = [];
  for (const seg of segments) {
    const evStart = evaluateVerticalProfile(profile, seg.staStart);
    const evEnd = evaluateVerticalProfile(profile, seg.staEnd);
    recordZ(evStart.elevation);
    recordZ(evEnd.elevation);

    // Check interior crest/sag extremum where longitudinal grade crosses 0.
    const dg = seg.endGradient - seg.startGradient;
    if (seg.kind !== 'constantGradient' && Math.abs(dg) > 1e-12) {
      const xExt = (-seg.startGradient * seg.length) / dg;
      if (xExt > 0 && xExt < seg.length) {
        recordZ(evaluateVerticalProfile(profile, seg.staStart + xExt).elevation);
      }
    }

    const vKind: VerticalProfileVertex['kind'] =
      seg.kind === 'parabolicArc' || seg.kind === 'clothoid'
        ? 'paraCurve'
        : seg.kind === 'circularArc'
          ? 'circCurve'
          : 'pvi';
    vertices.push({
      kind: vKind,
      station: seg.staStart,
      elevation: evStart.elevation,
      curveLength: seg.kind === 'constantGradient' ? 0 : seg.length,
      ...(seg.radius !== undefined ? { radius: Math.abs(seg.radius) } : {})
    });
  }

  const last = segments[segments.length - 1];
  const lastEnd = evaluateVerticalProfile(profile, last.staEnd);
  vertices.push({
    kind: 'pvi',
    station: last.staEnd,
    elevation: lastEnd.elevation,
    curveLength: 0
  });

  if (!Number.isFinite(minElevation) || !Number.isFinite(maxElevation)) {
    minElevation = 0;
    maxElevation = 0;
  }

  profile.minElevation = minElevation;
  profile.maxElevation = maxElevation;
  profile.vertices = vertices;
  return profile;
}

function makeLineSegment(
  staStart: number,
  start: Vec2,
  theta0: number,
  length: number
): LineSegment {
  const tangent: Vec2 = [Math.cos(theta0), Math.sin(theta0)];
  const end: Vec2 = [start[0] + tangent[0] * length, start[1] + tangent[1] * length];
  return {
    kind: 'line',
    staStart,
    staEnd: staStart + length,
    length,
    start,
    end,
    tangent
  };
}

/**
 * Converts IFC 4.3 `IfcAlignment` records extracted by the Rust kernel into the viewer's unified
 * `HorizontalAlignment` representation so cross-section cutting, batch DXF/SVG, developed
 * elevations, 3D overlays, GIS polylines, clash PK projection, selection sets, and QTO/4D PK bins
 * work identically for IFC alignments and LandXML files.
 *
 * When `coordinateReference.localToMap` is available, coordinates are lifted to map space so the
 * alignment matches the map-space convention shared by LandXML, GIS, and multi-model federated
 * bindings (`bindAlignmentToModel` then maps cleanly back to any model's local frame).
 */
export function convertIfcAlignments(
  rawAlignments: readonly IfcAlignmentData[],
  coordinateReference?: CoordinateReference
): IfcAlignmentConversionResult {
  const warnings: AlignmentWarning[] = [];
  const alignments: HorizontalAlignment[] = [];
  const expressIds: number[] = [];

  let localToMap2D: Affine2D | null = null;
  let horizScale = 1;
  let scaleZ = 1;
  let shiftZ = 0;

  if (coordinateReference?.localToMap) {
    const rawMat = coordinateReference.localToMap;
    const fwd = extractAffine2DFromLocalToMap(rawMat);
    if (fwd) {
      const s = Math.hypot(fwd.a00, fwd.a10);
      if (Number.isFinite(s) && s > 1e-12) {
        localToMap2D = fwd;
        horizScale = s;
      }
    }
    if (rawMat.length === 16 && Number.isFinite(rawMat[10]) && Number.isFinite(rawMat[14])) {
      scaleZ = rawMat[10] !== 0 ? rawMat[10] : 1;
      shiftZ = rawMat[14];
    }
  }

  const toMapPoint = (p: Vec2): Vec2 => (localToMap2D ? applyAffine2DPoint(localToMap2D, p) : [p[0], p[1]]);
  const toMapAngle = (theta: number): number => {
    if (!localToMap2D) return theta;
    const dir = applyAffine2DUnitVector(localToMap2D, [Math.cos(theta), Math.sin(theta)]);
    return Math.atan2(dir[1], dir[0]);
  };

  for (const raw of rawAlignments) {
    const name = raw.name.trim() || `Alignment #${raw.expressId}`;
    const desc = raw.description?.trim() || undefined;
    const staStart = Number.isFinite(raw.staStart) ? raw.staStart : 0;

    const segments: AlignmentSegment[] = [];
    const bounds = emptyBounds();
    let cursorSta = staStart;

    for (const hSeg of raw.horizontalSegments) {
      const length = hSeg.length * horizScale;
      if (!Number.isFinite(length) || length <= 1e-9) continue;
      if (!Number.isFinite(hSeg.start[0]) || !Number.isFinite(hSeg.start[1]) || !Number.isFinite(hSeg.startDirection)) {
        warnings.push({
          code: 'skipped-segment',
          alignmentName: name,
          message: `Malformed IFC horizontal segment (${hSeg.kind}) skipped`
        });
        continue;
      }

      const start = toMapPoint(hSeg.start);
      const theta0 = toMapAngle(hSeg.startDirection);
      const kind = hSeg.kind.trim().toUpperCase();
      let seg: AlignmentSegment;

      if (kind === 'LINE') {
        seg = makeLineSegment(cursorSta, start, theta0, length);
      } else if (kind === 'CIRCULARARC') {
        const rawR = Math.abs(hSeg.startRadius) > 1e-9 ? hSeg.startRadius : hSeg.endRadius;
        const signedR = rawR * horizScale;
        if (!Number.isFinite(signedR) || Math.abs(signedR) <= 1e-9) {
          seg = makeLineSegment(cursorSta, start, theta0, length);
        } else {
          const rot: TurnDirection = signedR > 0 ? 'ccw' : 'cw';
          const radius = Math.abs(signedR);
          const center: Vec2 = [
            start[0] - signedR * Math.sin(theta0),
            start[1] + signedR * Math.cos(theta0)
          ];
          const startAngle = Math.atan2(start[1] - center[1], start[0] - center[0]);
          const sweepAngle = rot === 'ccw' ? length / radius : -(length / radius);
          const endAngle = startAngle + sweepAngle;
          const end: Vec2 = [
            center[0] + radius * Math.cos(endAngle),
            center[1] + radius * Math.sin(endAngle)
          ];
          const curve: CurveSegment = {
            kind: 'curve',
            staStart: cursorSta,
            staEnd: cursorSta + length,
            length,
            rot,
            radius,
            start,
            center,
            end,
            startAngle,
            sweepAngle
          };
          seg = curve;
        }
      } else {
        if (kind !== 'CLOTHOID') {
          warnings.push({
            code: 'unsupported-segment',
            alignmentName: name,
            message: `IFC transition curve ${kind} approximated as clothoid`
          });
        }
        const r0Signed = Math.abs(hSeg.startRadius) > 1e-9 ? hSeg.startRadius * horizScale : 0;
        const r1Signed = Math.abs(hSeg.endRadius) > 1e-9 ? hSeg.endRadius * horizScale : 0;
        const k0 = r0Signed !== 0 ? 1 / r0Signed : 0;
        const k1 = r1Signed !== 0 ? 1 / r1Signed : 0;
        if (Math.abs(k0) < 1e-12 && Math.abs(k1) < 1e-12) {
          seg = makeLineSegment(cursorSta, start, theta0, length);
        } else {
          const [lx, ly] = integrateClothoidLocal(k0, k1, length, length);
          const cos0 = Math.cos(theta0);
          const sin0 = Math.sin(theta0);
          const end: Vec2 = [
            start[0] + cos0 * lx - sin0 * ly,
            start[1] + sin0 * lx + cos0 * ly
          ];
          const rot: TurnDirection = k0 + k1 >= 0 ? 'ccw' : 'cw';
          const dk = Math.abs(k1 - k0);
          const constant = dk > 1e-12 ? Math.sqrt(length / dk) : undefined;
          const spiral: SpiralSegment = {
            kind: 'spiral',
            staStart: cursorSta,
            staEnd: cursorSta + length,
            length,
            rot,
            spiType: kind.toLowerCase(),
            radiusStart: r0Signed !== 0 ? Math.abs(r0Signed) : Infinity,
            radiusEnd: r1Signed !== 0 ? Math.abs(r1Signed) : Infinity,
            k0,
            k1,
            ...(constant !== undefined ? { constant } : {}),
            start,
            end,
            theta0
          };
          seg = spiral;
        }
      }

      segments.push(seg);
      computeSegmentBounds(seg, bounds);
      cursorSta = seg.staEnd;
    }

    if (segments.length === 0) continue;

    const totalLength = segments.reduce((sum, s) => sum + s.length, 0);
    const profiles: VerticalProfile[] = [];
    raw.verticalProfiles.forEach((vp, idx) => {
      const converted = convertVerticalProfile(vp, idx, staStart, horizScale, scaleZ, shiftZ);
      if (converted) profiles.push(converted);
    });

    alignments.push({
      name,
      desc,
      staStart,
      staEnd: cursorSta,
      length: totalLength,
      segments,
      bounds2D: bounds,
      ...(profiles.length > 0 ? { profile: profiles[0], profiles } : {})
    });
    expressIds.push(raw.expressId);
  }

  return { alignments, expressIds, warnings };
}
