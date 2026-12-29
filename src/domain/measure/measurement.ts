import type { ElementRef } from '../models/ModelRecord';
import type { Vec3 } from './geometry';

export type MeasureKind = 'distance' | 'height' | 'area' | 'angle' | 'coordinate' | 'chain';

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
