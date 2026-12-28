import { PRODUCTION_MEASURES, type ProductionMeasure, type ScheduleStep, type StepProduction } from './types';

/** Days of work: 1 at least. Null, and then no duration changes, when something is missing. */
export function durationFromQuantity(p: StepProduction): number | null {
  const days = p.quantity / (p.rate_per_day * p.crews);
  if (!(p.quantity > 0 && p.rate_per_day > 0 && p.crews > 0) || !Number.isFinite(days)) return null;
  // 1.1 / 0.1 gives 11.000000000000002, which is not a twelfth day.
  return Math.max(1, Math.ceil(days - days * 1e-9));
}

/** `production` of a task whose duration was set by hand, to spread over it. */
export function productionAfterResize(
  production: StepProduction | undefined,
  durationDays: number
): Pick<ScheduleStep, 'production'> {
  if (!production) return {};
  const { manual_duration: _, ...rest } = production;
  const calculated = durationFromQuantity(production);
  const manual = calculated !== null && calculated !== durationDays;
  return { production: manual ? { ...rest, manual_duration: true } : rest };
}

/** What has started or takes no time keeps its duration, whatever the model says. */
export const keepsDuration = (step: Pick<ScheduleStep, 'duration_days' | 'actual_start'>): boolean =>
  Boolean(step.actual_start) || step.duration_days === 0;

/** What one element adds. A quantity that cannot be trusted is absent, never zero. */
export interface ElementMeasure {
  volume?: number;
  area?: number;
  length?: number;
  /** The volume is counted, but the file and the 3D shape do not agree on it. */
  doubtfulVolume?: boolean;
}

export interface MeasuredQuantity {
  value: number;
  /** Elements in `value`. */
  counted: number;
  /** Elements left out for having no usable quantity. */
  unusable: number;
  /** Elements counted with a quantity to check. */
  doubtful: number;
}

export type StepQuantities = Record<ProductionMeasure, MeasuredQuantity>;

/** Adds up the elements of a task. `linked` counts those with no measure at all too. */
export function tallyQuantities(linked: number, elements: readonly ElementMeasure[]): StepQuantities {
  const tally = (measure: Exclude<ProductionMeasure, 'count'>): MeasuredQuantity => {
    let value = 0;
    let counted = 0;
    let doubtful = 0;
    for (const element of elements) {
      const amount = element[measure];
      if (amount === undefined || !(amount > 0)) continue;
      value += amount;
      counted++;
      if (measure === 'volume' && element.doubtfulVolume) doubtful++;
    }
    return { value: Math.round(value * 1000) / 1000, counted, unusable: linked - counted, doubtful };
  };
  return {
    volume: tally('volume'),
    area: tally('area'),
    length: tally('length'),
    count: { value: linked, counted: linked, unusable: 0, doubtful: 0 }
  };
}

export interface MeasuredStep {
  /** `stepBindingKey` when it was measured: with other elements the quantities are not its own. */
  binding: string;
  quantities: StepQuantities;
}

/** Progress and result of measuring tasks in the model. */
export interface MeasureState {
  requestId: string;
  status: 'measuring' | 'done' | 'failed';
  /** Elements measured so far, and in all. */
  done: number;
  total: number;
  message?: string;
  steps: Record<string, MeasuredStep>;
}

export interface DurationReview {
  stepId: string;
  name: string;
  measure: ProductionMeasure;
  oldQuantity: number;
  newQuantity: number;
  oldDays: number;
  newDays: number;
  /** The current duration was written by hand. */
  manual: boolean;
  /**
   * `held`: it has started or is a milestone. `unmeasured`: no linked element has a usable
   * quantity, or its elements changed since. Only `change` can be applied.
   */
  status: 'change' | 'same' | 'held' | 'unmeasured';
  unusable: number;
  doubtful: number;
}

/** What each task with an output would become with the quantities just measured. */
export function reviewDurations(
  steps: readonly ScheduleStep[],
  measured: Readonly<Record<string, MeasuredStep>>,
  bindingOf: (step: ScheduleStep) => string
): DurationReview[] {
  return steps.flatMap((step): DurationReview[] => {
    const p = step.production;
    if (!p) return [];
    const found = Object.hasOwn(measured, step.id) ? measured[step.id] : undefined;
    const now = found?.binding === bindingOf(step) ? found.quantities[p.measure] : undefined;
    const newDays = now ? durationFromQuantity({ ...p, quantity: now.value }) : null;
    const base = {
      stepId: step.id,
      name: step.name,
      measure: p.measure,
      oldQuantity: p.quantity,
      oldDays: step.duration_days,
      manual: Boolean(p.manual_duration),
      unusable: now?.unusable ?? 0,
      doubtful: now?.doubtful ?? 0
    };
    if (!now || newDays === null) {
      return [{ ...base, newQuantity: p.quantity, newDays: step.duration_days, status: 'unmeasured' }];
    }
    const sameQuantity = now.value === p.quantity;
    const same = sameQuantity && (newDays === step.duration_days || base.manual || keepsDuration(step));
    const status = same ? 'same' : keepsDuration(step) ? 'held' : 'change';
    return [{ ...base, newQuantity: now.value, newDays, status }];
  });
}

export const isProductionMeasure = (raw: string): raw is ProductionMeasure =>
  PRODUCTION_MEASURES.includes(raw as ProductionMeasure);
