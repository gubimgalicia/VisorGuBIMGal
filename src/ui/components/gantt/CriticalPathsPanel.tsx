import { createEffect, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import type { FloatPath } from '../../../domain/schedule4d/criticalPaths';
import { t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Route,
  X
} from '../icons';
import styles from './CriticalPathsPanel.module.css';

export interface CriticalPathsPanelProps {
  paths: FloatPath[];
  stepNames: Record<string, string>;
  onSelectStep: (stepId: string) => void;
  onHighlight: (stepIds: string[] | null) => void;
  onClose: () => void;
}

function slackLabel(path: FloatPath): string {
  if (path.rank === 1) return t('planning.paths.drivingFinish');
  if (path.slackDays < 0) {
    return t('planning.paths.slackNegative', { days: Math.abs(path.slackDays) });
  }
  if (path.slackDays === 0) return t('planning.paths.slackZero');
  return t('planning.paths.slackPositive', { days: path.slackDays });
}

function slackToneClass(path: FloatPath): string {
  if (path.rank === 1 || path.slackDays < 0) return styles.toneCritical;
  if (path.slackDays === 0) return styles.toneTight;
  return styles.toneNear;
}

/** Side panel displaying ranked critical and near-critical paths with Gantt highlighting. */
export const CriticalPathsPanel: Component<CriticalPathsPanelProps> = (props) => {
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<number>>(new Set());
  const [highlightedRank, setHighlightedRank] = createSignal<number | null>(null);

  const nameOf = (id: string) => props.stepNames[id] ?? id;
  const isExpanded = (rank: number) => !collapsed().has(rank);

  const toggleExpand = (rank: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(rank)) next.delete(rank);
      else next.add(rank);
      return next;
    });
  };

  const toggleHighlight = (path: FloatPath) => {
    if (highlightedRank() === path.rank) {
      setHighlightedRank(null);
      props.onHighlight(null);
    } else {
      setHighlightedRank(path.rank);
      props.onHighlight(path.stepIds);
    }
  };

  const clearHighlight = () => {
    setHighlightedRank(null);
    props.onHighlight(null);
  };

  // The plan changed: the same rank may now be other tasks, or none.
  createEffect(
    on(
      () => props.paths,
      (paths) => {
        const rank = highlightedRank();
        if (rank === null) return;
        const path = paths.find((p) => p.rank === rank);
        if (path) props.onHighlight(path.stepIds);
        else clearHighlight();
      },
      { defer: true }
    )
  );
  onCleanup(() => props.onHighlight(null));

  return (
    <aside
      class={styles.panel}
      data-testid="gantt-paths-panel"
      aria-label={t('planning.paths.title')}
    >
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <Route size={16} aria-hidden="true" />
          <span>{t('planning.paths.title')}</span>
        </div>
        <div class={styles.headerActions}>
          <Show when={highlightedRank() !== null}>
            <button
              type="button"
              class={styles.clearBtn}
              onClick={clearHighlight}
              title={t('planning.paths.clearHighlight')}
            >
              <EyeOff size={12} aria-hidden="true" />
              <span>{t('planning.paths.clearHighlight')}</span>
            </button>
          </Show>
          <button
            type="button"
            class={styles.closeBtn}
            onClick={() => props.onClose()}
            aria-label={t('planning.paths.close')}
            title={t('planning.paths.close')}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      </header>

      {/* `panel-body` lets LazyRows attach its IntersectionObserver to this scroll container. */}
      <div class={`${styles.body} panel-body`}>
        <Show
          when={props.paths.length > 0}
          fallback={
            <div class={styles.emptyState}>
              <p>{t('planning.paths.empty')}</p>
            </div>
          }
        >
          <For each={props.paths}>
            {(path) => {
              const active = () => highlightedRank() === path.rank;
              const rows = () =>
                path.stepIds.map((stepId, index) => ({ stepId, index: index + 1 }));
              return (
                <section class={`${styles.card} ${active() ? styles.cardHighlighted : ''}`}>
                  <div class={styles.cardTop}>
                    <button
                      type="button"
                      class={styles.cardToggle}
                      aria-expanded={isExpanded(path.rank)}
                      onClick={() => toggleExpand(path.rank)}
                    >
                      <span class={styles.chevron} aria-hidden="true">
                        <Show when={isExpanded(path.rank)} fallback={<ChevronRight size={14} />}>
                          <ChevronDown size={14} />
                        </Show>
                      </span>
                      <span class={`${styles.rankBadge} ${slackToneClass(path)}`}>
                        {path.rank === 1
                          ? t('planning.paths.criticalBadge')
                          : t('planning.paths.rankBadge', { rank: path.rank })}
                      </span>
                      <span class={`${styles.slackText} ${slackToneClass(path)}`}>
                        {slackLabel(path)}
                      </span>
                      <span class={styles.taskCount}>
                        {t('planning.paths.taskCount', { count: path.stepIds.length })}
                      </span>
                    </button>

                    <button
                      type="button"
                      class={`${styles.highlightBtn} ${active() ? styles.highlightActive : ''}`}
                      aria-pressed={active()}
                      onClick={() => toggleHighlight(path)}
                      title={
                        active()
                          ? t('planning.paths.clearHighlight')
                          : t('planning.paths.highlightPath', { rank: path.rank })
                      }
                    >
                      <Show when={active()} fallback={<Eye size={13} aria-hidden="true" />}>
                        <EyeOff size={13} aria-hidden="true" />
                      </Show>
                      <span>
                        {active()
                          ? t('planning.paths.highlighting')
                          : t('planning.paths.highlight')}
                      </span>
                    </button>
                  </div>

                  <Show when={isExpanded(path.rank)}>
                    <div class={styles.cardBody}>
                      <LazyRows items={rows()} rowPx={32}>
                        {(entry) => {
                          const label = () => nameOf(entry.stepId);
                          return (
                            <div role="listitem" class={styles.stepWrap}>
                              <button
                                type="button"
                                class={styles.stepBtn}
                                onClick={() => props.onSelectStep(entry.stepId)}
                                title={t('planning.paths.selectTaskTitle', { name: label() })}
                              >
                                <span class={styles.stepSeq}>{entry.index}</span>
                                <span class={styles.stepName}>{label()}</span>
                                <Show when={label() !== entry.stepId}>
                                  <span class={styles.stepId}>{entry.stepId}</span>
                                </Show>
                              </button>
                            </div>
                          );
                        }}
                      </LazyRows>
                    </div>
                  </Show>
                </section>
              );
            }}
          </For>
        </Show>
      </div>
    </aside>
  );
};
