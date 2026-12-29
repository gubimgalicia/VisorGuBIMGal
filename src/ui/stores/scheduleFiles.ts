import type { FilePort } from '../../domain/files/FilePort';
import { exportMsProjectXml, exportScheduleCsv, serializeScheduleJson } from '../../domain/schedule4d/exchange';
import type { ScheduleExportFormat } from '../../domain/schedule4d/ganttBridge';
import { readImportedPlan } from '../../domain/schedule4d/importPlan';
import type { ConstructionSchedule } from '../../domain/schedule4d/types';
import { t } from '../i18n';
import { schedule4dStore } from './schedule4dStore';

/** The P6 file just imported, when it has more projects to choose from. */
let source: { name: string; bytes: Uint8Array } | null = null;

const messageOf = (err: unknown) => (err instanceof Error ? err.message : t('common.unknownError'));

/** Replaces the plan with that of a file. What was lost, or why it failed, goes to `importReport`. */
export function importScheduleFile(name: string, bytes: Uint8Array): void {
  try {
    const { schedule, report } = readImportedPlan(name, bytes);
    schedule4dStore.loadImported(schedule, report);
    source = report.projects ? { name, bytes } : null;
  } catch (err) {
    source = null;
    schedule4dStore.setImportReport({ fileName: name, taskCount: 0, notes: [], error: messageOf(err) });
  }
}

/** Another project of the file just imported. A project that cannot be read leaves the plan as it is. */
export function chooseImportedProject(projectId: string): void {
  const current = schedule4dStore.getState().importReport;
  if (!source || !current) return;
  try {
    const { schedule, report } = readImportedPlan(source.name, source.bytes, projectId);
    schedule4dStore.loadImported(schedule, report);
  } catch (err) {
    schedule4dStore.setImportReport({ ...current, error: messageOf(err) });
  }
}

/** Asks where to save the plan. The name of the file, or null when the user cancels. */
export async function saveScheduleFile(
  filePort: Pick<FilePort, 'saveFile'>,
  schedule: ConstructionSchedule,
  format: ScheduleExportFormat
): Promise<string | null> {
  const file = {
    json: () => ({
      defaultName: t('schedule4d.jsonFilename'),
      content: serializeScheduleJson(schedule),
      mimeType: 'application/json;charset=utf-8',
      filterName: 'JSON',
      extensions: ['json']
    }),
    xml: () => ({
      defaultName: t('schedule4d.xmlFilename'),
      content: exportMsProjectXml(schedule),
      mimeType: 'application/xml;charset=utf-8',
      filterName: 'MS Project XML',
      extensions: ['xml']
    }),
    csv: () => ({
      defaultName: t('schedule4d.csvFilename'),
      content: exportScheduleCsv(schedule),
      mimeType: 'text/csv;charset=utf-8',
      filterName: 'CSV',
      extensions: ['csv']
    })
  }[format]();
  return (await filePort.saveFile(file)) ? file.defaultName : null;
}
