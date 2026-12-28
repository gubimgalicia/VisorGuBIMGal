import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { compareWithBaseline } from '../../../domain/schedule4d/scheduleCompare';
import { activeBaseline, baselinesOf } from '../../../domain/schedule4d/tracking';
import type { ConstructionSchedule } from '../../../domain/schedule4d/types';
import { t } from '../../i18n';
import { FileUp, X } from '../icons';
import styles from './GanttChart.module.css';
import { compareWithVersion, lacksElements, readPlanVersion, VERSION_FILES, type PlanVersion } from './planVersion';
import { ScheduleComparePanel } from './ScheduleComparePanel';

const FILE = 'file:';

/** Chooses what the current plan is compared with: a saved baseline, or a file with another version. */
export const CompareSidebar: Component<{
  schedule: ConstructionSchedule;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}> = (props) => {
  let fileRef!: HTMLInputElement;
  const [version, setVersion] = createSignal<PlanVersion | null>(null);
  /** Id of a baseline, `FILE`, or empty for the active baseline. */
  const [chosen, setChosen] = createSignal('');
  const [error, setError] = createSignal('');

  const baselines = () => baselinesOf(props.schedule);
  const file = () => (chosen() === FILE ? version() : null);
  const baseline = () => baselines().find((b) => b.id === chosen()) ?? activeBaseline(props.schedule);
  const compared = createMemo(() => {
    const other = file();
    if (other) return { label: other.name, comparison: compareWithVersion(other, props.schedule) };
    const saved = baseline();
    return saved ? { label: saved.name, comparison: compareWithBaseline(saved, props.schedule) } : null;
  });

  const open = async (picked: File | undefined) => {
    if (!picked) return;
    setError('');
    try {
      setVersion(await readPlanVersion(picked));
      setChosen(FILE);
    } catch (err) {
      setError(t('planning.compare.fileError', { message: err instanceof Error ? err.message : t('common.unknownError') }));
    }
  };

  return (
    <div class={styles.compareSide}>
      <Show
        when={compared()}
        fallback={
          <aside class={styles.compareEmpty} aria-label={t('planning.compare.title')} data-testid="gantt-compare-panel">
            <div class={styles.popoverHeader}>
              <span>{t('planning.compare.title')}</span>
              <button
                type="button"
                class="btn btn-ghost btn-icon"
                aria-label={t('planning.compare.close')}
                title={t('planning.compare.close')}
                onClick={() => props.onClose()}
              >
                <X size={14} />
              </button>
            </div>
            <p>{t('planning.compare.noSource')}</p>
          </aside>
        }
      >
        {(c) => (
          <ScheduleComparePanel
            comparison={c().comparison}
            beforeLabel={c().label}
            afterLabel={t('planning.compare.currentPlan')}
            onSelectStep={(id) => props.onSelectStep(id)}
            onClose={() => props.onClose()}
          />
        )}
      </Show>
      <div class={styles.compareSource}>
        <Show when={file() && lacksElements(file()!)}>
          <div class={styles.hint}>{t('planning.compare.noElements')}</div>
        </Show>
        <Show when={error()}>
          <div class={styles.productionWarning} role="alert">{error()}</div>
        </Show>
        <div class={styles.fieldRow}>
          <select
            class="select"
            aria-label={t('planning.compare.sourceLabel')}
            title={t('planning.compare.sourceLabel')}
            disabled={baselines().length + (version() ? 1 : 0) < 2}
            value={file() ? FILE : (baseline()?.id ?? '')}
            data-testid="gantt-compare-source"
            onChange={(e) => setChosen(e.currentTarget.value)}
          >
            <For each={baselines()}>
              {(b) => (
                <option value={b.id} selected={!file() && b.id === baseline()?.id}>
                  {b.saved_on ? `${b.name} (${b.saved_on})` : b.name}
                </option>
              )}
            </For>
            <Show when={version()}>
              {(v) => (
                <option value={FILE} selected={chosen() === FILE}>
                  {v().name}
                </option>
              )}
            </Show>
          </select>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => fileRef.click()}>
            <FileUp size={12} />
            <span>{t('planning.compare.openFile')}</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept={VERSION_FILES}
            hidden
            data-testid="gantt-compare-file"
            onChange={(e) => {
              const picked = e.currentTarget.files?.[0];
              void open(picked);
              e.currentTarget.value = '';
            }}
          />
        </div>
      </div>
    </div>
  );
};
