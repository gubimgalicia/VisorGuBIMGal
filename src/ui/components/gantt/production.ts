import type { MeasuredQuantity } from '../../../domain/schedule4d/quantityDuration';
import type { ProductionMeasure } from '../../../domain/schedule4d/types';
import { formatNumber, t } from '../../i18n';

export function measureLabel(measure: ProductionMeasure): string {
  switch (measure) {
    case 'volume':
      return t('gantt.production.volume');
    case 'area':
      return t('gantt.production.area');
    case 'length':
      return t('gantt.production.length');
    case 'count':
      return t('gantt.production.count');
  }
}

export function measureUnit(measure: ProductionMeasure): string {
  switch (measure) {
    case 'volume':
      return 'm³';
    case 'area':
      return 'm²';
    case 'length':
      return 'm';
    case 'count':
      return t('gantt.production.units');
  }
}

export const quantityText = (value: number, measure: ProductionMeasure): string =>
  `${formatNumber(value, { maximumFractionDigits: 3 })} ${measureUnit(measure)}`;

/** What to know before trusting a quantity: the elements left out, and those to check. */
export function quantityWarnings(q: Pick<MeasuredQuantity, 'unusable' | 'doubtful'>): string[] {
  return [
    ...(q.unusable > 0 ? [t('gantt.production.unusable', { count: q.unusable })] : []),
    ...(q.doubtful > 0 ? [t('gantt.production.doubtful', { count: q.doubtful })] : [])
  ];
}

let requests = 0;
/** Unique among both planners, the one in the viewer and the one in its own window. */
export const newMeasureId = (): string => `${Date.now()}-${Math.random().toString(36).slice(2)}-${++requests}`;
