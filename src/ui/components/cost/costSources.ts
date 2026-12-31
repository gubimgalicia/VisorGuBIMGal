import { extraOf } from '../../../domain/cost/budgetExtras';
import { supplierName } from '../../../domain/cost/purchases';
import type { Budget } from '../../../domain/cost/types';
import type { CostSource } from '../../../domain/cost/workResults';
import { t } from '../../i18n';

/** Where a cost comes from, and what it is, as the user knows them. */
export function sourceText(budget: Budget, { paper, key, line, delivered }: CostSource): { from: string; what: string } {
  if (paper === 'expenses') {
    const one = extraOf(budget, 'expenses', key);
    return { from: one ? [t(`cost.expenses.kind.${one.kind}`), one.date].filter(Boolean).join(' · ') : '', what: one?.summary ?? '' };
  }
  const one = extraOf(budget, paper, key);
  const found = one?.lines.find((l) => l.id === line);
  const name = !one ? '' : 'days' in one ? t(`cost.contracts.one.${one.kind}`, { number: one.number }) : t('cost.invoices.one.received', { number: one.number || t('cost.checks.noNumber') });
  return {
    from: [name, one ? supplierName(budget, one.supplier) : '', delivered ? t('cost.results.delivered') : ''].filter(Boolean).join(' · '),
    what: [found?.code, found?.summary].filter(Boolean).join(' ')
  };
}
