import type {
  CoordinateReference,
  GeoreferenceSettings,
  ModelBounds,
  ModelGeoreference,
  PlacementStatus
} from '../models/ModelRecord';
import { mapToLatLng } from './Coordinates';

/**
 * Places each model in the scene by its own georeference: docs/17. The scene's coordinates are
 * those of the first model with a `localToMap`, so in them every placed model has that same one.
 */

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
/** Metres. Undoing a UTM translation leaves about 1e-9. */
const TRANSLATION_EPS = 1e-6;
const AXIS_EPS = 1e-9;
/** Takes in UTM grid factors, and leaves out unit errors. */
const SCALE_TOLERANCE = 1e-3;

/** Exact f64 inverse of a column-major 4x4 affine matrix (`bottom row = [0, 0, 0, 1]`). */
export function invertAffineMat4(m: readonly number[]): number[] | null {
  if (m.length !== 16) return null;
  const a00 = m[0], a10 = m[1], a20 = m[2];
  const a01 = m[4], a11 = m[5], a21 = m[6];
  const a02 = m[8], a12 = m[9], a22 = m[10];
  const tx = m[12], ty = m[13], tz = m[14];

  const c00 = a11 * a22 - a12 * a21;
  const c01 = -(a10 * a22 - a12 * a20);
  const c02 = a10 * a21 - a11 * a20;
  const det = a00 * c00 + a01 * c01 + a02 * c02;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-18) return null;

  const invDet = 1 / det;
  // Cofactor transpose / det
  const b00 = c00 * invDet;
  const b01 = -(a01 * a22 - a02 * a21) * invDet;
  const b02 = (a01 * a12 - a02 * a11) * invDet;
  const b10 = c01 * invDet;
  const b11 = (a00 * a22 - a02 * a20) * invDet;
  const b12 = -(a00 * a12 - a02 * a10) * invDet;
  const b20 = c02 * invDet;
  const b21 = -(a00 * a21 - a01 * a20) * invDet;
  const b22 = (a00 * a11 - a01 * a10) * invDet;

  const itx = -(b00 * tx + b01 * ty + b02 * tz);
  const ity = -(b10 * tx + b11 * ty + b12 * tz);
  const itz = -(b20 * tx + b21 * ty + b22 * tz);

  return [
    b00, b10, b20, 0,
    b01, b11, b21, 0,
    b02, b12, b22, 0,
    itx, ity, itz, 1
  ];
}

export function mulMat4(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16).fill(0);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3;
    out[col * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3;
    out[col * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3;
    out[col * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3;
  }
  return out;
}

/** A missing CRS never matches. A vertical datum only tells two apart when both declare one. */
export function sameCrs(a: CoordinateReference, b: CoordinateReference): boolean {
  if (a.verticalDatum && b.verticalDatum && a.verticalDatum !== b.verticalDatum) return false;
  if (a.crsId || b.crsId) return a.crsId === b.crsId;
  return a.crsName !== undefined && a.crsName === b.crsName;
}

export function isNoMove(m: readonly number[]): boolean {
  return m.every((value, at) => Math.abs(value - IDENTITY[at]) <= (at >= 12 ? TRANSLATION_EPS : AXIS_EPS));
}

/** The file's georeference with what the user added to it. */
export function effectiveOwnReference(
  file: CoordinateReference,
  settings: GeoreferenceSettings
): CoordinateReference {
  let own = file;
  if (settings.crsId && !file.crsId) {
    own = {
      ...own,
      crsId: settings.crsId,
      source: 'user-defined',
      confidence: 'user-supplied',
      localToMap: own.localToMap ?? IDENTITY
    };
  }
  if (settings.useSiteElevation && own.localToMap && file.siteElevation !== undefined) {
    const raised = [...own.localToMap];
    raised[14] += file.siteElevation;
    own = { ...own, localToMap: raised };
  }
  return own;
}

export interface ScenePlacement {
  status: PlacementStatus;
  /** What takes the model's scene coordinates to the map. */
  reference: CoordinateReference;
  /** What takes the file's own coordinates to the map, for its alignments. */
  ownReference: CoordinateReference;
  /** Own metres to scene metres, or null when they are the same. */
  placement: number[] | null;
}

/** Decides where a model goes, given the scene's reference if there is one yet. */
export function placeInScene(
  scene: CoordinateReference | undefined,
  own: CoordinateReference,
  enabled: boolean
): ScenePlacement {
  const stay = (status: PlacementStatus, reference = own): ScenePlacement => ({
    status,
    reference,
    ownReference: reference,
    placement: null
  });
  if (!enabled) {
    return stay('off', scene ?? { ...own, crsId: undefined, crsName: undefined, localToMap: undefined });
  }
  if (!own.localToMap || !invertAffineMat4(own.localToMap)) return stay('none');
  const toScene = scene?.localToMap && invertAffineMat4(scene.localToMap);
  if (!scene || !toScene) return stay('reference');
  if (!sameCrs(scene, own)) return stay('crs-mismatch');
  const placement = mulMat4(toScene, own.localToMap);
  const scales = [0, 4, 8].map((at) => Math.hypot(placement[at], placement[at + 1], placement[at + 2]));
  if (scales.some((scale) => !(Math.abs(scale - 1) <= SCALE_TOLERANCE))) return stay('scale-mismatch');
  const reference = { ...own, localToMap: scene.localToMap };
  return isNoMove(placement)
    ? { status: 'reference', reference, ownReference: reference, placement: null }
    : { status: 'placed', reference, ownReference: own, placement };
}

/** Whether a model in this state is drawn in the coordinates that the others are placed in. */
export const definesScene = (status: PlacementStatus): boolean => status === 'reference' || status === 'placed';

/** The centre of the model's box on the map, and the height of its underside. */
function onMap(reference: CoordinateReference, bounds: ModelBounds): { e: number; n: number; bottom: number } {
  const m = reference.localToMap ?? IDENTITY;
  const x = (bounds.min.x + bounds.max.x) / 2;
  const y = (bounds.min.y + bounds.max.y) / 2;
  const { z } = bounds.min;
  return {
    e: m[0] * x + m[4] * y + m[8] * z + m[12],
    n: m[1] * x + m[5] * y + m[9] * z + m[13],
    bottom: m[2] * x + m[6] * y + m[10] * z + m[14]
  };
}

/** UTM coordinates over the Iberian peninsula, the only ones whose CRS the app can offer. */
const looksLikeUtm = (e: number, n: number) => e > 1e5 && e < 9e5 && n > 3.9e6 && n < 4.9e6;

/** What the model's card says and asks about its georeference, once its box is known. */
export function describeGeoreference(
  file: CoordinateReference,
  settings: GeoreferenceSettings,
  { status, reference }: ScenePlacement,
  bounds: ModelBounds | undefined
): ModelGeoreference {
  if (!settings.enabled || !bounds) return { settings, status, asksCrs: false };
  const { e, n, bottom } = onMap(reference, bounds);
  const asksCrs = !file.crsId && looksLikeUtm(e, n);
  const elevation = file.siteElevation;
  const noHeight = Math.abs(file.localToMap?.[14] ?? 0) < 0.01;
  if (elevation === undefined || !reference.localToMap || !noHeight || Math.abs(elevation) < 1) {
    return { settings, status, asksCrs };
  }
  // A model already modelled at its altitude has its underside nearer to it than to zero.
  const ownBottom = bottom - (settings.useSiteElevation ? elevation : 0);
  const missing = Math.abs(ownBottom - elevation) > Math.abs(ownBottom);
  return { settings, status, asksCrs, ...(missing ? { siteElevation: elevation } : {}) };
}

/**
 * The map pin at the model's origin, or at the nearest point of its box: with UTM coordinates in
 * the geometry the origin is thousands of kilometres away.
 */
export function withPinAtModel(
  { reference, placement }: ScenePlacement,
  bounds: ModelBounds | undefined
): CoordinateReference {
  if (!reference.crsId || !reference.localToMap || !bounds) return reference;
  const x = Math.min(Math.max(placement?.[12] ?? 0, bounds.min.x), bounds.max.x);
  const y = Math.min(Math.max(placement?.[13] ?? 0, bounds.min.y), bounds.max.y);
  const at = { x, y, z: bounds.min.z };
  const { e, n } = onMap(reference, { min: at, max: at });
  const latLng = mapToLatLng(reference.crsId, e, n);
  return latLng ? { ...reference, latLng } : reference;
}
