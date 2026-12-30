import { t } from '../../shared/i18n';
import { activeBaseline, baselinesOf } from './tracking';
import { buildWbsTree, wbsPartFromName, WBS_SEPARATOR, type WbsNode } from './wbs';
import { child, children, childText, leaf, parseXml, writeXml, type XmlOut } from '../xml/xmlTree';
import {
  calendarOf,
  compileWorkCalendar,
  DEFAULT_WORKDAYS,
  diffScheduleDays,
  snapToWorkingDay
} from './calendar';
import { countLeftOut, finishMoved, repeatedDates, type LeftOutException } from './importChecks';
import { demandOf } from './resources';
import {
  addDaysIso,
  diffDaysIso,
  remainingDays,
  resolveScheduleDates,
  todayIsoUtc
} from './schedule';
import {
  isValidConstructionMethod,
  isValidSiteEquipment,
  isValidStepInstallSpec,
  type SiteEquipment,
  type StepInstallSpec
} from './constructabilityTypes';
import {
  isValidBaseline,
  isValidBaselineList,
  isValidCrewDistance,
  isValidStationAdvance,
  isValidIsoDate,
  isValidLinkType,
  isValidPlanResource,
  isValidStepAssignment,
  isValidStepConstraint,
  isValidStepLeveling,
  isValidStepProduction,
  isValidStepKind,
  isValidWorkCalendar,
  normalizeStepLinks,
  rollIsoDate,
  rollPlanDates,
  SCHEDULE_4D_VERSION,
  type BaselineDates,
  type ConstraintType,
  type ConstructionSchedule,
  type LinkType,
  type NamedCalendar,
  type PlanResource,
  type ScheduleStep,
  type StepAssignment,
  type StepConstraint,
  type StepDependency,
  type StepKind,
  type StepPsetFilter,
  type WorkCalendar,
  MAX_BASELINES,
  type ScheduleBaseline,
  cleanCostLinks
} from './types';

/**
 * 13-column CSV format (compatible with godot_4d v0.7.3 schedule CSV).
 */
export const SCHEDULE_CSV_COLUMNS = [
  'id',
  'name',
  'phase',
  'kind',
  'start_date',
  'end_date',
  'duration_days',
  'depends_on',
  'lag_days',
  'color',
  'ifc_guids',
  'pset_filter',
  'notes'
] as const;

/** Added after the 13 standard columns only when some task has a constraint or a deadline. */
const CSV_CONSTRAINT_COLUMNS = ['constraint_type', 'constraint_date', 'deadline'] as const;
/** Likewise, only when some task has progress. */
const CSV_PROGRESS_COLUMNS = ['percent_complete', 'actual_start', 'actual_finish'] as const;
/** Likewise, only when some task states its days left. */
const CSV_REMAINING_COLUMNS = ['remaining_days'] as const;
/** Likewise, only when some task does not advance forward. */
const CSV_ADVANCE_COLUMNS = ['station_advance'] as const;

function normalizeDateString(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const iso = rollIsoDate(trimmed.slice(0, 10));
  if (iso) return iso;
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (dmy) {
    const candidate = rollIsoDate(`${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`);
    if (candidate) return candidate;
  }
  return fallback;
}

function normalizeStepKind(raw: unknown): StepKind {
  if (isValidStepKind(raw)) return raw;
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'demolish' || s === 'demolicion' || s === 'demolición' || s === 'remove') return 'demolish';
  if (s === 'temporary' || s === 'temporal' || s === 'provisional') return 'temporary';
  return 'construct';
}

function formatPsetFilter(f?: StepPsetFilter): string {
  if (!f || !f.property.trim()) return '';
  return f.pset?.trim()
    ? `${f.pset.trim()}:${f.property.trim()}=${f.value.trim()}`
    : `${f.property.trim()}=${f.value.trim()}`;
}

function parsePsetFilter(raw: string): StepPsetFilter | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  const eqIdx = s.indexOf('=');
  const lhs = eqIdx >= 0 ? s.slice(0, eqIdx).trim() : s;
  const value = eqIdx >= 0 ? s.slice(eqIdx + 1).trim() : '';
  const colonIdx = lhs.indexOf(':');
  if (colonIdx >= 0) {
    const pset = lhs.slice(0, colonIdx).trim();
    const property = lhs.slice(colonIdx + 1).trim();
    return property ? { pset: pset || undefined, property, value } : undefined;
  }
  return lhs ? { property: lhs, value } : undefined;
}

/** Text or number: other programs write ids as either. */
const idText = (raw: unknown): string =>
  typeof raw === 'string' ? raw.trim() : typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : '';

/** An id alone or with its link type; between quotes when it could be read as something else. */
const TYPED_LINK_TOKEN_RE = /^("(?:[^"]|"")*"|.+):(FS|SS|FF|SF)([+-]\d+)?$/i;
const QUOTED_ID_RE = /^"((?:[^"]|"")*)"$/;

const quoteId = (id: string): string =>
  /[;,"]/.test(id) || TYPED_LINK_TOKEN_RE.test(id) ? `"${id.replace(/"/g, '""')}"` : id;
const unquoteId = (raw: string): string => {
  const quoted = QUOTED_ID_RE.exec(raw.trim());
  return quoted ? quoted[1].replace(/""/g, '"').trim() : raw.trim();
};

/**
 * Tokens between `;` or `,` that are not inside quotes. A quote opens only at the start of an id:
 * older exports wrote `P12";P14"` as it is.
 */
const splitDepends = (cell: string): string[] => cell.match(/\s*"(?:[^"]|"")*"[^;,]*|[^;,]+/g) ?? [];

const isTypedToken = (token: string): boolean => !QUOTED_ID_RE.test(token) && TYPED_LINK_TOKEN_RE.test(token);

function parseDependsToken(token: string, defaultLag: number): StepDependency | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const m = isTypedToken(trimmed) ? TYPED_LINK_TOKEN_RE.exec(trimmed) : null;
  if (m) {
    const predId = unquoteId(m[1]);
    if (!predId) return null;
    const type = m[2].toUpperCase() as LinkType;
    const lag = m[3] ? Math.round(Number(m[3])) : 0;
    return { pred_id: predId, type, lag_days: Number.isFinite(lag) ? lag : 0 };
  }
  const predId = unquoteId(trimmed);
  return predId ? { pred_id: predId, type: 'FS', lag_days: defaultLag } : null;
}

function formatDependsCsvCell(step: ScheduleStep): string {
  const links = normalizeStepLinks(step);
  if (links.length === 0) return '';
  const allPlainFs = links.every((l) => l.type === 'FS' && l.lag_days === step.lag_days);
  if (allPlainFs) {
    return links.map((l) => quoteId(l.pred_id)).join(';');
  }
  return links
    .map((l) => {
      const lagPart = l.lag_days === 0 ? '' : l.lag_days > 0 ? `+${l.lag_days}` : `${l.lag_days}`;
      return `${quoteId(l.pred_id)}:${l.type}${lagPart}`;
    })
    .join(';');
}

function coerceCalendar(raw: unknown): WorkCalendar | undefined {
  if (!isValidWorkCalendar(raw)) return undefined;
  return {
    mode: raw.mode,
    ...(raw.workdays ? { workdays: [...raw.workdays] } : {}),
    ...(raw.holidays ? { holidays: [...raw.holidays] } : {})
  };
}

/** Items that can be read, the first one of each id. One that cannot must not cost the plan. */
function coerceList<T extends { id: string }>(raw: unknown, read: (item: Record<string, unknown>, id: string) => T | undefined): T[] {
  const byId = new Map<string, T>();
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = idText(item?.id);
    const value = id && !byId.has(id) ? read(item, id) : undefined;
    if (value) byId.set(id, value);
  }
  return [...byId.values()];
}

const coerceNamedCalendar = (item: Record<string, unknown>, id: string): NamedCalendar | undefined => {
  const calendar = coerceCalendar(item);
  return calendar && { ...calendar, id, name: idText(item.name) || id };
};

const coerceResource = (item: Record<string, unknown>, id: string): PlanResource | undefined => {
  const { kind, units, availability } = item;
  const resource: unknown = { id, name: idText(item.name) || id, kind, units, ...(availability ? { availability } : {}) };
  return isValidPlanResource(resource) ? resource : undefined;
};

function coerceAssignments(raw: unknown): StepAssignment[] {
  return (Array.isArray(raw) ? raw : [])
    .map((a: unknown) => (a && typeof a === 'object' ? { ...a, resource_id: idText((a as Partial<StepAssignment>).resource_id) } : a))
    .filter(isValidStepAssignment)
    .map(({ resource_id, units }) => ({ resource_id, units }));
}

function coerceRawStep(raw: Record<string, unknown>, idx: number, baseDate: string): ScheduleStep {
  const id = idText(raw.id) || `S${idx + 1}`;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : t('schedule4d.defaultStepName', { n: idx + 1 });
  const phase = typeof raw.phase === 'string' && raw.phase.trim() ? raw.phase.trim() : t('schedule4d.defaultPhase');
  const kind = normalizeStepKind(raw.kind ?? raw.type);
  const startDate = normalizeDateString(raw.start_date ?? raw.startDate, baseDate);
  const rawDurValue = raw.duration_days ?? raw.durationDays ?? raw.duration;
  const rawDur =
    rawDurValue === undefined || rawDurValue === null || String(rawDurValue).trim() === ''
      ? NaN
      : Number(rawDurValue);
  const rawEnd = raw.end_date ?? raw.endDate;
  const parsedEnd = typeof rawEnd === 'string' ? normalizeDateString(rawEnd, '') : '';
  const durationDays =
    Number.isFinite(rawDur) && rawDur >= 0
      ? Math.round(rawDur) // 0 is a milestone
      : parsedEnd && isValidIsoDate(parsedEnd)
        ? Math.max(0, diffDaysIso(startDate, parsedEnd))
        : 7;
  const endDate = parsedEnd && isValidIsoDate(parsedEnd) ? parsedEnd : addDaysIso(startDate, durationDays);

  const lagRaw = Number(raw.lag_days ?? raw.lagDays ?? 0);
  const lag_days = Number.isFinite(lagRaw) ? Math.round(lagRaw) : 0;

  let links: StepDependency[] | undefined;
  if (Array.isArray(raw.links)) {
    const parsed: StepDependency[] = [];
    for (const item of raw.links) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const predId = idText(rec.pred_id);
      if (!predId || predId === id) continue;
      const type: LinkType = isValidLinkType(rec.type) ? rec.type : 'FS';
      const l = Number(rec.lag_days ?? 0);
      parsed.push({ pred_id: predId, type, lag_days: Number.isFinite(l) ? Math.round(l) : 0 });
    }
    links = parsed;
  }

  const dependsRaw = raw.depends_on ?? raw.dependsOn;
  let depends_on: string[];
  if (!links) {
    const rawTokens = Array.isArray(dependsRaw)
      ? dependsRaw.map((d) => String(d).trim()).filter(Boolean)
      : typeof dependsRaw === 'string'
        ? splitDepends(dependsRaw).map((d) => d.trim()).filter(Boolean)
        : [];
    const parsedTokens = rawTokens
      .map((tok) => parseDependsToken(tok, lag_days))
      .filter((x): x is StepDependency => Boolean(x));
    const hasTyped = rawTokens.some(isTypedToken);
    if (hasTyped) {
      links = parsedTokens;
    }
    depends_on = [...new Set(parsedTokens.map((l) => l.pred_id))];
  } else {
    depends_on = [...new Set(links.map((l) => l.pred_id))];
  }

  const constraint: unknown = raw.constraint ?? {
    type: String(raw.constraint_type ?? '').trim().toUpperCase(),
    date: normalizeDateString(raw.constraint_date, '')
  };
  const deadline = normalizeDateString(raw.deadline, '');
  const percent = Math.min(100, Math.max(0, Math.round(Number(raw.percent_complete ?? 0)) || 0));
  // Progress without dates starts on the planned day.
  const actualStart = normalizeDateString(raw.actual_start, percent > 0 ? startDate : '');
  const lastDay = endDate > startDate ? addDaysIso(endDate, -1) : startDate;
  let actualFinish = actualStart ? normalizeDateString(raw.actual_finish, percent === 100 ? lastDay : '') : '';
  if (actualFinish && actualFinish < actualStart) actualFinish = actualStart;

  const remainingRaw = String(raw.remaining_days ?? '').trim();
  const remaining = remainingRaw === '' ? NaN : Math.round(Number(remainingRaw));

  const guidsRaw = raw.ifc_guids ?? raw.ifcGuids ?? raw.guids;
  const ifc_guids = Array.isArray(guidsRaw)
    ? guidsRaw.map((g) => String(g).trim()).filter(Boolean)
    : typeof guidsRaw === 'string'
      ? guidsRaw.split(/[;,]/).map((g) => g.trim()).filter(Boolean)
      : [];

  let pset_filter: StepPsetFilter | undefined;
  const rawPf = raw.pset_filter ?? raw.psetFilter;
  if (typeof rawPf === 'string') {
    pset_filter = parsePsetFilter(rawPf);
  } else if (rawPf && typeof rawPf === 'object' && !Array.isArray(rawPf)) {
    const obj = rawPf as Record<string, unknown>;
    if (typeof obj.property === 'string' && obj.property.trim()) {
      pset_filter = {
        pset: typeof obj.pset === 'string' && obj.pset.trim() ? obj.pset.trim() : undefined,
        property: obj.property.trim(),
        value: typeof obj.value === 'string' ? obj.value.trim() : ''
      };
    }
  }

  const calendarId = idText(raw.calendar_id);
  const assignments = coerceAssignments(raw.assignments);
  const costLinks = cleanCostLinks(raw.cost_links);

  const ifc_classes = Array.isArray(raw.ifc_classes)
    ? raw.ifc_classes.map((c) => String(c).trim()).filter(Boolean)
    : undefined;

  return {
    id,
    name,
    phase,
    kind,
    duration_days: durationDays,
    start_date: startDate,
    end_date: endDate,
    depends_on,
    lag_days: links && links.length > 0 ? links[0].lag_days : lag_days,
    ...(links ? { links } : {}),
    ...(isValidStepConstraint(constraint) ? { constraint: { type: constraint.type, date: constraint.date } } : {}),
    ...(deadline ? { deadline } : {}),
    ...(isValidStationAdvance(raw.station_advance) ? { station_advance: raw.station_advance } : {}),
    ...(actualStart ? { actual_start: actualStart, percent_complete: actualFinish ? 100 : percent } : {}),
    ...(actualStart && !actualFinish && Number.isFinite(remaining) ? { remaining_days: remaining } : {}),
    ...(actualFinish ? { actual_finish: actualFinish } : {}),
    color: typeof raw.color === 'string' && raw.color.trim() ? raw.color.trim() : undefined,
    ifc_guids,
    pset_filter,
    selection_set_id:
      typeof raw.selection_set_id === 'string' && raw.selection_set_id.trim()
        ? raw.selection_set_id.trim()
        : undefined,
    ifc_classes: ifc_classes && ifc_classes.length > 0 ? ifc_classes : undefined,
    storey: typeof raw.storey === 'string' && raw.storey.trim() ? raw.storey.trim() : undefined,
    notes: typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : undefined,
    install: isValidStepInstallSpec(raw.install) ? { ...(raw.install as StepInstallSpec) } : undefined,
    ...(isValidStepProduction(raw.production) ? { production: { ...raw.production } } : {}),
    ...(calendarId ? { calendar_id: calendarId } : {}),
    ...(assignments.length > 0 ? { assignments } : {}),
    ...(costLinks ? { cost_links: costLinks } : {}),
    ...(typeof raw.actual_cost === 'number' && raw.actual_cost >= 0 && Number.isFinite(raw.actual_cost) ? { actual_cost: raw.actual_cost } : {}),
    ...(isValidStepLeveling(raw.leveling) ? { leveling: { ...raw.leveling } } : {})
  };
}

/** Parses `construction_steps.json` (both object envelope and bare step arrays). */
export function parseScheduleJson(text: string): ConstructionSchedule {
  const parsed = rollPlanDates(JSON.parse(text));
  const baseDate = todayIsoUtc();

  if (Array.isArray(parsed)) {
    const steps = parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => coerceRawStep(item, idx, baseDate));
    if (steps.length === 0) throw new Error(t('schedule4d.errNoTasks'));
    return resolveScheduleDates({
      version: SCHEDULE_4D_VERSION,
      project_name: t('schedule4d.defaultProjectName'),
      start_date: steps[0]?.start_date ?? baseDate,
      steps
    }).schedule;
  }

  if (parsed && typeof parsed === 'object') {
    const obj = parsed as Record<string, unknown>;
    const rawSteps = Array.isArray(obj.steps) ? obj.steps : [];
    const startDate = normalizeDateString(obj.start_date ?? obj.startDate, baseDate);
    const steps = rawSteps
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => coerceRawStep(item, idx, startDate));
    // Any other JSON file would replace the plan with an empty one.
    if (steps.length === 0) throw new Error(t('schedule4d.errNoTasks'));
    const calendar = coerceCalendar(obj.calendar);
    const calendars = coerceList(obj.calendars, coerceNamedCalendar);
    const resources = coerceList(obj.resources, coerceResource);
    const statusDate = normalizeDateString(obj.status_date, '');
    const default_method = isValidConstructionMethod(obj.default_method)
      ? obj.default_method
      : undefined;
    const site_equipment: SiteEquipment[] | undefined = Array.isArray(obj.site_equipment)
      ? obj.site_equipment.filter(isValidSiteEquipment).map((eq) => ({
          ...eq,
          base: [eq.base[0], eq.base[1], eq.base[2]] as [number, number, number]
        }))
      : undefined;
    return resolveScheduleDates({
      version: typeof obj.version === 'string' ? obj.version : SCHEDULE_4D_VERSION,
      project_name:
        typeof obj.project_name === 'string' && obj.project_name.trim()
          ? obj.project_name.trim()
          : t('schedule4d.defaultProjectName'),
      start_date: startDate,
      ...(calendar ? { calendar } : {}),
      ...(calendars.length > 0 ? { calendars } : {}),
      ...(resources.length > 0 ? { resources } : {}),
      ...(statusDate ? { status_date: statusDate } : {}),
      ...(isValidBaseline(obj.baseline) ? { baseline: obj.baseline } : {}),
      ...(isValidBaselineList(obj.baselines) ? { baselines: obj.baselines } : {}),
      ...(isValidCrewDistance(obj.crew_distance_m) ? { crew_distance_m: obj.crew_distance_m } : {}),
      ...(default_method ? { default_method } : {}),
      ...(site_equipment && site_equipment.length > 0 ? { site_equipment } : {}),
      steps
    }).schedule;
  }

  throw new Error(t('schedule4d.errInvalidJson'));
}

export function serializeScheduleJson(schedule: ConstructionSchedule): string {
  return JSON.stringify(schedule, null, 2);
}

function escapeCsv(val: string | number): string {
  const s = String(val);
  if (s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Exports the 4D schedule in the 13-column CSV format (UTF-8 BOM). */
export function exportScheduleCsv(schedule: ConstructionSchedule): string {
  const resolved = resolveScheduleDates(schedule).schedule;
  const withConstraints = resolved.steps.some((s) => s.constraint || s.deadline);
  const withProgress = resolved.steps.some((s) => s.actual_start);
  const withAdvance = resolved.steps.some((s) => s.station_advance && s.station_advance !== 'forward');
  const withRemaining = resolved.steps.some((s) => s.remaining_days !== undefined);
  const lines = [
    [
      ...SCHEDULE_CSV_COLUMNS,
      ...(withConstraints ? CSV_CONSTRAINT_COLUMNS : []),
      ...(withProgress ? CSV_PROGRESS_COLUMNS : []),
      ...(withRemaining ? CSV_REMAINING_COLUMNS : []),
      ...(withAdvance ? CSV_ADVANCE_COLUMNS : [])
    ].join(',')
  ];
  for (const s of resolved.steps) {
    lines.push(
      [
        s.id,
        s.name,
        s.phase,
        s.kind,
        s.start_date,
        s.end_date,
        s.duration_days,
        formatDependsCsvCell(s),
        s.lag_days,
        s.color ?? '',
        s.ifc_guids.join(';'),
        formatPsetFilter(s.pset_filter),
        s.notes ?? '',
        ...(withConstraints ? [s.constraint?.type ?? '', s.constraint?.date ?? '', s.deadline ?? ''] : []),
        ...(withProgress ? [s.percent_complete ?? 0, s.actual_start ?? '', s.actual_finish ?? ''] : []),
        ...(withRemaining ? [s.remaining_days ?? ''] : []),
        ...(withAdvance ? [s.station_advance ?? ''] : [])
      ]
        .map(escapeCsv)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

/** The separator that the header line uses most: Excel writes `;` where the decimal mark is a comma. */
function csvSeparator(text: string): string {
  const header = (/^\s*([^\r\n]*)/.exec(text)?.[1] ?? '').replace(/"[^"]*"/g, '');
  const count = (separator: string) => header.split(separator).length;
  return [',', ';', '\t'].reduce((best, s) => (count(s) > count(best) ? s : best));
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const separator = csvSeparator(clean);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === separator) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (clean[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

/** Parses the 13-column 4D schedule CSV format. */
export function parseScheduleCsv(
  text: string,
  projectName = t('schedule4d.defaultProjectName')
): ConstructionSchedule {
  const rows = parseCsvRows(text);
  if (rows.length < 2) {
    throw new Error(t('schedule4d.errEmptyCsv'));
  }
  const headers = rows[0].map((h) => h.trim().toLowerCase());
  if (!headers.includes('name') && !headers.includes('id')) {
    throw new Error(t('schedule4d.errCsvColumns'));
  }
  const baseDate = todayIsoUtc();
  const steps: ScheduleStep[] = [];

  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r];
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      obj[headers[c]] = cells[c] ?? '';
    }
    steps.push(coerceRawStep(obj, r - 1, baseDate));
  }

  return resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: projectName,
    start_date: steps[0]?.start_date ?? baseDate,
    steps
  }).schedule;
}

function isPinnedByLeveling(step: ScheduleStep): boolean {
  return Boolean(step.leveling && !step.constraint && !step.actual_start);
}

/**
 * A task with neither links nor constraint keeps its own start date here, but MS Project would move
 * it to the project start: it goes out with a "start no earlier than" that the import removes again.
 */
function isPinnedByStartOnly(step: ScheduleStep): boolean {
  return !step.constraint && !step.leveling && normalizeStepLinks(step).length === 0;
}

/** Encodes step metadata inside MS Project `<Notes>` so round-trips preserve IFC bindings. */
function encodeMsProjectNotes(step: ScheduleStep, extra: Record<string, unknown> = {}): string | undefined {
  const meta: Record<string, unknown> = { ...extra };
  if (step.kind !== 'construct') meta.kind = step.kind;
  if (step.color) meta.color = step.color;
  if (step.ifc_guids.length > 0) meta.ifc_guids = step.ifc_guids;
  if (step.pset_filter) meta.pset_filter = step.pset_filter;
  if (step.selection_set_id) meta.selection_set_id = step.selection_set_id;
  if (step.ifc_classes && step.ifc_classes.length > 0) meta.ifc_classes = step.ifc_classes;
  if (step.storey) meta.storey = step.storey;
  if (step.station_advance) meta.station_advance = step.station_advance;
  if (step.install && Object.keys(step.install).length > 0) meta.install = step.install;
  if (step.cost_links?.length) meta.cost_links = step.cost_links;
  if (step.actual_cost !== undefined) meta.actual_cost = step.actual_cost;
  if (step.leveling) {
    meta.leveling = step.leveling;
    // Record the exported start date so re-import can tell if MS Project moved the task since.
    meta.leveling_at = step.start_date;
  }
  if (isPinnedByLeveling(step)) meta.pinned_leveling = true;
  else if (isPinnedByStartOnly(step)) meta.pinned_start = true;
  const metaTag = Object.keys(meta).length > 0 ? `[gubim4d:${JSON.stringify(meta)}]` : '';
  const userNotes = step.notes?.trim() ?? '';
  const combined = [userNotes, metaTag].filter(Boolean).join('\n');
  return combined || undefined;
}

function decodeMsProjectNotes(rawNotes: string | undefined): {
  notes?: string;
  meta: Record<string, unknown>;
} {
  if (!rawNotes) return { meta: {} };
  const match = /\[gubim4d:(\{[\s\S]*\})\]/.exec(rawNotes);
  if (!match) return { notes: rawNotes.trim() || undefined, meta: {} };
  let meta: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(match[1]);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      meta = parsed as Record<string, unknown>;
    }
  } catch {
    // ignore malformed metadata tag
  }
  const cleanNotes = rawNotes.replace(match[0], '').trim();
  return { notes: cleanNotes || undefined, meta };
}

/**
 * MS Project duration and lag formats (`DurationFormat`, `LagFormat`) counted in elapsed time,
 * 24 hours a day: em, eh, ed, ew, emo and their estimated forms. The others count working time.
 */
const MSP_ELAPSED_FORMATS = new Set([4, 6, 8, 10, 12, 36, 38, 40, 42, 44]);
/** Lag given as a percentage of the predecessor's duration (%, e%): not convertible to days. */
const MSP_PERCENT_FORMATS = new Set([19, 20]);
/** `d`, working days (8 h = 480 min/day). */
const MSP_FORMAT_WORK_DAYS = 7;
/** `PredecessorLink/Type`: 0 FF, 1 FS, 2 SF, 3 SS. Absent means FS. */
const MSP_LINK_FINISH_TO_START = 1;
/** `LinkLag` is in tenths of a minute: one elapsed day (24 h) or one working day (8 h). */
const MSP_LAG_TENTHS_PER_ELAPSED_DAY = 24 * 60 * 10;
const MSP_LAG_TENTHS_PER_WORK_DAY = 8 * 60 * 10;

function linkTypeToMspCode(type: LinkType): number {
  switch (type) {
    case 'FF':
      return 0;
    case 'SF':
      return 2;
    case 'SS':
      return 3;
    case 'FS':
    default:
      return 1;
  }
}

function mspCodeToLinkType(code: number): { type: LinkType; known: boolean } {
  switch (code) {
    case 0:
      return { type: 'FF', known: true };
    case 1:
      return { type: 'FS', known: true };
    case 2:
      return { type: 'SF', known: true };
    case 3:
      return { type: 'SS', known: true };
    default:
      return { type: 'FS', known: false };
  }
}

/** `ConstraintType`: 0 as soon as possible, 1 as late as possible; the rest carry a date. */
const MSP_CONSTRAINT_CODES: Readonly<Record<ConstraintType, number>> = {
  MSO: 2,
  MFO: 3,
  SNET: 4,
  SNLT: 5,
  FNET: 6,
  FNLT: 7
};

/**
 * Last day of work meant by an MS Project finish date and time: a finish at the start of the
 * working day (08:00 or earlier) is the end of the day before.
 */
function mspLastDay(raw: string | undefined, isMilestone: boolean): string {
  const date = normalizeDateString(raw, '');
  if (!date || isMilestone) return date;
  const time = raw?.trim().slice(11, 16) ?? '';
  return time && time <= '08:00' ? addDaysIso(date, -1) : date;
}

/** Start and finish as MS Project shows them: `end_date` is exclusive, so work ends the day before. */
function mspStart(step: ScheduleStep): string {
  return `${step.start_date}T08:00:00`;
}
function mspFinish(step: ScheduleStep): string {
  return step.duration_days === 0 ? mspStart(step) : `${addDaysIso(step.end_date, -1)}T17:00:00`;
}

/**
 * Progress of a step as MS Project counts it: its percentage is actual over total duration, so a
 * task that runs late has a longer duration there. `plan` brings our own figures back on import.
 */
function mspProgress(step: ScheduleStep, calendar?: WorkCalendar) {
  if (!step.actual_start) return { duration: step.duration_days, leaves: [], extra: {} };
  const duration =
    step.duration_days === 0 ? 0 : Math.max(1, diffScheduleDays(step.start_date, step.end_date, calendar));
  const finished = Boolean(step.actual_finish);
  const own = step.percent_complete ?? 0;
  const remaining = finished
    ? 0
    : Math.min(duration, remainingDays(step));
  const percent = finished ? 100 : duration > 0 ? Math.min(99, Math.round(((duration - remaining) / duration) * 100)) : 0;
  const leaves = [
    leaf('PercentComplete', percent),
    leaf('ActualStart', `${step.actual_start}T08:00:00`),
    ...(finished
      ? [leaf('ActualFinish', step.duration_days === 0 ? `${step.actual_finish}T08:00:00` : `${step.actual_finish}T17:00:00`)]
      : []),
    leaf('ActualDuration', `PT${(duration - remaining) * 8}H0M0S`),
    leaf('RemainingDuration', `PT${remaining * 8}H0M0S`)
  ];
  const stated = finished ? undefined : step.remaining_days;
  const changed = duration !== step.duration_days || percent !== own || stated !== undefined;
  return {
    duration,
    leaves,
    extra: {
      ...(changed ? { plan: [duration, percent, step.duration_days, own] } : {}),
      ...(stated !== undefined ? { remaining_days: stated } : {})
    }
  };
}

/** MS Project numbers its baselines 0 to 10, and compares with 0: the active one goes there. */
function mspBaselines(schedule: ConstructionSchedule): ScheduleBaseline[] {
  const active = activeBaseline(schedule);
  return active ? [active, ...baselinesOf(schedule).filter((b) => b.id !== active.id)] : baselinesOf(schedule);
}

/** Costs that each baseline froze for a task, with the start they belong to. MS Project would add its own to ours. */
function frozenCostsMeta(baselines: readonly ScheduleBaseline[], stepId: string): Record<string, unknown> {
  const costs = baselines.flatMap((b, number) => {
    const planned = b.steps[stepId];
    return planned?.cost === undefined ? [] : [[number, planned.start_date, planned.cost, b.currency ?? '']];
  });
  return costs.length > 0 ? { baseline_costs: costs } : {};
}

/** Tasks of the baselines that the plan no longer has. MS Project has no place for them, and their cost counts. */
function deletedTasksMeta(baselines: readonly ScheduleBaseline[], steps: readonly ScheduleStep[]): Record<string, unknown> {
  const known = new Set(steps.map((s) => s.id));
  const deleted = baselines.flatMap((b, number) =>
    Object.entries(b.steps)
      .filter(([id]) => !known.has(id))
      .map(([id, d]) => [number, id, d.start_date, d.end_date, d.duration_days, d.cost ?? null, b.currency ?? ''])
  );
  return deleted.length > 0 ? { baseline_deleted: deleted } : {};
}

function readDeletedTasks(raw: unknown): Array<{ number: number; id: string; dates: BaselineDates; currency: string }> {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (!Array.isArray(entry)) return [];
    const [number, id, start_date, end_date, duration_days, cost, currency] = entry as unknown[];
    const dates = { start_date, end_date, duration_days, ...(typeof cost === 'number' && Number.isFinite(cost) ? { cost } : {}) };
    if (typeof number !== 'number' || typeof id !== 'string' || id === '__proto__' || !isValidBaseline({ steps: { [id]: dates } })) return [];
    return [{ number, id, dates: dates as BaselineDates, currency: typeof currency === 'string' ? currency : '' }];
  });
}

/** Only while the baseline is the one exported: MS Project may have saved another in its place. */
function readFrozenCost(meta: Record<string, unknown>, number: number, start: string): { cost: number; currency: string } | null {
  if (!Array.isArray(meta.baseline_costs)) return null;
  const found: unknown = meta.baseline_costs.find((c: unknown) => Array.isArray(c) && c[0] === number && c[1] === start);
  if (!Array.isArray(found) || typeof found[2] !== 'number' || !Number.isFinite(found[2])) return null;
  return { cost: found[2], currency: typeof found[3] === 'string' ? found[3] : '' };
}

function mspBaseline(planned: BaselineDates | undefined, number: number): XmlOut[] {
  if (!planned) return [];
  const milestone = planned.end_date <= planned.start_date;
  return [
    {
      tag: 'Baseline',
      children: [
        leaf('Number', number),
        leaf('Start', `${planned.start_date}T08:00:00`),
        leaf('Finish', milestone ? `${planned.start_date}T08:00:00` : `${addDaysIso(planned.end_date, -1)}T17:00:00`),
        leaf('Duration', `PT${planned.duration_days * 8}H0M0S`),
        leaf('DurationFormat', MSP_FORMAT_WORK_DAYS)
      ]
    }
  ];
}

/** The constraint of a step as MS Project writes it. */
function mspConstraintLeaves(step: ScheduleStep): Array<XmlOut | null> {
  // Until MS Project's LevelingDelay units are confirmed on a real file, keep levelled dates with SNET
  // when the task has no other constraint of its own (section 7 safe fallback).
  const constraint: StepConstraint | undefined =
    step.constraint ??
    (isPinnedByLeveling(step) || isPinnedByStartOnly(step)
      ? { type: 'SNET', date: step.start_date }
      : undefined);
  const out: Array<XmlOut | null> = [];
  if (constraint) {
    const atEnd =
      constraint.type === 'FNLT' ||
      (step.duration_days > 0 && (constraint.type === 'FNET' || constraint.type === 'MFO'));
    out.push(
      leaf('ConstraintType', MSP_CONSTRAINT_CODES[constraint.type]),
      leaf('ConstraintDate', `${constraint.date}T${atEnd ? '17' : '08'}:00:00`)
    );
  } else {
    out.push(leaf('ConstraintType', 0));
  }
  if (step.deadline) out.push(leaf('Deadline', `${step.deadline}T17:00:00`));
  return out;
}

const MSP_CALENDAR_UID = 1;

function mspSingleCalendar(uid: number, name: string, calendar: WorkCalendar | undefined): XmlOut {
  const compiled = compileWorkCalendar(calendar);
  const workdays = new Set(
    compiled.isWorkdaysMode ? (calendar?.workdays ?? DEFAULT_WORKDAYS) : [0, 1, 2, 3, 4, 5, 6]
  );
  const holidays = compiled.isWorkdaysMode ? [...new Set(calendar?.holidays ?? [])].sort() : [];
  const shift = (from: string, to: string): XmlOut => ({
    tag: 'WorkingTime',
    children: [leaf('FromTime', from), leaf('ToTime', to)]
  });
  return {
    tag: 'Calendar',
    children: [
      leaf('UID', uid),
      leaf('Name', name),
      leaf('IsBaseCalendar', 1),
      leaf('BaseCalendarUID', -1),
      {
        tag: 'WeekDays',
        children: [0, 1, 2, 3, 4, 5, 6].map((day) => ({
          tag: 'WeekDay',
          children: [
            leaf('DayType', day + 1),
            leaf('DayWorking', workdays.has(day) ? 1 : 0),
            ...(workdays.has(day)
              ? [{ tag: 'WorkingTimes', children: [shift('08:00:00', '12:00:00'), shift('13:00:00', '17:00:00')] }]
              : [])
          ]
        }))
      },
      ...(holidays.length > 0
        ? [
            {
              tag: 'Exceptions',
              children: holidays.map((date) => ({
                tag: 'Exception',
                children: [
                  leaf('EnteredByOccurrences', 0),
                  {
                    tag: 'TimePeriod',
                    children: [leaf('FromDate', `${date}T00:00:00`), leaf('ToDate', `${date}T23:59:00`)]
                  },
                  leaf('Occurrences', 1),
                  leaf('Name', date),
                  leaf('Type', 1),
                  leaf('DayWorking', 0)
                ]
              }))
            }
          ]
        : [])
    ]
  };
}

/**
 * The project calendar and every task calendar as real MS Project calendars. A schedule in calendar
 * days gets a week of seven working days, so MS Project does not stretch its tasks over weekends.
 */
function mspCalendarsNode(
  projectCalendar: WorkCalendar | undefined,
  namedCalendars: readonly NamedCalendar[] = []
): { node: XmlOut; uidByCalendarId: Map<string, number> } {
  const uidByCalendarId = new Map<string, number>();
  const calNodes: XmlOut[] = [mspSingleCalendar(MSP_CALENDAR_UID, 'GuBIM 4D', projectCalendar)];
  let nextUid = MSP_CALENDAR_UID + 1;
  for (const cal of namedCalendars) {
    const uid = nextUid++;
    uidByCalendarId.set(cal.id, uid);
    calNodes.push(mspSingleCalendar(uid, cal.name || cal.id, cal));
  }
  return { node: { tag: 'Calendars', children: calNodes }, uidByCalendarId };
}

interface MspCalendarTagEntry {
  uid: number;
  id: string;
  mode: 'calendar' | 'workdays';
  holidays?: string[];
}

interface MspResourceTagEntry {
  uid: number;
  id: string;
  kind: 'crew' | 'machine';
  availability?: Array<{ from_date: string; units: number }>;
}

function decodeMsProjectCalendarTag(rawNotes: string | undefined): WorkCalendar | undefined {
  if (!rawNotes) return undefined;
  const match = /\[gubim4d-cal:(\{[^\r\n]*\})\]/.exec(rawNotes);
  if (!match) return undefined;
  try {
    return coerceCalendar(rollPlanDates(JSON.parse(match[1])));
  } catch {
    return undefined;
  }
}

function decodeMsProjectCalendarsTag(rawNotes: string | undefined): MspCalendarTagEntry[] {
  if (!rawNotes) return [];
  const match = /\[gubim4d-cals:(\[[^\r\n]*\])\]/.exec(rawNotes);
  if (!match) return [];
  try {
    const parsed: unknown = rollPlanDates(JSON.parse(match[1]));
    if (!Array.isArray(parsed)) return [];
    const out: MspCalendarTagEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const uid = Number(rec.uid);
      const id = idText(rec.id);
      const mode = rec.mode === 'workdays' ? 'workdays' : rec.mode === 'calendar' ? 'calendar' : null;
      if (!Number.isInteger(uid) || uid <= 0 || !id || !mode) continue;
      const holidays = Array.isArray(rec.holidays) ? rec.holidays.filter(isValidIsoDate) : undefined;
      out.push({ uid, id, mode, ...(holidays?.length ? { holidays } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

function decodeMsProjectResourcesTag(rawNotes: string | undefined): MspResourceTagEntry[] {
  if (!rawNotes) return [];
  const match = /\[gubim4d-res:(\[[^\r\n]*\])\]/.exec(rawNotes);
  if (!match) return [];
  try {
    const parsed: unknown = rollPlanDates(JSON.parse(match[1]));
    if (!Array.isArray(parsed)) return [];
    const out: MspResourceTagEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const uid = Number(rec.uid);
      const id = idText(rec.id);
      const kind = rec.kind === 'machine' ? 'machine' : rec.kind === 'crew' ? 'crew' : null;
      if (!Number.isInteger(uid) || uid <= 0 || !id || !kind) continue;
      const availability = Array.isArray(rec.availability)
        ? rec.availability
            .filter(
              (a): a is { from_date: string; units: number } =>
                Boolean(a && typeof a === 'object' && isValidIsoDate((a as Record<string, unknown>).from_date)) &&
                typeof (a as Record<string, unknown>).units === 'number' &&
                Number.isFinite((a as Record<string, unknown>).units) &&
                ((a as Record<string, unknown>).units as number) >= 0
            )
            .map((a) => ({ from_date: a.from_date, units: a.units }))
        : undefined;
      out.push({ uid, id, kind, ...(availability?.length ? { availability } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

/** Longest closure read from one exception; a longer one is a pattern, not a holiday. */
const MSP_MAX_EXCEPTION_DAYS = 366;

type XmlNode = ReturnType<typeof parseXml>;

interface MspParsedCalendar {
  name: string;
  /** Undefined when every day is worked. */
  calendar?: WorkCalendar;
  workdays: number[];
  /** Dates worked by exception, with the exception that states them. */
  worked: Map<string, string>;
  skipped: LeftOutException[];
}

function parseSingleMsProjectCalendar(
  uid: string,
  byUid: ReadonlyMap<string, XmlNode>,
  seen = new Set<string>()
): MspParsedCalendar | null {
  const calendar = byUid.get(uid);
  if (!calendar || seen.has(uid)) return null;
  seen.add(uid);

  const baseUid = childText(calendar, 'BaseCalendarUID') ?? '';
  const parent =
    baseUid && baseUid !== '-1' && baseUid !== uid ? parseSingleMsProjectCalendar(baseUid, byUid, seen) : null;

  const holidays = new Set<string>(parent?.calendar?.holidays ?? []);
  const worked = new Map<string, string>(parent?.worked);
  const skipped = [...(parent?.skipped ?? [])];
  let exceptions = 0;
  const addException = (node: XmlNode) => {
    const key = `${uid}:${exceptions++}`;
    const period = child(node, 'TimePeriod');
    const from = normalizeDateString(childText(period, 'FromDate'), '');
    const to = normalizeDateString(childText(period, 'ToDate'), from);
    if (!from || to < from) return;
    const number = (tag: string, fallback: number) => numberOr(childText(node, tag), fallback);
    const type = number('Type', 1);
    const every = number('Period', 1);
    let dates: string[] | null;
    if (type === 1 && every <= 1) {
      const days = diffDaysIso(from, to) + 1;
      dates = days > MSP_MAX_EXCEPTION_DAYS ? null : Array.from({ length: days }, (_, i) => addDaysIso(from, i));
    } else {
      dates = repeatedDates({
        type,
        from,
        to,
        period: every,
        occurrences: childText(node, 'EnteredByOccurrences') === '1' ? number('Occurrences', Infinity) : undefined,
        daysOfWeek: number('DaysOfWeek', 0),
        month: number('Month', -1),
        monthDay: number('MonthDay', 0),
        monthItem: number('MonthItem', -1),
        monthPosition: number('MonthPosition', -1)
      });
    }
    if (!dates) skipped.push({ key, from, to });
    const works = childText(node, 'DayWorking') === '1';
    for (const d of dates ?? []) {
      if (works) {
        holidays.delete(d);
        worked.set(d, key);
      } else {
        holidays.add(d);
        worked.delete(d);
      }
    }
  };

  // DayType: 1 Sunday … 7 Saturday; 0 is a dated exception (files before Project 2007).
  const workdays = new Set<number>(
    parent
      ? (parent.calendar?.workdays ?? [0, 1, 2, 3, 4, 5, 6])
      : DEFAULT_WORKDAYS
  );
  for (const day of children(child(calendar, 'WeekDays'), 'WeekDay')) {
    const type = numberOr(childText(day, 'DayType'), -1);
    const works = childText(day, 'DayWorking') === '1';
    if (type >= 1 && type <= 7) {
      if (works) workdays.add(type - 1);
      else workdays.delete(type - 1);
    } else if (type === 0) {
      addException(day);
    }
  }
  for (const exception of children(child(calendar, 'Exceptions'), 'Exception')) addException(exception);

  const parsed = {
    name: (childText(calendar, 'Name') ?? '').trim(),
    workdays: [...workdays].sort((a, b) => a - b),
    worked,
    skipped
  };
  if (workdays.size === 0) return parsed;
  if (workdays.size === 7 && holidays.size === 0) return parsed;
  return {
    ...parsed,
    calendar: {
      mode: 'workdays',
      workdays: parsed.workdays,
      ...(holidays.size > 0 ? { holidays: [...holidays].sort() } : {})
    }
  };
}

/** Parses every calendar in `<Calendars>` and identifies the project calendar UID. */
function parseMsProjectCalendars(root: XmlNode): {
  projectUid: string;
  projectCalendar?: WorkCalendar;
  byUid: Map<string, MspParsedCalendar>;
} {
  const calNodes = children(child(root, 'Calendars'), 'Calendar');
  const nodeByUid = new Map<string, XmlNode>();
  for (const c of calNodes) {
    const uid = (childText(c, 'UID') ?? '').trim();
    if (uid && !nodeByUid.has(uid)) nodeByUid.set(uid, c);
  }
  const declaredUid = (childText(root, 'CalendarUID') ?? '').trim();
  const projectNode =
    (declaredUid ? nodeByUid.get(declaredUid) : undefined) ??
    calNodes.find((c) => childText(c, 'IsBaseCalendar') === '1') ??
    calNodes[0];
  const projectUid = projectNode ? (childText(projectNode, 'UID') ?? '').trim() : '';

  const byUid = new Map<string, MspParsedCalendar>();
  for (const uid of nodeByUid.keys()) {
    const parsed = parseSingleMsProjectCalendar(uid, nodeByUid);
    if (parsed) byUid.set(uid, parsed);
  }

  return {
    projectUid,
    projectCalendar: projectUid ? byUid.get(projectUid)?.calendar : undefined,
    byUid
  };
}

/** Days of an MS Project duration, not rounded. */
function mspDurationDays(raw: string | undefined, hoursPerDay: number): number | null {
  if (!raw) return null;
  const m = /P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?)?/i.exec(raw.trim());
  if (!m) return null;
  const days = m[1] ? Number(m[1]) : 0;
  const hours = m[2] ? Number(m[2]) : 0;
  const mins = m[3] ? Number(m[3]) : 0;
  if (!m[1] && !m[2] && !m[3]) return null;
  const totalDays = days + (hours + mins / 60) / hoursPerDay;
  return Number.isFinite(totalDays) && totalDays >= 0 ? totalDays : null;
}

function parseMsProjectDurationDays(raw: string | undefined, hoursPerDay: number): number | null {
  const totalDays = mspDurationDays(raw, hoursPerDay);
  if (totalDays === null) return null;
  // `PT0H0M0S` is a milestone: keep it at zero days instead of turning it into a task.
  return totalDays === 0 ? 0 : Math.max(1, Math.round(totalDays));
}

function numberOr(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return raw !== undefined && raw.trim() !== '' && Number.isFinite(n) ? n : fallback;
}

/** What an MS Project import could not carry over exactly; the panel shows it. */
export interface MsProjectImportWarnings {
  /** Unknown predecessor link types outside MSPDI 0..3, imported as Finish-to-Start. */
  nonFinishToStartLinks: number;
  /** Lags given as a percentage of the predecessor, imported as no lag. */
  percentLags: number;
  /** Links to or from summary tasks, replaced by links between the tasks inside them. */
  summaryLinks: number;
  /** Constraints with no equivalent here: "as late as possible" and those of summary tasks. */
  unsupportedConstraints: number;
  /** Tasks made inactive in MS Project, which does not schedule them. Left out. */
  inactiveTasks: number;
  /** Materials, costs and unknown types, left out with their assignments. */
  droppedResources: number;
  /** Resource assignments left out although their resource is in the plan. */
  droppedAssignments: number;
  /** Exceptions of the calendars left out: days worked outside the working week, and repeats not supported. */
  calendarExceptions: number;
  /** Tasks with a cost of their own. The cost is left out, not the task. */
  droppedCosts: number;
  /** Names of the tasks that start or end on another date than in the file. */
  movedTasks: string[];
}

export interface MsProjectImport {
  schedule: ConstructionSchedule;
  warnings: MsProjectImportWarnings;
  /** The tasks of `movedTasks`, in the same order. */
  movedIds: string[];
}

/**
 * Exports the 4D schedule to standard Microsoft Project XML (`<Project>`), grouping tasks under
 * phase summary tasks with `{ anchor_id, terminal_id }` bounds and typed `<PredecessorLink>`s (FS/SS/FF/SF).
 */
export function exportMsProjectXml(schedule: ConstructionSchedule): string {
  const resolved = resolveScheduleDates(schedule);
  const { schedule: clean, minDate, phaseGroups } = resolved;
  const savedBaselines = mspBaselines(clean);
  const hoursPerDay = 8;
  const durationFormat = MSP_FORMAT_WORK_DAYS;
  // ISO dates and times sort as text.
  const lastFinish = (steps: readonly ScheduleStep[]) =>
    steps.map(mspFinish).reduce((max, f) => (f > max ? f : max), `${minDate}T08:00:00`);
  const projectFinish = lastFinish(clean.steps);

  const { node: calendarsNode, uidByCalendarId } = mspCalendarsNode(clean.calendar, clean.calendars);
  const resourceUidById = new Map<string, number>();
  const resourceNodes: XmlOut[] = [];
  for (const res of clean.resources ?? []) {
    const uid = resourceNodes.length + 1;
    resourceUidById.set(res.id, uid);
    const avail = res.availability
      ? [...res.availability].sort((a, b) => a.from_date.localeCompare(b.from_date))
      : [];
    resourceNodes.push({
      tag: 'Resource',
      children: [
        leaf('UID', uid),
        leaf('ID', uid),
        leaf('Name', res.name || res.id),
        leaf('Type', 1),
        leaf('MaxUnits', res.units),
        ...(avail.length > 0
          ? [
              {
                tag: 'AvailabilityPeriods',
                children: avail.map((period) => ({
                  tag: 'AvailabilityPeriod',
                  children: [
                    leaf('AvailableFrom', `${period.from_date}T00:00:00`),
                    leaf('AvailableUnits', period.units)
                  ]
                }))
              }
            ]
          : [])
      ]
    });
  }

  const rootNoteParts: string[] = [];
  if (clean.calendar) rootNoteParts.push(`[gubim4d-cal:${JSON.stringify(clean.calendar)}]`);
  if (clean.calendars?.length) {
    const calMeta: MspCalendarTagEntry[] = clean.calendars.map((c) => ({
      uid: uidByCalendarId.get(c.id)!,
      id: c.id,
      mode: c.mode,
      ...(c.mode === 'calendar' && c.holidays?.length ? { holidays: c.holidays } : {})
    }));
    rootNoteParts.push(`[gubim4d-cals:${JSON.stringify(calMeta)}]`);
  }
  if (clean.resources?.length) {
    const resMeta: MspResourceTagEntry[] = clean.resources.map((r) => ({
      uid: resourceUidById.get(r.id)!,
      id: r.id,
      kind: r.kind,
      ...(r.availability?.length ? { availability: r.availability } : {})
    }));
    rootNoteParts.push(`[gubim4d-res:${JSON.stringify(resMeta)}]`);
  }

  const uidByStepId = new Map<string, number>();

  // Assign deterministic UIDs: UID 0 = project summary, then per-phase summary + phase leaf tasks.
  const taskNodes: XmlOut[] = [];
  let nextUid = 1;

  // Project root summary (OutlineLevel 0)
  taskNodes.push({
    tag: 'Task',
    children: [
      leaf('UID', 0),
      leaf('ID', 0),
      leaf('Name', clean.project_name),
      leaf('OutlineLevel', 0),
      leaf('Summary', 1),
      leaf('Start', `${minDate}T08:00:00`),
      leaf('Finish', projectFinish),
      ...(rootNoteParts.length > 0 ? [leaf('Notes', rootNoteParts.join('\n'))] : [])
    ]
  });

  // First pass: number every task and summary in outline order, so links can point forward too.
  type Numbered = { node: WbsNode; uid: number; level: number };
  const outline: Numbered[] = [];
  const number = (node: WbsNode, level: number) => {
    const uid = nextUid++;
    outline.push({ node, uid, level });
    if (node.kind === 'step') uidByStepId.set(node.step.id, uid);
    else for (const childNode of node.children) number(childNode, level + 1);
  };
  for (const group of buildWbsTree(clean.steps)) number(group, 1);
  const anchors = new Map(phaseGroups.map((g) => [g.phase, g]));
  const assignmentNodes: XmlOut[] = [];
  let nextAssignmentUid = 1;

  for (const { node, uid, level } of outline) {
    if (node.kind === 'group') {
      const start = node.steps.reduce((min, s) => (s.start_date < min ? s.start_date : min), node.steps[0].start_date);
      const end = node.steps.reduce((max, s) => (s.end_date > max ? s.end_date : max), node.steps[0].end_date);
      const days = Math.max(0, diffScheduleDays(start, end, clean.calendar));
      const anchor = anchors.get(node.path);
      taskNodes.push({
        tag: 'Task',
        children: [
          leaf('UID', uid),
          leaf('ID', uid),
          leaf('Name', node.name || t('schedule4d.defaultPhase')),
          leaf('OutlineNumber', node.code),
          leaf('OutlineLevel', level),
          leaf('Summary', 1),
          leaf('Start', `${start}T08:00:00`),
          leaf('Finish', lastFinish(node.steps)),
          leaf('Duration', `PT${days * hoursPerDay}H0M0S`),
          leaf('DurationFormat', durationFormat),
          ...(anchor
            ? [
                leaf(
                  'Notes',
                  `[gubim4d-phase:${JSON.stringify({ anchor_id: anchor.anchor_id, terminal_id: anchor.terminal_id })}]`
                )
              ]
            : [])
        ]
      });
      continue;
    }

    const { step } = node;
    const predLinks: XmlOut[] = [];
    for (const link of normalizeStepLinks(step)) {
      const predUid = uidByStepId.get(link.pred_id);
      if (predUid === undefined) continue;
      predLinks.push({
        tag: 'PredecessorLink',
        children: [
          leaf('PredecessorUID', predUid),
          leaf('Type', linkTypeToMspCode(link.type)),
          leaf('LinkLag', link.lag_days * MSP_LAG_TENTHS_PER_WORK_DAY),
          leaf('LagFormat', durationFormat)
        ]
      });
    }
    const stepCal = calendarOf(clean, step);
    const stepCalUid = step.calendar_id ? uidByCalendarId.get(step.calendar_id) : undefined;
    const progress = mspProgress(step, stepCal);
    taskNodes.push({
      tag: 'Task',
      children: [
        leaf('UID', uid),
        leaf('ID', uid),
        leaf('Name', step.name),
        leaf('WBS', step.id),
        leaf('OutlineNumber', node.code),
        leaf('OutlineLevel', level),
        leaf('Summary', 0),
        leaf('Start', mspStart(step)),
        leaf('Finish', mspFinish(step)),
        leaf('Duration', `PT${progress.duration * hoursPerDay}H0M0S`),
        leaf('DurationFormat', durationFormat),
        leaf('Milestone', step.duration_days === 0 ? 1 : 0),
        ...(stepCalUid !== undefined ? [leaf('CalendarUID', stepCalUid)] : []),
        ...progress.leaves,
        ...mspConstraintLeaves(step),
        leaf(
          'Notes',
          encodeMsProjectNotes(step, {
            ...progress.extra,
            ...frozenCostsMeta(savedBaselines, step.id),
            ...(step === clean.steps[0] ? deletedTasksMeta(savedBaselines, clean.steps) : {})
          })
        ),
        ...predLinks,
        ...savedBaselines.flatMap((b, number) => mspBaseline(b.steps[step.id], number))
      ]
    });

    for (const { resource_id, units } of demandOf(clean, step)) {
      const resUid = resourceUidById.get(resource_id);
      if (resUid === undefined) continue;
      assignmentNodes.push({
        tag: 'Assignment',
        children: [
          leaf('UID', nextAssignmentUid++),
          leaf('TaskUID', uid),
          leaf('ResourceUID', resUid),
          leaf('Units', units)
        ]
      });
    }
  }

  return writeXml({
    tag: 'Project',
    attrs: { xmlns: 'http://schemas.microsoft.com/project' },
    children: [
      leaf('Name', clean.project_name),
      leaf('StartDate', `${minDate}T08:00:00`),
      leaf('FinishDate', projectFinish),
      leaf('CalendarUID', MSP_CALENDAR_UID),
      leaf('MinutesPerDay', 480),
      ...(clean.status_date ? [leaf('StatusDate', `${clean.status_date}T17:00:00`)] : []),
      calendarsNode,
      { tag: 'Tasks', children: taskNodes },
      ...(resourceNodes.length > 0 ? [{ tag: 'Resources', children: resourceNodes }] : []),
      ...(assignmentNodes.length > 0 ? [{ tag: 'Assignments', children: assignmentNodes }] : [])
    ]
  });
}

interface MspPredLink {
  uid: string;
  type: LinkType;
  lagDays: number;
}

interface MspTaskEntry {
  step: ScheduleStep;
  predUids: MspPredLink[];
  /** UIDs of the summary tasks around it, outermost first. */
  summaryUids: string[];
  fileStart: string | undefined;
  fileFinish: string | undefined;
  /** Duration in the file, before rounding it to whole days. */
  fileDays: number;
}

function readMspConstraint(code: number, rawDate: string | undefined, isMilestone: boolean): StepConstraint | undefined {
  const type = (Object.keys(MSP_CONSTRAINT_CODES) as ConstraintType[]).find((k) => MSP_CONSTRAINT_CODES[k] === code);
  if (!type) return undefined;
  const isStart = type === 'SNET' || type === 'SNLT' || type === 'MSO';
  const date = isStart ? normalizeDateString(rawDate, '') : mspLastDay(rawDate, isMilestone);
  return date ? { type, date } : undefined;
}

/**
 * Typed links of each task. The engine has no summary tasks, so a link to or from one becomes links
 * between the tasks inside it: the last ones when its finish drives, the first ones when it starts.
 */
function resolveMspLinks(
  entries: readonly MspTaskEntry[],
  uidToStepId: ReadonlyMap<string, string>,
  summaryPreds: ReadonlyMap<string, MspPredLink[]>,
  warnings: MsProjectImportWarnings
): Map<string, StepDependency[]> {
  const inside = new Map<string, MspTaskEntry[]>();
  const linksByStepId = new Map<string, StepDependency[]>();
  for (const entry of entries) {
    for (const uid of entry.summaryUids) {
      const list = inside.get(uid);
      if (list) list.push(entry);
      else inside.set(uid, [entry]);
    }
    const direct: StepDependency[] = [];
    for (const p of entry.predUids) {
      const predId = uidToStepId.get(p.uid);
      if (predId) direct.push({ pred_id: predId, type: p.type, lag_days: p.lagDays });
    }
    linksByStepId.set(entry.step.id, direct);
  }

  // Tasks that another task of the same summary already follows (or precedes) with a plain FS link
  // add nothing, and would multiply the links. Read from the direct links only.
  const directFs = new Map(
    [...linksByStepId].map(([id, links]) => [
      id,
      links.filter((l) => l.type === 'FS' && l.lag_days >= 0).map((l) => l.pred_id)
    ])
  );
  const edgeCache = new Map<string, { first: ScheduleStep[]; last: ScheduleStep[]; earliest: ScheduleStep; latest: ScheduleStep }>();
  const edges = (uid: string) => {
    const cached = edgeCache.get(uid);
    if (cached) return cached;
    const steps = (inside.get(uid) ?? []).map((e) => e.step);
    if (steps.length === 0) return undefined;
    const ids = new Set(steps.map((s) => s.id));
    const followed = new Set(steps.flatMap((s) => directFs.get(s.id) ?? []));
    const last = steps.filter((s) => !followed.has(s.id));
    const first = steps.filter((s) => !(directFs.get(s.id) ?? []).some((id) => ids.has(id)));
    const found = {
      first: first.length > 0 ? first : steps,
      last: last.length > 0 ? last : steps,
      earliest: steps.reduce((a, b) => (b.start_date < a.start_date ? b : a)),
      latest: steps.reduce((a, b) => (b.end_date > a.end_date ? b : a))
    };
    edgeCache.set(uid, found);
    return found;
  };

  const connect = (p: MspPredLink, succUid: string | null, successor: ScheduleStep | null) => {
    const drivenByFinish = p.type === 'FS' || p.type === 'FF';
    const predId = uidToStepId.get(p.uid);
    const predEdges = predId ? undefined : edges(p.uid);
    const preds = predId ? [predId] : predEdges ? (drivenByFinish ? predEdges.last : [predEdges.earliest]).map((s) => s.id) : [];
    const succEdges = succUid ? edges(succUid) : undefined;
    const succs = successor
      ? [successor]
      : succEdges
        ? p.type === 'FS' || p.type === 'SS'
          ? succEdges.first
          : [succEdges.latest]
        : [];
    if (preds.length === 0 || succs.length === 0) return;
    warnings.summaryLinks++;
    for (const succ of succs) {
      const links = linksByStepId.get(succ.id)!;
      for (const id of preds) {
        if (id === succ.id) continue;
        const same = links.find((l) => l.pred_id === id && l.type === p.type);
        if (same) same.lag_days = Math.max(same.lag_days, p.lagDays);
        else links.push({ pred_id: id, type: p.type, lag_days: p.lagDays });
      }
    }
  };

  for (const entry of entries) {
    for (const p of entry.predUids) {
      if (!uidToStepId.has(p.uid) && !entry.summaryUids.includes(p.uid)) connect(p, null, entry.step);
    }
  }
  for (const [uid, preds] of summaryPreds) for (const p of preds) connect(p, uid, null);
  return linksByStepId;
}

/** Dates that MS Project writes for a period without a start or without an end. */
const MSP_FIRST_DATE = '1984-01-01';
const MSP_LAST_DATE = '2049-12-31';

/**
 * Units of a resource over time. The periods of the file win over the note of our own export, since
 * they may have been edited in MS Project. After the end of a period nothing says that the resource
 * is still there, so it has no units until another one starts.
 */
function parseMspAvailability(rNode: XmlNode, maxUnits: number): Pick<PlanResource, 'units' | 'availability'> {
  const periods: Array<{ from: string; to: string; units: number }> = [];
  for (const pNode of children(child(rNode, 'AvailabilityPeriods'), 'AvailabilityPeriod')) {
    const units = numberOr(childText(pNode, 'AvailableUnits'), NaN);
    if (!Number.isFinite(units) || units < 0) continue;
    const from = normalizeDateString(childText(pNode, 'AvailableFrom'), '');
    const to = normalizeDateString(childText(pNode, 'AvailableTo'), '');
    periods.push({ from: from <= MSP_FIRST_DATE ? '' : from, to: to >= MSP_LAST_DATE ? '' : to, units: Math.round(units * 1e6) / 1e6 });
  }
  periods.sort((a, b) => a.from.localeCompare(b.from));
  let units = maxUnits;
  const availability: NonNullable<PlanResource['availability']> = [];
  periods.forEach((p, i) => {
    if (p.from) availability.push({ from_date: p.from, units: p.units });
    else units = p.units;
    const next = periods[i + 1];
    if (!p.to || p.to < p.from) return;
    const dayAfter = addDaysIso(p.to, 1);
    if (!next || next.from > dayAfter) availability.push({ from_date: dayAfter, units: 0 });
  });
  return { units, ...(availability.length > 0 ? { availability } : {}) };
}

/** UID of the resource that stands for "unassigned" in every MS Project file. */
const MSP_UNASSIGNED_RESOURCE = '0';

const hasCost = (node: ReturnType<typeof parseXml> | undefined, tags: readonly string[]) =>
  tags.some((tag) => numberOr(childText(node, tag), 0) > 0);

/**
 * Parses MS Project `<Resources>`: Work resources (`Type` 1 or omitted) are imported as crews
 * (or machines when our own export tag says so); Material (`0`), Cost (`2`) and unknown types are
 * dropped and counted in `droppedResources`.
 */
function parseMsProjectResources(
  root: XmlNode,
  resTagByUid: ReadonlyMap<string, MspResourceTagEntry>
): {
  resources: PlanResource[];
  idByUid: Map<string, string>;
  droppedResources: number;
} {
  const resources: PlanResource[] = [];
  const idByUid = new Map<string, string>();
  const seenUids = new Set<string>();
  const usedIds = new Set<string>();
  let droppedResources = 0;

  for (const rNode of children(child(root, 'Resources'), 'Resource')) {
    const uid = (childText(rNode, 'UID') ?? '').trim();
    if (!uid || uid === MSP_UNASSIGNED_RESOURCE || childText(rNode, 'IsNull') === '1' || seenUids.has(uid)) continue;
    seenUids.add(uid);
    // MSPDI Resource Type: 0 = Material, 1 = Work (default when omitted), 2 = Cost.
    const rawType = childText(rNode, 'Type');
    const typeCode = rawType === undefined || rawType.trim() === '' ? 1 : numberOr(rawType, -1);
    if (typeCode !== 1) {
      droppedResources++;
      continue;
    }

    const tag = resTagByUid.get(uid);
    let id = tag?.id || `R${uid}`;
    if (usedIds.has(id)) {
      let n = 2;
      while (usedIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    usedIds.add(id);

    const name = (childText(rNode, 'Name') ?? '').trim() || id;
    const rawMaxUnits = numberOr(childText(rNode, 'MaxUnits'), 1);
    const units = rawMaxUnits >= 0 ? Math.round(rawMaxUnits * 1e6) / 1e6 : 1;

    idByUid.set(uid, id);
    resources.push({
      id,
      name,
      kind: tag?.kind ?? 'crew',
      ...parseMspAvailability(rNode, units)
    });
  }

  return { resources, idByUid, droppedResources };
}

/** Reads `<Assignments>` keyed by Task UID, summing duplicate assignments of the same resource. */
function parseMsProjectAssignments(
  root: XmlNode,
  resourceIdByUid: ReadonlyMap<string, string>,
  /** Summary tasks do not become tasks of the plan: their assignments are only counted. */
  summaryUids: ReadonlySet<string>
): { byTaskUid: Map<string, StepAssignment[]>; dropped: number } {
  let dropped = 0;
  const byTaskUid = new Map<string, Map<string, number>>();
  for (const aNode of children(child(root, 'Assignments'), 'Assignment')) {
    const taskUid = (childText(aNode, 'TaskUID') ?? '').trim();
    const resUid = (childText(aNode, 'ResourceUID') ?? '').trim();
    if (!taskUid || !resUid || resUid === MSP_UNASSIGNED_RESOURCE) continue;
    const resId = resourceIdByUid.get(resUid);
    if (!resId) continue;
    const rawUnits = numberOr(childText(aNode, 'Units'), 1);
    if (!Number.isFinite(rawUnits) || rawUnits <= 0) continue;
    if (summaryUids.has(taskUid)) {
      dropped++;
      continue;
    }
    let map = byTaskUid.get(taskUid);
    if (!map) byTaskUid.set(taskUid, (map = new Map()));
    map.set(resId, Math.round(((map.get(resId) ?? 0) + rawUnits) * 1e6) / 1e6);
  }
  const out = new Map<string, StepAssignment[]>();
  for (const [taskUid, map] of byTaskUid) {
    out.set(
      taskUid,
      [...map.entries()].map(([resource_id, units]) => ({ resource_id, units }))
    );
  }
  return { byTaskUid: out, dropped };
}

function countMspCosts(root: ReturnType<typeof parseXml>): number {
  // Other programs may write the cost only in the assignment.
  const assigned = new Set(
    children(child(root, 'Assignments'), 'Assignment')
      .filter((a) => hasCost(a, ['Cost', 'ActualCost', 'RemainingCost']))
      .map((a) => childText(a, 'TaskUID'))
  );
  return children(child(root, 'Tasks'), 'Task').filter((task) => {
    // The cost of a summary task adds up those inside it; only the fixed cost is its own.
    if (childText(task, 'Summary') === '1' || childText(task, 'UID') === '0') return hasCost(task, ['FixedCost']);
    return (
      assigned.has(childText(task, 'UID')) ||
      hasCost(task, ['Cost', 'FixedCost', 'ActualCost', 'RemainingCost']) ||
      children(task, 'Baseline').some((b) => hasCost(b, ['Cost']))
    );
  }).length;
}

/** The first one is the active one. A file with only one gives a plan with only one, unnamed. */
function importedBaselines(
  byNumber: ReadonlyMap<number, Record<string, BaselineDates>>,
  currencies: ReadonlyMap<number, string>
): Pick<ConstructionSchedule, 'baseline' | 'baselines'> {
  const found = [...byNumber].sort(([a], [b]) => a - b);
  if (found.length === 0) return {};
  const currencyOf = (number: number) => {
    const currency = currencies.get(number);
    return currency === undefined ? {} : { currency };
  };
  if (found.length === 1) return { baseline: { ...currencyOf(found[0][0]), steps: found[0][1] } };
  const baselines = found.map(([number, steps], i) => ({
    id: `B${i + 1}`,
    name: number === 0 ? t('gantt.baselineLabel') : t('gantt.baselineName', { n: number }),
    ...currencyOf(number),
    steps
  }));
  return { baseline: baselines[0], baselines };
}

/** Parses Microsoft Project XML (`<Project><Tasks><Task>...</Task></Tasks></Project>`). */
export function parseMsProjectXml(xml: string): ConstructionSchedule {
  return parseMsProjectXmlDetailed(xml).schedule;
}

/**
 * Parses Microsoft Project XML, preserving FS/SS/FF/SF links, per-link lags, milestones, and calendar metadata.
 */
export function parseMsProjectXmlDetailed(xml: string): MsProjectImport {
  const root = parseXml(xml);
  if (root.tag !== 'Project') {
    throw new Error(t('schedule4d.errNotMsProject'));
  }
  const projectName = childText(root, 'Name') ?? t('schedule4d.defaultProjectName');
  const baseDate = normalizeDateString(childText(root, 'StartDate'), todayIsoUtc());
  // Working time per day, for durations and lags not given in elapsed time.
  const minutesPerDay = Math.max(1, numberOr(childText(root, 'MinutesPerDay'), 480));
  const warnings: MsProjectImportWarnings = {
    nonFinishToStartLinks: 0,
    percentLags: 0,
    summaryLinks: 0,
    unsupportedConstraints: 0,
    inactiveTasks: 0,
    droppedResources: 0,
    droppedAssignments: 0,
    calendarExceptions: 0,
    droppedCosts: countMspCosts(root),
    movedTasks: []
  };
  const tasksNode = child(root, 'Tasks');
  const taskNodes = children(tasksNode, 'Task');

  let calendarTag: WorkCalendar | undefined;
  let calTagEntries: MspCalendarTagEntry[] = [];
  let resTagEntries: MspResourceTagEntry[] = [];
  for (const tNode of taskNodes) {
    const uid = childText(tNode, 'UID') ?? '';
    const outlineLevel = Number(childText(tNode, 'OutlineLevel') ?? '1');
    if (uid === '0' || outlineLevel === 0) {
      const rootNotes = childText(tNode, 'Notes');
      calendarTag = decodeMsProjectCalendarTag(rootNotes) ?? calendarTag;
      const cals = decodeMsProjectCalendarsTag(rootNotes);
      if (cals.length > 0) calTagEntries = cals;
      const ress = decodeMsProjectResourcesTag(rootNotes);
      if (ress.length > 0) resTagEntries = ress;
    }
  }
  const calTagByUid = new Map(calTagEntries.map((c) => [String(c.uid), c]));
  const resTagByUid = new Map(resTagEntries.map((r) => [String(r.uid), r]));

  const parsedResources = parseMsProjectResources(root, resTagByUid);
  warnings.droppedResources = parsedResources.droppedResources;
  const summaryUids = new Set(
    taskNodes
      .filter((n) => childText(n, 'Summary') === '1' || childText(n, 'UID') === '0' || childText(n, 'OutlineLevel') === '0')
      .map((n) => (childText(n, 'UID') ?? '').trim())
  );
  const { byTaskUid: assignmentsByTaskUid, dropped } = parseMsProjectAssignments(root, parsedResources.idByUid, summaryUids);
  warnings.droppedAssignments = dropped;

  let allElapsed = true;
  const parsedCalendars = parseMsProjectCalendars(root);
  const ownCalendar = parsedCalendars.projectCalendar;
  const referencedCalUids = new Set<string>(calTagByUid.keys());
  /** Summary tasks around the current one, outermost first. */
  let summaries: Array<{ uid: string; name: string; level: number }> = [];
  const uidToStepId = new Map<string, string>();
  const usedStepIds = new Set<string>();
  const rawEntries: Array<MspTaskEntry & { taskCalUid: string }> = [];
  const summaryPreds = new Map<string, MspPredLink[]>();
  /** Dates of each baseline, by its number in the file. */
  const baselineSteps = new Map<number, Record<string, BaselineDates>>();
  const baselineCurrency = new Map<number, string>();
  const deletedTasks: ReturnType<typeof readDeletedTasks> = [];

  const readPredLinks = (tNode: (typeof taskNodes)[number]): MspPredLink[] => {
    const predUids: MspPredLink[] = [];
    for (const pl of children(tNode, 'PredecessorLink')) {
      const pUid = childText(pl, 'PredecessorUID');
      if (!pUid) continue;
      const rawType = numberOr(childText(pl, 'Type'), MSP_LINK_FINISH_TO_START);
      const { type, known } = mspCodeToLinkType(rawType);
      if (!known) {
        warnings.nonFinishToStartLinks++;
      }
      const lagFormat = numberOr(childText(pl, 'LagFormat'), 7);
      const rawLag = numberOr(childText(pl, 'LinkLag'), 0);
      let lagDays = 0;
      if (MSP_PERCENT_FORMATS.has(lagFormat)) {
        if (rawLag !== 0) warnings.percentLags++;
      } else {
        const tenthsPerDay = MSP_ELAPSED_FORMATS.has(lagFormat)
          ? MSP_LAG_TENTHS_PER_ELAPSED_DAY
          : minutesPerDay * 10;
        lagDays = Math.round(rawLag / tenthsPerDay);
      }
      predUids.push({ uid: pUid, type, lagDays });
    }
    return predUids;
  };

  for (const tNode of taskNodes) {
    const uid = childText(tNode, 'UID') ?? '';
    const name = childText(tNode, 'Name') ?? '';
    const summary = childText(tNode, 'Summary') === '1';
    const outlineLevel = Number(childText(tNode, 'OutlineLevel') ?? '1');

    if (uid === '0' || outlineLevel === 0) {
      continue;
    }
    // A task without a level belongs to the summary before it.
    if (summary || childText(tNode, 'OutlineLevel') !== undefined) {
      summaries = summaries.filter((s) => s.level < outlineLevel);
    }
    if (summary) {
      summaries = [...summaries, { uid, name: wbsPartFromName(name), level: outlineLevel }];
      const preds = readPredLinks(tNode);
      if (uid && preds.length > 0) summaryPreds.set(uid, preds);
      if (numberOr(childText(tNode, 'ConstraintType'), 0) !== 0) warnings.unsupportedConstraints++;
      continue;
    }
    if (!name.trim()) continue;
    if (childText(tNode, 'Active') === '0') {
      warnings.inactiveTasks++;
      continue;
    }
    // The whole path: "Floor 1" of two towers are two phases.
    const phase = summaries.map((s) => s.name).filter(Boolean).join(WBS_SEPARATOR) || t('schedule4d.defaultPhase');

    const wbs = childText(tNode, 'WBS');
    // WBS codes are not unique in every MS Project file: a repeated one would replace the
    // earlier task when steps are looked up by id, so it gets the task UID appended.
    let stepId = wbs?.trim() || `T${uid || rawEntries.length + 1}`;
    if (usedStepIds.has(stepId)) {
      let n = 2;
      const base = uid ? `${stepId}-${uid}` : stepId;
      stepId = base;
      while (usedStepIds.has(stepId)) stepId = `${base}-${n++}`;
    }
    usedStepIds.add(stepId);
    const isMilestone = childText(tNode, 'Milestone') === '1';
    const startDate = normalizeDateString(childText(tNode, 'Start'), baseDate);
    const finishRaw = childText(tNode, 'Finish');
    const durationFormat = numberOr(childText(tNode, 'DurationFormat'), 7);
    if (!MSP_ELAPSED_FORMATS.has(durationFormat)) allElapsed = false;
    const hoursPerDay = MSP_ELAPSED_FORMATS.has(durationFormat) ? 24 : minutesPerDay / 60;
    const rawTaskCalUid = (childText(tNode, 'CalendarUID') ?? '').trim();
    const taskCalUid =
      rawTaskCalUid &&
      rawTaskCalUid !== '-1' &&
      rawTaskCalUid !== parsedCalendars.projectUid &&
      parsedCalendars.byUid.has(rawTaskCalUid)
        ? rawTaskCalUid
        : '';
    if (taskCalUid) referencedCalUids.add(taskCalUid);
    const taskCalForDur = taskCalUid
      ? parsedCalendars.byUid.get(taskCalUid)?.calendar
      : (ownCalendar ?? calendarTag);

    const parsedDur = parseMsProjectDurationDays(childText(tNode, 'Duration'), hoursPerDay);
    const fileDays = mspDurationDays(childText(tNode, 'Duration'), hoursPerDay) ?? NaN;
    // The day after the last one of work. A task that ends when it starts is a milestone.
    const lastDay = finishRaw === childText(tNode, 'Start') ? '' : mspLastDay(finishRaw, false);
    const fileEnd = lastDay >= startDate ? addDaysIso(lastDay, 1) : startDate;
    const durationDays = isMilestone
      ? 0
      : (parsedDur ??
        (!finishRaw ? 7 : fileEnd === startDate ? 0 : Math.max(1, diffScheduleDays(startDate, fileEnd, taskCalForDur))));

    const { notes, meta } = decodeMsProjectNotes(childText(tNode, 'Notes'));
    const predUids = readPredLinks(tNode);
    const constraintCode = numberOr(childText(tNode, 'ConstraintType'), 0);
    let constraint = readMspConstraint(constraintCode, childText(tNode, 'ConstraintDate'), isMilestone || durationDays === 0);
    if (constraintCode !== 0 && !constraint) warnings.unsupportedConstraints++;
    // A manually scheduled task stays on its dates whatever its links say.
    if (childText(tNode, 'Manual') === '1' && predUids.length > 0) constraint = { type: 'MSO', date: startDate };
    // Keep exported levelling only when MS Project still starts the task on that same date;
    // if the user moved it earlier or later in Project, honor Project's date and constraint.
    const rawLeveling = isValidStepLeveling(meta.leveling) ? meta.leveling : undefined;
    const expectedLevelingStart =
      typeof meta.leveling_at === 'string' && isValidIsoDate(meta.leveling_at)
        ? meta.leveling_at
        : rawLeveling
          ? taskCalForDur?.mode === 'workdays' && durationDays > 0
            ? snapToWorkingDay(rawLeveling.start_date, taskCalForDur, 'forward')
            : rawLeveling.start_date
          : undefined;
    const levelingKept = Boolean(rawLeveling && expectedLevelingStart === startDate);
    const leveling = levelingKept ? rawLeveling : undefined;

    // The start that this program's own export pinned (free start or safe levelling SNET) comes back cleanly.
    if (
      (meta.pinned_start === true || (meta.pinned_leveling === true && levelingKept)) &&
      constraint?.type === 'SNET' &&
      constraint.date === startDate
    ) {
      constraint = undefined;
    }
    let percent = numberOr(childText(tNode, 'PercentComplete'), 0);
    let plannedDays = durationDays;
    let remaining: unknown;
    // Our own export: put back the planned duration, unless the task was edited since.
    const plan = Array.isArray(meta.plan) ? meta.plan.map(Number) : [];
    if (plan.length === 4 && plan.every(Number.isFinite) && plan[0] === durationDays && plan[1] === percent) {
      plannedDays = plan[2];
      percent = plan[3];
      remaining = meta.remaining_days;
    }
    deletedTasks.push(...readDeletedTasks(meta.baseline_deleted));
    for (const saved of children(tNode, 'Baseline')) {
      const number = numberOr(childText(saved, 'Number'), 0);
      const savedStart = normalizeDateString(childText(saved, 'Start'), '');
      if (!savedStart || !Number.isInteger(number) || number < 0 || number >= MAX_BASELINES) continue;
      const days = parseMsProjectDurationDays(childText(saved, 'Duration'), hoursPerDay) ?? durationDays;
      const savedLast = mspLastDay(childText(saved, 'Finish'), days === 0) || savedStart;
      let dates = baselineSteps.get(number);
      if (!dates) baselineSteps.set(number, (dates = {}));
      const frozen = readFrozenCost(meta, number, savedStart);
      if (frozen) baselineCurrency.set(number, frozen.currency);
      dates[stepId] = {
        ...(frozen ? { cost: frozen.cost } : {}),
        start_date: savedStart,
        end_date: days === 0 ? savedStart : addDaysIso(savedLast < savedStart ? savedStart : savedLast, 1),
        duration_days: days
      };
    }

    const xmlAssignments = uid ? (assignmentsByTaskUid.get(uid) ?? []) : [];

    const step = coerceRawStep(
      {
        ...meta,
        id: stepId,
        name,
        phase,
        start_date: startDate,
        end_date: finishRaw ? (durationDays === 0 ? startDate : fileEnd) : addDaysIso(startDate, durationDays),
        duration_days: plannedDays,
        percent_complete: percent,
        remaining_days: remaining,
        actual_start: childText(tNode, 'ActualStart'),
        actual_finish: mspLastDay(childText(tNode, 'ActualFinish'), durationDays === 0),
        lag_days: predUids[0]?.lagDays ?? 0,
        constraint,
        deadline: mspLastDay(childText(tNode, 'Deadline'), durationDays === 0),
        notes,
        leveling,
        assignments: xmlAssignments.length > 0 ? xmlAssignments : undefined
      },
      rawEntries.length,
      baseDate
    );

    if (uid) uidToStepId.set(uid, step.id);
    rawEntries.push({
      step,
      predUids,
      summaryUids: summaries.map((s) => s.uid),
      fileStart: childText(tNode, 'Start'),
      fileFinish: finishRaw,
      fileDays,
      taskCalUid
    });
  }

  if (rawEntries.length === 0) throw new Error(t('schedule4d.errNoTasks'));

  // Elapsed durations ("10 ed") already count every day.
  const fileCalendar = allElapsed ? undefined : ownCalendar;
  // The file's own calendar wins over the note, since it may have been edited in MS Project. The
  // note still decides in older exports, which had no calendar, and keeps the holidays of a
  // schedule in calendar days.
  const useTag = !child(root, 'Calendars') || (calendarTag?.mode === 'calendar' && !fileCalendar);
  const projectCalendar = useTag ? (calendarTag ?? fileCalendar) : fileCalendar;

  // Build named calendars for every non-project calendar used by tasks or preserved by our export tag.
  const namedCalendars: NamedCalendar[] = [];
  const calIdByUid = new Map<string, string>();
  const usedCalIds = new Set<string>();
  for (const [uid, parsed] of parsedCalendars.byUid) {
    if (uid === parsedCalendars.projectUid || !referencedCalUids.has(uid)) continue;
    const tag = calTagByUid.get(uid);
    let id = tag?.id || `C${uid}`;
    if (usedCalIds.has(id)) {
      let n = 2;
      while (usedCalIds.has(`${id}-${n}`)) n++;
      id = `${id}-${n}`;
    }
    usedCalIds.add(id);
    calIdByUid.set(uid, id);
    const name = parsed.name || id;
    if (parsed.calendar) {
      namedCalendars.push({ id, name, ...parsed.calendar });
    } else {
      namedCalendars.push({
        id,
        name,
        mode: 'calendar',
        ...(tag?.holidays?.length ? { holidays: tag.holidays } : {})
      });
    }
  }

  const statusDate = normalizeDateString(childText(root, 'StatusDate'), '');
  const linksByStepId = resolveMspLinks(rawEntries, uidToStepId, summaryPreds, warnings);
  const steps = rawEntries.map(({ step, taskCalUid }) => {
    const resolvedLinks = linksByStepId.get(step.id) ?? [];
    const calendar_id = taskCalUid ? calIdByUid.get(taskCalUid) : undefined;
    return {
      ...step,
      ...(calendar_id ? { calendar_id } : {}),
      depends_on: [...new Set(resolvedLinks.map((l) => l.pred_id))],
      lag_days: resolvedLinks[0]?.lag_days ?? step.lag_days,
      links: resolvedLinks
    };
  });

  const stepIds = new Set(steps.map((s) => s.id));
  for (const { number, id, dates, currency } of deletedTasks) {
    const saved = baselineSteps.get(number);
    // Only if the baseline is still ours, as its other costs tell.
    if (saved && !stepIds.has(id) && baselineCurrency.get(number) === currency) saved[id] = dates;
  }

  const schedule = resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: projectName,
    start_date: steps[0]?.start_date ?? baseDate,
    ...(projectCalendar ? { calendar: projectCalendar } : {}),
    ...(namedCalendars.length > 0 ? { calendars: namedCalendars } : {}),
    ...(parsedResources.resources.length > 0 ? { resources: parsedResources.resources } : {}),
    ...(statusDate ? { status_date: statusDate } : {}),
    ...importedBaselines(baselineSteps, baselineCurrency),
    steps
  }).schedule;
  const movedIds: string[] = [];
  const noteMoved = (step: ScheduleStep) => {
    warnings.movedTasks.push(step.name);
    movedIds.push(step.id);
  };
  schedule.steps.forEach((step, i) => {
    const { fileStart: raw, fileFinish, fileDays } = rawEntries[i];
    const date = normalizeDateString(raw, '');
    if (!date) return;
    if (step.start_date === date) {
      const time = (text: string | undefined) => text?.trim().slice(11, 16) ?? '';
      const lastDay = mspLastDay(fileFinish, false);
      const file = { lastDay, startTime: time(raw), finishTime: time(fileFinish), days: fileDays };
      // Work left goes after the status date here; MS Project only does that when asked to.
      const underWay = step.actual_start && !step.actual_finish && step.duration_days > 0;
      const moved = underWay ? lastDay && addDaysIso(lastDay, 1) !== step.end_date : finishMoved(step, file);
      if (moved) noteMoved(step);
      return;
    }
    // A milestone at the end of a day is the start of the next working day here.
    const nextDay = snapToWorkingDay(addDaysIso(date, 1), calendarOf(schedule, step), 'forward');
    const endOfDay = (raw?.trim().slice(11, 16) ?? '') >= '17:00';
    if (endOfDay && step.start_date >= date && step.start_date <= nextDay) return;
    noteMoved(step);
  });
  const usedCalendars = new Set(rawEntries.map((e) => e.taskCalUid || (useTag || allElapsed ? '' : parsedCalendars.projectUid)));
  warnings.calendarExceptions = countLeftOut(
    [...usedCalendars].flatMap((uid) => parsedCalendars.byUid.get(uid) ?? []),
    schedule.steps
  );
  return { schedule, warnings, movedIds };
}
