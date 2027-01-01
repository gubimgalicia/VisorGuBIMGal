/**
 * Data types, `Budget.extras` validators and rename-follower for Safety & Health Study (C5 — RD 1627/1997).
 * Stored in `Budget.extras.safety` (`by: 'own'`, following budget item renames/moves via `followSafetyMeasure`)
 * and `Budget.extras.safetyStudy` (`by: 'own'`, single metadata row `'meta'`).
 */

import type { Followed } from './budgetExtras';

export type SafetyCategory =
  | 'collective'
  | 'ppe'
  | 'facilities'
  | 'signage'
  | 'training'
  | 'emergency';

export type SafetyRiskCode =
  | 'fallHeight'
  | 'fallSame'
  | 'burial'
  | 'struckBy'
  | 'electrical'
  | 'entrapment'
  | 'machinery'
  | 'chemical'
  | 'ergonomic'
  | 'fire';

export type SafetyStudyType = 'ess' | 'ebss';

export interface SafetyMeasure {
  code: string;
  title: string;
  category: SafetyCategory;
  unit: string;
  quantity: number;
  unitPrice: number;
  /** Identified occupational risk codes addressed by this measure. */
  risks: readonly SafetyRiskCode[];
  /** Preventive specification / execution instructions for the Safety & Health Study. */
  preventiveNotes: string;
  /** Reference standard / regulation (e.g. RD 1627/1997, RD 773/1997, RD 485/1997). */
  standard: string;
  /** Linked budget item or chapter IDs (followed on rename/move). */
  itemIds: readonly string[];
  /** True when created by the orientative proposal helper. */
  estimated?: boolean;
}

export interface SafetyStudyMeta {
  studyType: SafetyStudyType;
  promoter: string;
  author: string;
  coordinator: string;
  location: string;
  siteDescription: string;
  /** Planned work duration in months (> 0). */
  durationMonths: number;
  /** Peak simultaneous workers on site (>= 1). */
  maxWorkers: number;
  /** Average workers on site (>= 1). */
  avgWorkers: number;
  /** Optional explicit man-days override; null = auto (`avgWorkers * durationMonths * 21`). */
  workDaysOverride: number | null;
  /** Tunnels, galleries, underground conduits or dams (RD 1627/1997 art. 4.1.d -> mandatory ESS). */
  undergroundOrSpecial: boolean;
  emergencyCenter: string;
  emergencyPhone: string;
  generalConditions: string;
}

export const SAFETY_STUDY_KEY = 'meta';

export const SAFETY_CATEGORIES: readonly SafetyCategory[] = [
  'collective',
  'ppe',
  'facilities',
  'signage',
  'training',
  'emergency'
];

export const SAFETY_RISKS: readonly SafetyRiskCode[] = [
  'fallHeight',
  'fallSame',
  'burial',
  'struckBy',
  'electrical',
  'entrapment',
  'machinery',
  'chemical',
  'ergonomic',
  'fire'
];

const CATEGORIES = new Set<string>(SAFETY_CATEGORIES);
const RISKS = new Set<string>(SAFETY_RISKS);
const STUDY_TYPES = new Set<string>(['ess', 'ebss']);

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

const isNonNegNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12;

export function defaultSafetyStudyMeta(): SafetyStudyMeta {
  return {
    studyType: 'ebss',
    promoter: '',
    author: '',
    coordinator: '',
    location: '',
    siteDescription: '',
    durationMonths: 6,
    maxWorkers: 12,
    avgWorkers: 6,
    workDaysOverride: null,
    undergroundOrSpecial: false,
    emergencyCenter: '',
    emergencyPhone: '112',
    generalConditions: ''
  };
}

export function cleanSafetyMeasure(raw: unknown): SafetyMeasure | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.code !== 'string' ||
    typeof raw.title !== 'string' ||
    raw.title.trim() === '' ||
    typeof raw.category !== 'string' ||
    !CATEGORIES.has(raw.category) ||
    typeof raw.unit !== 'string' ||
    !isNonNegNum(raw.quantity) ||
    !isNonNegNum(raw.unitPrice) ||
    !Array.isArray(raw.risks) ||
    typeof raw.preventiveNotes !== 'string' ||
    typeof raw.standard !== 'string' ||
    !Array.isArray(raw.itemIds)
  ) {
    return null;
  }

  const risks: SafetyRiskCode[] = [];
  for (const r of raw.risks) {
    if (typeof r !== 'string' || !RISKS.has(r)) return null;
    if (!risks.includes(r as SafetyRiskCode)) risks.push(r as SafetyRiskCode);
  }

  const itemIds: string[] = [];
  for (const id of raw.itemIds) {
    if (typeof id !== 'string') return null;
    const t = id.trim();
    if (t && !itemIds.includes(t)) itemIds.push(t);
  }

  const clean: SafetyMeasure = {
    code: raw.code.trim(),
    title: raw.title.trim(),
    category: raw.category as SafetyCategory,
    unit: raw.unit.trim() || 'ud',
    quantity: raw.quantity,
    unitPrice: raw.unitPrice,
    risks,
    preventiveNotes: raw.preventiveNotes,
    standard: raw.standard,
    itemIds
  };
  if (raw.estimated === true) clean.estimated = true;
  return clean;
}

/** Follows budget item/chapter renames and drops deleted IDs from `itemIds` while preserving the safety measure. */
export function followSafetyMeasure(measure: SafetyMeasure, names: Followed): SafetyMeasure | null {
  if (measure.itemIds.length === 0) return measure;
  let changed = false;
  const next: string[] = [];
  for (const id of measure.itemIds) {
    const moved = names.item(id);
    if (moved !== id) changed = true;
    if (moved !== null && !next.includes(moved)) next.push(moved);
  }
  return changed ? { ...measure, itemIds: next } : measure;
}

export function cleanSafetyStudy(raw: unknown): SafetyStudyMeta | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.studyType !== 'string' ||
    !STUDY_TYPES.has(raw.studyType) ||
    typeof raw.promoter !== 'string' ||
    typeof raw.author !== 'string' ||
    typeof raw.coordinator !== 'string' ||
    typeof raw.location !== 'string' ||
    typeof raw.siteDescription !== 'string' ||
    typeof raw.durationMonths !== 'number' ||
    !Number.isFinite(raw.durationMonths) ||
    raw.durationMonths <= 0 ||
    raw.durationMonths > 600 ||
    typeof raw.maxWorkers !== 'number' ||
    !Number.isFinite(raw.maxWorkers) ||
    raw.maxWorkers < 1 ||
    raw.maxWorkers > 100_000 ||
    typeof raw.avgWorkers !== 'number' ||
    !Number.isFinite(raw.avgWorkers) ||
    raw.avgWorkers < 1 ||
    raw.avgWorkers > 100_000 ||
    (raw.workDaysOverride !== null &&
      (typeof raw.workDaysOverride !== 'number' ||
        !Number.isFinite(raw.workDaysOverride) ||
        raw.workDaysOverride < 0 ||
        raw.workDaysOverride > 1e8)) ||
    typeof raw.undergroundOrSpecial !== 'boolean' ||
    typeof raw.emergencyCenter !== 'string' ||
    typeof raw.emergencyPhone !== 'string' ||
    typeof raw.generalConditions !== 'string'
  ) {
    return null;
  }

  return {
    studyType: raw.studyType as SafetyStudyType,
    promoter: raw.promoter,
    author: raw.author,
    coordinator: raw.coordinator,
    location: raw.location,
    siteDescription: raw.siteDescription,
    durationMonths: raw.durationMonths,
    maxWorkers: Math.round(raw.maxWorkers),
    avgWorkers: Math.round(raw.avgWorkers),
    workDaysOverride: raw.workDaysOverride === null ? null : Math.round(raw.workDaysOverride),
    undergroundOrSpecial: raw.undergroundOrSpecial,
    emergencyCenter: raw.emergencyCenter,
    emergencyPhone: raw.emergencyPhone,
    generalConditions: raw.generalConditions
  };
}
