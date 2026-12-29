import { t } from '../../shared/i18n';
import { invertAffineMat4, isNoMove, mulMat4, sameCrs } from '../../domain/coordinates/scenePlacement';
import type { DrawingColouring, DrawingOptions } from '../../domain/drawings/DrawingTypes';
import type { CoordinateReference, ModelId } from '../../domain/models/ModelRecord';
import type { KernelDiagnostic } from '../../domain/kernel/KernelPort';

/** NaN on the wire means no depth was given, so a depth given as NaN must not look like that. */
function wireDepth(depth: number | undefined): number {
  if (depth === undefined) return Number.NaN;
  return Number.isNaN(depth) ? -1 : depth;
}

/** The flat numbers of `DrawingRequest::decode`. Models also get their `localToMap`. */
export function drawingRequest(options: DrawingOptions, localToMap?: readonly number[]): number[] {
  const { cut } = options;
  const flags =
    (options.includeHatching ? 1 : 0) |
    (options.includeSpaceLabels ? 2 : 0) |
    (options.includeDimensions ? 4 : 0);
  const tail = [
    wireDepth(cut.depth),
    options.includeProjection ? 1 : 0,
    flags,
    options.includeProjection && options.includeHiddenLines ? 1 : 0,
    ...(localToMap ?? [])
  ];
  if (cut.kind === 'developed') {
    const hasTransform = localToMap && localToMap.length === 16 ? 1 : 0;
    const flatSamples: number[] = [];
    for (const [s, x, y] of cut.samples) {
      flatSamples.push(s, x, y);
    }
    return [
      4,
      cut.startPk,
      cut.endPk,
      cut.lateralOffset,
      cut.look === 'left' ? -1 : 1,
      wireDepth(cut.depth),
      options.includeProjection ? 1 : 0,
      flags,
      options.includeProjection && options.includeHiddenLines ? 1 : 0,
      hasTransform,
      ...(hasTransform ? localToMap! : []),
      cut.samples.length,
      ...flatSamples
    ];
  }
  if (cut.kind === 'plane') {
    return [
      3,
      cut.origin[0],
      cut.origin[1],
      cut.origin[2],
      cut.normal[0],
      cut.normal[1],
      cut.normal[2],
      ...tail
    ];
  }
  const kind = cut.kind === 'plan' ? 0 : cut.axis === 'x' ? 1 : 2;
  const position = cut.kind === 'plan' ? cut.elevation : cut.position;
  const look = cut.kind === 'section' && cut.look === 'positive' ? 1 : -1;
  return [kind, position, look, ...tail];
}

/** Colour-by-property groups as the kernel takes them: labels and `0xRRGGBB` colours. Empty for none. */
export function wireColouring(colouring: DrawingColouring | undefined): { labels: string[]; colours: number[] } {
  const groups = colouring?.groups ?? [];
  return {
    labels: groups.map((group) => group.label),
    colours: groups.map((group) =>
      /^#[0-9a-f]{6}$/i.test(group.hex) ? parseInt(group.hex.slice(1), 16) : 0
    )
  };
}

/** One model's `[expressId, group, ...]` pairs for the kernel; empty without a colouring. */
export function wireElementGroups(colouring: DrawingColouring | undefined, modelId: ModelId): Uint32Array {
  const groups = colouring?.elementGroups.get(modelId);
  if (!colouring || !groups) return new Uint32Array(0);
  const out = new Uint32Array(groups.size * 2);
  let at = 0;
  for (const [expressId, group] of groups) {
    if (group < 0 || group >= colouring.groups.length) continue;
    out[at++] = expressId;
    out[at++] = group;
  }
  return out.subarray(0, at);
}

export interface FramedModels {
  /** Position in the original list, which numbers the model inside the drawing. */
  included: Array<{ index: number; modelId: ModelId; localToMap?: readonly number[] }>;
  crsId?: string;
  diagnostics: KernelDiagnostic[];
}

/** Whether open models exist and the frame took none of them: closed ones do not count. */
export function frameExcludesAll(
  models: ReadonlyArray<{ open: boolean }>,
  included: FramedModels['included']
): boolean {
  return models.some(({ open }) => open) && !included.some(({ index }) => models[index].open);
}

/** Applies the frame rules of `docs/05` section 5 to a list of models. */
export function frameModels(
  frame: DrawingOptions['frame'],
  models: ReadonlyArray<{ modelId: ModelId; open: boolean; reference?: CoordinateReference }>
): FramedModels {
  if (frame.kind === 'project') {
    return {
      included: models.map(({ modelId }, index) => ({ index, modelId })),
      diagnostics: []
    };
  }
  const diagnostics: KernelDiagnostic[] = [];
  const included: FramedModels['included'] = [];
  let common: CoordinateReference | undefined;
  models.forEach(({ modelId, open, reference }, index) => {
    // A closed model has lost its reference too, and that is not the same as never having one.
    if (!open) {
      included.push({ index, modelId });
      return;
    }
    if (!reference?.localToMap) {
      diagnostics.push({
        severity: 'warning',
        code: 'map-frame-no-georeference',
        message: 'El modelo no tiene georreferencia y se omite del plano.',
        modelId
      });
      return;
    }
    common ??= reference;
    if (!sameCrs(common, reference)) {
      diagnostics.push({
        severity: 'warning',
        code: 'map-frame-crs-mismatch',
        message: t('infra.crsMismatchOmitted'),
        modelId
      });
      return;
    }
    included.push({ index, modelId, localToMap: reference.localToMap });
  });
  const crsId = common?.confidence === 'verified' ? common.crsId : undefined;
  return { included, crsId, diagnostics };
}

/**
 * Computes the column-major 4x4 transform `inv(target.localToMap) * source.localToMap` mapping
 * coordinates from `sourceRef`'s model-local frame into `targetRef`'s model-local frame when
 * both models share a verified CRS. Returns `undefined` when no transform is needed (identity,
 * missing `localToMap`, or mismatched CRS).
 */
export function relativeModelTransform(
  sourceRef: CoordinateReference | undefined,
  targetRef: CoordinateReference | undefined
): number[] | undefined {
  if (!sourceRef?.localToMap || !targetRef?.localToMap) return undefined;
  if (!sameCrs(sourceRef, targetRef)) return undefined;
  const invTarget = invertAffineMat4(targetRef.localToMap);
  if (!invTarget) return undefined;
  const rel = mulMat4(invTarget, sourceRef.localToMap);
  return isNoMove(rel) ? undefined : rel;
}

/**
 * Pulls a slab culling query `(tx, ty, sMin, sMax, eps)` defined in the target model's local
 * space back into the source model's local space given `sourceToTarget` (column-major 4x4).
 */
export function transformSlabQueryToSource(
  tx: number,
  ty: number,
  sMin: number,
  sMax: number,
  eps: number,
  sourceToTarget: readonly number[]
): { tx: number; ty: number; sMin: number; sMax: number; eps: number } {
  const vx = sourceToTarget[0] * tx + sourceToTarget[1] * ty;
  const vy = sourceToTarget[4] * tx + sourceToTarget[5] * ty;
  const norm = Math.hypot(vx, vy);
  if (!Number.isFinite(norm) || norm <= 1e-12) {
    return { tx, ty, sMin, sMax, eps };
  }
  const bDotT = sourceToTarget[12] * tx + sourceToTarget[13] * ty;
  return {
    tx: vx / norm,
    ty: vy / norm,
    sMin: (sMin - bDotT) / norm,
    sMax: (sMax - bDotT) / norm,
    eps: eps / norm
  };
}
