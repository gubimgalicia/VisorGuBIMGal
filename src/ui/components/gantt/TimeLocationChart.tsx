import { createMemo, createSignal, For, onCleanup, Show, type Component } from 'solid-js';
import { formatStationPk } from '../../../domain/alignment/landXml';
import { addDaysIso, diffDaysIso } from '../../../domain/schedule4d/schedule';
import { lastDayOf } from '../../../domain/schedule4d/tracking';
import { dayNumber, type StationConflict, type TimeLocationItem } from '../../../domain/schedule4d/timeLocation';
import { formatDay, t } from '../../i18n';
import { AlertTriangle, CheckCircle2 } from '../icons';
import styles from './TimeLocationChart.module.css';

export interface TimeLocationChartProps {
  items: readonly TimeLocationItem[];
  conflicts: readonly StationConflict[];
  activeDate?: string;
  selectedStepId?: string;
  onSelectStep: (stepId: string) => void;
}

/** Smallest drawing; a smaller window scrolls. */
const MIN_W = 640;
const MIN_H = 240;
const MARGIN = { top: 32, right: 24, bottom: 44, left: 96 };
/** Drawn at most: works that share one place can conflict in thousands of pairs. */
const MAX_CONFLICTS = 100;

function niceStationTicks(minPk: number, maxPk: number): number[] {
  const span = Math.max(1, maxPk - minPk);
  const rough = span / 6;
  const pow = Math.pow(10, Math.floor(Math.log10(rough)));
  const norm = rough / pow;
  const step = norm <= 1 ? pow : norm <= 2 ? 2 * pow : norm <= 5 ? 5 * pow : 10 * pow;
  const first = Math.ceil(minPk / step) * step;
  // Round stations only: the ends are padding, where nothing is.
  const ticks: number[] = [];
  for (let v = first; v <= maxPk; v += step) ticks.push(v);
  return ticks;
}

function dateTicks(minDate: string, totalDays: number): string[] {
  const step = Math.max(1, Math.ceil(totalDays / 7));
  const out: string[] = [];
  for (let d = 0; d < totalDays; d += step) {
    out.push(addDaysIso(minDate, d));
  }
  const endDate = addDaysIso(minDate, totalDays);
  if (out[out.length - 1] !== endDate) out.push(endDate);
  return out;
}

/** Interactive linear-project time-location (PK × date) diagram highlighting space-time conflicts. */
export const TimeLocationChart: Component<TimeLocationChartProps> = (props) => {
  // Drawn at the size of its box, not scaled to it, so that the text keeps its size.
  const [size, setSize] = createSignal({ w: MIN_W, h: MIN_H }, { equals: (a, b) => a.w === b.w && a.h === b.h });
  const observer = new ResizeObserver(([entry]) =>
    setSize({
      w: Math.max(MIN_W, Math.floor(entry.contentRect.width)),
      h: Math.max(MIN_H, Math.floor(entry.contentRect.height))
    })
  );
  onCleanup(() => observer.disconnect());
  const plotW = () => size().w - MARGIN.left - MARGIN.right;
  const plotH = () => size().h - MARGIN.top - MARGIN.bottom;

  const itemById = createMemo(() => {
    const map = new Map<string, TimeLocationItem>();
    for (const item of props.items) map.set(item.stepId, item);
    return map;
  });

  const conflictingStepIds = createMemo(() => {
    const ids = new Set<string>();
    for (const c of props.conflicts) {
      ids.add(c.a);
      ids.add(c.b);
    }
    return ids;
  });

  const bounds = createMemo(() => {
    if (props.items.length === 0) return null;
    let minPk = Infinity;
    let maxPk = -Infinity;
    let minDate = props.items[0].start_date;
    let maxDate = props.items[0].end_date;

    for (const item of props.items) {
      const lo = Math.min(item.fromStation, item.toStation);
      const hi = Math.max(item.fromStation, item.toStation);
      if (lo < minPk) minPk = lo;
      if (hi > maxPk) maxPk = hi;
      if (item.start_date < minDate) minDate = item.start_date;
      const end = item.end_date > item.start_date ? item.end_date : addDaysIso(item.start_date, 1);
      if (end > maxDate) maxDate = end;
    }

    if (props.activeDate) {
      if (props.activeDate < minDate) minDate = props.activeDate;
      const afterActive = addDaysIso(props.activeDate, 1);
      if (afterActive > maxDate) maxDate = afterActive;
    }

    if (maxPk <= minPk) {
      minPk -= 50;
      maxPk += 50;
    }
    const pkPad = (maxPk - minPk) * 0.04;
    minPk -= pkPad;
    maxPk += pkPad;

    const totalDays = Math.max(1, diffDaysIso(minDate, maxDate));
    const pkSpan = Math.max(1, maxPk - minPk);
    const decimals = pkSpan < 50 ? 1 : 0;

    return {
      minPk,
      maxPk,
      pkSpan,
      minDate,
      maxDate,
      totalDays,
      decimals,
      pkTicks: niceStationTicks(minPk, maxPk),
      dTicks: dateTicks(minDate, totalDays)
    };
  });

  const xOf = (pk: number): number => {
    const b = bounds();
    if (!b) return MARGIN.left;
    return MARGIN.left + ((pk - b.minPk) / b.pkSpan) * plotW();
  };

  const yOf = (iso: string): number => {
    const b = bounds();
    if (!b) return MARGIN.top;
    return MARGIN.top + (diffDaysIso(b.minDate, iso) / b.totalDays) * plotH();
  };

  const conflictRects = createMemo(() => {
    const b = bounds();
    if (!b) return [];
    const firstDay = dayNumber(b.minDate);
    const yOfDay = (day: number) => MARGIN.top + ((day - firstDay) / b.totalDays) * plotH();
    return props.conflicts.slice(0, MAX_CONFLICTS).map(({ zone }) => {
      const x1 = xOf(zone.fromStation);
      const x2 = xOf(zone.toStation);
      const y1 = yOfDay(zone.fromDay);
      const y2 = yOfDay(zone.toDay);
      // Two crews that cross meet at a point: it still has to be seen.
      const w = Math.max(12, x2 - x1);
      const h = Math.max(12, y2 - y1);
      return { x: (x1 + x2 - w) / 2, y: (y1 + y2 - h) / 2, w, h };
    });
  });

  const onKeyActivate = (e: KeyboardEvent, stepId: string) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      props.onSelectStep(stepId);
    }
  };

  return (
    <section class={styles.root} aria-label={t('planning.timeLocation.title')}>
      <header class={styles.header}>
        <span class={styles.title}>{t('planning.timeLocation.title')}</span>
        <div class={styles.meta}>
          <span class={styles.badge}>
            {t('planning.timeLocation.taskCount', { count: props.items.length })}
          </span>
          <Show
            when={props.conflicts.length > 0}
            fallback={
              <span class={`${styles.badge} ${styles.badgeOk}`}>
                <CheckCircle2 size={12} aria-hidden="true" />
                <span>{t('planning.timeLocation.noConflicts')}</span>
              </span>
            }
          >
            <span class={`${styles.badge} ${styles.badgeConflict}`}>
              <AlertTriangle size={12} aria-hidden="true" />
              <span>{t('planning.timeLocation.conflictCount', { count: props.conflicts.length })}</span>
            </span>
          </Show>
        </div>
      </header>

      <div class={styles.canvasWrap} ref={(el) => observer.observe(el)}>
        <Show
          when={bounds()}
          fallback={<div class={styles.empty}>{t('planning.timeLocation.empty')}</div>}
        >
          {(b) => (
            <svg
              class={styles.svg}
              width={size().w}
              height={size().h}
              role="group"
              aria-label={t('planning.timeLocation.chartAria')}
            >
              <rect
                class={styles.plotBg}
                x={MARGIN.left}
                y={MARGIN.top}
                width={plotW()}
                height={plotH()}
              />

              {/* Horizontal PK axis grid & labels */}
              <For each={b().pkTicks}>
                {(pk) => {
                  const x = () => xOf(pk);
                  return (
                    <g>
                      <line
                        class={styles.gridLine}
                        x1={x()}
                        y1={MARGIN.top}
                        x2={x()}
                        y2={MARGIN.top + plotH()}
                      />
                      <text
                        class={styles.axisLabel}
                        x={x()}
                        y={MARGIN.top + plotH() + 16}
                        text-anchor="middle"
                      >
                        {formatStationPk(pk, b().decimals)}
                      </text>
                    </g>
                  );
                }}
              </For>
              <text
                class={styles.axisTitle}
                x={MARGIN.left + plotW() / 2}
                y={size().h - 8}
                text-anchor="middle"
              >
                {t('planning.timeLocation.axisStation')}
              </text>

              {/* Vertical date axis grid & labels */}
              <For each={b().dTicks}>
                {(iso) => {
                  const y = () => yOf(iso);
                  return (
                    <g>
                      <line
                        class={styles.gridLine}
                        x1={MARGIN.left}
                        y1={y()}
                        x2={MARGIN.left + plotW()}
                        y2={y()}
                      />
                      <text
                        class={styles.axisLabel}
                        x={MARGIN.left - 8}
                        y={y() + 4}
                        text-anchor="end"
                      >
                        {formatDay(iso)}
                      </text>
                    </g>
                  );
                }}
              </For>
              <text class={styles.axisTitle} x={8} y={MARGIN.top - 10}>
                {t('planning.timeLocation.axisDate')}
              </text>

              {/* Overlap zones for space-time conflicts */}
              <For each={conflictRects()}>
                {(rect) => (
                  <rect
                    class={styles.conflictZone}
                    x={rect.x}
                    y={rect.y}
                    width={rect.w}
                    height={rect.h}
                  />
                )}
              </For>

              {/* Active 4D inspection date line */}
              <Show when={props.activeDate}>
                {(active) => {
                  const y = () => yOf(active());
                  return (
                    <g>
                      <line
                        class={styles.activeDateLine}
                        x1={MARGIN.left}
                        y1={y()}
                        x2={MARGIN.left + plotW()}
                        y2={y()}
                      />
                      <text
                        class={styles.activeDateLabel}
                        x={MARGIN.left + 6}
                        y={Math.max(MARGIN.top + 11, y() - 4)}
                      >
                        {formatDay(active())}
                      </text>
                    </g>
                  );
                }}
              </Show>

              {/* Task progression lines & footprints */}
              <For each={props.items}>
                {(item) => {
                  const x1 = () => xOf(item.fromStation);
                  const x2 = () => xOf(item.toStation);
                  const y1 = () => yOf(item.start_date);
                  const y2 = () => yOf(item.end_date > item.start_date ? item.end_date : item.start_date);
                  const isMilestone = () => item.end_date <= item.start_date;
                  const hasConflict = () => conflictingStepIds().has(item.stepId);
                  const footX = () => Math.min(x1(), x2());
                  const footW = () => Math.abs(x2() - x1());
                  const footH = () => Math.max(0, y2() - y1());
                  const midX = () => (x1() + x2()) / 2;
                  const midY = () => (y1() + y2()) / 2;
                  const labelText = () =>
                    item.name.length > 22 ? `${item.name.slice(0, 21)}…` : item.name;
                  const aria = () =>
                    t('planning.timeLocation.itemAria', {
                      name: item.name,
                      fromPk: formatStationPk(item.fromStation, 0),
                      toPk: formatStationPk(item.toStation, 0),
                      start: formatDay(item.start_date),
                      finish: formatDay(lastDayOf(item))
                    });

                  return (
                    <g
                      class={styles.taskGroup}
                      role="button"
                      tabindex={0}
                      aria-label={aria()}
                      onClick={() => props.onSelectStep(item.stepId)}
                      onKeyDown={(e) => onKeyActivate(e, item.stepId)}
                    >
                      <Show when={!isMilestone() && item.fixed}>
                        <rect
                          class={`${styles.taskFootprint} ${item.critical ? styles.taskFootprintCritical : ''} ${item.stepId === props.selectedStepId ? styles.taskSelected : ''}`}
                          x={footX()}
                          y={y1()}
                          width={Math.max(3, footW())}
                          height={footH()}
                        />
                      </Show>

                      <Show
                        when={!isMilestone()}
                        fallback={
                          <polygon
                            class={item.critical ? styles.taskMarkerCritical : styles.taskMarker}
                            points={`${x1()},${y1() - 5} ${x1() + 5},${y1()} ${x1()},${y1() + 5} ${x1() - 5},${y1()}`}
                          />
                        }
                      >
                        <Show when={!item.fixed}>
                          <line class={styles.taskHit} x1={x1()} y1={y1()} x2={x2()} y2={y2()} />
                          <line
                            class={`${styles.taskLine} ${item.critical ? styles.taskLineCritical : ''} ${hasConflict() ? styles.taskLineConflict : ''} ${item.stepId === props.selectedStepId ? styles.taskSelected : ''}`}
                            x1={x1()}
                            y1={y1()}
                            x2={x2()}
                            y2={y2()}
                          />
                          <circle
                            class={item.critical ? styles.taskMarkerCritical : styles.taskMarker}
                            cx={x1()}
                            cy={y1()}
                            r={3.2}
                          />
                          <circle
                            class={item.critical ? styles.taskMarkerCritical : styles.taskMarker}
                            cx={x2()}
                            cy={y2()}
                            r={3.2}
                          />
                        </Show>
                      </Show>

                      <text class={styles.taskLabel} x={midX() + 6} y={midY() - 4}>
                        {labelText()}
                      </text>
                    </g>
                  );
                }}
              </For>
            </svg>
          )}
        </Show>
      </div>

      <Show when={props.conflicts.length > 0}>
        <div class={styles.conflictsBar}>
          <span class={styles.conflictsHeading}>
            <AlertTriangle size={12} aria-hidden="true" />
            <span>{t('planning.timeLocation.conflictsHeading')}</span>
          </span>
          <For each={props.conflicts.slice(0, MAX_CONFLICTS)}>
            {(pair) => {
              const nameA = () => itemById().get(pair.a)?.name ?? pair.a;
              const nameB = () => itemById().get(pair.b)?.name ?? pair.b;
              return (
                <button
                  type="button"
                  class={styles.conflictChip}
                  onClick={() => props.onSelectStep(pair.a)}
                  title={t('planning.timeLocation.selectConflictTitle', { a: nameA(), b: nameB() })}
                >
                  {t('planning.timeLocation.conflictPair', { a: nameA(), b: nameB() })}
                </button>
              );
            }}
          </For>
          <Show when={props.conflicts.length > MAX_CONFLICTS}>
            <span>{t('planning.timeLocation.moreConflicts', { count: props.conflicts.length - MAX_CONFLICTS })}</span>
          </Show>
        </div>
      </Show>
    </section>
  );
};
