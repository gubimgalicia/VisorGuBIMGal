import { createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import type { ImportNote, ImportNoteGroup, ImportReport } from '../../../domain/schedule4d/importPlan';
import { t } from '../../i18n';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronRight, X, XCircle } from '../icons';
import styles from './ImportReportView.module.css';

const GROUPS: readonly ImportNoteGroup[] = ['dates', 'changed', 'dropped'];

function groupLabel(group: ImportNoteGroup): string {
  if (group === 'dates') return t('schedule4d.importGroupDates');
  return group === 'changed' ? t('schedule4d.importGroupChanged') : t('schedule4d.importGroupDropped');
}

function noteText({ kind, count }: ImportNote): string {
  switch (kind) {
    case 'movedTasks':
      return t('schedule4d.importShifted', { count });
    case 'unknownLinks':
      return t('schedule4d.importNonFsLinks', { count });
    case 'percentLags':
      return t('schedule4d.importPercentLags', { count });
    case 'summaryLinks':
      return t('schedule4d.importSummaryLinks', { count });
    case 'missingCalendars':
      return t('schedule4d.xerCalendars', { count });
    case 'constraints':
      return t('schedule4d.importConstraints', { count });
    case 'inactiveTasks':
      return t('schedule4d.importInactive', { count });
    case 'skippedActivities':
      return t('schedule4d.xerSkipped', { count });
    case 'externalLinks':
      return t('schedule4d.xerExternalLinks', { count });
    case 'resources':
      return t('schedule4d.importResources', { count });
    case 'assignments':
      return t('schedule4d.importAssignments', { count });
    case 'calendarExceptions':
      return t('schedule4d.importExceptions', { count });
    case 'costs':
      return t('schedule4d.importCosts', { count });
  }
}

/** What an import changed or left out. It stays until the user closes it. */
export const ImportReportView: Component<{
  report: ImportReport;
  /** Without it the notes have no button to see their tasks. */
  onShowSteps?: (stepIds: readonly string[]) => void;
  onProject: (projectId: string) => void;
  onClose: () => void;
}> = (props) => {
  const listId = createUniqueId();
  const [open, setOpen] = createSignal(true);
  const notes = () => props.report.notes;
  const failed = () => props.report.error !== undefined;
  const tone = () => (failed() ? styles.error : notes().length > 0 ? styles.warn : styles.ok);
  const title = () =>
    failed()
      ? t('schedule4d.importError', { message: props.report.error! })
      : t('schedule4d.importDone', { file: props.report.fileName, count: props.report.taskCount });
  return (
    <section
      class={`${styles.report} ${tone()}`}
      aria-label={t('schedule4d.importReportLabel')}
      data-testid="s4d-import-report"
    >
      <div class={styles.head}>
        <Show when={!failed()} fallback={<XCircle size={14} />}>
          <Show when={notes().length > 0} fallback={<CheckCircle2 size={14} />}>
            <AlertTriangle size={14} />
          </Show>
        </Show>
        <span class={styles.title} role={failed() ? 'alert' : 'status'}>
          {title()}
        </span>
        <Show when={notes().length > 0}>
          <button
            type="button"
            class={styles.toggle}
            aria-expanded={open()}
            aria-controls={listId}
            data-testid="s4d-import-notes-toggle"
            onClick={() => setOpen(!open())}
          >
            <Show when={open()} fallback={<ChevronRight size={12} />}>
              <ChevronDown size={12} />
            </Show>
            {t('schedule4d.importNoteCount', { count: notes().length })}
          </button>
        </Show>
        <Show when={props.report.projects}>
          {(projects) => (
            <label class={styles.project}>
              {t('schedule4d.xerProject')}
              <select
                class="select"
                data-testid="s4d-xer-project"
                onChange={(e) => {
                  const { value } = e.currentTarget;
                  // If that project cannot be read, the plan is still the one before.
                  e.currentTarget.value = props.report.projectId ?? '';
                  props.onProject(value);
                }}
              >
                <For each={projects()}>
                  {(p) => (
                    <option value={p.id} selected={p.id === props.report.projectId}>
                      {p.name}
                    </option>
                  )}
                </For>
              </select>
            </label>
          )}
        </Show>
        <button
          type="button"
          class={styles.close}
          title={t('common.close')}
          aria-label={t('common.close')}
          data-testid="s4d-import-report-close"
          onClick={() => props.onClose()}
        >
          <X size={14} />
        </button>
      </div>
      <div id={listId} class={styles.notes} hidden={!open() || notes().length === 0}>
        <For each={GROUPS.filter((group) => notes().some((n) => n.group === group))}>
          {(group) => (
            <div>
              <h4>{groupLabel(group)}</h4>
              <ul>
                <For each={notes().filter((n) => n.group === group)}>
                  {(note) => (
                    <li>
                      <span>{noteText(note)}</span>
                      <Show when={props.onShowSteps && note.stepIds.length > 0}>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          data-testid="s4d-import-show-steps"
                          onClick={() => props.onShowSteps?.(note.stepIds)}
                        >
                          {t('schedule4d.importShowTasks')}
                        </button>
                      </Show>
                    </li>
                  )}
                </For>
              </ul>
            </div>
          )}
        </For>
      </div>
    </section>
  );
};
