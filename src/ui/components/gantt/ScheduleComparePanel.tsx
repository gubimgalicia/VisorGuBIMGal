import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import type {
  ScheduleComparison,
  StepChange,
  StepChangeField
} from '../../../domain/schedule4d/scheduleCompare';
import { t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import {
  CheckCircle2,
  GitCompareArrows,
  MinusCircle,
  Pencil,
  Plus,
  X
} from '../icons';
import styles from './ScheduleComparePanel.module.css';

export interface ScheduleComparePanelProps {
  comparison: ScheduleComparison;
  beforeLabel: string;
  afterLabel: string;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}

type ChangeFilter = 'all' | StepChange['status'];

function fieldLabel(field: StepChangeField): string {
  switch (field) {
    case 'name':
      return t('planning.compare.fields.name');
    case 'phase':
      return t('planning.compare.fields.phase');
    case 'start':
      return t('planning.compare.fields.start');
    case 'finish':
      return t('planning.compare.fields.finish');
    case 'duration':
      return t('planning.compare.fields.duration');
    case 'links':
      return t('planning.compare.fields.links');
    case 'constraint':
      return t('planning.compare.fields.constraint');
    case 'deadline':
      return t('planning.compare.fields.deadline');
    case 'percent':
      return t('planning.compare.fields.percent');
    case 'calendar':
      return t('gantt.calendarLabel');
    case 'elements':
      return t('planning.compare.fields.elements');
  }
}

function statusLabel(status: StepChange['status']): string {
  switch (status) {
    case 'added':
      return t('planning.compare.statusAdded');
    case 'removed':
      return t('planning.compare.statusRemoved');
    case 'changed':
      return t('planning.compare.statusChanged');
  }
}

function statusClass(status: StepChange['status']): string {
  switch (status) {
    case 'added':
      return styles.statusAdded;
    case 'removed':
      return styles.statusRemoved;
    case 'changed':
      return styles.statusChanged;
  }
}

function formatSignedDays(days: number): string {
  if (days > 0) return t('planning.compare.daysLater', { days });
  if (days < 0) return t('planning.compare.daysEarlier', { days: Math.abs(days) });
  return t('planning.compare.daysZero');
}

function deltaToneClass(days: number): string {
  if (days > 0) return styles.deltaLate;
  if (days < 0) return styles.deltaEarly;
  return styles.deltaNeutral;
}

/** Side panel listing schedule differences between two versions or against a baseline. */
export const ScheduleComparePanel: Component<ScheduleComparePanelProps> = (props) => {
  const [filter, setFilter] = createSignal<ChangeFilter>('all');

  const counts = createMemo(() => {
    let added = 0;
    let removed = 0;
    let changed = 0;
    for (const c of props.comparison.changes) {
      if (c.status === 'added') added++;
      else if (c.status === 'removed') removed++;
      else changed++;
    }
    return { total: props.comparison.changes.length, added, removed, changed };
  });

  const filtered = createMemo(() => {
    const f = filter();
    if (f === 'all') return props.comparison.changes;
    return props.comparison.changes.filter((c) => c.status === f);
  });

  const projectDeltaLabel = () => {
    const d = props.comparison.projectFinishDeltaDays;
    if (d > 0) return t('planning.compare.projectLater', { days: d });
    if (d < 0) return t('planning.compare.projectEarlier', { days: Math.abs(d) });
    return t('planning.compare.projectUnchanged');
  };

  const renderRowBody = (item: StepChange) => (
    <>
      <div class={styles.itemTop}>
        <span class={`${styles.badge} ${statusClass(item.status)}`}>
          <Show when={item.status === 'added'}>
            <Plus size={11} aria-hidden="true" />
          </Show>
          <Show when={item.status === 'removed'}>
            <MinusCircle size={11} aria-hidden="true" />
          </Show>
          <Show when={item.status === 'changed'}>
            <Pencil size={11} aria-hidden="true" />
          </Show>
          <span>{statusLabel(item.status)}</span>
        </span>
        <span class={styles.stepName}>{item.name}</span>
        <Show when={item.name !== item.stepId}>
          <span class={styles.stepId}>{item.stepId}</span>
        </Show>
      </div>

      <Show
        when={
          item.startDeltaDays !== undefined ||
          item.finishDeltaDays !== undefined ||
          item.durationDeltaDays !== undefined
        }
      >
        <div class={styles.deltas}>
          <Show when={item.startDeltaDays !== undefined}>
            <span class={`${styles.deltaTag} ${deltaToneClass(item.startDeltaDays!)}`}>
              {t('planning.compare.deltaStart', { delta: formatSignedDays(item.startDeltaDays!) })}
            </span>
          </Show>
          <Show when={item.finishDeltaDays !== undefined}>
            <span class={`${styles.deltaTag} ${deltaToneClass(item.finishDeltaDays!)}`}>
              {t('planning.compare.deltaFinish', { delta: formatSignedDays(item.finishDeltaDays!) })}
            </span>
          </Show>
          <Show when={item.durationDeltaDays !== undefined}>
            <span class={`${styles.deltaTag} ${deltaToneClass(item.durationDeltaDays!)}`}>
              {t('planning.compare.deltaDuration', { delta: formatSignedDays(item.durationDeltaDays!) })}
            </span>
          </Show>
        </div>
      </Show>

      <Show when={item.fields.length > 0}>
        <div class={styles.fieldTags}>
          <For each={item.fields}>
            {(field) => <span class={styles.fieldChip}>{fieldLabel(field)}</span>}
          </For>
        </div>
      </Show>
    </>
  );

  return (
    <aside
      class={styles.panel}
      data-testid="gantt-compare-panel"
      aria-label={t('planning.compare.title')}
    >
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <GitCompareArrows size={16} aria-hidden="true" />
          <span>{t('planning.compare.title')}</span>
        </div>
        <button
          type="button"
          class={styles.closeBtn}
          onClick={() => props.onClose()}
          aria-label={t('planning.compare.close')}
          title={t('planning.compare.close')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <div class={styles.meta}>
        <div class={styles.versions}>
          {t('planning.compare.comparing', {
            before: props.beforeLabel,
            after: props.afterLabel
          })}
        </div>
        <div class={styles.summaryRow}>
          <span
            class={`${styles.summaryPill} ${deltaToneClass(props.comparison.projectFinishDeltaDays)}`}
          >
            {projectDeltaLabel()}
          </span>
          <span class={styles.unchangedText}>
            {t('planning.compare.unchangedCount', { count: props.comparison.unchanged })}
          </span>
        </div>
      </div>

      <Show when={counts().total > 0}>
        <div
          class={styles.filters}
          role="group"
          aria-label={t('planning.compare.filterAria')}
        >
          <button
            type="button"
            class={`${styles.filterBtn} ${filter() === 'all' ? styles.filterActive : ''}`}
            aria-pressed={filter() === 'all'}
            onClick={() => setFilter('all')}
          >
            {t('planning.compare.filterAll', { count: counts().total })}
          </button>
          <button
            type="button"
            class={`${styles.filterBtn} ${filter() === 'changed' ? styles.filterActive : ''}`}
            aria-pressed={filter() === 'changed'}
            onClick={() => setFilter('changed')}
          >
            {t('planning.compare.filterChanged', { count: counts().changed })}
          </button>
          <button
            type="button"
            class={`${styles.filterBtn} ${filter() === 'added' ? styles.filterActive : ''}`}
            aria-pressed={filter() === 'added'}
            onClick={() => setFilter('added')}
          >
            {t('planning.compare.filterAdded', { count: counts().added })}
          </button>
          <button
            type="button"
            class={`${styles.filterBtn} ${filter() === 'removed' ? styles.filterActive : ''}`}
            aria-pressed={filter() === 'removed'}
            onClick={() => setFilter('removed')}
          >
            {t('planning.compare.filterRemoved', { count: counts().removed })}
          </button>
        </div>
      </Show>

      {/* `panel-body` lets LazyRows attach its IntersectionObserver to this scroll container. */}
      <div class={`${styles.body} panel-body`}>
        <Show
          when={counts().total > 0}
          fallback={
            <div class={styles.emptyState}>
              <CheckCircle2 size={24} class={styles.okIcon} aria-hidden="true" />
              <p>{t('planning.compare.noDifferences')}</p>
            </div>
          }
        >
          <Show
            when={filtered().length > 0}
            fallback={
              <div class={styles.emptyState}>
                <p>{t('planning.compare.noFilteredMatches')}</p>
              </div>
            }
          >
            <LazyRows items={filtered()} rowPx={68}>
              {(item) => (
                <div role="listitem" class={styles.rowWrap}>
                  <Show
                    when={item.status !== 'removed'}
                    fallback={<div class={styles.itemStatic}>{renderRowBody(item)}</div>}
                  >
                    <button
                      type="button"
                      class={styles.itemBtn}
                      onClick={() => props.onSelectStep(item.stepId)}
                      title={t('planning.compare.selectTaskTitle', { name: item.name })}
                    >
                      {renderRowBody(item)}
                    </button>
                  </Show>
                </div>
              )}
            </LazyRows>
          </Show>
        </Show>
      </div>
    </aside>
  );
};
