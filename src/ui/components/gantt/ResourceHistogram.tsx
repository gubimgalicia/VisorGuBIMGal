import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import {
  isOverloaded,
  LOAD_EPS,
  sortedAvailability,
  type LoadSpan,
  type ResourceLoad
} from '../../../domain/schedule4d/resourceLoad';
import { unitsOn } from '../../../domain/schedule4d/resources';
import { addDaysIso } from '../../../domain/schedule4d/schedule';
import type { PlanResource } from '../../../domain/schedule4d/types';
import { formatDay, formatNumber, t } from '../../i18n';
import { AlertTriangle, CheckCircle2, Users, X } from '../icons';
import { dateToPx, isoFromDayNumber, type GanttScale } from './ganttLayout';
import styles from './ResourceHistogram.module.css';

export interface ResourceHistogramProps {
  loads: ResourceLoad[];
  resources: PlanResource[];
  scale: GanttScale;
  scrollLeft: number;
  /** Width of the task table: the chart starts after it, under the days of the Gantt. */
  inset: number;
  selectedResourceId: string | null;
  onSelectResource: (id: string) => void;
  onSelectSteps: (stepIds: string[]) => void;
  onClose: () => void;
}

const CHART_HEIGHT = 112;
const PAD_TOP = 18;
const PAD_BOTTOM = 10;
const PLOT_HEIGHT = CHART_HEIGHT - PAD_TOP - PAD_BOTTOM;
const HATCH_ID = 'gantt-resource-overload-hatch';

function fmtUnits(n: number): string {
  const clean = Math.round(n * 100) / 100;
  return Number.isInteger(clean) ? String(clean) : formatNumber(clean, { maximumFractionDigits: 2 });
}

function spanDateLabel(span: LoadSpan): string {
  const lastDay = addDaysIso(span.to_date, -1);
  return lastDay <= span.from_date ? formatDay(span.from_date) : `${formatDay(span.from_date)} – ${formatDay(lastDay)}`;
}

/**
 * Resource demand histogram aligned horizontally with the Gantt timeline via `dateToPx`.
 * Overload is always indicated by diagonal hatching, an alert icon, and text — never colour alone.
 */
export const ResourceHistogram: Component<ResourceHistogramProps> = (props) => {
  const [hoveredSpan, setHoveredSpan] = createSignal<LoadSpan | null>(null);

  const loadByResource = createMemo(() => new Map(props.loads.map((l) => [l.resourceId, l])));

  /** The chosen resource or, without one, the most overloaded. That one stays while the plan is corrected. */
  const activeId = createMemo<string | null>((previous) => {
    const has = (id: string | null) => props.resources.some((r) => r.id === id);
    if (has(props.selectedResourceId)) return props.selectedResourceId;
    if (has(previous)) return previous;
    const overload = (id: string) => loadByResource().get(id)?.overloadedDays ?? 0;
    return props.resources.reduce<PlanResource | null>(
      (worst, r) => (worst && overload(worst.id) >= overload(r.id) ? worst : r),
      null
    )?.id ?? null;
  }, null);
  const activeResource = createMemo(() => props.resources.find((r) => r.id === activeId()) ?? null);

  const activeLoad = createMemo<ResourceLoad | null>(() => {
    const res = activeResource();
    if (!res) return null;
    return (
      loadByResource().get(res.id) ?? {
        resourceId: res.id,
        spans: [],
        peak: 0,
        overloadedDays: 0
      }
    );
  });

  const yMax = createMemo(() => {
    const res = activeResource();
    const load = activeLoad();
    let maxVal = 1;
    if (res) {
      maxVal = Math.max(maxVal, res.units);
      for (const ch of res.availability ?? []) maxVal = Math.max(maxVal, ch.units);
    }
    if (load) maxVal = Math.max(maxVal, load.peak);
    return maxVal;
  });

  const yOf = (units: number): number => PAD_TOP + PLOT_HEIGHT * (1 - units / yMax());
  const yZero = PAD_TOP + PLOT_HEIGHT;

  const yTicks = createMemo(() => {
    const max = yMax();
    const mid = max / 2;
    return [
      { value: max, y: yOf(max) },
      { value: mid, y: yOf(mid) },
      { value: 0, y: yZero }
    ];
  });

  const capacityPath = createMemo(() => {
    const res = activeResource();
    if (!res) return '';
    const scale = props.scale;
    const startDay = scale.originDay;
    const endDay = scale.originDay + scale.days;
    const startIso = isoFromDayNumber(startDay);
    let curUnits = unitsOn(res, startIso);
    let d = `M0 ${yOf(curUnits).toFixed(2)}`;
    const changes = sortedAvailability(res);
    for (const ch of changes) {
      if (ch.day <= startDay || ch.day >= endDay) continue;
      const x = dateToPx(scale, ch.from_date);
      d += ` L${x.toFixed(2)} ${yOf(curUnits).toFixed(2)}`;
      curUnits = ch.units;
      d += ` L${x.toFixed(2)} ${yOf(curUnits).toFixed(2)}`;
    }
    d += ` L${scale.width.toFixed(2)} ${yOf(curUnits).toFixed(2)}`;
    return d;
  });

  const activeSpans = createMemo(() =>
    (activeLoad()?.spans ?? []).filter((s) => s.demand > LOAD_EPS)
  );

  const overloadedStepIds = createMemo(() => {
    const seen = new Set<string>();
    const ids: string[] = [];
    for (const span of activeLoad()?.spans ?? []) {
      if (!isOverloaded(span.demand, span.available)) continue;
      for (const id of span.stepIds) {
        if (!seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
    }
    return ids;
  });

  const spanDescription = (span: LoadSpan): string => {
    const range = spanDateLabel(span);
    const demand = fmtUnits(span.demand);
    const available = fmtUnits(span.available);
    const tasks = t('planning.load.taskCount', { count: span.stepIds.length });
    if (isOverloaded(span.demand, span.available)) {
      return t('planning.load.spanOverloadAria', {
        range,
        demand,
        available,
        excess: fmtUnits(span.demand - span.available),
        tasks
      });
    }
    return t('planning.load.spanAria', { range, demand, available, tasks });
  };

  const handleBarKeyDown = (e: KeyboardEvent, stepIds: string[]) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (stepIds.length > 0) props.onSelectSteps(stepIds);
    }
  };

  return (
    <section
      class={styles.container}
      data-testid="gantt-resource-histogram"
      aria-label={t('planning.load.title')}
    >
      <header class={styles.header}>
        <div class={styles.titleGroup}>
          <Users size={14} aria-hidden="true" />
          <span class={styles.title}>{t('planning.load.title')}</span>

          <Show when={props.resources.length > 0}>
            <select
              class={styles.select}
              aria-label={t('planning.load.selectResource')}
              data-testid="gantt-histogram-resource-select"
              value={activeResource()?.id ?? ''}
              onChange={(e) => {
                setHoveredSpan(null);
                props.onSelectResource(e.currentTarget.value);
              }}
            >
              {/* `selected`: a change of the plan makes the options again. */}
              <For each={props.resources}>
                {(res) => {
                  const resLoad = () => loadByResource().get(res.id);
                  const label = () => {
                    const over = resLoad()?.overloadedDays ?? 0;
                    return over > 0
                      ? t('planning.load.optionOverloaded', { name: res.name, days: over })
                      : res.name;
                  };
                  return (
                    <option value={res.id} selected={res.id === activeResource()?.id}>
                      {label()}
                    </option>
                  );
                }}
              </For>
            </select>
          </Show>
        </div>

        <Show when={activeResource() && activeLoad()}>
          {(load) => (
            <div class={styles.metrics}>
              <span class={styles.metric}>
                {t('planning.load.peak', { value: fmtUnits(load().peak) })}
              </span>
              <span class={styles.metric}>
                {t('planning.load.capacity', { value: fmtUnits(activeResource()!.units) })}
              </span>
              <Show
                when={load().overloadedDays > 0}
                fallback={
                  <span class={`${styles.badge} ${styles.badgeOk}`}>
                    <CheckCircle2 size={12} aria-hidden="true" />
                    <span>{t('planning.load.withinCapacity')}</span>
                  </span>
                }
              >
                <button
                  type="button"
                  class={`${styles.badge} ${styles.badgeOverload}`}
                  data-testid="gantt-histogram-select-overloaded"
                  onClick={() => props.onSelectSteps(overloadedStepIds())}
                  title={t('planning.load.selectOverloadedTitle')}
                >
                  <AlertTriangle size={12} aria-hidden="true" />
                  <span>{t('planning.load.overloadedDays', { count: load().overloadedDays })}</span>
                </button>
              </Show>
            </div>
          )}
        </Show>

        <div class={styles.legend} aria-hidden="true">
          <span class={styles.legendItem}>
            <span class={`${styles.swatch} ${styles.swatchNormal}`} />
            <span>{t('planning.load.legendDemand')}</span>
          </span>
          <span class={styles.legendItem}>
            <span class={`${styles.swatch} ${styles.swatchOverload}`} />
            <span>{t('planning.load.legendOverload')}</span>
          </span>
          <span class={styles.legendItem}>
            <span class={`${styles.swatch} ${styles.swatchCapacity}`} />
            <span>{t('planning.load.legendCapacity')}</span>
          </span>
        </div>

        <button
          type="button"
          class={styles.closeBtn}
          onClick={() => props.onClose()}
          aria-label={t('planning.load.close')}
          title={t('planning.load.close')}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </header>

      <Show
        when={activeResource()}
        fallback={
          <div class={styles.emptyState}>
            <span>{t('planning.load.emptyResources')}</span>
          </div>
        }
      >
        <div class={styles.chartViewport} style={{ 'margin-left': `${props.inset}px` }}>
          <div class={styles.yAxisOverlay} aria-hidden="true">
            <For each={yTicks()}>
              {(tick) => (
                <span class={styles.yTickLabel} style={{ top: `${tick.y}px` }}>
                  {fmtUnits(tick.value)}
                </span>
              )}
            </For>
          </div>

          <div
            class={styles.chartTrack}
            style={{
              width: `${props.scale.width}px`,
              transform: `translateX(${-props.scrollLeft}px)`
            }}
          >
            <svg
              class={styles.svg}
              width={props.scale.width}
              height={CHART_HEIGHT}
              viewBox={`0 0 ${props.scale.width} ${CHART_HEIGHT}`}
              role="img"
              aria-label={t('planning.load.chartAria', { name: activeResource()!.name })}
            >
              <defs>
                <pattern
                  id={HATCH_ID}
                  width="6"
                  height="6"
                  patternUnits="userSpaceOnUse"
                  patternTransform="rotate(45)"
                >
                  <rect width="6" height="6" class={styles.hatchBg} />
                  <line x1="0" y1="0" x2="0" y2="6" class={styles.hatchStroke} />
                </pattern>
              </defs>

              <For each={yTicks()}>
                {(tick) => (
                  <line
                    x1="0"
                    x2={props.scale.width}
                    y1={tick.y}
                    y2={tick.y}
                    class={tick.value === 0 ? styles.baseline : styles.gridLine}
                  />
                )}
              </For>

              <For each={activeSpans()}>
                {(span) => {
                  const x = () => dateToPx(props.scale, span.from_date);
                  const w = () => Math.max(2, dateToPx(props.scale, span.to_date) - x());
                  const over = () => isOverloaded(span.demand, span.available);
                  const capped = () => Math.min(span.demand, span.available);
                  const yCap = () => yOf(capped());
                  const yDem = () => yOf(span.demand);
                  const desc = () => spanDescription(span);
                  const excessLabel = () =>
                    t('planning.load.excessShort', {
                      excess: fmtUnits(span.demand - span.available)
                    });

                  return (
                    <g
                      role="button"
                      tabindex="0"
                      class={styles.barGroup}
                      data-testid={over() ? 'gantt-histogram-overload-bar' : 'gantt-histogram-bar'}
                      aria-label={desc()}
                      onClick={() => {
                        if (span.stepIds.length > 0) props.onSelectSteps(span.stepIds);
                      }}
                      onKeyDown={(e) => handleBarKeyDown(e, span.stepIds)}
                      onMouseEnter={() => setHoveredSpan(span)}
                      onMouseLeave={() => setHoveredSpan((cur) => (cur === span ? null : cur))}
                      onFocus={() => setHoveredSpan(span)}
                      onBlur={() => setHoveredSpan((cur) => (cur === span ? null : cur))}
                    >
                      <title>{desc()}</title>
                      <Show when={capped() > LOAD_EPS}>
                        <rect
                          x={x()}
                          y={yCap()}
                          width={w()}
                          height={Math.max(1, yZero - yCap())}
                          class={styles.barNormal}
                        />
                      </Show>
                      <Show when={over()}>
                        <rect
                          x={x()}
                          y={yDem()}
                          width={w()}
                          height={Math.max(2, yCap() - yDem())}
                          fill={`url(#${HATCH_ID})`}
                          class={styles.barExcess}
                        />
                        <text
                          x={x() + w() / 2}
                          y={Math.max(11, yDem() - 4)}
                          text-anchor="middle"
                          class={styles.excessText}
                        >
                          {w() >= 24 ? excessLabel() : '!'}
                        </text>
                      </Show>
                    </g>
                  );
                }}
              </For>

              <path d={capacityPath()} class={styles.capacityLine} />
            </svg>
          </div>
        </div>

        <footer class={styles.footer} aria-live="polite">
          <Show
            when={hoveredSpan()}
            fallback={
              <Show
                when={activeSpans().length > 0}
                fallback={<span>{t('planning.load.emptyDemand')}</span>}
              >
                <span>
                  {(activeLoad()?.overloadedDays ?? 0) > 0
                    ? t('planning.load.overloadHint')
                    : t('planning.load.barHint')}
                </span>
              </Show>
            }
          >
            {(span) => <span class={styles.readout}>{spanDescription(span())}</span>}
          </Show>
        </footer>
      </Show>
    </section>
  );
};
