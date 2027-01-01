import { decodeXer, parseXer } from '../../../domain/schedule4d/exchangeXer';
import { parseMsProjectXmlDetailed, parseScheduleJson } from '../../../domain/schedule4d/exchange';
import { compareSchedules, type ScheduleComparison } from '../../../domain/schedule4d/scheduleCompare';
import type { ConstructionSchedule, ScheduleStep } from '../../../domain/schedule4d/types';

/** CSV is not here: it lacks constraints and more, and every task would look changed. */
export const VERSION_FILES = '.json,.xml,.xer';

/** Another version of the plan, read from a file only to compare with it. */
export interface PlanVersion {
  name: string;
  schedule: ConstructionSchedule;
  /** Our own format, where a task without elements really had none. */
  native: boolean;
}

export async function readPlanVersion(file: Pick<File, 'name' | 'arrayBuffer'>): Promise<PlanVersion> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const kind = file.name.toLowerCase().split('.').pop();
  const text = () => new TextDecoder().decode(bytes);
  const schedule =
    kind === 'xer'
      ? parseXer(decodeXer(bytes)).schedule
      : kind === 'xml'
        ? parseMsProjectXmlDetailed(text()).schedule
        : parseScheduleJson(text());
  return { name: file.name, schedule, native: kind !== 'xer' && kind !== 'xml' };
}

const hasBinding = (s: ScheduleStep): boolean =>
  s.ifc_guids.length > 0 ||
  Boolean(s.selection_set_id || s.storey || s.pset_filter?.property || s.ifc_classes?.length);

/** Files of other programs know no elements: their absence is not a change made to the plan. */
export const lacksElements = (version: PlanVersion): boolean =>
  !version.native && !version.schedule.steps.some(hasBinding);

export function compareWithVersion(version: PlanVersion, current: ConstructionSchedule): ScheduleComparison {
  const all = compareSchedules(version.schedule, current);
  if (!lacksElements(version)) return all;
  const changes = all.changes
    .map((c) => ({ ...c, fields: c.fields.filter((f) => f !== 'elements') }))
    .filter((c) => c.status !== 'changed' || c.fields.length > 0);
  return { ...all, changes, unchanged: all.unchanged + all.changes.length - changes.length };
}
