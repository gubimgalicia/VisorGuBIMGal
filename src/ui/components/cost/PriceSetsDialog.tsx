import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import { isAdjustment } from '../../../domain/cost/editBudget';
import { conceptsInTree, MAX_PRICE_SETS, priceSetCount, priceTable, totalsBySet, withoutPriceAt, type PriceSet } from '../../../domain/cost/priceSets';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf, type Budget } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import dialogStyles from './Bc3ExportDialog.module.css';
import edit from './BudgetEdit.module.css';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney, parseAmount } from './costFormat';
import { Modal } from './EditDialogs';
import { numberText } from './editText';
import styles from './PriceSetsDialog.module.css';

/** The name of a price or, without one, its place. */
export const setName = (budget: Budget, index: number): string => budget.header.priceLabels[index] || t('cost.prices.unnamed', { number: index + 1 });

/** Those of now, as they are. */
const setsOf = (budget: Budget): PriceSet[] =>
  Array.from({ length: priceSetCount(budget) }, (_, from) => ({ from, name: budget.header.priceLabels[from] ?? '' }));

/** The prices of each concept: which one counts, how they are called, and all of them in a table. */
export const PriceSetsDialog: Component<{ store: BudgetPanelStore; read: ReadBudget; editing: boolean; canUndo: boolean; onClose: () => void }> = (props) => {
  let table!: HTMLDivElement;
  const [problem, setProblem] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal('');
  const [name, setName_] = createSignal('');
  const [percent, setPercent] = createSignal('');
  const [totals, setTotals] = createSignal<{ of: ReadBudget; list: BudgetAmounts[] } | null>(null);
  const budget = () => props.read.budget;
  const isBank = () => budget().kind === 'priceBank';
  const sets = createMemo(() => setsOf(budget()));
  const indexes = createMemo(() => sets().map((_, i) => i), [], { equals: (a, b) => a.length === b.length });

  // The prices are on screen first: with many zones and a big budget the totals take a while.
  createEffect(
    on(() => props.read, (read) => {
      if (read.budget.kind === 'priceBank') return;
      const timer = window.setTimeout(() => setTotals({ of: read, list: totalsBySet(read) }), 60);
      onCleanup(() => window.clearTimeout(timer));
    })
  );
  const total = (index: number) => (totals()?.of === props.read ? totals()!.list[index]?.pem : undefined);

  const run = (change: Parameters<BudgetPanelStore['edit']>[0]): boolean => {
    const refused = props.store.edit(change);
    setProblem(refused && t(`cost.edit.no.${refused}`));
    return refused === null;
  };
  const change = (next: PriceSet[]) => run({ do: 'price-sets', sets: next });
  const use = (index: number) => {
    const all = sets();
    // The button that was pressed goes to the first row with its price, and so does the keyboard.
    if (change([all[index], ...all.filter((_, i) => i !== index)])) queueMicrotask(() => table.closest('[role="dialog"]')?.querySelector<HTMLElement>('[data-set="0"] input')?.focus());
  };
  const rename = (index: number, input: HTMLInputElement) => {
    if (!change(sets().map((s, i) => (i === index ? { ...s, name: input.value } : s)))) input.value = budget().header.priceLabels[index] ?? '';
  };
  const add = () => {
    const text = percent().trim();
    const value = text === '' ? 0 : parseAmount(text.replace(/^\+/, '').replace(/%\s*$/, ''), getIntlLocale());
    if (value === null || value <= -100) return setProblem(t('cost.prices.badPercent', { text }));
    if (!name().trim()) return setProblem(t('cost.edit.no.badLabel'));
    if (sets().length >= MAX_PRICE_SETS) return setProblem(t('cost.prices.tooMany', { count: MAX_PRICE_SETS }));
    if (change([...sets(), { from: 0, name: name(), times: 1 + value / 100 }])) (setName_(''), setPercent(''));
  };

  const inTree = createMemo(() => conceptsInTree(budget().root));
  const price = createMemo(() => priceTable(budget(), props.read.amounts.basis));
  /** Its keys only, and the same list while it says the same: a price that changes must not take the keyboard away. */
  const rows = createMemo(
    () => {
      const words = searchable(query()).split(/\s+/).filter(Boolean);
      return Object.entries(budget().concepts).flatMap(([key, c]) => {
        if (c.chapter || /[%&]/.test(c.code) || (c.missing && c.breakdown.length === 0 && c.prices.length === 0)) return [];
        const text = searchable(`${c.code} ${c.summary}`);
        return words.every((w) => text.includes(w)) ? [key] : [];
      });
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) }
  );
  const write = (key: string, index: number, input: HTMLInputElement) => {
    const value = parseAmount(input.value, getIntlLocale());
    if (value === null) setProblem(t('cost.edit.notNumber', { text: input.value }));
    else run({ do: 'set-prices', prices: [[key, index, value]] });
    input.value = numberText(price()(key, index));
  };
  /** Up and down, as in a spreadsheet. */
  const onKeyDown = (event: KeyboardEvent) => {
    const input = event.target as HTMLElement;
    const index = input.dataset.price;
    const step = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' || event.key === 'Enter' ? 1 : 0;
    if (index === undefined || step === 0) return;
    event.preventDefault();
    const cells = [...table.querySelectorAll<HTMLInputElement>(`input[data-price="${index}"]`)];
    const next = cells[cells.indexOf(input as HTMLInputElement) + step];
    // What was typed is written on leaving it.
    if (next) (next.focus(), next.select());
    else input.blur();
  };
  const columns = () => ({ 'grid-template-columns': `100px minmax(140px, 1fr) 44px repeat(${sets().length}, 104px)`, 'min-width': `${330 + sets().length * 112}px` });
  const unit = (key: string) => {
    const decimals = inTree().has(key) ? budget().decimals.itemPrice : budget().decimals.simplePrice;
    return (value: number) => formatMoney(value, budget(), Math.abs(decimals));
  };

  return (
    <Modal
      title={t('cost.prices.title')}
      testid="budget-prices-dialog"
      wide
      onClose={props.onClose}
      footer={
        <>
          <Show when={props.editing}>
            <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-prices-undo" disabled={!props.canUndo} onClick={() => (setProblem(null), props.store.undoEdit())}>
              {t('cost.edit.undo')}
            </button>
          </Show>
          <button type="button" class="btn btn-primary btn-sm" data-autofocus={props.editing ? undefined : true} data-testid="budget-prices-close" onClick={() => props.onClose()}>
            {t('common.close')}
          </button>
        </>
      }
    >
      <p class={edit.said}>{t(props.editing ? 'cost.prices.hint' : 'cost.prices.onlyLook')}</p>
      <Show when={budget().otherCurrencies}>
        <p class={edit.problem} data-testid="budget-prices-currencies">
          {t('cost.prices.currencies', { codes: (budget().otherCurrencies!.match(/[A-Za-z]{3}/g) ?? []).join(', ') })}
        </p>
      </Show>
      <div role="list" class={styles.sets}>
        <For each={indexes()}>
          {(index) => (
            <div role="listitem" class={styles.set} data-testid="budget-price-set" data-set={index}>
              <Show when={props.editing} fallback={<span>{setName(budget(), index)}</span>}>
                <input
                  type="text"
                  class="input"
                  aria-label={t('cost.prices.nameOf', { number: index + 1 })}
                  placeholder={t('cost.prices.unnamed', { number: index + 1 })}
                  value={budget().header.priceLabels[index] ?? ''}
                  onChange={(event) => rename(index, event.currentTarget)}
                />
              </Show>
              <span class={styles.total} data-testid="budget-price-set-total">
                <Show when={!isBank()}>
                  {total(index) === undefined ? '…' : formatMoney(total(index)!, budget())}
                  <Show when={index > 0 && total(index) !== undefined}>
                    {' '}
                    <small>
                      ({total(index)! >= total(0)! ? '+' : ''}
                      {formatMoney(total(index)! - total(0)!, budget())})
                    </small>
                  </Show>
                </Show>
                <Show when={index > 0 && withoutPriceAt(budget(), index) > 0}>
                  <strong class={styles.lacks}> {t('cost.prices.lacks', { count: withoutPriceAt(budget(), index) })}</strong>
                </Show>
              </span>
              <Show when={index === 0} fallback={
                <button type="button" class="btn btn-secondary btn-xs" disabled={!props.editing} aria-label={t('cost.prices.useOf', { name: setName(budget(), index) })} data-testid="budget-price-set-use" onClick={() => use(index)}>
                  {t('cost.prices.use')}
                </button>
              }>
                <strong class={styles.valid}>{t('cost.prices.valid')}</strong>
              </Show>
              <button
                type="button"
                class="btn btn-ghost btn-xs"
                disabled={!props.editing || sets().length < 2}
                title={t('cost.prices.removeOf', { name: setName(budget(), index) })}
                aria-label={t('cost.prices.removeOf', { name: setName(budget(), index) })}
                data-testid="budget-price-set-remove"
                onClick={() => change(sets().filter((_, i) => i !== index))}
              >
                <Trash2 size={12} />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={props.editing}>
        <div class={styles.add}>
          <label class={dialogStyles.field}>
            <span class={dialogStyles.label}>{t('cost.prices.newName')}</span>
            <input type="text" class="input" data-autofocus data-testid="budget-price-new-name" value={name()} onInput={(event) => setName_(event.currentTarget.value)} on:keydown={(event) => event.key === 'Enter' && add()} />
          </label>
          <label class={dialogStyles.field}>
            <span class={dialogStyles.label}>{t('cost.prices.newPercent', { name: setName(budget(), 0) })}</span>
            <input type="text" inputmode="decimal" class="input" placeholder="0" data-testid="budget-price-new-percent" value={percent()} onInput={(event) => setPercent(event.currentTarget.value)} on:keydown={(event) => event.key === 'Enter' && add()} />
          </label>
          <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-price-add" onClick={add}>
            <Plus size={12} />
            <span>{t('cost.prices.add')}</span>
          </button>
        </div>
      </Show>
      <p role="alert" class={edit.problem} data-testid="budget-prices-problem">
        {problem()}
      </p>
      <input type="search" class="input" placeholder={t('cost.search')} aria-label={t('cost.search')} data-testid="budget-prices-search" onInput={(event) => setQuery(event.currentTarget.value)} />
      <div ref={table} class={styles.table} data-lazy-scroll data-testid="budget-prices-table" on:keydown={onKeyDown}>
        <div class={`${styles.row} ${styles.head}`} style={columns()} aria-hidden="true">
          <span>{t('cost.colCode')}</span>
          <span>{t('cost.colSummary')}</span>
          <span>{t('cost.colUnit')}</span>
          <For each={indexes()}>{(index) => <span class={styles.num} title={setName(budget(), index)}>{setName(budget(), index)}</span>}</For>
        </div>
        <Show when={rows().length > 0} fallback={<p class={edit.hint}>{t('cost.noMatches')}</p>}>
          <LazyRows items={rows()} rowPx={26}>
            {(key) => (
              <div role="listitem" class={styles.row} style={columns()} data-concept={key}>
                <span title={conceptOf(budget(), key)?.code}>{conceptOf(budget(), key)?.code}</span>
                <span title={titleOf(budget(), key)}>{titleOf(budget(), key)}</span>
                <span>{conceptOf(budget(), key)?.unit}</span>
                <For each={indexes()}>
                  {(index) => (
                    <Show
                      when={props.editing && !conceptOf(budget(), key)?.breakdown.length}
                      fallback={
                        <span class={styles.num} title={conceptOf(budget(), key)?.breakdown.some((l) => !isAdjustment(l)) ? t('cost.prices.fromBreakdown') : undefined}>
                          {unit(key)(price()(key, index))}
                        </span>
                      }
                    >
                      <input
                        type="text"
                        inputmode="decimal"
                        class={`input ${styles.price}`}
                        data-price={index}
                        aria-label={`${conceptOf(budget(), key)?.code}, ${setName(budget(), index)}`}
                        value={numberText(price()(key, index))}
                        onChange={(event) => write(key, index, event.currentTarget)}
                      />
                    </Show>
                  )}
                </For>
              </div>
            )}
          </LazyRows>
        </Show>
      </div>
      <p class={edit.hint}>{t('cost.prices.tableHint')}</p>
    </Modal>
  );
};
