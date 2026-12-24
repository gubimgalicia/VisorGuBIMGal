import { t } from '../../shared/i18n';
import { child, children, childText, leaf, parseXml, writeXml, type XmlOut } from '../xml/xmlTree';
import { DEFAULT_WORKDAYS, diffScheduleDays } from './calendar';
import {
  addDaysIso,
  diffDaysIso,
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
  isValidIsoDate,
  isValidLinkType,
  isValidStepKind,
  isValidWorkCalendar,
  normalizeStepLinks,
  SCHEDULE_4D_VERSION,
  type ConstructionSchedule,
  type LinkType,
  type ScheduleStep,
  type StepDependency,
  type StepKind,
  type StepPsetFilter,
  type WorkCalendar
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

function normalizeDateString(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  const isoPrefix = trimmed.slice(0, 10);
  if (isValidIsoDate(isoPrefix)) return isoPrefix;
  const dmy = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (dmy) {
    const candidate = `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
    if (isValidIsoDate(candidate)) return candidate;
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

const TYPED_LINK_TOKEN_RE = /^([^:]+):(FS|SS|FF|SF)([+-]\d+)?$/i;

function parseDependsToken(token: string, defaultLag: number): StepDependency | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const m = TYPED_LINK_TOKEN_RE.exec(trimmed);
  if (m) {
    const predId = m[1].trim();
    if (!predId) return null;
    const type = m[2].toUpperCase() as LinkType;
    const lag = m[3] ? Math.round(Number(m[3])) : 0;
    return { pred_id: predId, type, lag_days: Number.isFinite(lag) ? lag : 0 };
  }
  return { pred_id: trimmed, type: 'FS', lag_days: defaultLag };
}

function formatDependsCsvCell(step: ScheduleStep): string {
  const links = normalizeStepLinks(step);
  if (links.length === 0) return '';
  const allPlainFs = links.every((l) => l.type === 'FS' && l.lag_days === step.lag_days);
  if (allPlainFs) {
    return links.map((l) => l.pred_id).join(';');
  }
  return links
    .map((l) => {
      const lagPart = l.lag_days === 0 ? '' : l.lag_days > 0 ? `+${l.lag_days}` : `${l.lag_days}`;
      return `${l.pred_id}:${l.type}${lagPart}`;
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

function coerceRawStep(raw: Record<string, unknown>, idx: number, baseDate: string): ScheduleStep {
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `S${idx + 1}`;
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
      const predId = typeof rec.pred_id === 'string' ? rec.pred_id.trim() : '';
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
        ? dependsRaw.split(/[;,]/).map((d) => d.trim()).filter(Boolean)
        : [];
    const parsedTokens = rawTokens
      .map((tok) => parseDependsToken(tok, lag_days))
      .filter((x): x is StepDependency => Boolean(x));
    const hasTyped = rawTokens.some((tok) => TYPED_LINK_TOKEN_RE.test(tok));
    if (hasTyped) {
      links = parsedTokens;
    }
    depends_on = [...new Set(parsedTokens.map((l) => l.pred_id))];
  } else {
    depends_on = [...new Set(links.map((l) => l.pred_id))];
  }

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
    install: isValidStepInstallSpec(raw.install) ? { ...(raw.install as StepInstallSpec) } : undefined
  };
}

/** Parses `construction_steps.json` (both object envelope and bare step arrays). */
export function parseScheduleJson(text: string): ConstructionSchedule {
  const parsed: unknown = JSON.parse(text);
  const baseDate = todayIsoUtc();

  if (Array.isArray(parsed)) {
    const steps = parsed
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item, idx) => coerceRawStep(item, idx, baseDate));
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
    const calendar = coerceCalendar(obj.calendar);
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
  const lines = [SCHEDULE_CSV_COLUMNS.join(',')];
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
        s.notes ?? ''
      ]
        .map(escapeCsv)
        .join(',')
    );
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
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
    } else if (ch === ',') {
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

/** Encodes step metadata inside MS Project `<Notes>` so round-trips preserve IFC bindings. */
function encodeMsProjectNotes(step: ScheduleStep): string | undefined {
  const meta: Record<string, unknown> = {};
  if (step.kind !== 'construct') meta.kind = step.kind;
  if (step.color) meta.color = step.color;
  if (step.ifc_guids.length > 0) meta.ifc_guids = step.ifc_guids;
  if (step.pset_filter) meta.pset_filter = step.pset_filter;
  if (step.selection_set_id) meta.selection_set_id = step.selection_set_id;
  if (step.ifc_classes && step.ifc_classes.length > 0) meta.ifc_classes = step.ifc_classes;
  if (step.storey) meta.storey = step.storey;
  if (step.install && Object.keys(step.install).length > 0) meta.install = step.install;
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
/** `ed`, elapsed days: the engine counts calendar days, with no working calendar. */
const MSP_FORMAT_ELAPSED_DAYS = 8;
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

function decodeMsProjectCalendarTag(rawNotes: string | undefined): WorkCalendar | undefined {
  if (!rawNotes) return undefined;
  const match = /\[gubim4d-cal:(\{[\s\S]*\})\]/.exec(rawNotes);
  if (!match) return undefined;
  try {
    return coerceCalendar(JSON.parse(match[1]));
  } catch {
    return undefined;
  }
}

/** Longest closure read from one exception; a longer one is a pattern, not a holiday. */
const MSP_MAX_EXCEPTION_DAYS = 366;

/**
 * Working days and holidays of the project's own calendar (`<Calendars>`), as MS Project writes
 * them. Without it a "10 days" task would take ten calendar days and finish before its real date.
 */
function parseMsProjectCalendar(root: ReturnType<typeof parseXml>): WorkCalendar | undefined {
  const calendars = children(child(root, 'Calendars'), 'Calendar');
  const uid = childText(root, 'CalendarUID');
  const calendar =
    calendars.find((c) => childText(c, 'UID') === uid) ??
    calendars.find((c) => childText(c, 'IsBaseCalendar') === '1') ??
    calendars[0];
  if (!calendar) return undefined;

  const holidays = new Set<string>();
  const addPeriod = (node: typeof calendar) => {
    const period = child(node, 'TimePeriod');
    const from = normalizeDateString(childText(period, 'FromDate'), '');
    const to = normalizeDateString(childText(period, 'ToDate'), from);
    if (!from) return;
    const days = diffDaysIso(from, to);
    if (days < 0 || days >= MSP_MAX_EXCEPTION_DAYS) return;
    for (let i = 0; i <= days; i++) holidays.add(addDaysIso(from, i));
  };

  // DayType: 1 Sunday … 7 Saturday; 0 is a dated exception (files before Project 2007).
  const workdays = new Set(DEFAULT_WORKDAYS);
  for (const day of children(child(calendar, 'WeekDays'), 'WeekDay')) {
    const type = numberOr(childText(day, 'DayType'), -1);
    const works = childText(day, 'DayWorking') === '1';
    if (type >= 1 && type <= 7) {
      if (works) workdays.add(type - 1);
      else workdays.delete(type - 1);
    } else if (type === 0 && !works) {
      addPeriod(day);
    }
  }
  for (const exception of children(child(calendar, 'Exceptions'), 'Exception')) {
    if (childText(exception, 'DayWorking') === '1') continue;
    // Only plain dates (type 1, daily): the period of a weekly or yearly one spans every repeat.
    if (numberOr(childText(exception, 'Type'), 1) !== 1) continue;
    if (numberOr(childText(exception, 'Period'), 1) > 1) continue;
    addPeriod(exception);
  }

  if (workdays.size === 0) return undefined;
  if (workdays.size === 7 && holidays.size === 0) return undefined;
  return {
    mode: 'workdays',
    workdays: [...workdays].sort((a, b) => a - b),
    ...(holidays.size > 0 ? { holidays: [...holidays].sort() } : {})
  };
}

function parseMsProjectDurationDays(raw: string | undefined, hoursPerDay: number): number | null {
  if (!raw) return null;
  const m = /P(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?)?/i.exec(raw.trim());
  if (!m) return null;
  const days = m[1] ? Number(m[1]) : 0;
  const hours = m[2] ? Number(m[2]) : 0;
  const mins = m[3] ? Number(m[3]) : 0;
  if (!m[1] && !m[2] && !m[3]) return null;
  const totalDays = days + (hours + mins / 60) / hoursPerDay;
  if (!Number.isFinite(totalDays) || totalDays < 0) return null;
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
  /**
   * Linked tasks that start on another date than in the file. Dates come from the links alone, so a
   * constraint ("start no earlier than") or a manually scheduled date is lost.
   */
  movedTasks: string[];
}

export interface MsProjectImport {
  schedule: ConstructionSchedule;
  warnings: MsProjectImportWarnings;
}

/**
 * Exports the 4D schedule to standard Microsoft Project XML (`<Project>`), grouping tasks under
 * phase summary tasks with `{ anchor_id, terminal_id }` bounds and typed `<PredecessorLink>`s (FS/SS/FF/SF).
 */
export function exportMsProjectXml(schedule: ConstructionSchedule): string {
  const resolved = resolveScheduleDates(schedule);
  const { schedule: clean, minDate, maxDate, phaseGroups } = resolved;
  const isWorkdays = clean.calendar?.mode === 'workdays';
  const hoursPerDay = isWorkdays ? 8 : 24;
  const durationFormat = isWorkdays ? MSP_FORMAT_WORK_DAYS : MSP_FORMAT_ELAPSED_DAYS;
  const lagTenthsPerDay = isWorkdays ? MSP_LAG_TENTHS_PER_WORK_DAY : MSP_LAG_TENTHS_PER_ELAPSED_DAY;

  const stepById = new Map(clean.steps.map((s) => [s.id, s]));
  const uidByStepId = new Map<string, number>();

  // Assign deterministic UIDs: UID 0 = project summary, then per-phase summary + phase leaf tasks.
  const taskNodes: XmlOut[] = [];
  let nextUid = 1;
  let nextId = 1;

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
      leaf('Finish', `${maxDate}T17:00:00`),
      ...(clean.calendar
        ? [leaf('Notes', `[gubim4d-cal:${JSON.stringify(clean.calendar)}]`)]
        : [])
    ]
  });

  // First pass: assign UIDs so PredecessorLinks can reference forward or backward steps cleanly.
  const phasePlan: Array<{
    group: (typeof phaseGroups)[number];
    summaryUid: number;
    summaryId: number;
    items: Array<{ step: ScheduleStep; uid: number; id: number }>;
  }> = [];

  for (const group of phaseGroups) {
    const summaryUid = nextUid++;
    const summaryId = nextId++;
    const items: Array<{ step: ScheduleStep; uid: number; id: number }> = [];
    for (const sid of group.step_ids) {
      const step = stepById.get(sid);
      if (!step) continue;
      const uid = nextUid++;
      const id = nextId++;
      uidByStepId.set(step.id, uid);
      items.push({ step, uid, id });
    }
    phasePlan.push({ group, summaryUid, summaryId, items });
  }

  for (const entry of phasePlan) {
    const { group, summaryUid, summaryId, items } = entry;
    const summaryDurDays = Math.max(1, diffDaysIso(group.start_date, group.end_date));
    taskNodes.push({
      tag: 'Task',
      children: [
        leaf('UID', summaryUid),
        leaf('ID', summaryId),
        leaf('Name', group.phase),
        leaf('OutlineLevel', 1),
        leaf('Summary', 1),
        leaf('Start', `${group.start_date}T08:00:00`),
        leaf('Finish', `${group.end_date}T17:00:00`),
        leaf('Duration', `PT${summaryDurDays * hoursPerDay}H0M0S`),
        leaf('DurationFormat', durationFormat),
        leaf(
          'Notes',
          `[gubim4d-phase:${JSON.stringify({ anchor_id: group.anchor_id, terminal_id: group.terminal_id })}]`
        )
      ]
    });

    for (const { step, uid, id } of items) {
      const predLinks: XmlOut[] = [];
      for (const link of normalizeStepLinks(step)) {
        const predUid = uidByStepId.get(link.pred_id);
        if (predUid === undefined) continue;
        predLinks.push({
          tag: 'PredecessorLink',
          children: [
            leaf('PredecessorUID', predUid),
            leaf('Type', linkTypeToMspCode(link.type)),
            leaf('LinkLag', link.lag_days * lagTenthsPerDay),
            leaf('LagFormat', durationFormat)
          ]
        });
      }

      taskNodes.push({
        tag: 'Task',
        children: [
          leaf('UID', uid),
          leaf('ID', id),
          leaf('Name', step.name),
          leaf('WBS', step.id),
          leaf('OutlineLevel', 2),
          leaf('Summary', 0),
          leaf('Start', `${step.start_date}T08:00:00`),
          leaf('Finish', `${step.end_date}T17:00:00`),
          leaf('Duration', `PT${step.duration_days * hoursPerDay}H0M0S`),
          leaf('DurationFormat', durationFormat),
          leaf('Milestone', step.duration_days === 0 ? 1 : 0),
          leaf('Notes', encodeMsProjectNotes(step)),
          ...predLinks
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
      leaf('FinishDate', `${maxDate}T17:00:00`),
      leaf('MinutesPerDay', 480),
      { tag: 'Tasks', children: taskNodes }
    ]
  });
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
  const warnings: MsProjectImportWarnings = { nonFinishToStartLinks: 0, percentLags: 0, movedTasks: [] };
  const tasksNode = child(root, 'Tasks');
  const taskNodes = children(tasksNode, 'Task');

  let projectCalendar: WorkCalendar | undefined;
  let allElapsed = true;
  let currentPhase = t('schedule4d.defaultPhase');
  const uidToStepId = new Map<string, string>();
  const usedStepIds = new Set<string>();
  const rawEntries: Array<{
    uid: string;
    step: ScheduleStep;
    hasStart: boolean;
    predUids: Array<{ uid: string; type: LinkType; lagDays: number }>;
  }> = [];

  for (const tNode of taskNodes) {
    const uid = childText(tNode, 'UID') ?? '';
    const name = childText(tNode, 'Name') ?? '';
    const summary = childText(tNode, 'Summary') === '1';
    const outlineLevel = Number(childText(tNode, 'OutlineLevel') ?? '1');

    if (uid === '0' || outlineLevel === 0) {
      const cal = decodeMsProjectCalendarTag(childText(tNode, 'Notes'));
      if (cal) projectCalendar = cal;
      continue;
    }
    if (summary) {
      if (name.trim()) currentPhase = name.trim();
      continue;
    }
    if (!name.trim()) continue;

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
    const parsedDur = parseMsProjectDurationDays(childText(tNode, 'Duration'), hoursPerDay);
    const finishDate = finishRaw ? normalizeDateString(finishRaw, '') : '';
    const durationDays = isMilestone
      ? 0
      : (parsedDur ??
        (finishDate && isValidIsoDate(finishDate) ? Math.max(0, diffDaysIso(startDate, finishDate)) : 7));

    const { notes, meta } = decodeMsProjectNotes(childText(tNode, 'Notes'));
    const predUids: Array<{ uid: string; type: LinkType; lagDays: number }> = [];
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

    const step = coerceRawStep(
      {
        ...meta,
        id: stepId,
        name,
        phase: currentPhase,
        start_date: startDate,
        end_date: finishDate || addDaysIso(startDate, durationDays),
        duration_days: durationDays,
        lag_days: predUids[0]?.lagDays ?? 0,
        notes
      },
      rawEntries.length,
      baseDate
    );

    if (uid) uidToStepId.set(uid, step.id);
    rawEntries.push({ uid, step, hasStart: Boolean(childText(tNode, 'Start')), predUids });
  }

  // Elapsed durations ("10 ed") already count every day.
  if (!projectCalendar && !allElapsed) projectCalendar = parseMsProjectCalendar(root);

  const steps = rawEntries.map(({ step, predUids }) => {
    const resolvedLinks: StepDependency[] = [];
    for (const p of predUids) {
      const predId = uidToStepId.get(p.uid);
      if (!predId) continue;
      resolvedLinks.push({ pred_id: predId, type: p.type, lag_days: p.lagDays });
    }
    return {
      ...step,
      depends_on: [...new Set(resolvedLinks.map((l) => l.pred_id))],
      lag_days: resolvedLinks[0]?.lag_days ?? step.lag_days,
      links: resolvedLinks
    };
  });

  const schedule = resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: projectName,
    start_date: steps[0]?.start_date ?? baseDate,
    ...(projectCalendar ? { calendar: projectCalendar } : {}),
    steps
  }).schedule;
  const movedTasks = schedule.steps
    .filter((step, i) => {
      const inFile = rawEntries[i];
      if (!inFile.hasStart || step.depends_on.length === 0) return false;
      const days = Math.abs(diffScheduleDays(inFile.step.start_date, step.start_date, schedule.calendar));
      // A milestone sits at the end of a day in MS Project and at the start of the next one here.
      return days > (step.duration_days === 0 ? 1 : 0);
    })
    .map((step) => step.name);
  return { schedule, warnings: { ...warnings, movedTasks } };
}
