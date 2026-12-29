import { t } from '../../shared/i18n';
import { parseMsProjectXmlDetailed, parseScheduleCsv, parseScheduleJson } from './exchange';
import { decodeXer, parseXer, type XerImport } from './exchangeXer';
import type { ConstructionSchedule } from './types';

/** Files that can become the plan. */
export const PLAN_FILES = '.json,.xml,.csv,.xer';

/** Where a note goes in the report: other dates, brought in with changes, or not brought in. */
export type ImportNoteGroup = 'dates' | 'changed' | 'dropped';

const NOTE_GROUPS = {
  movedTasks: 'dates',
  unknownLinks: 'changed',
  percentLags: 'changed',
  summaryLinks: 'changed',
  missingCalendars: 'changed',
  constraints: 'dropped',
  inactiveTasks: 'dropped',
  skippedActivities: 'dropped',
  externalLinks: 'dropped',
  resources: 'dropped',
  assignments: 'dropped',
  calendarExceptions: 'dropped',
  costs: 'dropped'
} as const satisfies Record<string, ImportNoteGroup>;

export type ImportNoteKind = keyof typeof NOTE_GROUPS;

export interface ImportNote {
  kind: ImportNoteKind;
  group: ImportNoteGroup;
  count: number;
  /** The tasks it is about, when they are in the plan. */
  stepIds: string[];
}

/** What the user should know about the last import. Stays until closed, or until the plan goes. */
export interface ImportReport {
  fileName: string;
  taskCount: number;
  notes: ImportNote[];
  /** The file was not imported, and the plan is still the one before. */
  error?: string;
  /** Only when the file has more than one project. */
  projects?: XerImport['projects'];
  projectId?: string;
}

export interface ImportedPlan {
  schedule: ConstructionSchedule;
  report: ImportReport;
}

function notesOf(counts: Partial<Record<ImportNoteKind, number | string[]>>): ImportNote[] {
  return (Object.keys(NOTE_GROUPS) as ImportNoteKind[]).flatMap((kind) => {
    const value = counts[kind] ?? 0;
    const count = typeof value === 'number' ? value : value.length;
    return count > 0 ? [{ kind, group: NOTE_GROUPS[kind], count, stepIds: typeof value === 'number' ? [] : value }] : [];
  });
}

/** Reads a plan of any supported program. `projectId` picks one of the projects of a P6 file. */
export function readImportedPlan(fileName: string, bytes: Uint8Array, projectId?: string): ImportedPlan {
  const kind = fileName.toLowerCase().split('.').pop();
  if (kind === 'xer') {
    const { schedule, warnings: w, movedIds, projects, projectId: chosen } = parseXer(decodeXer(bytes), projectId);
    if (schedule.steps.length === 0) throw new Error(t('schedule4d.xerNoTasks'));
    return {
      schedule,
      report: {
        fileName,
        taskCount: schedule.steps.length,
        notes: notesOf({
          movedTasks: movedIds,
          missingCalendars: w.otherCalendars,
          constraints: w.unsupportedConstraints,
          skippedActivities: w.skippedActivities,
          externalLinks: w.externalLinks,
          resources: w.droppedResources,
          assignments: w.droppedAssignments,
          calendarExceptions: w.calendarExceptions,
          costs: w.droppedCosts
        }),
        ...(projects.length > 1 ? { projects, projectId: chosen } : {})
      }
    };
  }
  const text = new TextDecoder().decode(bytes);
  if (kind === 'xml') {
    const { schedule, warnings: w, movedIds } = parseMsProjectXmlDetailed(text);
    return {
      schedule,
      report: {
        fileName,
        taskCount: schedule.steps.length,
        notes: notesOf({
          movedTasks: movedIds,
          unknownLinks: w.nonFinishToStartLinks,
          percentLags: w.percentLags,
          summaryLinks: w.summaryLinks,
          constraints: w.unsupportedConstraints,
          inactiveTasks: w.inactiveTasks,
          resources: w.droppedResources,
          assignments: w.droppedAssignments,
          calendarExceptions: w.calendarExceptions,
          costs: w.droppedCosts
        })
      }
    };
  }
  const schedule = kind === 'csv' ? parseScheduleCsv(text, fileName.replace(/\.csv$/i, '')) : parseScheduleJson(text);
  return { schedule, report: { fileName, taskCount: schedule.steps.length, notes: [] } };
}
