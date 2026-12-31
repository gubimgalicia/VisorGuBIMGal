import { createEffect, createMemo, createSignal, on, Show, type Component } from 'solid-js';
import type { BreakdownAmount } from '../../../domain/cost/amounts';
import { titleOf } from '../../../domain/cost/budgetRows';
import { cleanCode, usesOf } from '../../../domain/cost/editBudget';
import { conceptOf, type BreakdownLine, type Budget } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import { ArrowDown, ArrowUp, Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import styles from './BudgetPanel.module.css';
import { formatPlain, parseAmount } from './costFormat';
import { createEditGrid, GridCell, type EditGrid } from './editGrid';
import { numberText } from './editText';
import type { BudgetEditor } from './tableEditing';

type Column = 'code' | 'unit' | 'summary' | 'yield' | 'price';
const COLUMNS: readonly Column[] = ['code', 'unit', 'summary', 'yield', 'price'];
const LABELS = { code: 'cost.colCode', unit: 'cost.colUnit', summary: 'cost.colSummary', yield: 'cost.colYield', price: 'cost.colPrice' } as const;
const PERCENT = /[%&]/;

/** What a price is made of. The empty row at the end is the next one: a code that is not in the budget yet is a new concept. */
export const BreakdownEditor: Component<{
  concept: string;
  parts: readonly BreakdownAmount[];
  budget: Budget;
  editor: BudgetEditor;
  /** With the decimals of the parts of a price. */
  money: (value: number) => string;
}> = (props) => {
  let table: HTMLDivElement | undefined;
  const [row, setRow] = createSignal(0);
  const [note, setNote] = createSignal<string | null>(null);
  const concept = createMemo(() => props.concept);
  createEffect(on(concept, () => (setRow(0), setNote(null)), { defer: true }));
  const lines = (): readonly BreakdownLine[] => conceptOf(props.budget, props.concept)?.breakdown ?? [];
  const rows = createMemo(() => [...props.parts.map((part, at) => ({ part: part as BreakdownAmount | null, at })), { part: null, at: props.parts.length }]);
  const partOf = (at: number) => props.parts[at];
  const put = (next: readonly BreakdownLine[], created?: Parameters<typeof newConcept>): boolean => {
    setNote(null);
    return props.editor.run({ do: 'breakdown', key: props.concept, lines: next, ...(created ? { created: [newConcept(...created)] } : {}) });
  };
  const newConcept = (code: string) => ({ code, unit: PERCENT.test(code) ? '%' : 'ud', summary: '', prices: [0], breakdown: [] });

  const grid = createEditGrid<Column>({
    columns: COLUMNS,
    rows: () => rows().length,
    row,
    element: () => table,
    onRow: (next) => setRow(next),
    text(at, column) {
      const part = partOf(at);
      if (!part) return column === 'code' && at === props.parts.length ? '' : null;
      const { code } = part.line;
      const known = conceptOf(props.budget, code);
      switch (column) {
        case 'code':
          return code;
        case 'unit':
          return known ? known.unit : null;
        case 'summary':
          return known ? known.summary : null;
        case 'yield':
          return numberText(part.percent ? part.quantity * 100 : part.quantity);
        case 'price':
          // The one of something with its own breakdown comes from there.
          return part.percent || PERCENT.test(code) || (known?.breakdown.length ?? 0) > 0 ? null : numberText(part.price);
      }
    },
    onLocked: (at, column) => props.editor.say(t(column === 'price' && partOf(at) ? 'cost.edit.no.noPrice' : 'cost.edit.codeFirst')),
    commit(at, column, text) {
      const part = partOf(at);
      if (column === 'code') {
        const typed = text.trim();
        if (typed === '') return part ? put(lines().filter((_, i) => i !== at)) : true;
        const code = Object.hasOwn(props.budget.concepts, typed) ? typed : cleanCode(typed);
        if (code === null) {
          props.editor.say(t('cost.edit.no.badCode'));
          return false;
        }
        const isNew = !conceptOf(props.budget, code);
        const line: BreakdownLine = part ? { ...part.line, code } : { code, factor: 1, yield: PERCENT.test(code) ? 0 : 1 };
        const next = part ? lines().map((l, i) => (i === at ? line : l)) : [...lines(), line];
        const done = put(next, isNew ? [code] : undefined);
        if (done && isNew) setNote(t('cost.edit.newConcept', { code }));
        return done;
      }
      if (!part) return false;
      const { code } = part.line;
      if (column === 'unit' || column === 'summary') return props.editor.run({ do: 'concept', key: code, fields: { [column]: text } });
      const value = parseAmount(text.replace(/%\s*$/, ''), getIntlLocale());
      if (value === null) {
        props.editor.say(t('cost.edit.notNumber', { text }));
        return false;
      }
      if (column === 'price') return props.editor.run({ do: 'unit-price', key: code, price: value });
      const quantity = part.percent ? Number((value / 100).toPrecision(12)) : value;
      return put(lines().map((l, i) => (i === at ? { ...l, factor: 1, yield: quantity } : l)));
    }
  });
  const move = (step: 1 | -1): void => {
    const to = row() + step;
    if (!grid.commit() || !partOf(row()) || !partOf(to)) return;
    const next = [...lines()];
    [next[row()], next[to]] = [next[to], next[row()]];
    if (put(next)) grid.go(to);
    grid.focus();
  };
  const remove = (): void => {
    if (!grid.commit() || !partOf(row())) return;
    put(lines().filter((_, i) => i !== row()));
    grid.focus();
  };
  const add = (): void => {
    if (!grid.commit()) return;
    grid.go(props.parts.length, 'code');
    grid.focus();
    grid.start();
  };
  /** A material has one price, wherever it is. */
  const uses = createMemo(() => {
    const part = partOf(row());
    if (!part) return null;
    const { places, prices } = usesOf(props.budget, part.line.code);
    return places + prices > 1 ? t('cost.edit.usedIn', { code: part.line.code, count: places + prices }) : null;
  });
  const cells = (at: number) => ({
    grid: grid as unknown as EditGrid<string>,
    here: row() === at,
    onGo: (column: string, extend: boolean) => grid.go(at, column as Column, extend)
  });

  return (
    <>
      <div class={edit.bar}>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-part-add" onClick={add}>
          <Plus size={12} />
          <span>{t('cost.edit.addPart')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-part-remove" disabled={!partOf(row())} onClick={remove}>
          <Trash2 size={12} />
          <span>{t('cost.edit.removeLine')}</span>
        </button>
        <button type="button" class={styles.iconBtn} title={t('cost.edit.up')} aria-label={t('cost.edit.up')} disabled={row() === 0 || !partOf(row())} onClick={() => move(-1)}>
          <ArrowUp size={14} />
        </button>
        <button type="button" class={styles.iconBtn} title={t('cost.edit.down')} aria-label={t('cost.edit.down')} disabled={!partOf(row() + 1)} onClick={() => move(1)}>
          <ArrowDown size={14} />
        </button>
      </div>
      <p class={edit.hint}>{t('cost.edit.breakdownHint')}</p>
      <div role="status">
        <Show when={note() ?? uses()}>{(text) => <p class={edit.hint}>{text()}</p>}</Show>
      </div>
      <div
        ref={table}
        class={edit.grid}
        tabIndex={0}
        role="group"
        aria-label={t('cost.edit.breakdownTable')}
        data-testid="budget-breakdown"
        onKeyDown={(event) => {
          if (event.altKey && event.target === table && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
            event.preventDefault();
            move(event.key === 'ArrowUp' ? -1 : 1);
            return;
          }
          if (grid.onKeyDown(event) || event.target !== table) return;
          if (event.key === 'Delete') (event.preventDefault(), remove());
          else if (event.key === 'Insert') (event.preventDefault(), add());
        }}
      >
        <div class={`${edit.part} ${styles.head}`} aria-hidden="true">
          <span>{t('cost.colCode')}</span>
          <span>{t('cost.colUnit')}</span>
          <span>{t('cost.colSummary')}</span>
          <span class={styles.num}>{t('cost.colYield')}</span>
          <span class={styles.num}>{t('cost.colPrice')}</span>
          <span class={styles.num}>{t('cost.colAmount')}</span>
        </div>
        <LazyRows items={rows()} rowPx={24}>
          {({ part, at }) => (
            <div role="listitem" class={`${edit.part} ${row() === at ? edit.currentRow : ''}`} data-testid="budget-part">
              <GridCell {...cells(at)} column="code" label={t(LABELS.code)} title={part?.line.code}>
                {part?.line.code ?? ''}
              </GridCell>
              <GridCell {...cells(at)} column="unit" label={t(LABELS.unit)}>
                {part ? conceptOf(props.budget, part.line.code)?.unit : ''}
              </GridCell>
              <GridCell {...cells(at)} column="summary" label={t(LABELS.summary)} title={part ? titleOf(props.budget, part.line.code) : ''}>
                {part ? titleOf(props.budget, part.line.code) : ''}
              </GridCell>
              <GridCell {...cells(at)} column="yield" label={t(LABELS.yield)} class={styles.num} numeric>
                {part ? (part.percent ? `${formatPlain(part.quantity * 100)} %` : formatPlain(part.quantity)) : ''}
              </GridCell>
              <GridCell {...cells(at)} column="price" label={t(LABELS.price)} class={styles.num} numeric>
                {part ? props.money(part.price) : ''}
              </GridCell>
              <span class={styles.num}>{part ? props.money(part.amount) : ''}</span>
            </div>
          )}
        </LazyRows>
      </div>
    </>
  );
};
