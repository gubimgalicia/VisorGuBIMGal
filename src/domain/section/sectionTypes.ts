/** A section of the 3D view: off, an axis plane, a box or a picked face. */

export type SectionAxis = 'x' | 'y' | 'z';

export type AxisValues = Record<SectionAxis, number>;

export interface FaceSection {
  /** Picked point on the face, absolute model coordinates in metres. */
  origin: [number, number, number];
  /** Unit normal pointing into the cut (look direction when `flip` is false). */
  normal: [number, number, number];
  /** Displacement in metres from `origin` along `normal`. */
  offset: number;
}

/**
 * The section the user set. A value left null follows the models: the plane sits in the middle
 * of the axis, the box spans everything.
 */
export interface SectionState {
  mode: 'off' | 'plane' | 'box' | 'face';
  axis: SectionAxis;
  /** Plane position along the axis, absolute model coordinates in metres. */
  position: number | null;
  /** False keeps what lies below the plane on its axis, true what lies above. */
  flip: boolean;
  boxMin: AxisValues | null;
  boxMax: AxisValues | null;
  face?: FaceSection | null;
}
