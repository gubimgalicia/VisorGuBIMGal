import { angleAt, distanceBetween, polygonArea, type Vec3 } from '../../domain/measure/geometry';
import type { ElementRef } from '../../domain/models/ModelRecord';
import { formatFixed, formatLength, t } from '../i18n';

export type MeasureKind = 'distance' | 'height' | 'area' | 'angle' | 'coordinate' | 'chain';

export function getMeasureKinds(): readonly { kind: MeasureKind; label: string; hint: string }[] {
  return [
    { kind: 'distance', label: t('measure.kinds.distanceLabel'), hint: t('measure.kinds.distanceHint') },
    { kind: 'height', label: t('measure.kinds.heightLabel'), hint: t('measure.kinds.heightHint') },
    { kind: 'area', label: t('measure.kinds.areaLabel'), hint: t('measure.kinds.areaHint') },
    { kind: 'angle', label: t('measure.kinds.angleLabel'), hint: t('measure.kinds.angleHint') },
    { kind: 'coordinate', label: t('measure.kinds.coordinateLabel'), hint: t('measure.kinds.coordinateHint') },
    { kind: 'chain', label: t('measure.kinds.chainLabel'), hint: t('measure.kinds.chainHint') }
  ];
}

/** Where a point came from: what it snapped to, on which element. */
export interface PointSource {
  /** `chain`: a corner of a line of edges. */
  snap: 'vertex' | 'edge' | 'surface' | 'chain';
  ref: ElementRef | null;
}

/** Points in absolute model coordinates, in the order they were marked. */
export interface Measurement {
  id: number;
  kind: MeasureKind;
  points: Vec3[];
  /** One per point, for coordinates and chains: what each point is on. */
  sources?: PointSource[];
  /** A chain that came back to its first point. */
  closed?: boolean;
  /** A chain cut short at its most points. */
  truncated?: boolean;
}

/**
 * Points that complete a measurement; an area takes as many as the user marks, and a chain is
 * made whole from one click (`chainMeasurement`).
 */
const POINTS: Record<MeasureKind, number | null> = {
  distance: 2,
  height: 2,
  area: null,
  angle: 3,
  coordinate: 1,
  chain: null
};

/** Kinds whose points are coordinates to read and export, not a figure. */
export function isCoordinateKind(kind: MeasureKind): boolean {
  return kind === 'coordinate' || kind === 'chain';
}

export function startMeasurement(kind: MeasureKind, id: number): Measurement {
  return { id, kind, points: [] };
}

/** Adds a point: the measurement is `done` once it has its points, else still the `draft`. */
export function addPoint(
  draft: Measurement,
  point: Vec3
): { draft: Measurement | null; done: Measurement | null } {
  const next = { ...draft, points: [...draft.points, point] };
  return next.points.length === POINTS[draft.kind] ? { draft: null, done: next } : { draft: next, done: null };
}

/** Adds a point with what it is on; for coordinates, which take one point. */
export function addSourcedPoint(
  draft: Measurement,
  point: Vec3,
  source: PointSource
): { draft: Measurement | null; done: Measurement | null } {
  return addPoint({ ...draft, sources: [...(draft.sources ?? []), source] }, point);
}

/** Length of a chain along its points, back to the first when it is closed. */
export function chainLength(measurement: Measurement): number {
  const p = measurement.points;
  let total = 0;
  for (let i = 1; i < p.length; i++) total += distanceBetween(p[i - 1], p[i]).length;
  if (measurement.closed && p.length > 2) total += distanceBetween(p[p.length - 1], p[0]).length;
  return total;
}

/** A point's coordinates as the viewer shows them: metres to the millimetre. */
export function coordinateText(point: Vec3): { x: string; y: string; z: string } {
  return { x: formatFixed(point[0], 3), y: formatFixed(point[1], 3), z: formatFixed(point[2], 3) };
}

export function canClose(draft: Measurement): boolean {
  return draft.kind === 'area' && draft.points.length >= 3;
}

export function closeArea(draft: Measurement): Measurement | null {
  return canClose(draft) ? { ...draft, points: [...draft.points] } : null;
}

const metres = (value: number) => formatLength(value, 3);
const signed = (value: number) => formatLength(value, 3, { signed: true });

/** What the measurement reads, and the figures behind it. Empty while points are missing. */
export function measurementText(measurement: Measurement): { value: string; detail: string } {
  const [a, b, c] = measurement.points;
  switch (measurement.kind) {
    case 'distance': {
      if (!b) return { value: '', detail: '' };
      const d = distanceBetween(a, b);
      return {
        value: metres(d.length),
        detail: t('measure.detailDistance', {
          dx: signed(d.dx),
          dy: signed(d.dy),
          dz: signed(d.dz),
          horizontal: metres(d.horizontal)
        })
      };
    }
    case 'height': {
      if (!b) return { value: '', detail: '' };
      const d = distanceBetween(a, b);
      return {
        value: signed(d.dz),
        detail: t('measure.detailHeight', {
          horizontal: metres(d.horizontal),
          length: metres(d.length)
        })
      };
    }
    case 'area': {
      const area = polygonArea(measurement.points);
      if (!area) return { value: '', detail: '' };
      return {
        value: t('measure.squareMetresValue', { value: formatFixed(area.area, 3) }),
        detail: t('measure.detailArea', { perimeter: metres(area.perimeter) })
      };
    }
    case 'coordinate': {
      if (!a) return { value: '', detail: '' };
      const { x, y, z } = coordinateText(a);
      const snap = measurement.sources?.[0]?.snap ?? 'surface';
      return {
        value: t('measure.coordinateValue', { x, y, z }),
        detail: t(`measure.snapKinds.${snap}`)
      };
    }
    case 'chain': {
      if (measurement.points.length < 2) return { value: '', detail: '' };
      const count = measurement.points.length;
      return {
        value: t('measure.chainValue', { length: metres(chainLength(measurement)), count }),
        detail: [
          t('measure.chainDetail', {
            from: Object.values(coordinateText(measurement.points[0])).join(' '),
            to: Object.values(coordinateText(measurement.points[count - 1])).join(' ')
          }),
          measurement.closed ? t('measure.chainClosed') : '',
          measurement.truncated ? t('measure.chainTruncated') : ''
        ]
          .filter(Boolean)
          .join(' · ')
      };
    }
    case 'angle': {
      const angle = c ? angleAt(a, b, c) : null;
      if (angle === null) return { value: '', detail: '' };
      return {
        value: t('measure.degreesValue', { value: formatFixed(angle, 1) }),
        detail: t('measure.detailAngle', { supplementary: formatFixed(180 - angle, 1) })
      };
    }
  }
}
