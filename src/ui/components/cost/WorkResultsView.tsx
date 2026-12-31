import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { budgetRows, findItem, firstExpanded, titleOf, type BudgetRow } from '../../../domain/cost/budgetRows';
import { marginOf } from '../../../domain/cost/itemCosts';
import type { WorkResult, WorkResults } from '../../../domain/cost/workResults';
import { t } from '../../i18n';
import { ChevronDown, ChevronRight } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney, formatShare } from './costFormat';
import { sourceText } from './costSources';
import { Figure, NumberField, signedMoney, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const GRID = { 'grid-template-columns': 'minmax(210px, 1fr) repeat(8, 104px) 62px', 'min-width': '1190px' };
const COLUMNS = ['planned', 'spent', 'done', 'overNow', 'final', 'overEnd', 'sale', 'profit'] as const;
/** Costs shown of an item: an own material may come in hundreds of invoices. */
const SOURCES = 200;

/** Each item and chapter: what it was going to cost, what it is costing and what it will leave. */
export const WorkResultsView: Component<{ on: Purchases; results: WorkResults; onSelect: (id: string) => void; onLoose: () => void }> = (props) => {
  const read = () => props.on.read();
  const budget = () => read().budget;
  const money = (value: number | null) => (value === null ? '–' : formatMoney(value, budget()));
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(firstExpanded(budget().root));
  const [query, setQuery] = createSignal('');
  const [onlySpent, setOnlySpent] = createSignal(false);
  const withCosts = createMemo(() => new Set(props.results.costs.keys()));
  const rows = createMemo(() => budgetRows(budget(), expanded(), query(), onlySpent() ? withCosts() : undefined));
  const whole = () => props.results.items.get('')!;
  const profitNow = () => props.results.charged.now - whole().spent;
  const profitEnd = () => props.results.charged.end - (whole().final ?? 0);
  const toggle = (id: string) =>
    setExpanded((now) => {
      const next = new Set(now);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const selected = createMemo(() => {
    const id = props.on.selectedId();
    return id ? findItem(budget().root, id) : null;
  });

  const Row: Component<{ row: BudgetRow }> = (row) => {
    const item = () => row.row.item;
    const result = (): WorkResult => props.results.items.get(item().id)!;
    const isChapter = () => item().chapter;
    const profit = () => (result().final === null || (isChapter() && result().missing > 0 && result().knownSale === 0) ? null : marginOf({ sale: result().knownSale, cost: result().final! }, budget()));
    const star = () => (isChapter() && result().missing > 0 ? ' *' : '');
    const text = (column: (typeof COLUMNS)[number]): string => {
      if (column === 'profit') return `${money(profit())}${star()}`;
      const value = result()[column];
      if (column === 'final') return `${money(value)}${result().written ? ' ✎' : star()}`;
      return (column === 'overNow' || column === 'overEnd') && value !== null ? signedMoney(value, read()) : money(value);
    };
    const isBad = (column: (typeof COLUMNS)[number]) => (column === 'profit' ? (profit() ?? 0) < 0 : (column === 'overNow' || column === 'overEnd') && (result()[column] ?? 0) > 0);
    return (
      <div role="listitem" class={`${styles.grid} ${styles.result}`} classList={{ [styles.chosen]: props.on.selectedId() === item().id }} style={GRID} data-testid="result-row" data-item-id={item().id}>
        <span class={styles.name} style={{ 'padding-left': `${row.row.depth * 14}px` }}>
          <Show when={item().children.length > 0} fallback={<span class={styles.noToggle} />}>
            <button type="button" class={styles.toggle} aria-expanded={row.row.expanded} aria-label={t('cost.results.toggle', { code: item().code })} onClick={() => toggle(item().id)}>
              <Show when={row.row.expanded} fallback={<ChevronRight size={12} />}>
                <ChevronDown size={12} />
              </Show>
            </button>
          </Show>
          <button type="button" class={styles.choose} aria-pressed={props.on.selectedId() === item().id} title={titleOf(budget(), item().concept)} onClick={() => props.onSelect(item().id)}>
            <strong>{item().code}</strong> {titleOf(budget(), item().concept)}
          </button>
        </span>
        <For each={COLUMNS}>
          {(column) => (
            <span class={orders.num} classList={{ [styles.bad]: isBad(column) }} data-column={column} title={column === 'final' && result().written ? t('cost.results.writtenTitle') : undefined}>
              {text(column)}
            </span>
          )}
        </For>
        <span class={orders.num}>{profit() === null ? '' : formatShare(profit()!, result().knownSale)}</span>
      </div>
    );
  };

  return (
    <>
      <div class={orders.bar}>
        <dl class={orders.totals}>
          <Figure label={t('cost.results.spent')} title={t('cost.results.spentTitle')} value={money(whole().spent)} testid="results-spent" />
          <Show when={props.results.certification !== null}>
            <Figure label={t('cost.results.chargedNow')} title={t('cost.results.chargedNowTitle', { number: props.results.certification! })} value={money(props.results.charged.now)} />
            <Figure label={t('cost.results.profitNow')} title={t('cost.results.profitNowTitle')} value={money(profitNow())} bad={profitNow() < 0} testid="results-profit-now" />
          </Show>
          <Figure label={t('cost.results.final')} title={t('cost.results.finalTitle')} value={`${money(whole().final)}${whole().missing > 0 ? ' *' : ''}`} testid="results-final" />
          <Show when={whole().overEnd !== null}>
            <Figure label={t('cost.results.overEnd')} title={t('cost.results.overEndTitle')} value={signedMoney(whole().overEnd!, read())} bad={whole().overEnd! > 0} testid="results-over" />
          </Show>
          <Figure label={t('cost.results.profitEnd')} title={t('cost.results.profitEndTitle')} value={`${money(profitEnd())} ${formatShare(profitEnd(), props.results.charged.end)}${whole().missing > 0 ? ' *' : ''}`} bad={profitEnd() < 0} testid="results-profit" />
        </dl>
      </div>
      <div class={orders.bar}>
        <input type="search" class="input" value={query()} placeholder={t('cost.results.search')} aria-label={t('cost.results.search')} data-testid="results-search" onInput={(event) => setQuery(event.currentTarget.value)} />
        <label class={edit.check}>
          <input type="checkbox" checked={onlySpent()} data-testid="results-only" onChange={(event) => setOnlySpent(event.currentTarget.checked)} />
          <span>{t('cost.results.onlySpent')}</span>
        </label>
        <Show when={props.results.unassigned.spent !== 0 || props.results.unassigned.left !== 0}>
          <button type="button" class="btn btn-ghost btn-xs" title={t('cost.results.unassignedTitle')} data-testid="results-unassigned" onClick={() => props.onLoose()}>
            {t('cost.results.unassigned', { spent: money(props.results.unassigned.spent), left: money(props.results.unassigned.left) })}
          </button>
        </Show>
      </div>
      <Notes results={props.results} missing={whole().missing} />
      <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.results.title')} data-testid="results-table">
        <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={GRID} aria-hidden="true">
          <span>{t('cost.colSummary')}</span>
          <For each={COLUMNS}>
            {(column) => (
              <span class={orders.num} title={t(`cost.results.colTitle.${column}`)}>
                {t(`cost.results.col.${column}`)}
              </span>
            )}
          </For>
          <span class={orders.num}>%</span>
        </div>
        <Show when={rows().length > 0} fallback={<p class={edit.hint}>{t('cost.noMatches')}</p>}>
          <LazyRows items={rows()} rowPx={28}>
            {(row) => <Row row={row} />}
          </LazyRows>
        </Show>
      </div>
      <Show when={selected()}>
        {(item) => {
          const result = () => props.results.items.get(item().id)!;
          const all = () => props.results.costs.get(item().id) ?? [];
          return (
            <section class={styles.sources} data-lazy-scroll aria-label={t('cost.results.of', { code: item().code })} data-testid="result-detail">
              <div class={orders.bar}>
                <strong>{item().code}</strong>
                <span>{titleOf(budget(), item().concept)}</span>
                <Show when={!item().chapter}>
                  <label class={orders.bar} title={t('cost.results.writeTitle')}>
                    <span>{t('cost.results.write')}</span>
                    <NumberField
                      on={props.on}
                      field="final"
                      label={t('cost.results.write')}
                      placeholder={result().final === null || result().written ? undefined : money(result().final)}
                      value={budget().extras?.finals?.[item().id] ?? null}
                      empty={null}
                      onWrite={(final) => props.on.run({ do: 'extras', rows: [['finals', item().id, final]] })}
                    />
                  </label>
                </Show>
                <Show when={result().stock !== 0}>
                  <span class={edit.hint}>{t('cost.results.stock', { amount: money(result().stock) })}</span>
                </Show>
              </div>
              <Show when={(budget().extras?.finals?.[item().id] ?? Infinity) < result().spent}>
                <p class={edit.problem}>{t('cost.results.writtenPast')}</p>
              </Show>
              <For each={all().slice(0, SOURCES)} fallback={<p class={edit.hint}>{t(item().chapter ? 'cost.results.noneOfChapter' : 'cost.results.noneOfItem')}</p>}>
                {(cost) => {
                  const text = () => sourceText(budget(), cost);
                  return (
                    <div class={styles.grid} style={{ 'grid-template-columns': 'minmax(160px, 1fr) minmax(160px, 1fr) 90px 110px' }} data-testid="result-source">
                      <span title={text().from}>{text().from}</span>
                      <span title={text().what}>{text().what}</span>
                      <span title={cost.shared ? t('cost.results.sharedTitle') : undefined}>{cost.shared ? t('cost.results.shared') : ''}</span>
                      <span class={orders.num}>{money(cost.amount)}</span>
                    </div>
                  );
                }}
              </For>
              <Show when={all().length > SOURCES}>
                <p class={edit.hint}>{t('cost.results.more', { count: all().length - SOURCES })}</p>
              </Show>
            </section>
          );
        }}
      </Show>
    </>
  );
};

/** What the figures do not know. */
const Notes: Component<{ results: WorkResults; missing: number }> = (props) => (
  <Show when={props.missing > 0 || props.results.unpriced > 0 || props.results.silent.length > 0 || props.results.certification === null}>
    <p class={edit.hint} data-testid="results-notes">
      {[
        ...(props.missing > 0 ? [t('cost.results.missing', { count: props.missing })] : []),
        ...(props.results.unpriced > 0 ? [t('cost.results.unpriced', { count: props.results.unpriced })] : []),
        ...(props.results.silent.length > 0 ? [t('cost.results.silent', { count: props.results.silent.length })] : []),
        ...(props.results.certification === null ? [t('cost.results.noCertification')] : [])
      ].join(' ')}
    </p>
  </Show>
);
