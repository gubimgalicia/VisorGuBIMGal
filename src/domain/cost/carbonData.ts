/**
 * Data types and `Budget.extras` validators for Carbon Footprint & Environmental Impacts (C3 — EN 15804).
 * Stored in `Budget.extras.environmental` (by concept, copied on duplicate) and `Budget.extras.carbonStudy`.
 */

export type EnvironmentalSource = 'manual' | 'imported' | 'reference' | 'bc3';

/** Environmental impact factors per 1 unit of a concept (item or breakdown resource). */
export interface EnvironmentalFactor {
  /** Global Warming Potential in kg CO2e per budget unit (may be negative for biogenic carbon storage). */
  gwpKgCo2e: number;
  /** Optional EN 15804 lifecycle module split (kg CO2e per unit). */
  a1a3?: number;
  a4?: number;
  a5?: number;
  c1c4?: number;
  /** Embodied energy in MJ per unit (>= 0). */
  energyMj: number;
  /** Water footprint in m³ per unit (>= 0). */
  waterM3: number;
  /** Acidification potential in kg SO2e per unit (>= 0). */
  acidificationKgSo2e: number;
  /** Explicit provenance so UI and reports never hide data origin. */
  source: EnvironmentalSource;
  /** Optional EPD / database reference identifier (e.g. DAP, ÖKOBAUDAT, custom). */
  reference?: string;
  /** Optional reference unit declared by the source (used to warn on unit mismatch). */
  unit?: string;
}

/** Study-level configuration stored in `Budget.extras.carbonStudy['study']`. */
export interface CarbonStudyMeta {
  /** Reference gross floor / intervention area in m² (0 = unspecified). */
  areaM2: number;
  /** Reference study period in years (e.g. 50 years, EN 15978). */
  lifespanYears: number;
  /** Declared methodology / data-source note printed in reports. */
  methodologyNote: string;
}

const SOURCES = new Set<string>(['manual', 'imported', 'reference', 'bc3']);

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

const isFiniteNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e12;

const isFiniteNonNeg = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12;

export function defaultCarbonStudyMeta(): CarbonStudyMeta {
  return {
    areaM2: 0,
    lifespanYears: 50,
    methodologyNote: ''
  };
}

export function cleanEnvironmentalFactor(raw: unknown): EnvironmentalFactor | null {
  if (!isRecord(raw)) return null;
  if (
    !isFiniteNum(raw.gwpKgCo2e) ||
    !isFiniteNonNeg(raw.energyMj) ||
    !isFiniteNonNeg(raw.waterM3) ||
    !isFiniteNonNeg(raw.acidificationKgSo2e) ||
    typeof raw.source !== 'string' ||
    !SOURCES.has(raw.source)
  ) {
    return null;
  }
  const factor: EnvironmentalFactor = {
    gwpKgCo2e: raw.gwpKgCo2e,
    energyMj: raw.energyMj,
    waterM3: raw.waterM3,
    acidificationKgSo2e: raw.acidificationKgSo2e,
    source: raw.source as EnvironmentalSource
  };
  if (raw.a1a3 !== undefined) {
    if (!isFiniteNum(raw.a1a3)) return null;
    factor.a1a3 = raw.a1a3;
  }
  if (raw.a4 !== undefined) {
    if (!isFiniteNum(raw.a4)) return null;
    factor.a4 = raw.a4;
  }
  if (raw.a5 !== undefined) {
    if (!isFiniteNum(raw.a5)) return null;
    factor.a5 = raw.a5;
  }
  if (raw.c1c4 !== undefined) {
    if (!isFiniteNum(raw.c1c4)) return null;
    factor.c1c4 = raw.c1c4;
  }
  if (typeof raw.reference === 'string' && raw.reference.trim() !== '') factor.reference = raw.reference.trim();
  if (typeof raw.unit === 'string' && raw.unit.trim() !== '') factor.unit = raw.unit.trim();
  return factor;
}

export function cleanCarbonStudy(raw: unknown): CarbonStudyMeta | null {
  if (!isRecord(raw)) return null;
  if (
    !isFiniteNonNeg(raw.areaM2) ||
    typeof raw.lifespanYears !== 'number' ||
    !Number.isFinite(raw.lifespanYears) ||
    raw.lifespanYears < 0 ||
    raw.lifespanYears > 500 ||
    typeof raw.methodologyNote !== 'string'
  ) {
    return null;
  }
  return {
    areaM2: raw.areaM2,
    lifespanYears: raw.lifespanYears,
    methodologyNote: raw.methodologyNote
  };
}
