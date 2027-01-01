import { createEffect, createMemo, createSignal, For, Index, on, onCleanup, Show, type Component } from 'solid-js';
import { findItem, searchable, titleOf } from '../../../domain/cost/budgetRows';
import { applyingOrder, lineOf, nextOrder, ordersOf, ordersTotals, tryOrder, type LineCheck, type LineProblem, type OrdersTotals } from '../../../domain/cost/changeOrders';
import { compareBudgets } from '../../../domain/cost/compareBudgets';
import { leavesOf } from '../../../domain/cost/costLinks';
import { ORDER_STATUSES, type ChangeOrder, type OrderLine, type OrderStatus } from '../../../domain/cost/orderData';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { BudgetItem } from '../../../domain/cost/types';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { getIntlLocale, t } from '../../i18n';
import { Check, Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import type { BudgetPanelStore } from './budgetBridge';
import styles from './ChangeOrdersPanel.module.css';
import { formatMoney, formatQuantity, parseAmount } from './costFormat';
import { numberText } from './editText';

/** With so many, what each order changes is only looked for when somebody asks. */
const MANY_ITEMS = 5000;
const FOUND = 8;

const problemText = (problem: LineProblem): string => (problem === 'gone' || problem === 'percent' ? t(`cost.orders.${problem}`) : t(`cost.edit.no.${problem}`));

/** The change orders of the budget: their list, the lines of one, and what they do to the total. */
export const ChangeOrdersPanel: Component<{ store: BudgetPanelStore; read: ReadBudget; selectedId: string | null; canUndo: boolean }> = (props) => {
  let list!: HTMLDivElement;
  const [chosen, setChosen] = createSignal<string | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [totals, setTotals] = createSignal<{ of: ReadBudget; all: OrdersTotals } | null>(null);
  const budget = () => props.read.budget;
  const money = (value: number) => formatMoney(value, budget());
  const signed = (value: number) => `${value > 0 ? '+' : ''}${money(value)}`;
  const orders = createMemo(() => new Map(ordersOf(budget())));
  const keys = createMemo(() => [...orders().keys()], [], { equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) });
  /** One is always open, when there is any. */
  const key = createMemo(() => (orders().has(chosen() ?? '') ? chosen() : (keys().at(-1) ?? null)));

  // The orders are on screen first: each one is tried on the whole budget.
  createEffect(
    on(() => props.read, (read) => {
      const timer = window.setTimeout(() => setTotals({ of: read, all: ordersTotals(read) }), 60);
      onCleanup(() => window.clearTimeout(timer));
    })
  );
  const known = () => (totals()?.of === props.read ? totals()!.all : null);

  const run = (change: Parameters<BudgetPanelStore['edit']>[0]): boolean => {
    const refused = props.store.edit(change);
    setProblem(refused && t(`cost.edit.no.${refused}`));
    return refused === null;
  };
  const put = (at: string, order: ChangeOrder | null) => run({ do: 'extras', rows: [['orders', at, order]] });
  const create = () => {
    const next = nextOrder(budget());
    if (!put(next.key, { number: next.number, title: '', date: todayIsoUtc(), status: 'draft', note: '', lines: [] })) return;
    setChosen(next.key);
    queueMicrotask(() => list.parentElement?.querySelector<HTMLElement>('[data-testid="budget-order-title"]')?.focus());
  };

  return (
    <div class={styles.wrap} data-testid="budget-orders">
      <div class={styles.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="budget-order-new" onClick={create}>
          <Plus size={12} />
          <span>{t('cost.orders.create')}</span>
        </button>
        <dl class={styles.totals}>
          <Figure label={t('cost.orders.now')} title={t('cost.orders.nowTitle', { applied: signed(known()?.applied ?? 0) })} testid="budget-orders-now" value={money(props.read.amounts.pem)} />
          <Figure label={t('cost.orders.withApproved')} testid="budget-orders-approved" value={known() ? money(known()!.approved) : '…'} />
          <Figure label={t('cost.orders.withPending')} title={t('cost.orders.pendingTitle')} testid="budget-orders-pending" value={known() ? money(known()!.pending) : '…'} />
        </dl>
        <button type="button" class={`btn btn-secondary btn-xs ${styles.undo}`} data-testid="budget-orders-undo" disabled={!props.canUndo} onClick={() => (setProblem(null), props.store.undoEdit())}>
          {t('cost.edit.undo')}
        </button>
      </div>
      <Show when={(known()?.unfit ?? 0) > 0}>
        <p class={edit.problem} data-testid="budget-orders-unfit">
          {t('cost.orders.unfit', { count: known()!.unfit })}
        </p>
      </Show>
      <p role="alert" class={edit.problem} data-testid="budget-orders-problem">
        {problem()}
      </p>
      <div ref={list} class={styles.list} role="list" aria-label={t('cost.orders.title')}>
        <Show when={keys().length > 0} fallback={<p class={edit.hint}>{t('cost.orders.none')}</p>}>
          <For each={keys()}>
            {(at) => {
              const order = () => orders().get(at)!;
              const effect = () => (order().applied ? order().applied!.now - order().applied!.before : known()?.each.get(at)?.pem);
              return (
                <div role="listitem">
                  <button type="button" class={styles.order} aria-pressed={key() === at} data-testid="budget-order" data-order={at} onClick={() => setChosen(at)}>
                    <span>{order().number}</span>
                    <span title={order().title}>{order().title || t('cost.orders.untitled')}</span>
                    <span>{order().date}</span>
                    <span class={styles[order().applied ? 'applied' : order().status]}>{t(order().applied ? 'cost.orders.applied' : `cost.orders.status.${order().status}`)}</span>
                    <span class={styles.num}>{effect() === undefined ? '…' : signed(effect()!)}</span>
                  </button>
                </div>
              );
            }}
          </For>
        </Show>
      </div>
      {/* Another order is another form. */}
      <Show when={key()} keyed>
        {(at) => (
          <Show when={orders().get(at)}>
            {(order) => (
              <OrderForm
                read={props.read}
                at={at}
                order={order()}
                selectedId={props.selectedId}
                onSay={setProblem}
                onChange={(next) => put(at, next)}
                onApply={(note) => {
                  const change = applyingOrder(props.read, at, order(), todayIsoUtc(), note);
                  if (change) run(change);
                }}
              />
            )}
          </Show>
        )}
      </Show>
    </div>
  );
};

const OrderForm: Component<{
  read: ReadBudget;
  at: string;
  order: ChangeOrder;
  /** The item that is selected in the budget. */
  selectedId: string | null;
  onSay: (text: string | null) => void;
  onChange: (order: ChangeOrder | null) => boolean;
  onApply: (note: string) => void;
}> = (props) => {
  const budget = () => props.read.budget;
  const locked = () => props.order.applied !== undefined;
  const [query, setQuery] = createSignal('');
  const [chapter, setChapter] = createSignal('');
  const leaves = createMemo(() => leavesOf(budget().root).filter((item) => !props.read.amounts.percentItems.has(item.id)));
  const [shown, setShown] = createSignal(leaves().length < MANY_ITEMS);
  const trial = createMemo(() => (locked() ? null : tryOrder(props.read, props.order)));
  const difference = () => trial()!.after.amounts.pem - props.read.amounts.pem;
  const money = (value: number) => formatMoney(value, budget());
  const signed = (value: number) => `${value > 0 ? '+' : ''}${money(value)}`;
  /** What the items were and what they would be. A new price reaches items that no line names. */
  const changes = createMemo(() => (shown() && trial() && trial()!.after !== props.read ? compareBudgets(props.read, trial()!.after).items.filter((d) => d.changes.money || d.status === 'added') : []));

  const chapters = createMemo(() => {
    const all: Array<{ id: string; text: string }> = [];
    const visit = (item: BudgetItem) => {
      if (!item.chapter) return;
      if (item.id) all.push({ id: item.id, text: `${item.code} ${titleOf(budget(), item.concept)}` });
      item.children.forEach(visit);
    };
    visit(budget().root);
    return all;
  });
  const found = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const some: ReturnType<typeof leaves> = [];
    for (const item of leaves()) {
      const text = searchable(`${item.code} ${titleOf(budget(), item.concept)}`);
      if (words.every((w) => text.includes(w)) && some.push(item) === FOUND) break;
    }
    return some;
  });
  const selected = () => (props.selectedId === null ? null : (leaves().find((item) => item.id === props.selectedId) ?? null));

  const change = (fields: Partial<ChangeOrder>) => props.onChange({ ...props.order, ...fields });
  const setLine = (at: number, fields: Partial<OrderLine>) => change({ lines: props.order.lines.map((l, i) => (i === at ? ({ ...l, ...fields } as OrderLine) : l)) });
  const add = (line: OrderLine) => {
    if (change({ lines: [...props.order.lines, line] })) queueMicrotask(() => table.querySelector<HTMLElement>(`[data-line="${props.order.lines.length - 1}"] [data-field="quantity"]`)?.focus());
  };
  const addItem = (item: NonNullable<ReturnType<typeof selected>>) => (setQuery(''), add(lineOf(budget(), item)));
  /** `empty`: what nothing written means. */
  const number = (input: HTMLInputElement, now: number | null, empty: number | null, then: (value: number | null) => void) => {
    const text = input.value.trim();
    const value = text === '' ? empty : parseAmount(text.replace(/^\+/, ''), getIntlLocale());
    if (value === null && text !== '') {
      props.onSay(t('cost.edit.notNumber', { text }));
      input.value = now === null ? '' : numberText(now);
    } else if (value !== now) then(value);
    else input.value = now === null ? '' : numberText(now);
  };
  let table!: HTMLDivElement;
  const noteText = () => [t('cost.orders.lineNote', { number: props.order.number }), props.order.title].filter(Boolean).join(': ');

  return (
    <section class={styles.form} data-lazy-scroll aria-label={t('cost.orders.one', { number: props.order.number })} data-testid="budget-order-form">
      <div class={styles.fields}>
        <label>
          <span>{t('cost.orders.number')}</span>
          <input type="text" class="input" disabled={locked()} data-testid="budget-order-number" value={props.order.number} onChange={(event) => change({ number: event.currentTarget.value.trim() })} />
        </label>
        <label>
          <span>{t('cost.orders.name')}</span>
          <input type="text" class="input" disabled={locked()} data-testid="budget-order-title" value={props.order.title} onChange={(event) => change({ title: event.currentTarget.value.trim() })} />
        </label>
        <label>
          <span>{t('cost.orders.date')}</span>
          <input type="date" class="input" disabled={locked()} value={props.order.date} onChange={(event) => change({ date: event.currentTarget.value })} />
        </label>
        <label>
          <span>{t('cost.orders.state')}</span>
          <select class="select" disabled={locked()} data-testid="budget-order-status" value={props.order.status} onChange={(event) => change({ status: event.currentTarget.value as OrderStatus })}>
            <For each={ORDER_STATUSES}>{(status) => <option value={status}>{t(`cost.orders.status.${status}`)}</option>}</For>
          </select>
        </label>
        <label class={styles.whole}>
          <span>{t('cost.orders.note')}</span>
          <textarea class="input" rows={2} data-testid="budget-order-note" value={props.order.note} onChange={(event) => change({ note: event.currentTarget.value })} />
        </label>
      </div>

      <div ref={table} class={styles.lines} role="list" aria-label={t('cost.orders.lines')}>
        <div class={`${styles.line} ${styles.head}`} aria-hidden="true">
          <span>{t('cost.colCode')}</span>
          <span>{t('cost.colSummary')}</span>
          <span>{t('cost.colUnit')}</span>
          <span class={styles.num}>{t('cost.colQuantity')}</span>
          <span class={styles.num}>{t('cost.orders.more')}</span>
          <span class={styles.num}>{t('cost.colPrice')}</span>
          <span class={styles.num}>{t('cost.orders.newPrice')}</span>
          <span />
        </div>
        <Show when={props.order.lines.length > 0} fallback={<p class={edit.hint}>{t('cost.orders.noLines')}</p>}>
          <Index each={props.order.lines}>
            {(line, i) => {
              const item = () => {
                const l = line();
                return l.kind === 'item' && l.item !== null ? findItem(budget().root, l.item) : null;
              };
              const check = (): LineCheck | undefined => trial()?.lines[i];
              const isNew = () => line().kind === 'new';
              const typed = () => isNew() && !locked();
              return (
                <div role="listitem" data-line={i} data-testid="budget-order-line">
                  <div class={styles.line}>
                    <LineText typed={typed()} label={t('cost.colCode')} placeholder={t('cost.orders.autoCode')} value={line().code} onWrite={(code) => setLine(i, { code })} />
                    <LineText typed={typed()} label={t('cost.colSummary')} value={line().summary} onWrite={(summary) => setLine(i, { summary })} />
                    <LineText typed={typed()} label={t('cost.colUnit')} value={line().unit} onWrite={(unit) => setLine(i, { unit })} />
                    <span class={styles.num}>{item() ? formatQuantity(item()!.quantity, budget()) : ''}</span>
                    <input
                      type="text"
                      inputmode="decimal"
                      class={`input ${styles.num}`}
                      disabled={locked()}
                      data-field="quantity"
                      aria-label={t('cost.orders.moreOf', { code: line().code })}
                      value={numberText(line().quantity)}
                      onChange={(event) => number(event.currentTarget, line().quantity, 0, (quantity) => setLine(i, { quantity: quantity! }))}
                    />
                    <span class={styles.num}>{item() ? money(props.read.amounts.items.get(item()!.id)?.price ?? 0) : ''}</span>
                    <input
                      type="text"
                      inputmode="decimal"
                      class={`input ${styles.num}`}
                      disabled={locked()}
                      data-field="price"
                      placeholder={isNew() ? undefined : t('cost.orders.samePrice')}
                      aria-label={t('cost.orders.priceOf', { code: line().code })}
                      value={line().price === null ? '' : numberText(line().price!)}
                      onChange={(event) => number(event.currentTarget, line().price, isNew() ? 0 : null, (price) => setLine(i, { price } as Partial<OrderLine>))}
                    />
                    <button type="button" class="btn btn-ghost btn-xs" disabled={locked()} title={t('cost.orders.removeLine')} aria-label={t('cost.orders.removeLine')} onClick={() => change({ lines: props.order.lines.filter((_, n) => n !== i) })}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <Show when={check()?.problem}>{(why) => <p class={edit.problem} data-testid="budget-order-line-problem">{problemText(why())}</p>}</Show>
                  <Show when={check()?.below}>
                    <p class={edit.problem}>{t('cost.orders.below')}</p>
                  </Show>
                  <Show when={check()?.shared}>{(count) => <p class={edit.problem}>{t('cost.orders.shared', { count: count() })}</p>}</Show>
                </div>
              );
            }}
          </Index>
        </Show>
      </div>

      <Show when={!locked()}>
        <div class={styles.bar}>
          <Show when={selected()}>
            {(item) => (
              <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-order-add-selected" title={titleOf(budget(), item().concept)} onClick={() => addItem(item())}>
                <Plus size={12} />
                <span>{t('cost.orders.addSelected', { code: item().code })}</span>
              </button>
            )}
          </Show>
          <input type="search" class="input" value={query()} placeholder={t('cost.orders.search')} aria-label={t('cost.orders.search')} data-testid="budget-order-search" onInput={(event) => setQuery(event.currentTarget.value)} />
          <select class="select" aria-label={t('cost.orders.chapter')} data-testid="budget-order-chapter" value={chapter()} onChange={(event) => setChapter(event.currentTarget.value)}>
            <option value="">{t('cost.orders.chapter')}</option>
            <For each={chapters()}>{(c) => <option value={c.id}>{c.text}</option>}</For>
          </select>
          <button type="button" class="btn btn-secondary btn-xs" disabled={chapter() === ''} data-testid="budget-order-add-new" onClick={() => add({ kind: 'new', chapter: chapter(), code: '', unit: 'ud', summary: '', quantity: 0, price: 0 })}>
            <Plus size={12} />
            <span>{t('cost.orders.addNew')}</span>
          </button>
        </div>
        <Show when={query().trim() !== ''}>
          <div class={styles.found}>
            <For each={found()} fallback={<p class={edit.hint}>{t('cost.noMatches')}</p>}>
              {(item) => (
                <button type="button" class="btn btn-ghost btn-xs" data-testid="budget-order-found" title={item.id} onClick={() => addItem(item)}>
                  {item.code} {titleOf(budget(), item.concept)}
                </button>
              )}
            </For>
          </div>
        </Show>
      </Show>

      <Show
        when={props.order.applied}
        fallback={
          <div class={styles.bar}>
            <strong class={styles.effect} role="status" data-testid="budget-order-effect">
              {t('cost.orders.effect', { before: money(props.read.amounts.pem), now: money(trial()!.after.amounts.pem), delta: signed(difference()) })}
            </strong>
            <button type="button" class="btn btn-primary btn-xs" data-testid="budget-order-apply" disabled={props.order.status !== 'approved' || !trial()!.fits} title={t('cost.orders.applyTitle')} onClick={() => props.onApply(noteText())}>
              <Check size={12} />
              <span>{t('cost.orders.apply')}</span>
            </button>
            <button type="button" class="btn btn-ghost btn-xs" data-testid="budget-order-remove" onClick={() => props.onChange(null)}>
              <Trash2 size={12} />
              <span>{t('cost.orders.remove')}</span>
            </button>
            <button type="button" class="btn btn-ghost btn-xs" aria-expanded={shown()} onClick={() => setShown(!shown())}>
              {t('cost.orders.what')}
            </button>
          </div>
        }
      >
        {(applied) => (
          <p class={edit.said} data-testid="budget-order-applied">
            {t('cost.orders.appliedOn', { date: applied().date, before: money(applied().before), now: money(applied().now), delta: signed(applied().now - applied().before) })}
          </p>
        )}
      </Show>
      <Show when={!locked() && props.order.status !== 'approved'}>
        <p class={edit.hint}>{t('cost.orders.mustBeApproved')}</p>
      </Show>
      <Show when={shown() && changes().length > 0}>
        <div class={styles.changes} role="list" aria-label={t('cost.orders.what')} data-testid="budget-order-changes">
          <div class={`${styles.diff} ${styles.head}`} aria-hidden="true">
            <span>{t('cost.colCode')}</span>
            <span>{t('cost.colSummary')}</span>
            <span class={styles.num}>{t('cost.colQuantity')}</span>
            <span class={styles.num}>{t('cost.colPrice')}</span>
            <span class={styles.num}>{t('cost.colAmount')}</span>
          </div>
          <LazyRows items={changes()} rowPx={26}>
            {(d) => {
              const pair = (was: string, now: string) => (d.status === 'added' ? now : was === now ? was : `${was} → ${now}`);
              return (
                <div role="listitem" class={styles.diff}>
                  <span title={d.code}>{d.otherCode ?? d.code}</span>
                  <span title={d.otherSummary}>{d.otherSummary || d.summary}</span>
                  <span class={styles.num}>{pair(formatQuantity(d.baseQuantity, budget()), formatQuantity(d.otherQuantity, budget()))}</span>
                  <span class={styles.num}>{pair(money(d.basePrice), money(d.otherPrice))}</span>
                  <span class={styles.num}>{signed(d.deltaAmount)}</span>
                </div>
              );
            }}
          </LazyRows>
        </div>
      </Show>
    </section>
  );
};

const Figure: Component<{ label: string; value: string; testid: string; title?: string }> = (props) => (
  <div title={props.title}>
    <dt>{props.label}</dt>
    <dd data-testid={props.testid}>{props.value}</dd>
  </div>
);

/** What a new item is called. What is in the budget is called as it is there. */
const LineText: Component<{ typed: boolean; label: string; placeholder?: string; value: string; onWrite: (text: string) => void }> = (props) => (
  <Show when={props.typed} fallback={<span title={props.value}>{props.value}</span>}>
    <input type="text" class="input" aria-label={props.label} placeholder={props.placeholder} value={props.value} onChange={(event) => props.onWrite(event.currentTarget.value.trim())} />
  </Show>
);
