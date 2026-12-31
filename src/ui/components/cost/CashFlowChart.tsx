import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import type { CashMonth } from '../../../domain/cost/cashFlow';
import type { Budget } from '../../../domain/cost/types';
import { formatMonth, formatNumber, t } from '../../i18n';
import styles from './CashFlowChart.module.css';
import { formatMoney } from './costFormat';

const HEIGHT = 150;
const [TOP, BOTTOM] = [8, 18];
/** The least that a month takes: below that the chart scrolls. */
const SLOT = 26;
const BAR = 24;
const LABEL = 58;

/** A figure that is easy to read, and not less than that one. */
function niceStep(value: number): number {
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].map((n) => n * power).find((n) => n >= value * (1 - 1e-9))!;
}

/** A column with its end rounded, and square where it leaves the zero. */
function column(x: number, zero: number, end: number, width: number): string {
  const up = end < zero;
  const r = Math.min(4, width / 2, Math.abs(zero - end));
  const inner = up ? end + r : end - r;
  return `M${x},${zero}V${inner}Q${x},${end} ${x + r},${end}H${x + width - r}Q${x + width},${end} ${x + width},${inner}V${zero}Z`;
}

/** What comes in over the zero and what goes out under it, by months, with what there is left as a line. */
export const CashFlowChart: Component<{ months: readonly CashMonth[]; opening: number; today: string; budget: Budget; chosen: string | null; onChoose: (month: string) => void }> = (props) => {
  let plot!: HTMLDivElement;
  const [room, setRoom] = createSignal(600);
  onMount(() => {
    const fit = () => setRoom(plot.clientWidth);
    const observer = new ResizeObserver(fit);
    observer.observe(plot);
    onCleanup(() => observer.disconnect());
    fit();
  });
  const [at, setAt] = createSignal<number | null>(null);
  const [reached, setReached] = createSignal(0);
  const count = () => props.months.length;
  const slot = () => Math.min(90, Math.max(SLOT, room() / Math.max(1, count())));
  const bar = () => Math.min(BAR, slot() - 4);
  const width = () => slot() * count();

  const range = createMemo(() => {
    let [low, high] = [0, 0];
    for (const m of props.months) {
      low = Math.min(low, m.out, m.balance);
      high = Math.max(high, m.in, m.balance);
    }
    const step = niceStep(Math.max(high - low, 1) / 4);
    return { low: Math.floor(low / step) * step, high: Math.ceil(high / step) * step, step };
  });
  const ticks = () => {
    const { low, high, step } = range();
    return Array.from({ length: Math.round((high - low) / step) + 1 }, (_, i) => low + i * step);
  };
  const y = (value: number) => TOP + ((range().high - value) / (range().high - range().low || 1)) * (HEIGHT - TOP - BOTTOM);
  const middle = (i: number) => slot() * (i + 0.5);
  const line = () => props.months.map((m, i) => `${i ? 'L' : 'M'}${middle(i)},${y(m.balance)}`).join('');
  const todayAt = () => {
    const i = props.months.findIndex((m) => m.month === props.today.slice(0, 7));
    return i < 0 ? null : slot() * (i + Math.min(1, Number(props.today.slice(8, 10)) / 31));
  };
  const money = (value: number) => formatMoney(value, props.budget);
  const short = (value: number) => formatNumber(value, { notation: 'compact', maximumFractionDigits: 1 });
  const textOf = (m: CashMonth) => `${formatMonth(`${m.month}-01`)}: ${t('cost.cash.in')} ${money(m.in)} · ${t('cost.cash.out')} ${money(m.out)} · ${t('cost.cash.balance')} ${money(m.balance)}`;
  const read = () => props.months[at() ?? -1] ?? props.months.find((m) => m.month === props.chosen);
  /** Names of months, as many as fit. */
  const every = () => Math.max(1, Math.ceil(LABEL / slot()));

  const move = (event: KeyboardEvent & { currentTarget: SVGElement }, i: number) => {
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: count() - 1 }[event.key];
    if (event.key === 'Enter' || event.key === ' ') props.onChoose(props.months[i].month);
    else if (to === undefined) return;
    else event.currentTarget.parentElement!.querySelectorAll<SVGElement>('[data-slot]')[Math.max(0, Math.min(count() - 1, to))]?.focus();
    event.preventDefault();
    event.stopPropagation();
  };

  return (
    <figure class={styles.figure} aria-label={t('cost.cash.chart')} data-testid="cash-chart">
      <figcaption class={styles.caption}>
        <span class={styles.key}><i class={styles.in} />{t('cost.cash.in')}</span>
        <span class={styles.key}><i class={styles.out} />{t('cost.cash.out')}</span>
        <span class={styles.key}><i class={styles.balance} />{t('cost.cash.balance')}</span>
        <Show when={read()}>{(month) => <output class={styles.read} data-testid="cash-read">{textOf(month())}</output>}</Show>
      </figcaption>
      <div class={styles.body}>
        <svg class={styles.axis} width={76} height={HEIGHT} aria-hidden="true">
          <For each={ticks()}>{(tick) => <text x={72} y={y(tick) + 3} text-anchor="end">{short(tick)}</text>}</For>
        </svg>
        <div ref={plot} class={styles.plot}>
          <svg width={width()} height={HEIGHT}>
            <For each={ticks()}>{(tick) => <line x1={0} x2={width()} y1={y(tick)} y2={y(tick)} class={tick === 0 ? styles.zero : styles.grid} />}</For>
            <For each={props.months}>
              {(m, i) => (
                <>
                  <Show when={m.in > 0}>
                    <path d={column(middle(i()) - bar() / 2, y(0), y(m.in), bar())} class={styles.inBar} />
                  </Show>
                  <Show when={m.out < 0}>
                    <path d={column(middle(i()) - bar() / 2, y(0), y(m.out), bar())} class={styles.outBar} />
                  </Show>
                  <Show when={i() % every() === 0}>
                    <text x={slot() * i() + 2} y={HEIGHT - 5} class={styles.label}>{formatMonth(`${m.month}-01`)}</text>
                  </Show>
                </>
              )}
            </For>
            <path d={line()} class={styles.balanceLine} />
            <Show when={read()}>{(month) => <circle cx={middle(props.months.indexOf(month()))} cy={y(month().balance)} r={4} class={styles.dot} />}</Show>
            <Show when={todayAt() !== null}>
              <line x1={todayAt()!} x2={todayAt()!} y1={TOP} y2={HEIGHT - BOTTOM} class={styles.today}>
                <title>{t('cost.cash.today')}</title>
              </line>
            </Show>
            <For each={props.months}>
              {(m, i) => (
                <rect
                  x={slot() * i()}
                  y={0}
                  width={slot()}
                  height={HEIGHT - BOTTOM}
                  class={styles.slot}
                  data-slot={m.month}
                  role="button"
                  aria-pressed={props.chosen === m.month}
                  aria-label={textOf(m)}
                  tabindex={i() === Math.min(reached(), count() - 1) ? 0 : -1}
                  onMouseEnter={() => setAt(i())}
                  onMouseLeave={() => setAt(null)}
                  onFocus={() => (setReached(i()), setAt(i()))}
                  onBlur={() => setAt(null)}
                  onKeyDown={(event) => move(event, i())}
                  onClick={() => props.onChoose(m.month)}
                />
              )}
            </For>
          </svg>
        </div>
      </div>
    </figure>
  );
};
