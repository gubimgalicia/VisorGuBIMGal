/**
 * Reader for the FIEBDC-3 records of technical information (`~X`) and of waste (`~R`),
 * stored verbatim in `Budget.rawRecords`. Never mutates `rawRecords`, so BC3 export
 * preserves every record losslessly.
 *
 * `~X` says of a concept its LER code (`ler`, whose value is a code), its mass in kg (`m`) and its volume in m3 (`v`).
 * That is no waste by itself: `~R` says how much of each component is wasted.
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
  /** The LER code of each concept, or the code of the class that names it, as the file writes it. */
  lerByConcept: ReadonlyMap<string, string>;
  /** `~R`: the components that leave waste in each concept. */
  wasteByConcept: ReadonlyMap<string, readonly Bc3WastePart[]>;
}

export interface Bc3WastePart {
  /** 0: what is lost when it is placed. 1 to 3: demolition, excavation and packaging. */
  kind: number;
  child: string;
  /** Of the first kind, the part of its quantity that is lost. Of the others, how much there is. */
  factor: number;
}

/**
 * True for a FIEBDC-3/2020 technical/environmental information record (`~X` with backslash-delimited fields).
 * Called in one line by `bc3Read.ts`. Plain unrecognized `~X` payloads without `\` still emit `unusedRecords`.
 */
export function isBc3EnvironmentalRecord(tag: string | undefined, payload?: string): boolean {
  if (!['X', 'R'].includes((tag ?? '').trim().toUpperCase())) return false;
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

/** `KIND \\ CHILD \\ { PROPERTY \\ VALUE \\ [UNIT] \\ }` */
function wastePart(field: string): Bc3WastePart | null {
  const cells = field.split('\\').map((cell) => cell.trim());
  const kind = Number(cells[0] || NaN);
  const child = bareCode(cells[1] ?? '');
  if (!child || ![0, 1, 2, 3].includes(kind)) return null;
  const wanted = kind === 0 ? 'rp' : 'r';
  for (let i = 2; i + 1 < cells.length; i += 3) {
    if (cells[i].toLowerCase() !== wanted) continue;
    const factor = parseNum(cells[i + 1]);
    return factor !== null && factor > 0 ? { kind, child, factor } : null;
  }
  return null;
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

  const lerByConcept = new Map<string, string>();
  const wasteByConcept = new Map<string, Bc3WastePart[]>();

  for (const raw of rawRecords) {
    const fields = raw.split('|');
    const tag = (fields[0] ?? '').replace('~', '').trim().toUpperCase();
    if (tag === 'R') {
      const parent = bareCode(fields[1] ?? '');
      const parts = fields.slice(2).flatMap((field) => wastePart(field) ?? []);
      if (parent && parts.length > 0) wasteByConcept.set(parent, [...(wasteByConcept.get(parent) ?? []), ...parts]);
      continue;
    }
    if (tag !== 'X') continue;

    const conceptRaw = (fields[1] ?? '').trim();
    const cells = (fields[2] ?? '').split('\\');
    // The mark that ends the last cell is not another one. A unit may be empty: `ler\Código LER\\`.
    if (cells.at(-1)?.trim() === '') cells.pop();
    const inThrees = cells.length % 3 === 0;
    while (cells.length > 0 && cells[cells.length - 1].trim() === '') cells.pop();
    if (cells.length === 0) continue;

    if (!conceptRaw) {
      // Definition table: FIEBDC-3/2020 uses triples `COD_IT \ DESCRIPCION \ UM \`
      const stride = inThrees ? 3 : cells.length % 2 === 0 ? 2 : 3;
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

    // The format has only pairs. Some files add the unit to each one, and that can only be told when they are odd.
    const withUnits = cells.length % 2 === 1 && cells.length % 3 === 0;
    const list = rawByConcept.get(concept) ?? [];
    for (let i = 0; i + 1 < cells.length; ) {
      const code = cells[i].trim();
      const rawValue = (cells[i + 1] ?? '').trim();
      if (code.toLowerCase() === 'ler') {
        if (rawValue) lerByConcept.set(concept, rawValue);
        i += withUnits ? 3 : 2;
        continue;
      }
      const num = parseNum(rawValue);
      if (code && num !== null) {
        // Detect optional 3rd inline unit cell (short unit token when next cell is not paired with a number)
        let inlineUnit = '';
        const maybeThird = (cells[i + 2] ?? '').trim();
        const maybeFourth = (cells[i + 3] ?? '').trim();
        if (
          withUnits &&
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

  const parsed: ParsedBc3Environmental = { definitions, valuesByConcept, lerByConcept, wasteByConcept };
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
  const code = `${m[1]} ${m[2]} ${m[3]}`;
  // Files often leave out the mark, and without it asbestos would be ordinary waste.
  return m[4] || ALWAYS_HAZARDOUS.has(code) ? `${code}*` : code;
}

/** Codes of building work that the European list only has with the mark of hazardous waste. */
const ALWAYS_HAZARDOUS = new Set([
  '17 01 06', '17 02 04', '17 03 01', '17 03 03', '17 04 09', '17 04 10', '17 05 03', '17 05 05', '17 05 07', '17 06 01', '17 06 03',
  '17 06 05', '17 08 01', '17 09 01', '17 09 02', '17 09 03', '15 01 10', '15 01 11', '15 02 02', '08 01 11', '08 01 17', '13 02 05'
]);

export interface Bc3WasteIndicator {
  ler: string;
  description: string;
  ratioPerUnit: number;
  unit: 'm3' | 't' | 'kg';
  /** Tonnes in each m3, when the file gives both. */
  density?: number;
}

function normalizeWasteUnit(unit: string): 'm3' | 't' | 'kg' {
  const u = unit.trim().toLowerCase().replace(/³/g, '3');
  if (u === 'm3' || u.startsWith('m3/') || u.includes('m3')) return 'm3';
  if (u === 't' || u === 'tm' || u === 'tn' || u.startsWith('t/') || u.includes('ton')) return 't';
  return 'kg';
}

type WasteOf = Map<string, { ler: string; kg: number; m3: number }>;
const wasteCache = new WeakMap<Budget['concepts'], { records: readonly string[]; of: Map<string, WasteOf> }>();

/** What one unit of a concept leaves, by its `~R` and those of what it is made of. Kilos and m3 are of the `~X` of each part. */
function wasteOfRecords(budget: Pick<Budget, 'rawRecords' | 'concepts'>, conceptKey: string): WasteOf {
  const parsed = parseBc3Environmental(budget.rawRecords);
  if (parsed.wasteByConcept.size === 0) return new Map();
  let known = wasteCache.get(budget.concepts);
  if (known?.records !== budget.rawRecords) {
    known = { records: budget.rawRecords, of: new Map() };
    wasteCache.set(budget.concepts, known);
  }
  const { of } = known;
  const codesOf = (key: string) => {
    const concept = conceptOf(budget, key);
    return [concept?.code ?? key, ...(concept?.aliases ?? [])].map(bareCode).filter(Boolean);
  };
  const lerOf = (code: string): string | null => {
    const written = parsed.lerByConcept.get(code);
    if (!written) return null;
    // It may be the code of a class of the file, which says the LER in its title: `ZZ18974`, «170101 (hormigón)».
    return normalizeLerCode(written) ?? normalizeLerCode(conceptOf(budget, bareCode(written))?.summary ?? '');
  };
  const visit = (key: string, above: ReadonlySet<string>): WasteOf => {
    const done = of.get(key);
    if (done) return done;
    const found: WasteOf = new Map();
    if (above.has(key)) return found;
    const add = (ler: string, kg: number, m3: number) => {
      const sum = found.get(ler) ?? { ler, kg: 0, m3: 0 };
      found.set(ler, { ler, kg: sum.kg + kg, m3: sum.m3 + m3 });
    };
    const lines = conceptOf(budget, key)?.breakdown ?? [];
    for (const { kind, child, factor } of codesOf(key).flatMap((code) => parsed.wasteByConcept.get(code) ?? [])) {
      const ler = lerOf(child);
      const values = parsed.valuesByConcept.get(child) ?? [];
      const value = (code: string) => values.find((v) => v.code.toLowerCase() === code)?.value ?? 0;
      const used = kind === 0 ? lines.filter((l) => bareCode(l.code) === child).reduce((sum, l) => sum + l.factor * l.yield, 0) : 1;
      if (ler) add(ler, used * factor * value('m'), used * factor * value('v'));
    }
    const inside = new Set([...above, key]);
    for (const line of lines) {
      if (/[%&]/.test(line.code)) continue;
      const quantity = line.factor * line.yield;
      for (const { ler, kg, m3 } of visit(line.code, inside).values()) add(ler, quantity * kg, quantity * m3);
    }
    of.set(key, found);
    return found;
  };
  return visit(conceptKey, new Set());
}

/** The waste that a file gives for a concept: by its `~R`, or by indicators of `~X` whose own code is one of waste (`RCD_170101`). */
export function wasteIndicatorsForConcept(
  budget: Pick<Budget, 'rawRecords' | 'concepts'>,
  conceptKey: string
): Bc3WasteIndicator[] {
  if (budget.rawRecords.length === 0) return [];
  const ofRecords = [...wasteOfRecords(budget, conceptKey).values()].flatMap(({ ler, kg, m3 }): Bc3WasteIndicator[] => {
    if (kg > 0) return [{ ler, description: '', ratioPerUnit: kg, unit: 'kg', ...(m3 > 0 ? { density: kg / 1000 / m3 } : {}) }];
    return m3 > 0 ? [{ ler, description: '', ratioPerUnit: m3, unit: 'm3' }] : [];
  });
  if (ofRecords.length > 0) return ofRecords;
  const vals = environmentalForConcept(budget, conceptKey);
  const out: Bc3WasteIndicator[] = [];
  for (const v of vals) {
    if (v.value <= 0 || /^(?:m|v|d|ce)$/i.test(v.code)) continue;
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
  /** The renewable and the other, when they come apart. */
  let primary: number | null = null;
  let gwpTotal = false;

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
    } else if (/^(?:GWP|CO2)[-_ ]?(?:FOSSIL|FOSIL|BIOGENIC|LULUC)/.test(code)) {
      // Parts of the total, which is what counts.
      continue;
    } else if (/^PE(?:N)?RT$/.test(code)) {
      primary = (primary ?? 0) + v.value;
    } else if (
      /^(?:ECO2|CO2|CO2E|GWP|HUELLA|CARBON|EMISION|EMISSIONS)/.test(code) ||
      /\b(?:CO2|CO₂|GWP|CARBONO|CARBON)\b/.test(desc)
    ) {
      const isTotal = /^GWP[-_ ]?TOTAL$/.test(code);
      if (!gwpTotal || isTotal) gwp = unit.startsWith('t') ? v.value * 1000 : v.value;
      gwpTotal ||= isTotal;
    } else if (
      /^(?:CE$|EE|EN|ENERGIA|ENERGY|MJ|CED)/.test(code) ||
      /\b(?:ENERG[IÍ]A|ENERG[EÉ]TICO|ENERGY|MJ|KWH)\b/.test(desc)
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
  energy ??= primary;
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
