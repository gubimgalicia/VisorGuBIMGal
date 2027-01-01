import { createMemo, createSignal, Show, type Component } from 'solid-js';
import { extraOf, type ExtraRow } from '../../../domain/cost/budgetExtras';
import type { LooseCost, WorkResults } from '../../../domain/cost/workResults';
import { t } from '../../i18n';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { sourceText } from './costSources';
import { PayerField } from './PayerField';
import type { Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const GRID = { 'grid-template-columns': 'minmax(150px, 1fr) minmax(150px, 1fr) 100px 130px 260px', 'min-width': '830px' };
const keyOf = (l: LooseCost) => `${l.paper}/${l.key}/${l.line}`;

/** Materials and other lines that are no work of the budget: what each of them is for. */
export const LooseCostsView: Component<{ on: Purchases; results: WorkResults }> = (props) => {
  const budget = () => props.on.read().budget;
  const [all, setAll] = createSignal(true);
  const byKey = createMemo(() => new Map(props.results.loose.map((l) => [keyOf(l), l])));
  const isLost = (l: LooseCost) => l.to === null && l.among === 0;
  // By their names, so that a row stays, with the keyboard, when what it says changes.
  const keys = createMemo(() => [...byKey()].flatMap(([key, l]) => (all() || isLost(l) ? [key] : [])), [], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const assign = ({ paper, key, line }: LooseCost, to: string | null) => {
    if (paper === 'expenses') return;
    const one = extraOf(budget(), paper, key);
    if (!one) return;
    const lines = (one.lines as ReadonlyArray<{ id: string; to?: string }>).map((l) => {
      if (l.id !== line) return l;
      const { to: _, ...rest } = l;
      return to === null ? rest : { ...rest, to };
    });
    props.on.run({ do: 'extras', rows: [[paper, key, { ...one, lines }] as unknown as ExtraRow] });
  };
  return (
    <>
      <p class={edit.hint}>{t('cost.results.looseHint')}</p>
      <div class={orders.bar}>
        <label class={edit.check}>
          <input type="checkbox" checked={!all()} data-testid="loose-only" onChange={(event) => setAll(!event.currentTarget.checked)} />
          <span>{t('cost.results.looseOnly')}</span>
        </label>
      </div>
      <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.results.tabs.loose')} data-testid="loose-table">
        <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={GRID} aria-hidden="true">
          <span>{t('cost.results.from')}</span>
          <span>{t('cost.results.what')}</span>
          <span class={orders.num}>{t('cost.colAmount')}</span>
          <span>{t('cost.results.goes')}</span>
          <span>{t('cost.results.payer.label')}</span>
        </div>
        <Show when={keys().length > 0} fallback={<p class={edit.hint}>{t('cost.results.looseNone')}</p>}>
          <LazyRows items={keys()} rowPx={30}>
            {(key) => (
              <Show when={byKey().get(key)}>
                {(one) => {
                  const text = () => sourceText(budget(), one());
                  return (
                    <div role="listitem" class={styles.grid} style={GRID} data-testid="loose-row" data-key={key}>
                      <span title={text().from}>{text().from}</span>
                      <span title={text().what}>{text().what}</span>
                      <span class={orders.num}>{formatMoney(one().amount, budget())}</span>
                      <span classList={{ [styles.bad]: isLost(one()) }}>
                        {one().to !== null ? t('cost.results.assigned') : one().among > 0 ? t('cost.results.among', { count: one().among }) : t('cost.results.lost')}
                      </span>
                      <PayerField on={props.on} testid="loose-to" label={t('cost.results.payer.of', { what: text().what })} value={one().to} onWrite={(to) => assign(one(), to)} />
                    </div>
                  );
                }}
              </Show>
            )}
          </LazyRows>
        </Show>
      </div>
    </>
  );
};
