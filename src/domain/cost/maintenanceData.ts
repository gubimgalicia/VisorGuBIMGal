/**
 * Data types, `Budget.extras` validators and rename-follower for the Operation & Maintenance Manual (C6).
 * Stored in `Budget.extras.maintenance` (`by: 'own'`, following budget item renames/moves via `followMaintenanceTask`)
 * and `Budget.extras.maintenanceManual` (`by: 'own'`, single metadata row `'meta'`).
 */

import type { Followed } from './budgetExtras';

export type MaintenanceSystem =
  | 'structure'
  | 'envelope'
  | 'roof'
  | 'finishes'
  | 'plumbing'
  | 'electrical'
  | 'hvac'
  | 'fire'
  | 'accessibility'
  | 'other';

export type MaintenanceRole = 'user' | 'technician' | 'authorizedCompany';

export interface MaintenanceTask {
  code: string;
  title: string;
  system: MaintenanceSystem;
  /** Interval in months between preventive operations (1..600). */
  frequencyMonths: number;
  /** First year after handover when the task starts (0..100, default 1). */
  firstDueYear: number;
  /** Who is responsible for performing the operation. */
  responsible: MaintenanceRole;
  /** Estimated cost per occurrence in budget currency (>= 0). */
  unitCost: number;
  /** Optional expected service life of the building element in years. */
  serviceLifeYears: number | null;
  /** Linked budget items (followed on rename/move). */
  itemIds: readonly string[];
  /** Explicit BIM element GUIDs linked to this maintenance operation (supplemented by linked items' lines). */
  guids: readonly string[];
  /** Use and maintenance instructions, inspections and prohibitions. */
  instructions: string;
  /** Reference standard / regulation (e.g. CTE DB-HS, RITE, REBT, RIPCI). */
  standard: string;
  /** True when created by the orientative plan generator. */
  estimated?: boolean;
}

export interface MaintenanceManualMeta {
  buildingName: string;
  address: string;
  useType: string;
  author: string;
  /** ISO date YYYY-MM-DD of building handover / commissioning (used to build the calendar). */
  handoverDate: string;
  /** Planning horizon in years (1..100, default 10). */
  horizonYears: number;
  generalUseRules: string;
  emergencyInstructions: string;
}

export const MAINTENANCE_MANUAL_KEY = 'meta';

export const MAINTENANCE_SYSTEMS: readonly MaintenanceSystem[] = [
  'structure',
  'envelope',
  'roof',
  'finishes',
  'plumbing',
  'electrical',
  'hvac',
  'fire',
  'accessibility',
  'other'
];

export const MAINTENANCE_ROLES: readonly MaintenanceRole[] = [
  'user',
  'technician',
  'authorizedCompany'
];

const SYSTEMS = new Set<string>(MAINTENANCE_SYSTEMS);
const ROLES = new Set<string>(MAINTENANCE_ROLES);

const isRecord = (raw: unknown): raw is Record<string, unknown> =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw);

const isNonNegNum = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 1e12;

export function defaultMaintenanceManualMeta(): MaintenanceManualMeta {
  return {
    buildingName: '',
    address: '',
    useType: '',
    author: '',
    handoverDate: '',
    horizonYears: 10,
    generalUseRules: '',
    emergencyInstructions: ''
  };
}

export function cleanMaintenanceTask(raw: unknown): MaintenanceTask | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.code !== 'string' ||
    typeof raw.title !== 'string' ||
    raw.title.trim() === '' ||
    typeof raw.system !== 'string' ||
    !SYSTEMS.has(raw.system) ||
    typeof raw.frequencyMonths !== 'number' ||
    !Number.isInteger(raw.frequencyMonths) ||
    raw.frequencyMonths < 1 ||
    raw.frequencyMonths > 600 ||
    typeof raw.firstDueYear !== 'number' ||
    !Number.isInteger(raw.firstDueYear) ||
    raw.firstDueYear < 0 ||
    raw.firstDueYear > 100 ||
    typeof raw.responsible !== 'string' ||
    !ROLES.has(raw.responsible) ||
    !isNonNegNum(raw.unitCost) ||
    (raw.serviceLifeYears !== null &&
      (typeof raw.serviceLifeYears !== 'number' ||
        !Number.isFinite(raw.serviceLifeYears) ||
        raw.serviceLifeYears < 1 ||
        raw.serviceLifeYears > 200)) ||
    !Array.isArray(raw.itemIds) ||
    !Array.isArray(raw.guids) ||
    typeof raw.instructions !== 'string' ||
    typeof raw.standard !== 'string'
  ) {
    return null;
  }

  const itemIds: string[] = [];
  for (const id of raw.itemIds) {
    if (typeof id !== 'string') return null;
    const t = id.trim();
    if (t && !itemIds.includes(t)) itemIds.push(t);
  }

  const guids: string[] = [];
  for (const g of raw.guids) {
    if (typeof g !== 'string') return null;
    const t = g.trim();
    if (t && !guids.includes(t)) guids.push(t);
  }

  const clean: MaintenanceTask = {
    code: raw.code.trim(),
    title: raw.title.trim(),
    system: raw.system as MaintenanceSystem,
    frequencyMonths: raw.frequencyMonths,
    firstDueYear: raw.firstDueYear,
    responsible: raw.responsible as MaintenanceRole,
    unitCost: raw.unitCost,
    serviceLifeYears: raw.serviceLifeYears === null ? null : Math.round(raw.serviceLifeYears),
    itemIds,
    guids,
    instructions: raw.instructions,
    standard: raw.standard
  };
  if (raw.estimated === true) clean.estimated = true;
  return clean;
}

/** Follows budget item renames/moves; keeps the maintenance task and its explicit GUIDs even if a budget item is deleted. */
export function followMaintenanceTask(task: MaintenanceTask, names: Followed): MaintenanceTask | null {
  if (task.itemIds.length === 0) return task;
  let changed = false;
  const next: string[] = [];
  for (const id of task.itemIds) {
    const moved = names.item(id);
    if (moved !== id) changed = true;
    if (moved !== null && !next.includes(moved)) next.push(moved);
  }
  return changed ? { ...task, itemIds: next } : task;
}

export function cleanMaintenanceManual(raw: unknown): MaintenanceManualMeta | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.buildingName !== 'string' ||
    typeof raw.address !== 'string' ||
    typeof raw.useType !== 'string' ||
    typeof raw.author !== 'string' ||
    typeof raw.handoverDate !== 'string' ||
    typeof raw.horizonYears !== 'number' ||
    !Number.isInteger(raw.horizonYears) ||
    raw.horizonYears < 1 ||
    raw.horizonYears > 100 ||
    typeof raw.generalUseRules !== 'string' ||
    typeof raw.emergencyInstructions !== 'string'
  ) {
    return null;
  }

  return {
    buildingName: raw.buildingName,
    address: raw.address,
    useType: raw.useType,
    author: raw.author,
    handoverDate: raw.handoverDate,
    horizonYears: raw.horizonYears,
    generalUseRules: raw.generalUseRules,
    emergencyInstructions: raw.emergencyInstructions
  };
}
