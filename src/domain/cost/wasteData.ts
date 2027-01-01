/**
 * Data types and `Budget.extras` validators for Construction & Demolition Waste Management (C2).
 * Stored in `Budget.extras.waste` (by concept, copied on duplicate) and `Budget.extras.wasteStudy`
 * (study metadata and unlinked manual waste entries).
 */

export type WasteCategory = 'excavation' | 'stony' | 'nonStony' | 'hazardous' | 'packaging';
export type WasteTreatment = 'reuse' | 'recycling' | 'recovery' | 'landfill' | 'special';
export type WasteRatioUnit = 'm3' | 't' | 'kg';
export type WasteCostUnit = 'm3' | 't';
export type WasteWorkType = 'newBuild' | 'rehabilitation' | 'demolition' | 'civil';

/** Waste generation rule attached to a concept in `Budget.extras.waste`. */
export interface WasteRule {
  id: string;
  /** European List of Wastes code, e.g. `17 01 01` or `17 06 05*`. */
  ler: string;
  /** Optional custom description overriding the catalog label. */
  name?: string;
  category: WasteCategory;
  hazardous: boolean;
  /** Unit of `ratioPerUnit` generated per 1 unit of the budget item. */
  unit: WasteRatioUnit;
  /** Quantity of waste generated per 1 unit of the budget item (>= 0). */
  ratioPerUnit: number;
  /** Apparent density in container (t/m³, > 0). */
  density: number;
  treatment: WasteTreatment;
  /** Estimated management cost per `costUnit` in the budget currency (>= 0). */
  unitCost: number;
  costUnit: WasteCostUnit;
  source?: 'manual' | 'suggested' | 'bc3';
  note?: string;
}

/** Standalone waste line not tied to a single concept (e.g. packaging by built area). */
export interface WasteManualLine {
  id: string;
  ler: string;
  name: string;
  category: WasteCategory;
  hazardous: boolean;
  volumeM3: number;
  weightT: number;
  density: number;
  treatment: WasteTreatment;
  unitCost: number;
  costUnit: WasteCostUnit;
  note?: string;
}

/** Study-level configuration and global lines stored in `Budget.extras.wasteStudy['study']`. */
export interface WasteStudyConfig {
  workType: WasteWorkType;
  /** Built or intervention surface area in m² (0 = unspecified). */
  areaM2: number;
  /** Typical skip / container volume in m³ (e.g. 5 or 7). */
  containerM3: number;
  preventionNotes: string;
  separationNotes: string;
  destinationNotes: string;
  extraLines: readonly WasteManualLine[];
}

export const WASTE_CATEGORIES: readonly WasteCategory[] = [
  'excavation',
  'stony',
  'nonStony',
  'hazardous',
  'packaging'
];

export const WASTE_TREATMENTS: readonly WasteTreatment[] = [
  'reuse',
  'recycling',
  'recovery',
  'landfill',
  'special'
];

export const WASTE_WORK_TYPES: readonly WasteWorkType[] = [
  'newBuild',
  'rehabilitation',
  'demolition',
  'civil'
];

const CATEGORIES = new Set<string>(WASTE_CATEGORIES);
const TREATMENTS = new Set<string>(WASTE_TREATMENTS);
const RATIO_UNITS = new Set<string>(['m3', 't', 'kg']);
const COST_UNITS = new Set<string>(['m3', 't']);
const WORK_TYPES = new Set<string>(WASTE_WORK_TYPES);
const SOURCES = new Set<string>(['manual', 'suggested', 'bc3']);

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

const isFiniteNonNeg = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12;

const isFinitePos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e6;

export function defaultWasteStudyConfig(): WasteStudyConfig {
  return {
    workType: 'newBuild',
    areaM2: 0,
    containerM3: 5,
    preventionNotes: '',
    separationNotes: '',
    destinationNotes: '',
    extraLines: []
  };
}

export function cleanWasteRules(raw: unknown): readonly WasteRule[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const out: WasteRule[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) return null;
    if (
      typeof entry.id !== 'string' ||
      entry.id.trim() === '' ||
      seen.has(entry.id) ||
      typeof entry.ler !== 'string' ||
      entry.ler.trim() === '' ||
      typeof entry.category !== 'string' ||
      !CATEGORIES.has(entry.category) ||
      typeof entry.hazardous !== 'boolean' ||
      typeof entry.unit !== 'string' ||
      !RATIO_UNITS.has(entry.unit) ||
      !isFiniteNonNeg(entry.ratioPerUnit) ||
      !isFinitePos(entry.density) ||
      typeof entry.treatment !== 'string' ||
      !TREATMENTS.has(entry.treatment) ||
      !isFiniteNonNeg(entry.unitCost) ||
      typeof entry.costUnit !== 'string' ||
      !COST_UNITS.has(entry.costUnit)
    ) {
      return null;
    }
    seen.add(entry.id);
    const rule: WasteRule = {
      id: entry.id.trim(),
      ler: entry.ler.trim(),
      category: entry.category as WasteCategory,
      hazardous: entry.hazardous,
      unit: entry.unit as WasteRatioUnit,
      ratioPerUnit: entry.ratioPerUnit,
      density: entry.density,
      treatment: entry.treatment as WasteTreatment,
      unitCost: entry.unitCost,
      costUnit: entry.costUnit as WasteCostUnit
    };
    if (typeof entry.name === 'string' && entry.name.trim() !== '') rule.name = entry.name.trim();
    if (typeof entry.source === 'string' && SOURCES.has(entry.source)) rule.source = entry.source as WasteRule['source'];
    if (typeof entry.note === 'string' && entry.note.trim() !== '') rule.note = entry.note.trim();
    out.push(rule);
  }
  return out;
}

function cleanManualLine(raw: unknown): WasteManualLine | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim() === '' ||
    typeof raw.ler !== 'string' ||
    raw.ler.trim() === '' ||
    typeof raw.name !== 'string' ||
    typeof raw.category !== 'string' ||
    !CATEGORIES.has(raw.category) ||
    typeof raw.hazardous !== 'boolean' ||
    !isFiniteNonNeg(raw.volumeM3) ||
    !isFiniteNonNeg(raw.weightT) ||
    !isFinitePos(raw.density) ||
    typeof raw.treatment !== 'string' ||
    !TREATMENTS.has(raw.treatment) ||
    !isFiniteNonNeg(raw.unitCost) ||
    typeof raw.costUnit !== 'string' ||
    !COST_UNITS.has(raw.costUnit)
  ) {
    return null;
  }
  const line: WasteManualLine = {
    id: raw.id.trim(),
    ler: raw.ler.trim(),
    name: raw.name.trim(),
    category: raw.category as WasteCategory,
    hazardous: raw.hazardous,
    volumeM3: raw.volumeM3,
    weightT: raw.weightT,
    density: raw.density,
    treatment: raw.treatment as WasteTreatment,
    unitCost: raw.unitCost,
    costUnit: raw.costUnit as WasteCostUnit
  };
  if (typeof raw.note === 'string' && raw.note.trim() !== '') line.note = raw.note.trim();
  return line;
}

export function cleanWasteStudy(raw: unknown): WasteStudyConfig | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.workType !== 'string' ||
    !WORK_TYPES.has(raw.workType) ||
    !isFiniteNonNeg(raw.areaM2) ||
    !isFinitePos(raw.containerM3) ||
    typeof raw.preventionNotes !== 'string' ||
    typeof raw.separationNotes !== 'string' ||
    typeof raw.destinationNotes !== 'string' ||
    !Array.isArray(raw.extraLines)
  ) {
    return null;
  }
  const extraLines: WasteManualLine[] = [];
  const seen = new Set<string>();
  for (const entry of raw.extraLines) {
    const clean = cleanManualLine(entry);
    if (!clean || seen.has(clean.id)) return null;
    seen.add(clean.id);
    extraLines.push(clean);
  }
  return {
    workType: raw.workType as WasteWorkType,
    areaM2: raw.areaM2,
    containerM3: raw.containerM3,
    preventionNotes: raw.preventionNotes,
    separationNotes: raw.separationNotes,
    destinationNotes: raw.destinationNotes,
    extraLines
  };
}
