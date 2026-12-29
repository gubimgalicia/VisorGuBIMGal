import { createMemo, For, Show, type Component } from 'solid-js';
import type {
  LevelingOptions,
  LevelingProposal,
  MissedLimitKind,
  UnresolvedOverload,
  UnresolvedReason
} from '../../../domain/schedule4d/leveling';
import { addDaysIso, diffDaysIso } from '../../../domain/schedule4d/schedule';
import { formatDay, formatNumber, t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import { AlertTriangle, CheckCircle2, Info, RotateCcw, Sliders, X } from '../icons';
import styles from './LevelingPanel.module.css';

export interface LevelingPanelProps {
  proposal: LevelingProposal;
  options: LevelingOptions;
  stepNames: Record<string, string>;
  resourceNames: Record<string, string>;
  hasLeveling: boolean;
  /** The plan already has these delays. */
  applied: boolean;
  onOptions: (options: LevelingOptions) => void;
  onApply: () => void;
  onClear: () => void;
  onSelectStep: (stepId: string) => void;
  onClose: () => void;
}

function fmtUnits(n: number): string {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : formatNumber(clean, { maximumFractionDigits: 2 });
}

function inclusiveEnd(exclusiveIso: string): string {
  return addDaysIso(exclusiveIso, -1);
}

function spanRangeLabel(fromIso: string, toExclusiveIso: string): string {
  const last = inclusiveEnd(toExclusiveIso);
  return last <= fromIso ? formatDay(fromIso) : `${formatDay(fromIso)} – ${formatDay(last)}`;
}

function reasonLabel(reason: UnresolvedReason): string {
  switch (reason) {
    case 'exceeds-capacity':
      return t('planning.leveling.reasonExceedsCapacity');
    case 'fixed-tasks':
      return t('planning.leveling.reasonFixedTasks');
    case 'no-float':
      return t('planning.leveling.reasonNoFloat');
  }
}

function limitKindLabel(kind: MissedLimitKind, successor: string): string {
  switch (kind) {
    case 'link':
      return t('planning.leveling.limitLink', { name: successor });
    case 'deadline':
      return t('planning.leveling.limitDeadline');
    case 'SNLT':
      return t('planning.leveling.limitSnlt');
    case 'FNLT':
      return t('planning.leveling.limitFnlt');
  }
}

/** Side panel proposing resource-levelling moves, finish impact, and remaining overloads. */
export const LevelingPanel: Component<LevelingPanelProps> = (props) => {
  const nameOfStep = (id: string) => props.stepNames[id] ?? id;
  const nameOfResource = (id: string) => props.resourceNames[id] ?? id;

  const allResourceEntries = createMemo(() => Object.entries(props.resourceNames));

  const isResourceSelected = (id: string): boolean => {
    const selected = props.options.resourceIds;
    return selected === undefined || selected.includes(id);
  };

  const toggleResource = (id: string) => {
    const allIds = allResourceEntries().map(([rid]) => rid);
    const current = new Set(props.options.resourceIds ?? allIds);
    if (current.has(id)) current.delete(id);
    else current.add(id);
    const next = allIds.filter((rid) => current.has(rid));
    props.onOptions({
      ...props.options,
      resourceIds: next.length === allIds.length ? undefined : next
    });
  };

  const finishDeltaDays = createMemo(() =>
    diffDaysIso(props.proposal.lastDayBefore, props.proposal.lastDayAfter)
  );

  const unresolvedSummary = (item: UnresolvedOverload): string =>
    t('planning.leveling.unresolvedLoad', {
      demand: fmtUnits(item.span.demand),
      available: fmtUnits(item.span.available)
    });

  return (
    <aside
      class={styles.panel}
      data-testid="gantt-leveling-panel"
      aria-label={t('planning.leveling.title')}
    >
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <Sliders size={16} aria-hidden="true" />
          <span>{t('planning.leveling.title')}</span>
        </div>
        <button
          type="button"
          class={styles.closeBtn}
          onClick={() => props.onClose()}
          aria-label={t('planning.leveling.close')}
          title={t('planning.leveling.close')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      {/* `panel-body` lets LazyRows attach its IntersectionObserver to this scroll container. */}
      <div class={`${styles.body} panel-body`}>
        <section class={styles.card}>
          <label class={styles.checkboxRow}>
            <input
              type="checkbox"
              data-testid="gantt-leveling-allow-delay"
              checked={!props.options.withinFloat}
              onChange={(e) =>
                props.onOptions({
                  ...props.options,
                  withinFloat: !e.currentTarget.checked
                })
              }
            />
            <span>{t('planning.leveling.allowDelay')}</span>
          </label>

          <Show when={allResourceEntries().length > 1}>
            <div class={styles.resourceFilter}>
              <span class={styles.sectionLabel}>{t('planning.leveling.resourcesLabel')}</span>
              <div class={styles.chipRow} role="group" aria-label={t('planning.leveling.resourcesLabel')}>
                <For each={allResourceEntries()}>
                  {([id, name]) => {
                    const active = () => isResourceSelected(id);
                    return (
                      <button
                        type="button"
                        class={`${styles.chip} ${active() ? styles.chipActive : ''}`}
                        aria-pressed={active()}
                        onClick={() => toggleResource(id)}
                      >
                        {name}
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
          </Show>
        </section>

        <section class={styles.card}>
          <div class={styles.summaryRow}>
            <Show
              when={finishDeltaDays() > 0}
              fallback={
                <span class={`${styles.statusBadge} ${styles.statusOk}`}>
                  <CheckCircle2 size={13} aria-hidden="true" />
                  <span>
                    {t('planning.leveling.finishUnchanged', {
                      date: formatDay(props.proposal.lastDayBefore)
                    })}
                  </span>
                </span>
              }
            >
              <span class={`${styles.statusBadge} ${styles.statusWarn}`}>
                <AlertTriangle size={13} aria-hidden="true" />
                <span>
                  {t('planning.leveling.finishDelayed', {
                    before: formatDay(props.proposal.lastDayBefore),
                    after: formatDay(props.proposal.lastDayAfter),
                    days: finishDeltaDays()
                  })}
                </span>
              </span>
            </Show>
          </div>

          <div class={styles.countsRow}>
            <span>{t('planning.leveling.movedCount', { count: props.proposal.moves.length })}</span>
            <span>
              {t('planning.leveling.unresolvedCount', { count: props.proposal.unresolved.length })}
            </span>
          </div>

          <Show when={props.proposal.missedLimits.length > 0}>
            <span class={`${styles.statusBadge} ${styles.statusDanger}`} data-testid="gantt-leveling-missed-badge">
              <AlertTriangle size={13} aria-hidden="true" />
              <span>
                {t('planning.leveling.missedLimitsCount', {
                  count: props.proposal.missedLimits.length
                })}
              </span>
            </span>
          </Show>

          <For each={props.proposal.worse}>
            {(item) => (
              <span class={`${styles.statusBadge} ${styles.statusDanger}`} data-testid="gantt-leveling-worse">
                <AlertTriangle size={13} aria-hidden="true" />
                <span>
                  {t('planning.leveling.worse', {
                    name: nameOfResource(item.resourceId),
                    before: fmtUnits(item.before),
                    after: fmtUnits(item.after)
                  })}
                </span>
              </span>
            )}
          </For>

          <div class={styles.actionsRow}>
            <button
              type="button"
              class={styles.applyBtn}
              data-testid="gantt-leveling-apply"
              disabled={props.applied || props.proposal.moves.length === 0}
              onClick={() => props.onApply()}
            >
              {props.applied && props.hasLeveling ? t('planning.leveling.applied') : t('planning.leveling.apply')}
            </button>
            <Show when={props.hasLeveling}>
              <button
                type="button"
                class={styles.clearBtn}
                data-testid="gantt-leveling-clear"
                onClick={() => props.onClear()}
              >
                <RotateCcw size={13} aria-hidden="true" />
                <span>{t('planning.leveling.clear')}</span>
              </button>
            </Show>
          </div>
        </section>

        <div class={styles.notice}>
          <Info size={14} class={styles.noticeIcon} aria-hidden="true" />
          <div class={styles.noticeLines}>
            <p>{t('planning.leveling.heuristicNote')}</p>
            <p>{t('planning.leveling.floatNote')}</p>
          </div>
        </div>

        <section class={styles.section}>
          <h3 class={styles.sectionTitle}>
            {t('planning.leveling.movesHeading', { count: props.proposal.moves.length })}
          </h3>
          <Show
            when={props.proposal.moves.length > 0}
            fallback={
              <p class={styles.emptyText}>
                {props.proposal.unresolved.length === 0
                  ? t('planning.leveling.noOverloads')
                  : t('planning.leveling.noMovesWithUnresolved')}
              </p>
            }
          >
            <LazyRows items={props.proposal.moves} rowPx={54}>
              {(move) => {
                const label = () => nameOfStep(move.stepId);
                const resList = () => move.resourceIds.map(nameOfResource).join(', ');
                return (
                  <div role="listitem" class={styles.listItem}>
                    <button
                      type="button"
                      class={styles.moveBtn}
                      onClick={() => props.onSelectStep(move.stepId)}
                      title={t('planning.leveling.selectTaskTitle', { name: label() })}
                    >
                      <div class={styles.moveTop}>
                        <span class={styles.stepName}>{label()}</span>
                        <span class={styles.delayBadge}>
                          {t('planning.leveling.delayDays', { days: move.delayDays })}
                        </span>
                      </div>
                      <div class={styles.moveMeta}>
                        <span>{t('planning.leveling.dateShift', { from: formatDay(move.from_date), to: formatDay(move.to_date) })}</span>
                        <span class={styles.resNames}>
                          {resList().length > 0 ? resList() : t('planning.leveling.pushedByLinks')}
                        </span>
                      </div>
                    </button>
                  </div>
                );
              }}
            </LazyRows>
          </Show>
        </section>

        <Show when={props.proposal.missedLimits.length > 0}>
          <section class={styles.section} data-testid="gantt-leveling-missed-section">
            <h3 class={styles.sectionTitle}>
              <AlertTriangle size={13} class={styles.dangerIcon} aria-hidden="true" />
              <span>
                {t('planning.leveling.missedLimitsHeading', {
                  count: props.proposal.missedLimits.length
                })}
              </span>
            </h3>
            <LazyRows items={props.proposal.missedLimits} rowPx={54}>
              {(item) => {
                const label = () => nameOfStep(item.stepId);
                return (
                  <div role="listitem" class={styles.listItem}>
                    <button
                      type="button"
                      class={styles.missedBtn}
                      onClick={() => props.onSelectStep(item.stepId)}
                      title={t('planning.leveling.selectTaskTitle', { name: label() })}
                    >
                      <div class={styles.moveTop}>
                        <span class={styles.stepName}>{label()}</span>
                        <span class={styles.reasonBadge}>
                          {t('planning.leveling.delayDays', { days: item.lateDays })}
                        </span>
                      </div>
                      <div class={styles.moveMeta}>
                        <span>{limitKindLabel(item.kind, nameOfStep(item.successorId ?? ''))}</span>
                        <span>
                          {t('planning.leveling.dateShift', {
                            from: formatDay(item.limit_date),
                            to: formatDay(item.actual_date)
                          })}
                        </span>
                      </div>
                    </button>
                  </div>
                );
              }}
            </LazyRows>
          </section>
        </Show>

        <Show when={props.proposal.unresolved.length > 0}>
          <section class={styles.section}>
            <h3 class={styles.sectionTitle}>
              <AlertTriangle size={13} class={styles.dangerIcon} aria-hidden="true" />
              <span>
                {t('planning.leveling.unresolvedHeading', {
                  count: props.proposal.unresolved.length
                })}
              </span>
            </h3>
            <LazyRows items={props.proposal.unresolved} rowPx={68}>
              {(item) => (
                <div role="listitem" class={styles.unresolvedCard}>
                  <div class={styles.unresolvedTop}>
                    <span class={styles.unresolvedRes}>{nameOfResource(item.resourceId)}</span>
                    <span class={styles.reasonBadge}>{reasonLabel(item.reason)}</span>
                  </div>
                  <div class={styles.unresolvedMeta}>
                    <span>{spanRangeLabel(item.span.from_date, item.span.to_date)}</span>
                    <span>{unresolvedSummary(item)}</span>
                  </div>
                  <div class={styles.stepLinks}>
                    <For each={item.span.stepIds}>
                      {(sid) => (
                        <button
                          type="button"
                          class={styles.stepChip}
                          onClick={() => props.onSelectStep(sid)}
                          title={t('planning.leveling.selectTaskTitle', { name: nameOfStep(sid) })}
                        >
                          {nameOfStep(sid)}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </LazyRows>
          </section>
        </Show>
      </div>
    </aside>
  );
};
