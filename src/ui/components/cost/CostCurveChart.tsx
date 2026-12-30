import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import {
  plannedCostAt,
  type CostCurveResult,
  type MonthlyCost
} from '../../../domain/cost/costSchedule';
import { addDaysIso } from '../../../domain/schedule4d/schedule';
import { formatDay, formatMonth, t } from '../../i18n';
import { formatMoney } from './costFormat';
import { dateToPx, type GanttScale } from '../gantt/ganttLayout';
import { AlertTriangle, X } from '../icons';
import styles from './CostCurveChart.module.css';

export interface CostCurveChartProps {
  curve: CostCurveResult;
  scale: GanttScale;
  scrollLeft: number;
  /** Width of the Gantt task table so the plot starts directly under the timeline. */
  inset: number;
  currency?: string;
  decimals?: number;
  activeDate?: string | null;
  statusDate?: string | null;
  onSelectDate?: (isoDate: string) => void;
  onClose?: () => void;
}

const CHART_HEIGHT = 120;
const MIN_CHART_HEIGHT = 56;
/** The heads of the plan and of the chart, the status line and some rows: the chart is there to be read with them. */
const REST_OF_PLAN = 200;
const PAD_TOP = 14;
const PAD_BOTTOM = 12;

const formatAmount = (value: number, currency: string, decimals = 2): string =>
  formatMoney(value, { currency, decimals: { amount: decimals } });

/** Amounts are those at the end of a day, which is where the next one starts. */
const endOf = (scale: GanttScale, date: string): number => dateToPx(scale, addDaysIso(date, 1));

function buildPolyline(
  points: ReadonlyArray<{ date: string; value: number }>,
  scale: GanttScale,
  yOf: (v: number) => number
): string {
  if (points.length === 0) return '';
  // A single day would be a point, which nobody sees: it starts from what there was before.
  const from = points.length === 1 && points[0].value !== 0;
  let d = from ? `M${dateToPx(scale, points[0].date).toFixed(1)} ${yOf(0).toFixed(1)} ` : '';
  for (let i = 0; i < points.length; i++) {
    const x = endOf(scale, points[i].date);
    const y = yOf(points[i].value);
    d += `${i === 0 && !from ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)} `;
  }
  return d.trim();
}

/**
 * Cumulative S-curve and monthly cost bar chart aligned horizontally with the Gantt timeline.
 * Props-only component with no store access.
 */
export const CostCurveChart: Component<CostCurveChartProps> = (props) => {
  const [chartHeight, setChartHeight] = createSignal(CHART_HEIGHT);
  const plotHeight = () => chartHeight() - PAD_TOP - PAD_BOTTOM;
  let containerRef!: HTMLElement;
  onMount(() => {
    const plan = containerRef.parentElement;
    if (!plan) return;
    const fit = () => setChartHeight(Math.max(MIN_CHART_HEIGHT, Math.min(CHART_HEIGHT, plan.clientHeight - REST_OF_PLAN)));
    const observer = new ResizeObserver(fit);
    observer.observe(plan);
    onCleanup(() => observer.disconnect());
    fit();
  });
  const [hoveredMonth, setHoveredMonth] = createSignal<MonthlyCost | null>(null);

  const currency = () => (props.currency ?? '').trim();
  const decimals = () => Math.max(0, Math.min(4, Math.abs(props.decimals ?? 2)));

  const yMaxCumulative = createMemo(() => {
    let maxVal = Math.max(props.curve.linked, 1);
    for (const p of props.curve.points) {
      if (p.planned > maxVal) maxVal = p.planned;
      if (p.earned !== undefined && p.earned > maxVal) maxVal = p.earned;
      if (p.certified !== undefined && p.certified > maxVal) maxVal = p.certified;
    }
    return maxVal;
  });

  const yMaxMonthly = createMemo(() => {
    let maxVal = 1;
    for (const m of props.curve.monthly) {
      if (m.planned > maxVal) maxVal = m.planned;
    }
    return maxVal;
  });

  const yCum = (val: number): number => PAD_TOP + plotHeight() * (1 - val / yMaxCumulative());
  const yZero = () => PAD_TOP + plotHeight();

  const hasEarned = createMemo(() => props.curve.points.some((p) => p.earned !== undefined));
  const hasCertified = createMemo(() => props.curve.points.some((p) => p.certified !== undefined));

  const plannedPath = createMemo(() =>
    buildPolyline(
      props.curve.points.map((p) => ({ date: p.date, value: p.planned })),
      props.scale,
      yCum
    )
  );

  const earnedPath = createMemo(() => {
    const pts = props.curve.points
      .filter((p) => p.earned !== undefined)
      .map((p) => ({ date: p.date, value: p.earned! }));
    return buildPolyline(pts, props.scale, yCum);
  });

  const lastEarned = createMemo(() => props.curve.points.filter((p) => p.earned !== undefined).at(-1));

  const certifiedPoints = createMemo(() =>
    props.curve.points
      .filter((p) => p.certified !== undefined)
      .map((p) => ({ date: p.date, value: p.certified!, certification: p.certification }))
  );

  const certifiedPath = createMemo(() => buildPolyline(certifiedPoints(), props.scale, yCum));

  const activePlanned = createMemo(() =>
    props.activeDate ? plannedCostAt(props.curve, props.activeDate) : null
  );

  const activeDateX = createMemo(() =>
    props.activeDate ? endOf(props.scale, props.activeDate) : null
  );

  const statusDateX = createMemo(() =>
    props.statusDate ? endOf(props.scale, props.statusDate) : null
  );

  // One stop for the Tab key, and the arrows go from month to month.
  const [reached, setReached] = createSignal(0);
  const moveTo = (event: KeyboardEvent & { currentTarget: SVGElement }, index: number, month: MonthlyCost) => {
    const last = props.curve.monthly.length - 1;
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: last }[event.key];
    if (event.key === 'Enter' || event.key === ' ') props.onSelectDate?.(month.startDate);
    else if (to === undefined) return;
    else {
      const bars = event.currentTarget.parentElement!.querySelectorAll<SVGElement>('[data-month]');
      // The chart moves with the plan, and the browser must not scroll it on its own.
      bars[Math.max(0, Math.min(last, to))]?.focus({ preventScroll: true });
    }
    event.preventDefault();
    event.stopPropagation();
  };

  const totalWidth = () => Math.max(1, props.scale.width);

  return (
    <section
      ref={containerRef}
      class={styles.container}
      aria-label={t('costTools.curve.title')}
      data-testid="cost-curve-chart"
    >
      <div class={styles.header}>
        <div class={styles.titleGroup}>
          <span class={styles.title}>{t('costTools.curve.title')}</span>
        </div>

        <div class={styles.metrics}>
          <span class={styles.metric}>
            {t('costTools.curve.linkedLabel', {
              amount: formatAmount(props.curve.linked, currency(), decimals())
            })}
          </span>
          <Show when={props.curve.unlinked !== 0}>
            <span class={`${styles.badge} ${styles.badgeWarn}`} data-testid="cost-curve-unlinked">
              <AlertTriangle size={11} />
              <span>
                {t('costTools.curve.unlinkedLabel', {
                  amount: formatAmount(props.curve.unlinked, currency(), decimals())
                })}
              </span>
            </span>
          </Show>
          <Show when={props.activeDate && activePlanned() !== null}>
            <span class={`${styles.badge} ${styles.badgeActive}`} data-testid="cost-curve-at-date">
              {t('costTools.curve.atDateLabel', {
                date: formatDay(props.activeDate!),
                amount: formatAmount(activePlanned()!, currency(), decimals())
              })}
            </span>
          </Show>
        </div>

        <div class={styles.legend}>
          <span class={styles.legendItem}>
            <span class={styles.swatchBar} />
            <span>{t('costTools.curve.legendMonthly')}</span>
          </span>
          <span class={styles.legendItem}>
            <span class={styles.swatchLine} />
            <span>{t('costTools.curve.legendPlanned')}</span>
          </span>
          <Show when={hasEarned()}>
            <span class={styles.legendItem}>
              <span class={styles.swatchEarned} />
              <span>{t('costTools.curve.legendEarned')}</span>
            </span>
          </Show>
          <Show when={hasCertified()}>
            <span class={styles.legendItem}>
              <span class={styles.swatchCertified} />
              <span>{t('costTools.curve.legendCertified')}</span>
            </span>
          </Show>
          <Show when={props.onClose}>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              aria-label={t('costTools.curve.closeLabel')}
              onClick={() => props.onClose?.()}
            >
              <X size={13} />
            </button>
          </Show>
        </div>
      </div>

      <div class={styles.body}>
        <div class={styles.axisPane} style={{ width: `${Math.max(120, props.inset)}px` }}>
          <Show when={chartHeight() > 100 || !hoveredMonth()}>
          <div class={styles.axisMeta}>
            <span class={styles.axisLabel}>{t('costTools.curve.totalLabel')}</span>
            <span class={styles.axisValue}>
              {formatAmount(props.curve.total, currency(), decimals())}
            </span>
          </div>
          </Show>
          <Show when={hoveredMonth()}>
            {(m) => (
              <div class={styles.hoverBox} data-testid="cost-curve-hover">
                <div>{formatMonth(m().startDate)}</div>
                <div>
                  {t('costTools.curve.hoverMonthly', {
                    amount: formatAmount(m().planned, currency(), decimals())
                  })}
                </div>
                <div>
                  {t('costTools.curve.hoverCumulative', {
                    amount: formatAmount(m().cumulativePlanned, currency(), decimals())
                  })}
                </div>
              </div>
            )}
          </Show>
        </div>

        <div class={styles.plotViewport} onScroll={(event) => (event.currentTarget.scrollLeft = 0)}>
          <Show
            when={props.curve.points.length > 0}
            fallback={<div class={styles.empty}>{t('costTools.curve.empty')}</div>}
          >
            <svg
              class={styles.svg}
              width={totalWidth()}
              height={chartHeight()}
              style={{ transform: `translateX(${-props.scrollLeft}px)` }}
            >
              <line x1={0} y1={PAD_TOP} x2={totalWidth()} y2={PAD_TOP} class={styles.gridLine} />
              <line
                x1={0}
                y1={PAD_TOP + plotHeight() / 2}
                x2={totalWidth()}
                y2={PAD_TOP + plotHeight() / 2}
                class={styles.gridLine}
              />
              <line x1={0} y1={yZero()} x2={totalWidth()} y2={yZero()} class={styles.axisZero} />

              <For each={props.curve.monthly}>
                {(m, i) => {
                  const x1 = () => dateToPx(props.scale, m.startDate);
                  const x2 = () => dateToPx(props.scale, m.endDate);
                  const width = () => Math.max(2, x2() - x1() - 2);
                  // Monthly bars scale up to 75% of plot height so the S-curve stays legible above them.
                  const barH = () => Math.max(0, (m.planned / yMaxMonthly()) * (plotHeight() * 0.75));
                  return (
                    <rect
                      x={x1() + 1}
                      y={yZero() - barH()}
                      width={width()}
                      height={barH()}
                      class={styles.monthBar}
                      data-month
                      role="button"
                      tabindex={i() === Math.min(reached(), props.curve.monthly.length - 1) ? 0 : -1}
                      aria-label={[
                        formatMonth(m.startDate),
                        t('costTools.curve.hoverMonthly', { amount: formatAmount(m.planned, currency(), decimals()) }),
                        t('costTools.curve.hoverCumulative', {
                          amount: formatAmount(m.cumulativePlanned, currency(), decimals())
                        })
                      ].join('. ')}
                      onFocus={() => {
                        setReached(i());
                        setHoveredMonth(m);
                      }}
                      onBlur={() => setHoveredMonth(null)}
                      onKeyDown={(event) => moveTo(event, i(), m)}
                      onMouseEnter={() => setHoveredMonth(m)}
                      onMouseLeave={() => setHoveredMonth(null)}
                      onClick={() => props.onSelectDate?.(m.startDate)}
                    />
                  );
                }}
              </For>

              <Show when={plannedPath()}>
                <path d={plannedPath()} class={styles.plannedPath} />
              </Show>

              <Show when={earnedPath()}>
                <path d={earnedPath()} class={styles.earnedPath} />
                {/* Often the only one: what was earned before the status date is not kept. */}
                <Show when={lastEarned()}>
                  {(pt) => (
                    <circle cx={endOf(props.scale, pt().date)} cy={yCum(pt().earned!)} r={3} class={styles.earnedMarker} />
                  )}
                </Show>
              </Show>

              <Show when={certifiedPath()}>
                <path d={certifiedPath()} class={styles.certifiedPath} />
                <For each={certifiedPoints().filter((p) => p.certification)}>
                  {(pt) => (
                    <circle
                      cx={endOf(props.scale, pt.date)}
                      cy={yCum(pt.value)}
                      r={3}
                      class={styles.certMarker}
                    />
                  )}
                </For>
              </Show>

              <Show when={statusDateX() !== null}>
                <line
                  x1={statusDateX()!}
                  y1={PAD_TOP}
                  x2={statusDateX()!}
                  y2={yZero()}
                  class={styles.statusDateLine}
                />
              </Show>

              <Show when={activeDateX() !== null}>
                <line
                  x1={activeDateX()!}
                  y1={PAD_TOP}
                  x2={activeDateX()!}
                  y2={yZero()}
                  class={styles.activeDateLine}
                />
              </Show>
            </svg>
          </Show>
        </div>
      </div>
    </section>
  );
};
