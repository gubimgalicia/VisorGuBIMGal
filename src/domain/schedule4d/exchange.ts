import { t } from '../../shared/i18n';
import { child, children, childText, leaf, parseXml, writeXml, type XmlOut } from '../xml/xmlTree';
import {
  addDaysIso,
  diffDaysIso,
  resolveScheduleDates,
  todayIsoUtc
} from './schedule';
import {
  isValidIsoDate,
  isValidStepKind,
  SCHEDULE_4D_VERSION,
  type ConstructionSchedule,
  type ScheduleStep,
  type StepKind,
  type StepPsetFilter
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

  const dependsRaw = raw.depends_on ?? raw.dependsOn;
  const depends_on = Array.isArray(dependsRaw)
    ? dependsRaw.map((d) => String(d).trim()).filter(Boolean)
    : typeof dependsRaw === 'string'
      ? dependsRaw.split(/[;,]/).map((d) => d.trim()).filter(Boolean)
      : [];

  const lagRaw = Number(raw.lag_days ?? raw.lagDays ?? 0);
  const lag_days = Number.isFinite(lagRaw) ? Math.round(lagRaw) : 0;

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
    lag_days,
    color: typeof raw.color === 'string' && raw.color.trim() ? raw.color.trim() : undefined,
    ifc_guids,
    pset_filter,
    selection_set_id:
      typeof raw.selection_set_id === 'string' && raw.selection_set_id.trim()
        ? raw.selection_set_id.trim()
        : undefined,
    ifc_classes: ifc_classes && ifc_classes.length > 0 ? ifc_classes : undefined,
    storey: typeof raw.storey === 'string' && raw.storey.trim() ? raw.storey.trim() : undefined,
    notes: typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : undefined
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
    return resolveScheduleDates({
      version: typeof obj.version === 'string' ? obj.version : SCHEDULE_4D_VERSION,
      project_name:
        typeof obj.project_name === 'string' && obj.project_name.trim()
          ? obj.project_name.trim()
          : t('schedule4d.defaultProjectName'),
      start_date: startDate,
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
        s.depends_on.join(';'),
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
/** `ed`, elapsed days: the engine counts calendar days, with no working calendar. */
const MSP_FORMAT_ELAPSED_DAYS = 8;
/** `PredecessorLink/Type`: 0 FF, 1 FS, 2 SF, 3 SS. Absent means FS. */
const MSP_LINK_FINISH_TO_START = 1;
/** `LinkLag` is in tenths of a minute: one elapsed day. */
const MSP_LAG_TENTHS_PER_ELAPSED_DAY = 24 * 60 * 10;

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
  /** Links other than Finish-to-Start (SS, FF, SF), imported as Finish-to-Start. */
  nonFinishToStartLinks: number;
  /** Lags given as a percentage of the predecessor, imported as no lag. */
  percentLags: number;
}

export interface MsProjectImport {
  schedule: ConstructionSchedule;
  warnings: MsProjectImportWarnings;
}

/**
 * Exports the 4D schedule to standard Microsoft Project XML (`<Project>`), grouping tasks under
 * phase summary tasks with `{ anchor_id, terminal_id }` bounds and FS `<PredecessorLink>`s.
 */
export function exportMsProjectXml(schedule: ConstructionSchedule): string {
  const resolved = resolveScheduleDates(schedule);
  const { schedule: clean, minDate, maxDate, phaseGroups } = resolved;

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
      leaf('Finish', `${maxDate}T17:00:00`)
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
        // Elapsed days: the engine counts calendar days, so MS Project must not skip weekends.
        leaf('Duration', `PT${summaryDurDays * 24}H0M0S`),
        leaf('DurationFormat', MSP_FORMAT_ELAPSED_DAYS),
        leaf(
          'Notes',
          `[gubim4d-phase:${JSON.stringify({ anchor_id: group.anchor_id, terminal_id: group.terminal_id })}]`
        )
      ]
    });

    for (const { step, uid, id } of items) {
      const predLinks: XmlOut[] = [];
      for (const depId of step.depends_on) {
        const predUid = uidByStepId.get(depId);
        if (predUid === undefined) continue;
        // LinkLag is in tenths of a minute; elapsed days (LagFormat 8) are 24 h, like the
        // engine's calendar days. Children in the MSPDI schema's order.
        predLinks.push({
          tag: 'PredecessorLink',
          children: [
            leaf('PredecessorUID', predUid),
            leaf('Type', MSP_LINK_FINISH_TO_START),
            leaf('LinkLag', step.lag_days * MSP_LAG_TENTHS_PER_ELAPSED_DAY),
            leaf('LagFormat', MSP_FORMAT_ELAPSED_DAYS)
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
          leaf('Duration', `PT${step.duration_days * 24}H0M0S`),
          leaf('DurationFormat', MSP_FORMAT_ELAPSED_DAYS),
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
 * Parses Microsoft Project XML and reports what could not be carried over exactly: the engine
 * models Finish-to-Start links with a lag in days only.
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
  const warnings: MsProjectImportWarnings = { nonFinishToStartLinks: 0, percentLags: 0 };
  const tasksNode = child(root, 'Tasks');
  const taskNodes = children(tasksNode, 'Task');

  let currentPhase = t('schedule4d.defaultPhase');
  const uidToStepId = new Map<string, string>();
  const usedStepIds = new Set<string>();
  const rawEntries: Array<{
    uid: string;
    step: ScheduleStep;
    predUids: Array<{ uid: string; lagDays: number }>;
  }> = [];

  for (const tNode of taskNodes) {
    const uid = childText(tNode, 'UID') ?? '';
    const name = childText(tNode, 'Name') ?? '';
    const summary = childText(tNode, 'Summary') === '1';
    const outlineLevel = Number(childText(tNode, 'OutlineLevel') ?? '1');

    if (uid === '0' || outlineLevel === 0) continue;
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
    const hoursPerDay = MSP_ELAPSED_FORMATS.has(durationFormat) ? 24 : minutesPerDay / 60;
    const parsedDur = parseMsProjectDurationDays(childText(tNode, 'Duration'), hoursPerDay);
    const finishDate = finishRaw ? normalizeDateString(finishRaw, '') : '';
    const durationDays = isMilestone
      ? 0
      : (parsedDur ??
        (finishDate && isValidIsoDate(finishDate) ? Math.max(0, diffDaysIso(startDate, finishDate)) : 7));

    const { notes, meta } = decodeMsProjectNotes(childText(tNode, 'Notes'));
    const predUids: Array<{ uid: string; lagDays: number }> = [];
    for (const pl of children(tNode, 'PredecessorLink')) {
      const pUid = childText(pl, 'PredecessorUID');
      if (!pUid) continue;
      if (numberOr(childText(pl, 'Type'), MSP_LINK_FINISH_TO_START) !== MSP_LINK_FINISH_TO_START) {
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
      predUids.push({ uid: pUid, lagDays });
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
    rawEntries.push({ uid, step, predUids });
  }

  const steps = rawEntries.map(({ step, predUids }) => {
    const deps = predUids
      .map((p) => uidToStepId.get(p.uid))
      .filter((id): id is string => Boolean(id));
    return { ...step, depends_on: deps };
  });

  const schedule = resolveScheduleDates({
    version: SCHEDULE_4D_VERSION,
    project_name: projectName,
    start_date: steps[0]?.start_date ?? baseDate,
    steps
  }).schedule;
  return { schedule, warnings };
}
