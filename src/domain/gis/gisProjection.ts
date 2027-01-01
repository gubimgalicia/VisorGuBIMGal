import {
  applyAffine2DPoint,
  extractAffine2DFromLocalToMap,
  invertAffine2D,
  type Affine2D
} from '../alignment/landXml';
import { latLngToMap, mapToLatLng } from '../coordinates/Coordinates';
import type { ModelBounds, ModelRecord } from '../models/ModelRecord';

/** Display mode for georeferenced BIM models on the GIS map (G1). */
export type GisOverlayMode = 'marker' | 'contours' | 'zenithal' | 'both';

export interface GisOrthoCaptureSpec {
  target: readonly [number, number, number];
  halfWidthM: number;
  halfHeightM: number;
  /** Camera azimuth (rad) so screen-up aligns with true geographic North (WGS84). */
  azimuthRad: number;
  width: number;
  height: number;
}

export interface ModelGeoFrame {
  modelId: string;
  fileName: string;
  crsId: string;
  localToMap2D: Affine2D;
  mapToLocal2D: Affine2D;
  /** Exact 4-corner footprint quad of the local XY bounding box in WGS84 `[lat, lng]`. */
  footprintQuad: [number, number][];
  /** Axis-aligned WGS84 envelope `[[southLat, westLng], [northLat, eastLng]]` for raster overlays. */
  geoBounds: [[number, number], [number, number]];
  /** Plan cut elevation in map-space Z above the top of the model. */
  planCutMapZ: number;
  /** Parameters to render a North-oriented transparent orthographic top-down view. */
  orthoCapture: GisOrthoCaptureSpec;
}

export interface MapSegment2D {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

export interface GisContourResult {
  modelId: string;
  fileName: string;
  /** Vector plan polylines in WGS84 `[lat, lng][]`. */
  polylines: [number, number][][];
  /** Outer hull or exact bounding quad in WGS84 `[lat, lng][]`. */
  footprintPolygon: [number, number][];
}

const MAX_ORTHO_PX = 1024;
const MIN_ORTHO_PX = 64;
const GEO_PADDING_FRACTION = 0.03;

function localZToMapZ(localToMap: readonly number[], x: number, y: number, z: number): number {
  if (localToMap.length !== 16) return z;
  return localToMap[2] * x + localToMap[6] * y + localToMap[10] * z + localToMap[14];
}

/**
 * Builds the exact georeferenced frame for a model with `IfcMapConversion` (`crsId` + `localToMap`)
 * and valid 3D bounds. Returns `null` when the model is not georeferenced or lacks bounds.
 */
export function computeModelGeoFrame(
  model: Pick<ModelRecord, 'id' | 'fileName' | 'bounds' | 'coordinateReference'>
): ModelGeoFrame | null {
  const crsId = model.coordinateReference?.crsId;
  const rawMat = model.coordinateReference?.localToMap;
  const bounds: ModelBounds | undefined = model.bounds;
  if (!crsId || !rawMat || !bounds) return null;

  const localToMap2D = extractAffine2DFromLocalToMap(rawMat);
  if (!localToMap2D) return null;
  const mapToLocal2D = invertAffine2D(localToMap2D);
  if (!mapToLocal2D) return null;

  const { min, max } = bounds;
  if (
    ![min.x, min.y, min.z, max.x, max.y, max.z].every(Number.isFinite) ||
    max.x < min.x ||
    max.y < min.y
  ) {
    return null;
  }

  // Exact 4 corners of the local XY footprint -> map space -> WGS84.
  const localCorners: [number, number][] = [
    [min.x, min.y],
    [max.x, min.y],
    [max.x, max.y],
    [min.x, max.y]
  ];
  const footprintQuad: [number, number][] = [];
  let southLat = Infinity;
  let northLat = -Infinity;
  let westLng = Infinity;
  let eastLng = -Infinity;

  for (const [lx, ly] of localCorners) {
    const [e, n] = applyAffine2DPoint(localToMap2D, [lx, ly]);
    const ll = mapToLatLng(crsId, e, n);
    if (!ll) return null;
    footprintQuad.push(ll);
    if (ll[0] < southLat) southLat = ll[0];
    if (ll[0] > northLat) northLat = ll[0];
    if (ll[1] < westLng) westLng = ll[1];
    if (ll[1] > eastLng) eastLng = ll[1];
  }

  // Add a small geographic margin so strokes and roofs never clip at the raster border.
  const latSpan = Math.max(1e-7, northLat - southLat);
  const lngSpan = Math.max(1e-7, eastLng - westLng);
  const padLat = latSpan * GEO_PADDING_FRACTION;
  const padLng = lngSpan * GEO_PADDING_FRACTION;
  southLat -= padLat;
  northLat += padLat;
  westLng -= padLng;
  eastLng += padLng;

  const midLat = (southLat + northLat) * 0.5;
  const midLng = (westLng + eastLng) * 0.5;

  // Map the exact WGS84 rectangle center and East/North edge midpoints back into local model space.
  // This automatically accounts for both IfcMapConversion rotation AND UTM meridian convergence!
  const centerMap = latLngToMap(crsId, midLat, midLng);
  const eastEdgeMap = latLngToMap(crsId, midLat, eastLng);
  const westEdgeMap = latLngToMap(crsId, midLat, westLng);
  const northEdgeMap = latLngToMap(crsId, northLat, midLng);
  const southEdgeMap = latLngToMap(crsId, southLat, midLng);
  if (!centerMap || !eastEdgeMap || !westEdgeMap || !northEdgeMap || !southEdgeMap) return null;

  const centerLocal = applyAffine2DPoint(mapToLocal2D, centerMap);
  const eastLocal = applyAffine2DPoint(mapToLocal2D, eastEdgeMap);
  const westLocal = applyAffine2DPoint(mapToLocal2D, westEdgeMap);
  const northLocal = applyAffine2DPoint(mapToLocal2D, northEdgeMap);
  const southLocal = applyAffine2DPoint(mapToLocal2D, southEdgeMap);

  const eastDx = eastLocal[0] - westLocal[0];
  const eastDy = eastLocal[1] - westLocal[1];
  const northDx = northLocal[0] - southLocal[0];
  const northDy = northLocal[1] - southLocal[1];

  const halfWidthM = Math.max(0.25, Math.hypot(eastDx, eastDy) * 0.5);
  const halfHeightM = Math.max(0.25, Math.hypot(northDx, northDy) * 0.5);

  // In Camera.ts at elevation = +PI/2:
  //   right = [-sin(azimuth), cos(azimuth), 0]
  //   up    = [-cos(azimuth), -sin(azimuth), 0]
  // We want `right` to align with normalized (eastDx, eastDy):
  //   -sin(az) = cos(alpha), cos(az) = sin(alpha)  =>  az = alpha - PI/2
  const eastAngle = Math.atan2(eastDy, eastDx);
  const azimuthRad = eastAngle - Math.PI / 2;

  // Pixel aspect matches the map-projected WGS84 rectangle aspect (in Web Mercator / metres).
  const aspect = halfWidthM / halfHeightM;
  let width: number;
  let height: number;
  if (aspect >= 1) {
    width = MAX_ORTHO_PX;
    height = Math.max(MIN_ORTHO_PX, Math.round(MAX_ORTHO_PX / aspect));
  } else {
    height = MAX_ORTHO_PX;
    width = Math.max(MIN_ORTHO_PX, Math.round(MAX_ORTHO_PX * aspect));
  }

  let maxMapZ = -Infinity;
  for (const [lx, ly] of localCorners) {
    maxMapZ = Math.max(
      maxMapZ,
      localZToMapZ(rawMat, lx, ly, min.z),
      localZToMapZ(rawMat, lx, ly, max.z)
    );
  }
  const planCutMapZ = (Number.isFinite(maxMapZ) ? maxMapZ : max.z) + 1.0;

  return {
    modelId: model.id,
    fileName: model.fileName,
    crsId,
    localToMap2D,
    mapToLocal2D,
    footprintQuad,
    geoBounds: [
      [southLat, westLng],
      [northLat, eastLng]
    ],
    planCutMapZ,
    orthoCapture: {
      target: [centerLocal[0], centerLocal[1], (min.z + max.z) * 0.5],
      halfWidthM,
      halfHeightM,
      azimuthRad,
      width,
      height
    }
  };
}

/**
 * Parses `LINE` entities from an ASCII DXF R12 buffer (as exported by `cad-slicer` in map frame).
 * Returns unshifted `(Easting, Northing)` segments in metres.
 */
export function parseDxfPlanLines(dxfBytes: Uint8Array | string): MapSegment2D[] {
  const text = typeof dxfBytes === 'string' ? dxfBytes : new TextDecoder('latin1').decode(dxfBytes);
  const lines = text.split(/\r?\n/);
  const out: MapSegment2D[] = [];

  let inEntities = false;
  let inLine = false;
  let ax = NaN;
  let ay = NaN;
  let bx = NaN;
  let by = NaN;

  const flush = () => {
    if (
      inLine &&
      Number.isFinite(ax) &&
      Number.isFinite(ay) &&
      Number.isFinite(bx) &&
      Number.isFinite(by)
    ) {
      if (ax !== bx || ay !== by) {
        out.push({ ax, ay, bx, by });
      }
    }
    inLine = false;
    ax = NaN;
    ay = NaN;
    bx = NaN;
    by = NaN;
  };

  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = lines[i].trim();
    const val = lines[i + 1].trim();
    if (code === '2' && val === 'ENTITIES') {
      inEntities = true;
      continue;
    }
    if (!inEntities) continue;
    if (code === '0') {
      flush();
      if (val === 'ENDSEC' || val === 'EOF') {
        inEntities = false;
        break;
      }
      if (val === 'LINE') {
        inLine = true;
      }
      continue;
    }
    if (!inLine) continue;
    if (code === '10') ax = Number(val);
    else if (code === '20') ay = Number(val);
    else if (code === '11') bx = Number(val);
    else if (code === '21') by = Number(val);
  }
  flush();
  return out;
}

/**
 * Chains unordered 2D line segments that share endpoints (within `weldTolM`) into longer polylines.
 */
export function chainMapSegments(
  segments: readonly MapSegment2D[],
  options: { minLengthM?: number; weldTolM?: number } = {}
): [number, number][][] {
  const minLengthM = options.minLengthM ?? 0.02;
  const weldTolM = options.weldTolM ?? 0.01;

  // Filter degenerate micro-segments, smaller than a pixel at any zoom.
  const filtered = segments.filter((s) => Math.hypot(s.bx - s.ax, s.by - s.ay) >= minLengthM);
  if (filtered.length === 0) return [];

  const invTol = 1 / Math.max(1e-6, weldTolM);
  const keyOf = (x: number, y: number) => `${Math.round(x * invTol)},${Math.round(y * invTol)}`;

  const adj = new Map<string, number[]>();
  const addAdj = (k: string, idx: number) => {
    let list = adj.get(k);
    if (!list) {
      list = [];
      adj.set(k, list);
    }
    list.push(idx);
  };
  for (let i = 0; i < filtered.length; i++) {
    const s = filtered[i];
    addAdj(keyOf(s.ax, s.ay), i);
    addAdj(keyOf(s.bx, s.by), i);
  }

  const used = new Uint8Array(filtered.length);
  const polylines: [number, number][][] = [];

  const extendFrom = (pts: [number, number][], atEnd: boolean) => {
    for (;;) {
      const tip = atEnd ? pts[pts.length - 1] : pts[0];
      const candidates = adj.get(keyOf(tip[0], tip[1]));
      if (!candidates) break;
      let nextIdx = -1;
      for (const idx of candidates) {
        if (!used[idx]) {
          nextIdx = idx;
          break;
        }
      }
      if (nextIdx < 0) break;
      used[nextIdx] = 1;
      const seg = filtered[nextIdx];
      const dA = Math.hypot(seg.ax - tip[0], seg.ay - tip[1]);
      const dB = Math.hypot(seg.bx - tip[0], seg.by - tip[1]);
      const nextPt: [number, number] = dA <= dB ? [seg.bx, seg.by] : [seg.ax, seg.ay];
      if (atEnd) pts.push(nextPt);
      else pts.unshift(nextPt);
    }
  };

  for (let i = 0; i < filtered.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const s = filtered[i];
    const pts: [number, number][] = [
      [s.ax, s.ay],
      [s.bx, s.by]
    ];
    extendFrom(pts, true);
    extendFrom(pts, false);
    polylines.push(pts);
  }

  return polylines;
}

/** Points of a model painted at once. With several times more, every move of the map takes seconds. */
export const MAX_PAINTED_POINTS = 60_000;

/**
 * The largest lines in view, up to `maxPoints`, and whether all of them fit. Zooming in leaves fewer
 * lines in view, so that every line can be seen.
 */
export function linesToPaint<T extends { x: number; y: number }>(
  parts: T[][],
  maxPoints: number
): { parts: T[][]; complete: boolean } {
  if (parts.reduce((sum, part) => sum + part.length, 0) <= maxPoints) return { parts, complete: true };
  const sized = parts.map((part) => {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { x, y } of part) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { part, size: maxX - minX + maxY - minY };
  });
  sized.sort((a, b) => b.size - a.size);
  const kept: T[][] = [];
  let points = 0;
  for (const { part } of sized) {
    points += part.length;
    if (points > maxPoints && kept.length > 0) break;
    kept.push(part);
  }
  return { parts: kept, complete: false };
}

/** Monotone-chain 2D convex hull over `[x, y]` points (returns counter-clockwise vertices). */
export function computeConvexHull2D(points: readonly [number, number][]): [number, number][] {
  if (points.length <= 2) return points.map((p) => [p[0], p[1]]);
  const sorted = [...points].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

/**
 * Projects chained map-space `(Easting, Northing)` polylines to WGS84 `[lat, lng]` polylines
 * and derives a tight convex-hull footprint polygon (falling back to `frame.footprintQuad`).
 */
export function projectPlanToGisContours(
  frame: ModelGeoFrame,
  mapPolylines: readonly (readonly [number, number][])[]
): GisContourResult {
  const polylines: [number, number][][] = [];
  const allMapPts: [number, number][] = [];

  for (const poly of mapPolylines) {
    const llPoly: [number, number][] = [];
    for (const [e, n] of poly) {
      const ll = mapToLatLng(frame.crsId, e, n);
      if (ll) {
        llPoly.push(ll);
        allMapPts.push([e, n]);
      }
    }
    if (llPoly.length >= 2) {
      polylines.push(llPoly);
    }
  }

  let footprintPolygon: [number, number][] = frame.footprintQuad;
  if (allMapPts.length >= 3) {
    const hullMap = computeConvexHull2D(allMapPts);
    const hullLatLng: [number, number][] = [];
    for (const [e, n] of hullMap) {
      const ll = mapToLatLng(frame.crsId, e, n);
      if (ll) hullLatLng.push(ll);
    }
    if (hullLatLng.length >= 3) {
      footprintPolygon = hullLatLng;
    }
  }

  return {
    modelId: frame.modelId,
    fileName: frame.fileName,
    polylines,
    footprintPolygon
  };
}
