/**
 * Data types, `Budget.extras` validator and rename-follower for Quality Control (C4).
 * Stored in `Budget.extras.quality` (`by: 'own'`, following budget item renames/moves via `followQualityCheck`).
 */

import type { Followed } from './budgetExtras';

export type QualityCategory = 'reception' | 'execution' | 'service' | 'material';
export type QualityResultStatus = 'pending' | 'pass' | 'fail' | 'conditional';

export interface QualityResult {
  id: string;
  lot: string;
  /** ISO date YYYY-MM-DD (or empty). */
  date: string;
  lab: string;
  measuredValue: string;
  requiredValue: string;
  status: QualityResultStatus;
  note: string;
  /** Linked BCF topic GUID (lowercase) when a non-conformity issue exists. */
  bcfTopicGuid?: string;
}

export interface QualityCheck {
  code: string;
  title: string;
  category: QualityCategory;
  /** Linked budget item ID (follows renames/moves; null when general or item deleted). */
  itemId: string | null;
  /** Snapshot item code so deleted items remain identifiable in historical records. */
  itemCode: string;
  /** Snapshot item summary. */
  itemSummary: string;
  /** Reference standard / norm (e.g. UNE-EN 12390-3, Código Estructural, CTE). */
  standard: string;
  /** Human-readable sampling rule (e.g. "1 lote cada 100 m³"). */
  frequency: string;
  /** Optional quantity per lot in the item's unit to verify sampling sufficiency. */
  lotSize: number | null;
  /** Planned number of tests / inspections (>= 1). */
  plannedCount: number;
  /** Estimated cost per test in the budget currency (>= 0). */
  unitCost: number;
  /** Linked BIM element GUIDs. */
  guids: readonly string[];
  results: readonly QualityResult[];
  notes: string;
}

export const QUALITY_CATEGORIES: readonly QualityCategory[] = ['reception', 'execution', 'service', 'material'];
export const QUALITY_RESULT_STATUSES: readonly QualityResultStatus[] = ['pending', 'pass', 'fail', 'conditional'];

const CATEGORIES = new Set<string>(QUALITY_CATEGORIES);
const RESULT_STATUSES = new Set<string>(QUALITY_RESULT_STATUSES);

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

const isNonNegNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12;

function cleanQualityResult(raw: unknown): QualityResult | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' ||
    raw.id.trim() === '' ||
    typeof raw.lot !== 'string' ||
    typeof raw.date !== 'string' ||
    typeof raw.lab !== 'string' ||
    typeof raw.measuredValue !== 'string' ||
    typeof raw.requiredValue !== 'string' ||
    typeof raw.status !== 'string' ||
    !RESULT_STATUSES.has(raw.status) ||
    typeof raw.note !== 'string'
  ) {
    return null;
  }
  const res: QualityResult = {
    id: raw.id.trim(),
    lot: raw.lot,
    date: raw.date,
    lab: raw.lab,
    measuredValue: raw.measuredValue,
    requiredValue: raw.requiredValue,
    status: raw.status as QualityResultStatus,
    note: raw.note
  };
  if (typeof raw.bcfTopicGuid === 'string' && raw.bcfTopicGuid.trim() !== '') {
    res.bcfTopicGuid = raw.bcfTopicGuid.trim().toLowerCase();
  }
  return res;
}

export function cleanQualityCheck(raw: unknown): QualityCheck | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.code !== 'string' ||
    typeof raw.title !== 'string' ||
    raw.title.trim() === '' ||
    typeof raw.category !== 'string' ||
    !CATEGORIES.has(raw.category) ||
    (raw.itemId !== null && typeof raw.itemId !== 'string') ||
    typeof raw.itemCode !== 'string' ||
    typeof raw.itemSummary !== 'string' ||
    typeof raw.standard !== 'string' ||
    typeof raw.frequency !== 'string' ||
    (raw.lotSize !== null && (typeof raw.lotSize !== 'number' || !Number.isFinite(raw.lotSize) || raw.lotSize <= 0)) ||
    typeof raw.plannedCount !== 'number' ||
    !Number.isInteger(raw.plannedCount) ||
    raw.plannedCount < 1 ||
    raw.plannedCount > 100_000 ||
    !isNonNegNum(raw.unitCost) ||
    !Array.isArray(raw.guids) ||
    !Array.isArray(raw.results) ||
    typeof raw.notes !== 'string'
  ) {
    return null;
  }

  const guids: string[] = [];
  for (const g of raw.guids) {
    if (typeof g !== 'string') return null;
    const t = g.trim();
    if (t && !guids.includes(t)) guids.push(t);
  }

  const results: QualityResult[] = [];
  const seen = new Set<string>();
  for (const entry of raw.results) {
    const clean = cleanQualityResult(entry);
    if (!clean || seen.has(clean.id)) return null;
    seen.add(clean.id);
    results.push(clean);
  }

  return {
    code: raw.code.trim(),
    title: raw.title.trim(),
    category: raw.category as QualityCategory,
    itemId: raw.itemId,
    itemCode: raw.itemCode,
    itemSummary: raw.itemSummary,
    standard: raw.standard,
    frequency: raw.frequency,
    lotSize: raw.lotSize,
    plannedCount: raw.plannedCount,
    unitCost: raw.unitCost,
    guids,
    results,
    notes: raw.notes
  };
}

/** Follows budget item renames/moves; if the linked item is deleted, keeps historical results with `itemId: null`. */
export function followQualityCheck(check: QualityCheck, names: Followed): QualityCheck | null {
  if (check.itemId === null) return check;
  const nextId = names.item(check.itemId);
  if (nextId === check.itemId) return check;
  return { ...check, itemId: nextId };
}
