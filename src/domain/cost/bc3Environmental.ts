/**
 * Reader for FIEBDC-3/2020 technical and environmental information records (`~X`)
 * stored verbatim in `Budget.rawRecords`. Never mutates `rawRecords`, so BC3 export
 * preserves every `~X` record losslessly.
 *
 * Used by both C2 (construction waste / LER indicators) and C3 (carbon footprint &
 * EN 15804 environmental indicators).
 */

import { conceptOf, type Budget } from './types';

export interface Bc3EnvDefinition {
  code: string;
  description: string;
  unit: string;
}

export interface Bc3EnvValue {
  code: string;
  description: string;
  unit: string;
  value: number;
  rawValue: string;
}

export interface ParsedBc3Environmental {
  /** Catalog of indicator definitions from `~X||COD\DESC\UNIT\...|`. */
  definitions: ReadonlyMap<string, Bc3EnvDefinition>;
  /** Indicator values keyed by bare concept code. */
  valuesByConcept: ReadonlyMap<string, readonly Bc3EnvValue[]>;
}

/**
 * True for a FIEBDC-3/2020 technical/environmental information record (`~X` with backslash-delimited fields).
 * Called in one line by `bc3Read.ts`. Plain unrecognized `~X` payloads without `\` still emit `unusedRecords`.
 */
export function isBc3EnvironmentalRecord(tag: string | undefined, payload?: string): boolean {
  if ((tag ?? '').trim().toUpperCase() !== 'X') return false;
  return payload === undefined || payload.includes('\\');
}

function bareCode(code: string): string {
  return code.trim().replace(/#+$/, '');
}

function parseNum(text: string): number | null {
  const clean = text.trim();
  if (!clean) return null;
  const normalized = /^[-+]?\d*,\d*$/.test(clean) ? clean.replace(',', '.') : clean;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

const cache = new WeakMap<readonly string[], ParsedBc3Environmental>();

/**
 * Parses `~X` records from `budget.rawRecords` (cached by array reference).
 *
 * Supports both FIEBDC-3/2020 forms:
 * - Definition table: `~X||COD_IT\DESCRIPCION\UM\COD_IT2\DESCRIPCION2\UM2\|` (3-cell stride; also 2-cell fallback)
 * - Concept values:   `~X|CONCEPTO|COD_IT\VALOR\COD_IT2\VALOR2\|` (2-cell stride, or inline `COD\VALOR\UNIT` when a 3rd non-numeric unit follows)
 */
export function parseBc3Environmental(rawRecords: readonly string[]): ParsedBc3Environmental {
  const hit = cache.get(rawRecords);
  if (hit) return hit;

  const definitions = new Map<string, Bc3EnvDefinition>();
  const rawByConcept = new Map<string, Array<{ code: string; value: number; rawValue: string; inlineUnit: string }>>();

  for (const raw of rawRecords) {
    const fields = raw.split('|');
    const tag = (fields[0] ?? '').trim().toUpperCase();
    if (tag !== 'X') continue;

    const conceptRaw = (fields[1] ?? '').trim();
    const cells = (fields[2] ?? '').split('\\');
    while (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
    if (cells.length === 0) continue;

    if (!conceptRaw) {
      // Definition table: FIEBDC-3/2020 uses triples `COD_IT \ DESCRIPCION \ UM \`
      const stride = cells.length >= 3 && cells.length % 3 === 0 ? 3 : cells.length % 2 === 0 ? 2 : 3;
      for (let i = 0; i + 1 < cells.length; i += stride) {
        const code = cells[i].trim();
        const description = (cells[i + 1] ?? '').trim();
        const unit = stride === 3 ? (cells[i + 2] ?? '').trim() : '';
        if (code) definitions.set(code.toUpperCase(), { code, description: description || code, unit });
      }
      continue;
    }

    const concept = bareCode(conceptRaw);
    if (!concept) continue;

    const list = rawByConcept.get(concept) ?? [];
    for (let i = 0; i + 1 < cells.length; ) {
      const code = cells[i].trim();
      const rawValue = (cells[i + 1] ?? '').trim();
      const num = parseNum(rawValue);
      if (code && num !== null) {
        // Detect optional 3rd inline unit cell (short unit token when next cell is not paired with a number)
        let inlineUnit = '';
        const maybeThird = (cells[i + 2] ?? '').trim();
        const maybeFourth = (cells[i + 3] ?? '').trim();
        if (
          maybeThird &&
          parseNum(maybeThird) === null &&
          !definitions.has(maybeThird.toUpperCase()) &&
          (i + 2 === cells.length - 1 || (maybeFourth !== '' && parseNum(maybeFourth) === null))
        ) {
          inlineUnit = maybeThird;
          i += 3;
        } else {
          i += 2;
        }
        const existingIdx = list.findIndex((e) => e.code.toUpperCase() === code.toUpperCase());
        const entry = { code, value: num, rawValue, inlineUnit };
        if (existingIdx >= 0) list[existingIdx] = entry;
        else list.push(entry);
      } else {
        i += 2;
      }
    }
    if (list.length > 0) rawByConcept.set(concept, list);
  }

  const valuesByConcept = new Map<string, Bc3EnvValue[]>();
  for (const [concept, list] of rawByConcept) {
    valuesByConcept.set(
      concept,
      list.map((e) => {
        const def = definitions.get(e.code.toUpperCase());
        return {
          code: def?.code ?? e.code,
          description: def?.description ?? e.code,
          unit: e.inlineUnit || def?.unit || '',
          value: e.value,
          rawValue: e.rawValue
        };
      })
    );
  }

  const parsed: ParsedBc3Environmental = { definitions, valuesByConcept };
  cache.set(rawRecords, parsed);
  return parsed;
}

/** Resolves all `~X` technical/environmental values attached to `conceptKey` (including `aliases`). */
export function environmentalForConcept(
  budget: Pick<Budget, 'rawRecords' | 'concepts'>,
  conceptKey: string
): Bc3EnvValue[] {
  if (budget.rawRecords.length === 0) return [];
  const parsed = parseBc3Environmental(budget.rawRecords);
  if (parsed.valuesByConcept.size === 0) return [];

  const concept = conceptOf(budget, conceptKey);
  const candidates = [concept?.code ?? conceptKey, ...(concept?.aliases ?? [])].map(bareCode).filter(Boolean);
  const out: Bc3EnvValue[] = [];
  const seen = new Set<string>();
  for (const code of candidates) {
    for (const v of parsed.valuesByConcept.get(code) ?? []) {
      const k = v.code.toUpperCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(v);
      }
    }
  }
  return out;
}

/** Formats a 6-digit LER code with optional asterisk into canonical `XX XX XX*` form. */
export function normalizeLerCode(raw: string): string | null {
  const m = raw.trim().match(/(?:^|[^0-9])(\d{2})[\s.-]?(\d{2})[\s.-]?(\d{2})(\*?)(?:$|[^0-9])/);
  if (!m) return null;
  return `${m[1]} ${m[2]} ${m[3]}${m[4]}`;
}

export interface Bc3WasteIndicator {
  ler: string;
  description: string;
  ratioPerUnit: number;
  unit: 'm3' | 't' | 'kg';
}

function normalizeWasteUnit(unit: string): 'm3' | 't' | 'kg' {
  const u = unit.trim().toLowerCase().replace(/³/g, '3');
  if (u === 'm3' || u.startsWith('m3/') || u.includes('m3')) return 'm3';
  if (u === 't' || u === 'tm' || u === 'tn' || u.startsWith('t/') || u.includes('ton')) return 't';
  return 'kg';
}

/** Extracts construction-waste indicators (LER codes or `RCD_*`/`RES_*` indicators) from `~X` for a concept. */
export function wasteIndicatorsForConcept(
  budget: Pick<Budget, 'rawRecords' | 'concepts'>,
  conceptKey: string
): Bc3WasteIndicator[] {
  const vals = environmentalForConcept(budget, conceptKey);
  const out: Bc3WasteIndicator[] = [];
  for (const v of vals) {
    if (v.value <= 0) continue;
    const lerFromCode = normalizeLerCode(v.code);
    const lerFromDesc = normalizeLerCode(v.description);
    const isWasteTag = /^(?:RCD|RES|LER|EWC|WASTE)/i.test(v.code) || /\b(?:LER|RCD|RESIDUO|WASTE)\b/i.test(v.description);
    const ler = lerFromCode ?? (isWasteTag ? (lerFromDesc ?? '17 09 04') : null);
    if (!ler) continue;
    out.push({
      ler,
      description: v.description,
      ratioPerUnit: v.value,
      unit: normalizeWasteUnit(v.unit)
    });
  }
  return out;
}

export interface Bc3CarbonIndicators {
  /** Global Warming Potential in kg CO₂e per budget unit. */
  gwpKgCo2e: number | null;
  /** Optional lifecycle stage breakdown when provided in `~X`. */
  a1a3KgCo2e?: number;
  a4KgCo2e?: number;
  a5KgCo2e?: number;
  c1c4KgCo2e?: number;
  /** Embodied energy in MJ per budget unit. */
  energyMj: number | null;
  /** Water footprint in m³ per budget unit. */
  waterM3: number | null;
  /** Acidification in kg SO₂e per budget unit. */
  acidificationKgSo2e: number | null;
}

/** Extracts environmental/carbon indicators (CO₂e, energy MJ, water m³, acidification) from `~X` for a concept. */
export function carbonIndicatorsForConcept(
  budget: Pick<Budget, 'rawRecords' | 'concepts'>,
  conceptKey: string
): Bc3CarbonIndicators | null {
  const vals = environmentalForConcept(budget, conceptKey);
  if (vals.length === 0) return null;

  let gwp: number | null = null;
  let a1a3: number | undefined;
  let a4: number | undefined;
  let a5: number | undefined;
  let c1c4: number | undefined;
  let energy: number | null = null;
  let water: number | null = null;
  let acid: number | null = null;

  for (const v of vals) {
    if (v.value < 0 && !/CO2|GWP/i.test(v.code) && !/CO2|GWP/i.test(v.description)) continue;
    const code = v.code.toUpperCase();
    const desc = v.description.toUpperCase();
    const unit = v.unit.trim().toLowerCase();

    if (/^(?:GWP_A1A3|CO2_A1A3|A1A3|A1-A3)$/.test(code)) {
      a1a3 = unit.startsWith('t') ? v.value * 1000 : v.value;
    } else if (/^(?:GWP_A4|CO2_A4|A4)$/.test(code)) {
      a4 = unit.startsWith('t') ? v.value * 1000 : v.value;
    } else if (/^(?:GWP_A5|CO2_A5|A5)$/.test(code)) {
      a5 = unit.startsWith('t') ? v.value * 1000 : v.value;
    } else if (/^(?:GWP_C|CO2_C|C1C4|C1-C4)$/.test(code)) {
      c1c4 = unit.startsWith('t') ? v.value * 1000 : v.value;
    } else if (
      /^(?:CO2|CO2E|GWP|HUELLA|CARBON|EMISION|EMISSIONS)/.test(code) ||
      /\b(?:CO2|CO₂|GWP|CARBONO|CARBON)\b/.test(desc)
    ) {
      gwp = unit.startsWith('t') ? v.value * 1000 : v.value;
    } else if (
      /^(?:EE|EN|ENERGIA|ENERGY|MJ|PENRT|PERT|CED)/.test(code) ||
      /\b(?:ENERG[IÍ]A|ENERGY|MJ|KWH)\b/.test(desc)
    ) {
      if (unit.includes('gj')) energy = v.value * 1000;
      else if (unit.includes('kwh')) energy = v.value * 3.6;
      else energy = v.value;
    } else if (
      /^(?:AGUA|WATER|H2O|FW|WDP)/.test(code) ||
      /\b(?:AGUA|AUGA|WATER|H[IÍ]DRIC)\b/.test(desc)
    ) {
      water = unit === 'l' || unit === 'lt' || unit.startsWith('l/') ? v.value / 1000 : v.value;
    } else if (
      /^(?:AP|ACID|SO2)/.test(code) ||
      /\b(?:ACIDIFIC|SO2|SO₂)\b/.test(desc)
    ) {
      acid = v.value;
    }
  }

  if (gwp === null && (a1a3 !== undefined || a4 !== undefined || a5 !== undefined || c1c4 !== undefined)) {
    gwp = (a1a3 ?? 0) + (a4 ?? 0) + (a5 ?? 0) + (c1c4 ?? 0);
  }
  if (gwp === null && energy === null && water === null && acid === null) return null;
  return {
    gwpKgCo2e: gwp,
    ...(a1a3 !== undefined ? { a1a3KgCo2e: a1a3 } : {}),
    ...(a4 !== undefined ? { a4KgCo2e: a4 } : {}),
    ...(a5 !== undefined ? { a5KgCo2e: a5 } : {}),
    ...(c1c4 !== undefined ? { c1c4KgCo2e: c1c4 } : {}),
    energyMj: energy,
    waterM3: water,
    acidificationKgSo2e: acid
  };
}
