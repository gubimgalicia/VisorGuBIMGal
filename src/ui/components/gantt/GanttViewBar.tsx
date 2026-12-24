import { createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import { t } from '../../i18n';
import { dismissable } from '../dismissable';
import { ChevronDown, Columns3, Search, X } from '../icons';
import styles from './GanttChart.module.css';
import {
  DEFAULT_COLUMNS,
  GANTT_COLUMNS,
  isFiltering,
  NO_FILTER,
  type GanttColumnId,
  type GanttFilter,
  type GanttStatusFilter
} from './ganttView';

const STATUSES: readonly GanttStatusFilter[] = ['all', 'not-started', 'in-progress', 'finished', 'late'];
const LOOK_AHEAD_WEEKS: readonly number[] = [2, 4, 6];

function statusLabel(status: GanttStatusFilter): string {
  switch (status) {
    case 'not-started':
      return t('gantt.filterNotStarted');
    case 'in-progress':
      return t('gantt.filterInProgress');
    case 'finished':
      return t('gantt.filterFinished');
    case 'late':
      return t('gantt.filterLate');
    default:
      return t('gantt.filterAllStatuses');
  }
}

export function columnLabel(id: GanttColumnId): string {
  switch (id) {
    case 'start':
      return t('gantt.colStart');
    case 'finish':
      return t('gantt.colFinish');
    case 'duration':
      return t('gantt.colDuration');
    case 'percent':
      return '%';
    case 'variance':
      return t('gantt.colVariance');
    case 'float':
      return t('gantt.colFloat');
    case 'predecessors':
      return t('gantt.colPredecessors');
    case 'actualStart':
      return t('gantt.actualStartLabel');
    case 'actualFinish':
      return t('gantt.colActualFinish');
    case 'baselineFinish':
      return t('gantt.colBaselineFinish');
    case 'deadline':
      return t('gantt.deadlineLabel');
    default:
      return t('gantt.colElements');
  }
}

/** The whole name of a column whose header is short. */
export function columnTitle(id: GanttColumnId): string {
  if (id === 'variance') return t('gantt.colVarianceTitle');
  if (id === 'percent') return t('gantt.percentLabel');
  if (id === 'duration') return t('schedule4d.stepDurationLabel');
  return columnLabel(id);
}

export interface GanttViewBarProps {
  filter: GanttFilter;
  onFilter: (filter: GanttFilter) => void;
  shown: number;
  total: number;
  columns: readonly GanttColumnId[];
  onColumns: (columns: GanttColumnId[]) => void;
  hasBaseline: boolean;
}

/** Search, filters and columns of the table. They change what is shown, never the schedule. */
export const GanttViewBar: Component<GanttViewBarProps> = (props) => {
  let rootRef: HTMLDivElement | undefined;
  let buttonRef: HTMLButtonElement | undefined;
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  dismissable(open, () => setOpen(false), () => rootRef, () => buttonRef);

  const patch = (change: Partial<GanttFilter>) => props.onFilter({ ...props.filter, ...change });
  const toggleColumn = (id: GanttColumnId) =>
    props.onColumns(
      props.columns.includes(id) ? props.columns.filter((c) => c !== id) : [...props.columns, id]
    );

  return (
    <div class={styles.viewBar} data-testid="gantt-view-bar">
      <label class={styles.searchField}>
        <Search size={12} />
        <input
          type="search"
          class="input"
          value={props.filter.text}
          placeholder={t('gantt.searchPlaceholder')}
          aria-label={t('gantt.searchPlaceholder')}
          data-testid="gantt-search"
          onInput={(e) => patch({ text: e.currentTarget.value })}
          onKeyDown={(e) => {
            // The first Escape empties the search; only the next one may close the planner.
            if (e.key !== 'Escape' || !props.filter.text) return;
            e.preventDefault();
            e.stopPropagation();
            patch({ text: '' });
          }}
        />
      </label>
      <select
        class="select"
        aria-label={t('gantt.filterStatusLabel')}
        value={props.filter.status}
        data-testid="gantt-filter-status"
        onChange={(e) => patch({ status: e.currentTarget.value as GanttStatusFilter })}
      >
        <For each={STATUSES}>{(status) => <option value={status}>{statusLabel(status)}</option>}</For>
      </select>
      <select
        class="select"
        aria-label={t('gantt.filterWeeksLabel')}
        title={t('gantt.filterWeeksTitle')}
        value={String(props.filter.weeks)}
        data-testid="gantt-filter-weeks"
        onChange={(e) => patch({ weeks: Number(e.currentTarget.value) })}
      >
        <option value="0">{t('gantt.filterAllDates')}</option>
        <For each={LOOK_AHEAD_WEEKS}>
          {(weeks) => <option value={String(weeks)}>{t('gantt.filterWeeks', { weeks })}</option>}
        </For>
      </select>
      <label class={styles.option}>
        <input
          type="checkbox"
          checked={props.filter.criticalOnly}
          data-testid="gantt-filter-critical"
          onChange={(e) => patch({ criticalOnly: e.currentTarget.checked })}
        />
        <span>{t('gantt.filterCritical')}</span>
      </label>
      <label class={styles.option}>
        <input
          type="checkbox"
          checked={props.filter.unlinkedOnly}
          data-testid="gantt-filter-unlinked"
          onChange={(e) => patch({ unlinkedOnly: e.currentTarget.checked })}
        />
        <span>{t('gantt.filterUnlinked')}</span>
      </label>
      <Show when={isFiltering(props.filter)}>
        <span class={styles.viewCount} role="status" data-testid="gantt-filter-count">
          {t('gantt.filterCount', { shown: props.shown, total: props.total })}
        </span>
        <button
          type="button"
          class="btn btn-ghost btn-xs"
          data-testid="gantt-filter-clear"
          onClick={() => props.onFilter(NO_FILTER)}
        >
          <X size={12} />
          <span>{t('gantt.filterClear')}</span>
        </button>
      </Show>

      <div class={`${styles.popoverAnchor} ${styles.viewBarEnd}`} ref={rootRef}>
        <button
          type="button"
          ref={buttonRef}
          class="btn btn-secondary btn-xs"
          aria-expanded={open()}
          aria-controls={popoverId}
          data-testid="gantt-columns-btn"
          onClick={() => setOpen(!open())}
        >
          <Columns3 size={12} />
          <span>{t('gantt.columnsLabel')}</span>
          <ChevronDown size={12} />
        </button>
        <Show when={open()}>
          <div
            id={popoverId}
            class={styles.popover}
            role="dialog"
            aria-label={t('gantt.columnsLabel')}
            data-testid="gantt-columns-popover"
          >
            <For each={GANTT_COLUMNS}>
              {(column) => {
                const needsBaseline = () =>
                  !props.hasBaseline && (column.id === 'variance' || column.id === 'baselineFinish');
                return (
                  <label class={styles.option} title={needsBaseline() ? t('gantt.baselineNone') : undefined}>
                    <input
                      type="checkbox"
                      disabled={needsBaseline()}
                      checked={props.columns.includes(column.id)}
                      data-testid={`gantt-column-${column.id}`}
                      onChange={() => toggleColumn(column.id)}
                    />
                    <span>{columnTitle(column.id)}</span>
                  </label>
                );
              }}
            </For>
            <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onColumns([...DEFAULT_COLUMNS])}>
              {t('gantt.columnsReset')}
            </button>
          </div>
        </Show>
      </div>
    </div>
  );
};
