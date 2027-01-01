/**
 * Pure domain geometry, scale calibration, snapping and budget measurement-line conversion
 * for measuring on 2D plans (DXF, PDF, raster images — A10).
 *
 * All budget money calculations delegate strictly to `editBudget` and `budgetAmounts`.
 */

import { budgetAmounts } from './amounts';
import { findItem } from './budgetRows';
import type { PlanPoint, PlanVectorEntity } from './dxfPlanReader';
import { editBudget, hasSum, type BudgetChange } from './editBudget';
import { lineValue, roundTo } from './measurement';
import type { ReadBudget } from './readBudget';
import type { BudgetDecimals, LineDims, MeasurementLine } from './types';

export type PlanMeasureKind = 'length' | 'area' | 'count';

export interface PlanScale {
  /** Real-world meters per 1 unit of the plan coordinate system (`null` if not calibrated yet). */
  metersPerUnit: number | null;
  /** How the scale was established. */
  source: 'uncalibrated' | 'dxf-units' | 'pdf-ratio' | 'calibrated';
  /** Optional calibration reference segment in plan space. */
  calibrationPoints?: readonly [PlanPoint, PlanPoint];
  /** Real-world distance in meters used for 2-point calibration. */
  calibrationMeters?: number;
  /** Drawing scale denominator for PDF presets (e.g., `100` for `1:100`). */
  pdfScaleDenominator?: number;
}

export interface PlanMeasurement {
  id: string;
  kind: PlanMeasureKind;
  label: string;
  /** Target leaf item id in the open budget (empty string if unassigned). */
  targetItemId: string;
  /** Vertices in plan space: polyline vertices for length, polygon vertices for area, marker centers for count. */
  points: readonly PlanPoint[];
  /** `+1` addition or `-1` deduction. */
  sign: 1 | -1;
  /** Optional multiplier (e.g. wall height in m for length->m², slab thickness in m for area->m³, or repeat count). */
  multiplier: number;
  /** Optional exact raw length/area in plan units when picked directly from a curved DXF entity (CIRCLE/ARC/bulge). */
  entityRawValue?: number;
  /** The plan it was measured on, once another one is open: its scale does not change with that of the new one. */
  from?: { scale: PlanScale; planName: string };
}

export interface PlanApplyItemSummary {
  itemId: string;
  code: string;
  beforeQuantity: number;
  afterQuantity: number;
  addedLines: number;
  /** True when the item had a manual quantity without lines (appending lines switches it to line sum). */
  replacedManualQuantity: boolean;
}

export interface PlanApplyPreview {
  change: BudgetChange;
  items: readonly PlanApplyItemSummary[];
  /** Items skipped because they are chapters, percentage items, missing, or need scale calibration. */
  skippedCount: number;
  beforePem: number;
  afterPem: number;
  pemDelta: number;
}

/** 1 PDF point = 1/72 inch = 0.0254 / 72 meters. */
export const METERS_PER_PDF_POINT = 0.0254 / 72;

/** Computes `PlanScale` for a PDF drawing at architectural scale `1 : denominator` (e.g. `100` for 1:100). */
export function pdfRatioScale(denominator: number): PlanScale {
  const safeDenom = Number.isFinite(denominator) && denominator > 0 ? denominator : 100;
  return {
    metersPerUnit: METERS_PER_PDF_POINT * safeDenom,
    source: 'pdf-ratio',
    pdfScaleDenominator: safeDenom
  };
}

/** Computes 2-point scale calibration from two points on the plan and a known real-world distance in meters. */
export function calibrateScale(a: PlanPoint, b: PlanPoint, knownMeters: number): PlanScale | null {
  const planDist = Math.hypot(b.x - a.x, b.y - a.y);
  if (!Number.isFinite(planDist) || planDist < 1e-9 || !Number.isFinite(knownMeters) || knownMeters <= 0) {
    return null;
  }
  return {
    metersPerUnit: knownMeters / planDist,
    source: 'calibrated',
    calibrationPoints: [a, b],
    calibrationMeters: knownMeters
  };
}

/** Total Euclidean length of an open polyline in plan units. */
export function polylineLength(points: readonly PlanPoint[]): number {
  let sum = 0;
  for (let i = 1; i < points.length; i++) {
    sum += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  }
  return sum;
}

/** Perimeter of a closed polygon in plan units. */
export function polygonPerimeter(points: readonly PlanPoint[]): number {
  if (points.length < 2) return 0;
  let sum = polylineLength(points);
  if (points.length >= 3) {
    sum += Math.hypot(points[0].x - points[points.length - 1].x, points[0].y - points[points.length - 1].y);
  }
  return sum;
}

/** Unsigned area of a simple 2D polygon via the Shoelace formula, in plan units². */
export function polygonArea(points: readonly PlanPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) * 0.5;
}

/** The measurements of the plan that is about to be closed keep its scale and its name. */
export function keepPlanOf(measurements: readonly PlanMeasurement[], scale: PlanScale, planName: string): PlanMeasurement[] {
  return measurements.map((m) => (m.from ? m : { ...m, from: { scale, planName } }));
}

/**
 * Computes the base real-world metric value (before `sign` and `multiplier`) of a plan measurement:
 * - `count`: integer number of points (never requires scale calibration).
 * - `length`: meters (`null` if uncalibrated).
 * - `area`: square meters (`null` if uncalibrated).
 */
export function planMeasurementBaseValue(m: PlanMeasurement, openScale: PlanScale): number | null {
  const scale = m.from?.scale ?? openScale;
  if (m.kind === 'count') return m.points.length;
  if (scale.metersPerUnit === null || !Number.isFinite(scale.metersPerUnit) || scale.metersPerUnit <= 0) {
    return null;
  }
  const k = scale.metersPerUnit;
  if (m.kind === 'length') {
    const raw = m.entityRawValue !== undefined ? m.entityRawValue : polylineLength(m.points);
    return raw * k;
  }
  const rawArea = m.entityRawValue !== undefined ? m.entityRawValue : polygonArea(m.points);
  return rawArea * k * k;
}

/** Computes the signed real-world value including optional multiplier, or `null` if uncalibrated. */
export function planMeasurementTotal(m: PlanMeasurement, scale: PlanScale): number | null {
  const base = planMeasurementBaseValue(m, scale);
  if (base === null) return null;
  const mult = Number.isFinite(m.multiplier) && m.multiplier > 0 ? m.multiplier : 1;
  return m.sign * base * mult;
}

/**
 * Finds the nearest snap point (endpoint, midpoint, or center) among visible vector entities
 * within `maxDistPlan` (in plan units).
 */
export function findNearestSnap(
  cursor: PlanPoint,
  entities: readonly PlanVectorEntity[],
  visibleLayers: ReadonlySet<string> | null,
  maxDistPlan: number
): { point: PlanPoint; kind: 'endpoint' | 'midpoint' | 'center' } | null {
  let bestDist = maxDistPlan;
  let best: { point: PlanPoint; kind: 'endpoint' | 'midpoint' | 'center' } | null = null;

  const consider = (pt: PlanPoint, kind: 'endpoint' | 'midpoint' | 'center') => {
    const d = Math.hypot(pt.x - cursor.x, pt.y - cursor.y);
    if (d <= bestDist) {
      bestDist = d;
      best = { point: pt, kind };
    }
  };

  for (const e of entities) {
    if (visibleLayers && !visibleLayers.has(e.layer)) continue;
    if (e.center) consider(e.center, 'center');
    const pts = e.points;
    for (let i = 0; i < pts.length; i++) {
      consider(pts[i], 'endpoint');
      if (i + 1 < pts.length && pts.length <= 24) {
        consider({ x: (pts[i].x + pts[i + 1].x) * 0.5, y: (pts[i].y + pts[i + 1].y) * 0.5 }, 'midpoint');
      }
    }
    if (e.closed && pts.length >= 3 && pts.length <= 24) {
      const last = pts[pts.length - 1];
      consider({ x: (last.x + pts[0].x) * 0.5, y: (last.y + pts[0].y) * 0.5 }, 'midpoint');
    }
  }
  return best;
}

function pointToSegmentDist(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-18) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

/** Finds the closest vector entity edge to `cursor` within `tolerancePlan` (for direct DXF/PDF entity click-to-measure). */
export function hitTestPlanEntity(
  cursor: PlanPoint,
  entities: readonly PlanVectorEntity[],
  visibleLayers: ReadonlySet<string> | null,
  tolerancePlan: number
): PlanVectorEntity | null {
  let bestDist = tolerancePlan;
  let best: PlanVectorEntity | null = null;

  for (const e of entities) {
    if (visibleLayers && !visibleLayers.has(e.layer)) continue;
    const pts = e.points;
    const segs = e.closed ? pts.length : pts.length - 1;
    for (let i = 0; i < segs; i++) {
      const d = pointToSegmentDist(cursor, pts[i], pts[(i + 1) % pts.length]);
      if (d <= bestDist) {
        bestDist = d;
        best = e;
      }
    }
  }
  return best;
}

/** Converts a single plan measurement into a FIEBDC-3 `MeasurementLine` whose `lineValue` matches its metric total. */
export function planMeasurementToLine(
  m: PlanMeasurement,
  scale: PlanScale,
  decimals: BudgetDecimals,
  planName: string
): MeasurementLine | null {
  const base = planMeasurementBaseValue(m, scale);
  if (base === null || base === 0) return null;
  const mult = Number.isFinite(m.multiplier) && m.multiplier > 0 ? m.multiplier : 1;
  const hasMult = Math.abs(mult - 1) > 1e-9;
  const cleanPlan = (m.from?.planName ?? planName).trim();
  const rawLabel = m.label.trim();
  const comment = cleanPlan
    ? rawLabel
      ? `[${cleanPlan}] ${rawLabel}`
      : `[${cleanPlan}]`
    : rawLabel;

  let dims: LineDims;
  if (m.kind === 'count') {
    const units = roundTo(m.sign * base, decimals.units);
    dims = [units, hasMult ? roundTo(mult, decimals.dimensions) : null, null, null];
  } else {
    const units = m.sign < 0 ? -1 : 1;
    const dimVal = roundTo(base, decimals.dimensions);
    const height = hasMult ? roundTo(mult, decimals.dimensions) : null;
    dims = [units, dimVal, null, height];
  }

  const line: MeasurementLine = { kind: 'normal', comment, guids: [], dims };
  if (lineValue(line) === null) return null;
  return line;
}

/**
 * Builds a single-undo-step `BudgetChange` (`lines` or `several`) appending all valid plan measurements
 * to their assigned target budget items, and previews exact before/after quantities and PEM via `editBudget` + `budgetAmounts`.
 */
export function planApplyToBudget(
  read: ReadBudget,
  measurements: readonly PlanMeasurement[],
  scale: PlanScale,
  planName: string
): PlanApplyPreview | null {
  const grouped = new Map<string, MeasurementLine[]>();
  let skippedCount = 0;

  for (const m of measurements) {
    if (!m.targetItemId) {
      skippedCount++;
      continue;
    }
    const item = findItem(read.budget.root, m.targetItemId);
    if (!item || item.chapter || read.amounts.percentItems.has(item.id)) {
      skippedCount++;
      continue;
    }
    const line = planMeasurementToLine(m, scale, read.budget.decimals, planName);
    if (!line) {
      skippedCount++;
      continue;
    }
    const list = grouped.get(item.id) ?? [];
    list.push(line);
    grouped.set(item.id, list);
  }

  if (grouped.size === 0) return null;

  const changes: BudgetChange[] = [];
  const beforeMap = new Map<string, { code: string; quantity: number; hadManualNoLines: boolean; added: number }>();

  for (const [id, newLines] of grouped) {
    const item = findItem(read.budget.root, id)!;
    beforeMap.set(id, {
      code: item.code,
      quantity: item.quantity,
      hadManualNoLines: !hasSum(item.lines) && item.quantity !== 0,
      added: newLines.length
    });
    changes.push({
      do: 'lines',
      id,
      lines: [...item.lines, ...newLines]
    });
  }

  const change: BudgetChange = changes.length === 1 ? changes[0] : { do: 'several', changes };
  const result = editBudget(read, change);
  const afterAmounts = budgetAmounts(result.budget, read.amounts.basis);

  const items: PlanApplyItemSummary[] = [];
  for (const [id, info] of beforeMap) {
    const afterItem = findItem(result.budget.root, id);
    items.push({
      itemId: id,
      code: info.code,
      beforeQuantity: info.quantity,
      afterQuantity: afterItem?.quantity ?? info.quantity,
      addedLines: info.added,
      replacedManualQuantity: info.hadManualNoLines
    });
  }

  return {
    change,
    items,
    skippedCount,
    beforePem: read.amounts.pem,
    afterPem: afterAmounts.pem,
    pemDelta: roundTo(afterAmounts.pem - read.amounts.pem, read.budget.decimals.amount)
  };
}
