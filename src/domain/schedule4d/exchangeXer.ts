import { t } from '../../shared/i18n';
import { calendarOf, DEFAULT_WORKDAYS, snapToWorkingDay } from './calendar';
import { countLeftOut, finishMoved } from './importChecks';
import { addDaysIso, diffDaysIso, remainingDays, resolveScheduleDates, todayIsoUtc } from './schedule';
import {
  isValidIsoDate,
  SCHEDULE_4D_VERSION,
  type ConstraintType,
  type ConstructionSchedule,
  type LinkType,
  type NamedCalendar,
  type PlanResource,
  type ResourceKind,
  type ScheduleStep,
  type StepAssignment,
  type StepConstraint,
  type StepDependency,
  type WorkCalendar
} from './types';
import { wbsPartFromName, WBS_SEPARATOR } from './wbs';

export interface XerImportWarnings {
  unsupportedConstraints: number;
  externalLinks: number;
  skippedActivities: number;
  /** Task calendars referenced in `TASK.clndr_id` that were missing from `CALENDAR` and fell back to the project one. */
  otherCalendars: number;
  /** Activities that start or finish on another date than in the file. */
  shiftedTasks: number;
  /** Resources not imported (materials, unknown/unconfirmed `rsrc_type`), and role-only assignments. */
  droppedResources: number;
  /** Resource assignments left out although their resource is in the plan. */
  droppedAssignments: number;
  /** Exceptions of the calendars left out: days worked outside the working week, and repeats not supported. */
  calendarExceptions: number;
  /** Activities, and WBS levels with a budget, of the imported project. Only the cost is left out. */
  droppedCosts: number;
}

export interface XerImport {
  schedule: ConstructionSchedule;
  warnings: XerImportWarnings;
  /** The tasks counted in `shiftedTasks`. */
  movedIds: string[];
  /** Projects found in the file; imports `projectId` or, when omitted, the first one with activities. */
  projects: Array<{ id: string; name: string }>;
  /** The imported one: names may repeat. */
  projectId: string;
}

type XerRow = Record<string, string>;

const DEFAULT_HOURS_PER_DAY = 8;
/** OLE / Excel / Delphi day 0 used by Primavera P6 calendar exceptions (`d|<serial>`). */
const P6_EPOCH_UTC_MS = Date.UTC(1899, 11, 30);
const MS_PER_DAY = 86_400_000;

/**
 * Decodes raw `.xer` bytes as UTF-8 when valid (stripping any BOM), falling back to Windows-1252
 * which Primavera P6 uses by default.
 */
export function decodeXer(bytes: Uint8Array): string {
  const hasUtf8Bom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  const view = hasUtf8Bom ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(view);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Parses `%T` / `%F` / `%R` tab-separated XER tables into row records keyed by lowercase column name. */
function parseXerTables(text: string): Map<string, XerRow[]> {
  const clean = text.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r\n|\n|\r/);
  const tables = new Map<string, XerRow[]>();

  let currentTable = '';
  let fields: string[] = [];
  let lastRow: XerRow | null = null;
  let lastField = '';

  for (const line of lines) {
    if (!line && !lastRow) continue;
    if (line.startsWith('%E')) break;
    if (line.startsWith('ERMHDR')) continue;

    if (line.startsWith('%T\t')) {
      currentTable = line.slice(3).trim().toUpperCase();
      fields = [];
      lastRow = null;
      lastField = '';
      if (currentTable && !tables.has(currentTable)) tables.set(currentTable, []);
      continue;
    }

    if (line.startsWith('%F\t')) {
      fields = line
        .slice(3)
        .split('\t')
        .map((f) => f.trim().toLowerCase());
      lastRow = null;
      lastField = '';
      continue;
    }

    if (line.startsWith('%R\t')) {
      if (!currentTable || fields.length === 0) continue;
      const values = line.slice(3).split('\t');
      const row: XerRow = {};
      for (let i = 0; i < fields.length; i++) {
        const key = fields[i];
        if (key) row[key] = values[i] ?? '';
      }
      tables.get(currentTable)!.push(row);
      lastRow = row;
      lastField = fields[Math.min(values.length, fields.length) - 1] ?? '';
      continue;
    }

    // Continuation of a multi-line value inside the previous `%R` record.
    if (lastRow && lastField) {
      lastRow[lastField] = `${lastRow[lastField]}\n${line}`;
    }
  }

  return tables;
}

interface ParsedDateTime {
  date: string;
  time: string;
}

function parseP6DateTime(raw: string | undefined): ParsedDateTime | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?/.exec(trimmed);
  if (!m || !isValidIsoDate(m[1])) return null;
  return { date: m[1], time: m[2] ?? '' };
}

function parseP6Date(raw: string | undefined): string {
  return parseP6DateTime(raw)?.date ?? '';
}

/**
 * Inclusive last working day for a P6 finish timestamp: a finish at 08:00 or earlier represents
 * the boundary at the start of the next day, so the last working day is the day before.
 */
function p6LastDay(raw: string | undefined, isMilestone: boolean): string {
  const dt = parseP6DateTime(raw);
  if (!dt) return '';
  if (isMilestone) return dt.date;
  return dt.time && dt.time <= '08:00' ? addDaysIso(dt.date, -1) : dt.date;
}

function finiteNumber(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  // P6 may write the decimal comma of the computer that exported the file.
  const trimmed = raw.trim().replace(',', '.');
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

function formatUtcMs(utcMs: number): string {
  const d = new Date(utcMs);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function p6SerialToIso(raw: string): string {
  const trimmed = raw.trim();
  if (isValidIsoDate(trimmed)) return trimmed;
  const serial = Number(trimmed);
  if (!Number.isFinite(serial) || serial < 1 || serial > 100_000) return '';
  return formatUtcMs(P6_EPOCH_UTC_MS + Math.trunc(serial) * MS_PER_DAY);
}

interface SExprNode {
  head: string;
  children: SExprNode[];
}

/** Minimal recursive parser for P6 `CALENDAR.clndr_data` parenthesized blocks. */
function parseCalendarSExpr(text: string): SExprNode[] {
  const roots: SExprNode[] = [];
  const stack: SExprNode[] = [];
  let i = 0;

  while (i < text.length) {
    const ch = text[i];
    if (ch === '(') {
      i++;
      const start = i;
      while (i < text.length && text[i] !== '(' && text[i] !== ')') i++;
      const node: SExprNode = { head: text.slice(start, i).trim(), children: [] };
      if (stack.length > 0) stack[stack.length - 1].children.push(node);
      else roots.push(node);
      stack.push(node);
    } else if (ch === ')') {
      if (stack.length > 0) stack.pop();
      i++;
    } else {
      i++;
    }
  }
  return roots;
}

function findSExprSection(nodes: readonly SExprNode[], name: string): SExprNode | null {
  for (const node of nodes) {
    if (node.head.endsWith(`||${name}`) || node.head === name) return node;
    const nested = findSExprSection(node.children, name);
    if (nested) return nested;
  }
  return null;
}

/** Entries of a section. P6 wraps the list in an unnamed level: `(0||DaysOfWeek()( (0||1()()) … ))`. */
function entriesOf(section: SExprNode): SExprNode[] {
  return section.children.flatMap((child) => (child.head === '' ? entriesOf(child) : [child]));
}

function nodeHasShift(node: SExprNode): boolean {
  if (/(?:^|\|)s\|\d{1,2}:\d{2}\|f\|\d{1,2}:\d{2}/i.test(node.head)) return true;
  return node.children.some(nodeHasShift);
}

interface ParsedXerCalendar {
  id: string;
  name: string;
  baseId: string;
  isDefault: boolean;
  /** Undefined when the file does not state it: that of the base calendar. */
  hoursPerDay?: number;
  workdays?: number[];
  holidays: string[];
  /** Dates worked by exception. They undo a holiday of the base calendar. */
  worked: string[];
}

interface ResolvedXerCalendar {
  hoursPerDay: number;
  workdays: number[];
  holidays: string[];
  /** Dates worked by exception, with the calendar that states them. */
  worked: Map<string, string>;
  /** Undefined when every day is worked. */
  calendar?: WorkCalendar;
}

function parseCalendarRow(row: XerRow): ParsedXerCalendar {
  const id = (row.clndr_id ?? '').trim();
  const name = (row.clndr_name ?? '').trim();
  const baseId = (row.base_clndr_id ?? '').trim();
  const isDefault = (row.default_flag ?? '').trim().toUpperCase() === 'Y';
  const rawHours = finiteNumber(row.day_hr_cnt);
  const hoursPerDay = rawHours !== null && rawHours > 0 ? rawHours : undefined;
  // P6 writes line breaks inside the field as DEL characters.
  const data = (row.clndr_data ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ');

  let workdays: number[] | undefined;
  const holidays = new Set<string>();
  const worked = new Set<string>();

  if (data.includes('(')) {
    const tree = parseCalendarSExpr(data);
    const dowSection = findSExprSection(tree, 'DaysOfWeek');
    if (dowSection) {
      const days: number[] = [];
      for (const child of entriesOf(dowSection)) {
        const m = /\|\|([1-7])$/.exec(child.head);
        if (!m) continue;
        // P6 weekdays: 1=Sunday .. 7=Saturday -> JS UTC weekdays 0..6.
        const jsDay = Number(m[1]) - 1;
        if (nodeHasShift(child)) days.push(jsDay);
      }
      if (days.length > 0) workdays = [...new Set(days)].sort((a, b) => a - b);
    }

    const excSection = findSExprSection(tree, 'Exceptions');
    if (excSection) {
      for (const child of entriesOf(excSection)) {
        const dateToken = child.children.find((c) => /(?:^|\|)d\|/.test(c.head)) ?? child;
        const m = /(?:^|\|)d\|([^|\s)]+)/.exec(dateToken.head);
        if (!m) continue;
        // An exception with work shifts is a day worked.
        const iso = p6SerialToIso(m[1]);
        if (iso) (nodeHasShift(child) ? worked : holidays).add(iso);
      }
    }
  }

  return {
    id,
    name,
    baseId,
    isDefault,
    hoursPerDay,
    workdays,
    holidays: [...holidays].sort(),
    worked: [...worked]
  };
}

function resolveXerCalendar(
  id: string,
  byId: ReadonlyMap<string, ParsedXerCalendar>,
  seen = new Set<string>()
): ResolvedXerCalendar | null {
  const cal = byId.get(id);
  if (!cal || seen.has(id)) return null;
  seen.add(id);

  const parent = cal.baseId ? resolveXerCalendar(cal.baseId, byId, seen) : null;
  const workdays = cal.workdays ?? parent?.workdays ?? [...DEFAULT_WORKDAYS];
  const holidaySet = new Set<string>(parent?.holidays);
  const worked = new Map<string, string>(parent?.worked);
  for (const day of cal.worked) {
    holidaySet.delete(day);
    worked.set(day, `${id}:${day}`);
  }
  for (const day of cal.holidays) {
    holidaySet.add(day);
    worked.delete(day);
  }
  const holidays = [...holidaySet].sort();
  const own = { hoursPerDay: cal.hoursPerDay ?? parent?.hoursPerDay ?? DEFAULT_HOURS_PER_DAY, workdays, holidays, worked };

  // A 7-day calendar with no holidays needs no working-day mode.
  if (workdays.length === 7 && holidays.length === 0) {
    return own;
  }
  return {
    ...own,
    calendar: {
      mode: 'workdays',
      workdays,
      ...(holidays.length > 0 ? { holidays } : {})
    }
  };
}

function mapP6Constraint(
  rawType: string | undefined,
  rawDate: string | undefined,
  isMilestone: boolean
): { constraint?: StepConstraint; unsupported: boolean; isFinishNoLater: boolean; date: string } {
  const code = (rawType ?? '').trim().toUpperCase();
  if (!code) return { unsupported: false, isFinishNoLater: false, date: '' };

  const startDate = parseP6Date(rawDate);
  const finishDate = p6LastDay(rawDate, isMilestone);

  let mapped: { type: ConstraintType; date: string } | null = null;
  switch (code) {
    case 'CS_MSOA':
    case 'CS_SNET':
      mapped = { type: 'SNET', date: startDate };
      break;
    case 'CS_MSOB':
    case 'CS_SNLT':
      mapped = { type: 'SNLT', date: startDate };
      break;
    case 'CS_MEOA':
    case 'CS_FNET':
      mapped = { type: 'FNET', date: finishDate };
      break;
    case 'CS_MEOB':
    case 'CS_FNLT':
      mapped = { type: 'FNLT', date: finishDate };
      break;
    case 'CS_MANDSTART':
    case 'CS_MSO':
      mapped = { type: 'MSO', date: startDate };
      break;
    case 'CS_MANDFIN':
    case 'CS_MFO':
    case 'CS_MEO':
      mapped = { type: 'MFO', date: finishDate };
      break;
    default:
      return { unsupported: true, isFinishNoLater: false, date: '' };
  }

  if (!mapped.date) {
    return { unsupported: true, isFinishNoLater: false, date: '' };
  }
  return {
    constraint: { type: mapped.type, date: mapped.date },
    unsupported: false,
    isFinishNoLater: mapped.type === 'FNLT',
    date: mapped.date
  };
}

function mapP6LinkType(raw: string | undefined): LinkType | null {
  switch ((raw ?? '').trim().toUpperCase()) {
    case 'PR_FS':
    case 'FS':
    case '':
      return 'FS';
    case 'PR_SS':
    case 'SS':
      return 'SS';
    case 'PR_FF':
    case 'FF':
      return 'FF';
    case 'PR_SF':
    case 'SF':
      return 'SF';
    default:
      return null;
  }
}

function roundUnits(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

/**
 * Maps known P6 `RSRC.rsrc_type` values to crew/machine. Unknown or missing types return null and
 * are counted as dropped rather than guessed (section 7 safe fallback).
 */
function mapP6ResourceKind(rawType: string | undefined): ResourceKind | null {
  switch ((rawType ?? '').trim().toUpperCase()) {
    case 'RT_LABOR':
      return 'crew';
    case 'RT_EQUIP':
      return 'machine';
    default:
      return null;
  }
}

interface ImportedXerResources {
  resources: PlanResource[];
  idByRsrcId: Map<string, string>;
  defPerHrByRsrcId: Map<string, number>;
  droppedResources: number;
}

/**
 * Parses P6 `RSRC` and `RSRCRATE` tables into `PlanResource[]`, counting materials, unknown types,
 * dangling `TASKRSRC` resource IDs, and role-only assignments in `droppedResources`. The tables are
 * those of the whole file: what only other projects use is neither imported nor counted.
 */
function parseXerResources(
  tables: Map<string, XerRow[]>,
  projectTaskIds: ReadonlySet<string>,
  /** First date of the project: a rate from later on does not apply yet. */
  projectStart: string
): ImportedXerResources {
  const assignmentRows = tables.get('TASKRSRC') ?? [];
  const usedHere = new Set<string>();
  const usedElsewhere = new Set<string>();
  for (const row of assignmentRows) {
    const here = projectTaskIds.has((row.task_id ?? '').trim());
    (here ? usedHere : usedElsewhere).add((row.rsrc_id ?? '').trim());
  }
  const ratesByRsrcId = new Map<string, Array<{ from_date: string; maxPerHr: number }>>();
  for (const row of tables.get('RSRCRATE') ?? []) {
    const rsrcId = (row.rsrc_id ?? '').trim();
    const fromDate = parseP6Date(row.start_date);
    const maxPerHr = finiteNumber(row.max_qty_per_hr);
    if (!rsrcId || !fromDate || maxPerHr === null || maxPerHr < 0) continue;
    let list = ratesByRsrcId.get(rsrcId);
    if (!list) ratesByRsrcId.set(rsrcId, (list = []));
    list.push({ from_date: fromDate, maxPerHr });
  }

  const resources: PlanResource[] = [];
  const idByRsrcId = new Map<string, string>();
  const defPerHrByRsrcId = new Map<string, number>();
  const knownRsrcIds = new Set<string>();
  const droppedIds = new Set<string>();
  const usedIds = new Set<string>();

  for (const row of tables.get('RSRC') ?? []) {
    const rsrcId = (row.rsrc_id ?? '').trim();
    if (!rsrcId || knownRsrcIds.has(rsrcId)) continue;
    knownRsrcIds.add(rsrcId);
    if (usedElsewhere.has(rsrcId) && !usedHere.has(rsrcId)) continue;

    const kind = mapP6ResourceKind(row.rsrc_type);
    if (!kind) {
      droppedIds.add(rsrcId);
      continue;
    }

    const shortName = (row.rsrc_short_name ?? '').trim();
    let id = shortName || `R${rsrcId}`;
    if (usedIds.has(id)) {
      const base = `${id}-${rsrcId}`;
      id = base;
      for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    }
    usedIds.add(id);

    const name = (row.rsrc_name ?? '').trim() || shortName || id;
    const defPerHr = finiteNumber(row.def_qty_per_hr);
    if (defPerHr !== null && defPerHr >= 0) defPerHrByRsrcId.set(rsrcId, defPerHr);
    const rates = (ratesByRsrcId.get(rsrcId) ?? []).sort((a, b) => a.from_date.localeCompare(b.from_date));

    let baseUnits = defPerHr !== null && defPerHr >= 0 ? roundUnits(defPerHr) : 1;
    const availability: Array<{ from_date: string; units: number }> = [];
    if (rates.length > 0) {
      // Until the first rate applies, the default units; without them only the rate is known.
      const fromStart = rates[0].from_date <= projectStart || defPerHr === null;
      if (fromStart) baseUnits = roundUnits(rates[0].maxPerHr);
      let prev = baseUnits;
      for (let i = fromStart ? 1 : 0; i < rates.length; i++) {
        const u = roundUnits(rates[i].maxPerHr);
        if (Math.abs(u - prev) > 1e-6) {
          availability.push({ from_date: rates[i].from_date, units: u });
          prev = u;
        }
      }
    }

    idByRsrcId.set(rsrcId, id);
    resources.push({
      id,
      name,
      kind,
      units: baseUnits,
      ...(availability.length > 0 ? { availability } : {})
    });
  }

  for (const row of assignmentRows) {
    if (!projectTaskIds.has((row.task_id ?? '').trim())) continue;
    const rsrcId = (row.rsrc_id ?? '').trim();
    const roleId = (row.role_id ?? '').trim();
    if (rsrcId) {
      if (!idByRsrcId.has(rsrcId)) droppedIds.add(rsrcId);
    } else if (roleId) {
      droppedIds.add(`role:${roleId}`);
    }
  }

  return { resources, idByRsrcId, defPerHrByRsrcId, droppedResources: droppedIds.size };
}

function countXerCosts(
  tables: Map<string, XerRow[]>,
  projectTasks: readonly XerRow[],
  inProject: (row: XerRow) => boolean
): number {
  const hasCost = (row: XerRow, fields: readonly string[]) =>
    fields.some((field) => (finiteNumber(row[field]) ?? 0) > 0);
  const withCost = new Set<string>();
  for (const row of tables.get('TASKRSRC') ?? []) {
    if (hasCost(row, ['target_cost', 'act_reg_cost', 'act_ot_cost', 'remain_cost'])) withCost.add((row.task_id ?? '').trim());
  }
  for (const row of tables.get('PROJCOST') ?? []) {
    if (hasCost(row, ['target_cost', 'act_cost', 'remain_cost'])) withCost.add((row.task_id ?? '').trim());
  }
  const levels = (tables.get('PROJWBS') ?? []).filter((row) => inProject(row) && hasCost(row, ['orig_cost']));
  return projectTasks.filter((row) => withCost.has((row.task_id ?? '').trim())).length + levels.length;
}

/** Parses a decoded Primavera P6 `.xer` text into a `ConstructionSchedule` with import warnings. */
export function parseXer(text: string, projectId?: string): XerImport {
  const warnings: XerImportWarnings = {
    unsupportedConstraints: 0,
    externalLinks: 0,
    skippedActivities: 0,
    otherCalendars: 0,
    shiftedTasks: 0,
    droppedResources: 0,
    droppedAssignments: 0,
    calendarExceptions: 0,
    droppedCosts: 0
  };

  const tables = parseXerTables(text);
  const projectRows = tables.get('PROJECT') ?? [];
  const wbsRows = tables.get('PROJWBS') ?? [];
  const taskRows = tables.get('TASK') ?? [];
  const predRows = tables.get('TASKPRED') ?? [];
  const calendarRows = tables.get('CALENDAR') ?? [];

  // Map project root WBS names because P6 stores the full project title on its root PROJWBS row.
  const rootWbsNameByProj = new Map<string, string>();
  const wbsById = new Map<string, XerRow>();
  for (const row of wbsRows) {
    const id = (row.wbs_id ?? '').trim();
    if (id) wbsById.set(id, row);
    const pId = (row.proj_id ?? '').trim();
    if (pId && (row.proj_node_flag ?? '').trim().toUpperCase() === 'Y') {
      const name = (row.wbs_name ?? row.wbs_short_name ?? '').trim();
      if (name && !rootWbsNameByProj.has(pId)) rootWbsNameByProj.set(pId, name);
    }
  }

  const projectRowById = new Map<string, XerRow>();
  const projects: Array<{ id: string; name: string }> = [];
  for (const row of projectRows) {
    const id = (row.proj_id ?? '').trim();
    if (!id || projectRowById.has(id)) continue;
    projectRowById.set(id, row);
    const name =
      (row.proj_name ?? '').trim() ||
      rootWbsNameByProj.get(id) ||
      (row.proj_short_name ?? '').trim() ||
      id;
    projects.push({ id, name });
  }

  const tasksPerProject = new Map<string, number>();
  for (const row of taskRows) {
    const pId = (row.proj_id ?? '').trim();
    if (pId) tasksPerProject.set(pId, (tasksPerProject.get(pId) ?? 0) + 1);
  }

  let selectedProjId = (projectId ?? '').trim();
  if (!selectedProjId) {
    const firstWithTasks = projects.find((p) => (tasksPerProject.get(p.id) ?? 0) > 0);
    selectedProjId = firstWithTasks?.id ?? projects[0]?.id ?? [...tasksPerProject.keys()][0] ?? '';
  }

  const selectedProjectRow = projectRowById.get(selectedProjId);
  const selectedProjectName =
    projects.find((p) => p.id === selectedProjId)?.name || t('schedule4d.defaultProjectName');

  // Parse calendars.
  const calendarsById = new Map<string, ParsedXerCalendar>();
  let defaultCalendarId = '';
  for (const row of calendarRows) {
    const parsed = parseCalendarRow(row);
    if (!parsed.id) continue;
    calendarsById.set(parsed.id, parsed);
    if (parsed.isDefault && !defaultCalendarId) defaultCalendarId = parsed.id;
  }

  // Filter activities belonging to the selected project.
  const inProject = (row: XerRow) => !selectedProjId || (row.proj_id ?? '').trim() === selectedProjId;
  const projectTasks = taskRows.filter(inProject);
  warnings.droppedCosts = countXerCosts(tables, projectTasks, inProject);

  // Determine the project calendar: PROJECT.clndr_id, else most-used by imported tasks, else default.
  const taskCalendarCounts = new Map<string, number>();
  for (const row of projectTasks) {
    const type = (row.task_type ?? '').trim();
    if (type === 'TT_LOE' || type === 'TT_WBS') continue;
    const cId = (row.clndr_id ?? '').trim();
    if (cId) taskCalendarCounts.set(cId, (taskCalendarCounts.get(cId) ?? 0) + 1);
  }

  let projectCalendarId = (selectedProjectRow?.clndr_id ?? '').trim();
  if (!projectCalendarId || !calendarsById.has(projectCalendarId)) {
    let bestId = '';
    let bestCount = -1;
    for (const [cId, count] of taskCalendarCounts.entries()) {
      if (calendarsById.has(cId) && count > bestCount) {
        bestId = cId;
        bestCount = count;
      }
    }
    projectCalendarId = bestId || defaultCalendarId;
  }

  const resolvedProjectCal = projectCalendarId
    ? resolveXerCalendar(projectCalendarId, calendarsById)
    : null;
  const projectHoursPerDay = resolvedProjectCal?.hoursPerDay ?? DEFAULT_HOURS_PER_DAY;
  const projectCalendar = resolvedProjectCal?.calendar;

  // Import every distinct task calendar present in `CALENDAR`; count only missing ones in `otherCalendars`.
  const namedCalendars: NamedCalendar[] = [];
  const calIdByXerId = new Map<string, string>();
  const missingCalendarIds = new Set<string>();
  const usedCalendars = resolvedProjectCal ? [resolvedProjectCal] : [];
  for (const cId of taskCalendarCounts.keys()) {
    if (projectCalendarId && cId === projectCalendarId) continue;
    const resolved = resolveXerCalendar(cId, calendarsById);
    if (!resolved) {
      missingCalendarIds.add(cId);
      continue;
    }
    usedCalendars.push(resolved);
    const rawCal = calendarsById.get(cId)!;
    const id = `C${cId}`;
    const name = rawCal.name || id;
    calIdByXerId.set(cId, id);
    namedCalendars.push(
      resolved.calendar ? { id, name, ...resolved.calendar } : { id, name, mode: 'calendar' }
    );
  }
  warnings.otherCalendars = missingCalendarIds.size;

  // P6 Data Date (`last_recalc_date`) is the start of remaining work; our `status_date` is inclusive
  // (last day of recorded progress), so it is the calendar day before.
  // A data date at the end of a working day leaves that whole day behind.
  const dataTime = parseP6DateTime(selectedProjectRow?.last_recalc_date);
  const dataDate = dataTime?.date ?? '';
  const statusDate = dataTime ? (dataTime.time >= '17:00' ? dataDate : addDaysIso(dataDate, -1)) : undefined;
  const baseDate =
    parseP6Date(selectedProjectRow?.plan_start_date) ||
    dataDate ||
    todayIsoUtc();
  const projectStart = projectTasks
    .map((row) => parseP6Date(row.act_start_date) || parseP6Date(row.early_start_date) || parseP6Date(row.target_start_date))
    .reduce((first, date) => (date && date < first ? date : first), baseDate);
  const importedResources = parseXerResources(
    tables,
    new Set(projectTasks.map((row) => (row.task_id ?? '').trim())),
    projectStart
  );
  warnings.droppedResources = importedResources.droppedResources;

  const buildPhase = (wbsId: string): string => {
    const parts: string[] = [];
    const seen = new Set<string>();
    let cur = wbsId.trim();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const node = wbsById.get(cur);
      if (!node) break;
      if ((node.proj_node_flag ?? '').trim().toUpperCase() === 'Y') break;
      const label = wbsPartFromName(node.wbs_name || node.wbs_short_name || '');
      if (label) parts.push(label);
      cur = (node.parent_wbs_id ?? '').trim();
    }
    parts.reverse();
    return parts.join(WBS_SEPARATOR) || t('schedule4d.defaultPhase');
  };

  interface RawEntry {
    taskId: string;
    step: ScheduleStep;
    hoursPerDay: number;
    fileStartRaw: string;
    fileStartDate: string;
    fileEndRaw: string;
    fileEndLastDay: string;
    /** Duration in the file, before rounding it to whole days. */
    fileDays: number;
    isFinishMilestone: boolean;
  }

  const entries: RawEntry[] = [];
  const taskIdToStepId = new Map<string, string>();
  const skippedTaskIds = new Set<string>();
  const usedStepIds = new Set<string>();

  for (const row of projectTasks) {
    const taskId = (row.task_id ?? '').trim();
    const taskType = (row.task_type ?? '').trim();

    if (taskType === 'TT_LOE' || taskType === 'TT_WBS') {
      warnings.skippedActivities++;
      if (taskId) skippedTaskIds.add(taskId);
      continue;
    }

    const isStartMilestone = taskType === 'TT_Mile';
    const isFinishMilestone = taskType === 'TT_FinMile';
    const isMilestone = isStartMilestone || isFinishMilestone;

    const rawCode = (row.task_code ?? '').trim() || (taskId ? `A${taskId}` : `A${entries.length + 1}`);
    let stepId = rawCode;
    if (usedStepIds.has(stepId)) {
      const base = taskId ? `${rawCode}-${taskId}` : rawCode;
      stepId = base;
      for (let n = 2; usedStepIds.has(stepId); n++) stepId = `${base}-${n}`;
    }
    usedStepIds.add(stepId);

    const name = (row.task_name ?? '').trim() || rawCode;
    const phase = buildPhase(row.wbs_id ?? '');

    const taskCalId = (row.clndr_id ?? '').trim();
    const taskCal = taskCalId ? resolveXerCalendar(taskCalId, calendarsById) : null;
    const hoursPerDay = taskCal?.hoursPerDay ?? projectHoursPerDay;
    const stepCalendarId = taskCalId ? calIdByXerId.get(taskCalId) : undefined;

    const targetHours = finiteNumber(row.target_drtn_hr_cnt);
    const remainHours = finiteNumber(row.remain_drtn_hr_cnt);
    const fileStartRaw =
      (row.act_start_date ?? '').trim() ||
      (row.early_start_date ?? '').trim() ||
      (row.target_start_date ?? '').trim() ||
      (row.restart_date ?? '').trim() ||
      (isFinishMilestone
        ? (row.act_end_date ?? '').trim() ||
          (row.early_end_date ?? '').trim() ||
          (row.target_end_date ?? '').trim()
        : '');
    const fileStartDate = parseP6Date(fileStartRaw);
    const fileEndRaw =
      (row.act_end_date ?? '').trim() ||
      (row.early_end_date ?? '').trim() ||
      (row.target_end_date ?? '').trim() ||
      (row.reend_date ?? '').trim();
    const fileEndLastDay = p6LastDay(fileEndRaw, isMilestone);

    let durationDays: number;
    if (isMilestone) {
      durationDays = 0;
    } else if (targetHours !== null && targetHours >= 0) {
      const rawDays = targetHours / hoursPerDay;
      durationDays = rawDays === 0 ? 0 : Math.max(1, Math.round(rawDays));
    } else if (remainHours !== null && remainHours >= 0) {
      const rawDays = remainHours / hoursPerDay;
      durationDays = rawDays === 0 ? 0 : Math.max(1, Math.round(rawDays));
    } else if (fileStartDate && fileEndLastDay && fileEndLastDay >= fileStartDate) {
      durationDays = Math.max(1, diffDaysIso(fileStartDate, addDaysIso(fileEndLastDay, 1)));
    } else {
      durationDays = 1;
    }

    const startDate = fileStartDate || baseDate;
    const endDate =
      durationDays === 0
        ? startDate
        : fileEndLastDay && fileEndLastDay >= startDate
          ? addDaysIso(fileEndLastDay, 1)
          : addDaysIso(startDate, durationDays);

    // Primary and optional secondary constraints.
    const c1 = mapP6Constraint(row.cstr_type, row.cstr_date, isMilestone || durationDays === 0);
    const c2 = mapP6Constraint(row.cstr_type2, row.cstr_date2, isMilestone || durationDays === 0);
    let constraint: StepConstraint | undefined = c1.constraint;
    let deadline: string | undefined;

    if (c1.unsupported) warnings.unsupportedConstraints++;
    if (c2.unsupported) {
      warnings.unsupportedConstraints++;
    } else if (c2.constraint) {
      if (!constraint) {
        constraint = c2.constraint;
      } else if (c2.isFinishNoLater && c2.date) {
        // Secondary Finish On or Before maps cleanly to `deadline`.
        deadline = c2.date;
      } else {
        warnings.unsupportedConstraints++;
      }
    }

    // Actual dates and progress.
    const statusCode = (row.status_code ?? '').trim();
    const actStart = parseP6Date(row.act_start_date);
    const actFinish = p6LastDay(row.act_end_date, isMilestone || durationDays === 0);
    const physPct = finiteNumber(row.phys_complete_pct);
    const pctType = (row.complete_pct_type ?? '').trim();

    let actual_start: string | undefined;
    let actual_finish: string | undefined;
    let percent_complete: number | undefined;
    let remaining_days: number | undefined;

    if (statusCode === 'TK_Complete' || (actStart && actFinish)) {
      actual_start = actStart || startDate;
      actual_finish = actFinish && actFinish >= actual_start ? actFinish : actual_start;
      percent_complete = 100;
    } else if (statusCode === 'TK_Active' || actStart) {
      actual_start = actStart || startDate;
      let pct = 0;
      if (pctType === 'CP_Phys' && physPct !== null) {
        pct = Math.round(physPct);
      } else if (targetHours !== null && targetHours > 0 && remainHours !== null) {
        pct = Math.round(((targetHours - remainHours) / targetHours) * 100);
      } else if (physPct !== null) {
        pct = Math.round(physPct);
      }
      percent_complete = Math.min(99, Math.max(0, pct));
      // An overrun, or a physical percentage, does not say how much time is left.
      if (remainHours !== null && durationDays > 0) {
        const left = Math.max(1, Math.round(remainHours / hoursPerDay));
        if (left !== remainingDays({ duration_days: durationDays, percent_complete })) remaining_days = left;
      }
    }

    const step: ScheduleStep = {
      id: stepId,
      name,
      phase,
      kind: 'construct',
      duration_days: durationDays,
      start_date: startDate,
      end_date: endDate,
      depends_on: [],
      lag_days: 0,
      links: [],
      ...(stepCalendarId ? { calendar_id: stepCalendarId } : {}),
      ...(constraint ? { constraint } : {}),
      ...(deadline ? { deadline } : {}),
      ...(actual_start ? { actual_start, percent_complete } : {}),
      ...(remaining_days !== undefined ? { remaining_days } : {}),
      ...(actual_finish ? { actual_finish } : {}),
      ifc_guids: []
    };

    if (taskId) taskIdToStepId.set(taskId, stepId);
    entries.push({
      taskId, step, hoursPerDay, fileStartRaw, fileStartDate, fileEndRaw, fileEndLastDay,
      fileDays: (targetHours ?? remainHours ?? NaN) / hoursPerDay,
      isFinishMilestone
    });
  }

  // Resolve predecessor relationships for the selected project.
  const entryByStepId = new Map<string, RawEntry>(entries.map((e) => [e.step.id, e]));
  const linksByStepId = new Map<string, StepDependency[]>();

  for (const row of predRows) {
    const succTaskId = (row.task_id ?? '').trim();
    const predTaskId = (row.pred_task_id ?? '').trim();
    if (!succTaskId || !predTaskId) continue;

    const succStepId = taskIdToStepId.get(succTaskId);
    const predStepId = taskIdToStepId.get(predTaskId);

    if (succStepId && predStepId) {
      if (succStepId === predStepId) continue;
      const linkType = mapP6LinkType(row.pred_type);
      const entry = entryByStepId.get(succStepId)!;
      const lagHours = finiteNumber(row.lag_hr_cnt) ?? 0;
      const lagDays = Math.round(lagHours / entry.hoursPerDay);
      const list = linksByStepId.get(succStepId) ?? [];
      list.push({ pred_id: predStepId, type: linkType ?? 'FS', lag_days: lagDays });
      linksByStepId.set(succStepId, list);
      continue;
    }

    // Count cross-project or dangling links touching any imported task of the selected project
    // (links involving skipped LOE/WBS activities in the same project are already accounted for).
    if (succStepId && !predStepId && !skippedTaskIds.has(predTaskId)) {
      warnings.externalLinks++;
    } else if (!succStepId && predStepId && !skippedTaskIds.has(succTaskId)) {
      warnings.externalLinks++;
    }
  }

  // Resolve resource assignments (`TASKRSRC`) for imported activities of the selected project.
  // `target_qty_per_hr` is already in crews/machines (1 = one full crew on the task's calendar);
  // when absent or 0, total `target_qty` hours are divided by the task's duration × hours/day.
  const assignmentsByStepId = new Map<string, Map<string, number>>();
  for (const row of tables.get('TASKRSRC') ?? []) {
    const taskId = (row.task_id ?? '').trim();
    const rsrcId = (row.rsrc_id ?? '').trim();
    if (!taskId || !rsrcId) continue;
    const stepId = taskIdToStepId.get(taskId);
    const resId = importedResources.idByRsrcId.get(rsrcId);
    if (!stepId || !resId) continue;

    const entry = entryByStepId.get(stepId)!;
    const rates = [finiteNumber(row.target_qty_per_hr), finiteNumber(row.remain_qty_per_hr)];
    const totals = [finiteNumber(row.target_qty), finiteNumber(row.remain_qty)];
    const perHr = rates.find((n) => n !== null && n > 0);
    const totalQty = totals.find((n) => n !== null && n > 0);
    let units = 0;
    if (perHr) {
      units = roundUnits(perHr);
    } else if (totalQty) {
      if (entry.step.duration_days > 0) units = roundUnits(totalQty / (entry.step.duration_days * entry.hoursPerDay));
      // Work without days to do it in.
      if (units <= 0) warnings.droppedAssignments++;
    } else if ([...rates, ...totals].every((n) => n === null)) {
      const defPerHr = importedResources.defPerHrByRsrcId.get(rsrcId) ?? 1;
      units = defPerHr > 0 ? roundUnits(defPerHr) : 0;
    }
    if (units <= 0) continue;

    let map = assignmentsByStepId.get(stepId);
    if (!map) assignmentsByStepId.set(stepId, (map = new Map()));
    map.set(resId, roundUnits((map.get(resId) ?? 0) + units));
  }

  const steps: ScheduleStep[] = entries.map(({ step }) => {
    const links = linksByStepId.get(step.id) ?? [];
    const assignMap = assignmentsByStepId.get(step.id);
    const assignments: StepAssignment[] = assignMap
      ? [...assignMap.entries()].map(([resource_id, units]) => ({ resource_id, units }))
      : [];
    return {
      ...step,
      ...(assignments.length > 0 ? { assignments } : {}),
      depends_on: [...new Set(links.map((l) => l.pred_id))],
      lag_days: links[0]?.lag_days ?? 0,
      links
    };
  });

  const resolved = resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: selectedProjectName,
    start_date: steps[0]?.start_date ?? baseDate,
    ...(projectCalendar ? { calendar: projectCalendar } : {}),
    ...(namedCalendars.length > 0 ? { calendars: namedCalendars } : {}),
    ...(importedResources.resources.length > 0 ? { resources: importedResources.resources } : {}),
    ...(statusDate ? { status_date: statusDate } : {}),
    steps
  }).schedule;

  const movedIds: string[] = [];
  resolved.steps.forEach((step, idx) => {
    const entry = entries[idx];
    if (!entry.fileStartDate) return;
    if (step.start_date === entry.fileStartDate) {
      const file = {
        lastDay: entry.fileEndLastDay,
        startTime: parseP6DateTime(entry.fileStartRaw)?.time ?? '',
        finishTime: parseP6DateTime(entry.fileEndRaw)?.time ?? '',
        days: entry.fileDays
      };
      if (finishMoved(step, file)) movedIds.push(step.id);
      return;
    }
    // A finish milestone stamped at the end of a workday sits on the next working day in CPM.
    const nextDay = snapToWorkingDay(addDaysIso(entry.fileStartDate, 1), calendarOf(resolved, step), 'forward');
    const time = parseP6DateTime(entry.fileStartRaw)?.time ?? '';
    const endOfDay = entry.isFinishMilestone && time >= '17:00';
    if (endOfDay && step.start_date >= entry.fileStartDate && step.start_date <= nextDay) return;
    movedIds.push(step.id);
  });
  warnings.shiftedTasks = movedIds.length;
  warnings.calendarExceptions = countLeftOut(
    usedCalendars.map((c) => ({ ...c, skipped: [] })),
    resolved.steps
  );

  return { schedule: resolved, warnings, movedIds, projects, projectId: selectedProjId };
}
