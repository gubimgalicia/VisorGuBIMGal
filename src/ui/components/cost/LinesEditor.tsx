import { createEffect, createMemo, createSignal, on, Show, type Component } from 'solid-js';
import { lineValue, roundTo } from '../../../domain/cost/measurement';
import type { Budget, BudgetItem, LineDims, MeasurementLine } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import styles from './BudgetPanel.module.css';
import { formatPlain, parseAmount } from './costFormat';
import { createEditGrid, GridCell, type EditGrid } from './editGrid';
import { cellsOf, numberText, pasteLines, textOfCells } from './editText';
import type { BudgetEditor } from './tableEditing';

type Column = 'comment' | 'units' | 'length' | 'width' | 'height';
const COLUMNS: readonly Column[] = ['comment', 'units', 'length', 'width', 'height'];
const LABELS = {
  comment: 'cost.colComment', units: 'cost.colUnits', length: 'cost.colLength', width: 'cost.colWidth', height: 'cost.colHeight'
} as const;
const BLANK: MeasurementLine = { kind: 'normal', comment: '', guids: [], dims: [null, null, null, null] };
const isFormula = (line: MeasurementLine) => line.kind === 'formula';

/** The measurement of an item, line by line. The empty row at the end is the next one. */
export const LinesEditor: Component<{ item: BudgetItem; budget: Budget; editor: BudgetEditor }> = (props) => {
  let table: HTMLDivElement | undefined;
  const [row, setRow] = createSignal(0);
  const [guidsOpen, setGuidsOpen] = createSignal(false);
  const [note, setNote] = createSignal<string | null>(null);
  const id = createMemo(() => props.item.id);
  createEffect(on(id, () => (setRow(0), setNote(null)), { defer: true }));
  const lines = () => props.item.lines;
  const rows = createMemo(() => {
    const { lineQuantity } = props.budget.decimals;
    let total = 0;
    let sinceLast = 0;
    const list = lines().map((line, at) => {
      if (line.kind === 'cumulative') return { line, at, value: total };
      if (line.kind === 'partial') {
        const value = sinceLast;
        sinceLast = 0;
        return { line, at, value };
      }
      const value = roundTo(lineValue(line) ?? 0, lineQuantity);
      total += value;
      sinceLast += value;
      return { line, at, value };
    });
    return [...list, { line: BLANK, at: list.length, value: 0 }];
  });
  const current = () => lines()[row()];

  const put = (next: MeasurementLine[]): boolean => {
    setNote(null);
    return props.editor.run({ do: 'lines', id: props.item.id, lines: next });
  };
  const change = (at: number, line: MeasurementLine): boolean => put([...lines().slice(0, at), line, ...lines().slice(at + 1)]);

  const grid = createEditGrid<Column>({
    columns: COLUMNS,
    rows: () => rows().length,
    row,
    element: () => table,
    onRow: (next) => setRow(next),
    text(at, column) {
      const line = rows()[at]?.line;
      if (!line) return null;
      if (column === 'comment') return isFormula(line) ? `=${line.formula ?? line.comment}` : line.comment;
      if (line.kind === 'partial' || line.kind === 'cumulative') return null;
      const value = line.dims[COLUMNS.indexOf(column) - 1];
      return value === null ? '' : numberText(value);
    },
    commit(at, column, text) {
      const line = lines()[at] ?? BLANK;
      if (column === 'comment') {
        // As in a spreadsheet. The functions part their figures with commas, so decimals have a point.
        const formula = /^\s*=\s*(.+)$/.exec(text)?.[1].trim();
        if (formula) return change(at, { ...line, kind: 'formula', comment: formula, formula });
        const { formula: _, ...plain } = line;
        return change(at, { ...plain, kind: isFormula(line) ? 'normal' : line.kind, comment: text });
      }
      const typed = text.trim();
      const value = typed === '' ? null : parseAmount(typed, getIntlLocale());
      if (value === null && typed !== '') {
        props.editor.say(t('cost.edit.notNumber', { text }));
        return false;
      }
      const dims: LineDims = [...line.dims];
      dims[COLUMNS.indexOf(column) - 1] = value;
      return change(at, { ...line, dims });
    }
  });

  const paste = (text: string): void => {
    grid.cancel();
    const pasted = pasteLines(lines(), { row: Math.min(row(), lines().length), column: COLUMNS.indexOf(grid.column()) }, text, getIntlLocale());
    if ('text' in pasted) {
      props.editor.say(t('cost.edit.pasteNotNumber', { row: pasted.row, text: pasted.text }));
      return;
    }
    if (pasted.count === 0 || !put(pasted.lines)) return;
    setNote([t('cost.edit.pasted', { count: pasted.count }), pasted.left > 0 ? t('cost.edit.pastedLeft', { count: pasted.left }) : ''].filter(Boolean).join(' '));
    grid.focus();
  };
  const isTable = (text: string) => {
    const cells = cellsOf(text);
    return cells.length > 1 || (cells[0]?.length ?? 0) > 1;
  };
  const remove = (): void => {
    if (!grid.commit() || !current()) return;
    if (put(lines().filter((_, i) => i !== row()))) grid.focus();
  };
  const insert = (): void => {
    if (!grid.commit()) return;
    // An empty line in the middle is one of the file. At the end there is one already.
    if (row() < lines().length) put([...lines().slice(0, row()), { ...BLANK }, ...lines().slice(row())]);
    grid.go(row(), 'comment');
    grid.focus();
    grid.start();
  };
  const setKind = (kind: MeasurementLine['kind']): void => {
    const line = current() ?? BLANK;
    const { formula: _, ...plain } = line;
    const isSum = kind === 'partial' || kind === 'cumulative';
    change(row(), { ...plain, kind, dims: isSum ? [null, null, null, null] : line.dims });
    grid.focus();
  };
  const guids = () => current()?.guids ?? [];
  const setGuids = (next: string[]): boolean => {
    const wanted = [...new Set(next.map((g) => g.trim()).filter(Boolean))];
    const done = change(row(), { ...(current() ?? BLANK), guids: wanted });
    // One that is no identifier is left out, and somebody has to know.
    if (done && guids().length < wanted.length) props.editor.say(t('cost.edit.badGuids', { count: wanted.length - guids().length }));
    return done;
  };
  const cells = (at: number) => ({
    grid: grid as unknown as EditGrid<string>,
    here: row() === at,
    onGo: (column: string, extend: boolean) => grid.go(at, column as Column, extend)
  });

  return (
    <>
      <div class={edit.bar}>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-line-add" onClick={insert}>
          <Plus size={12} />
          <span>{t('cost.edit.addLine')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-line-remove" disabled={!current()} onClick={remove}>
          <Trash2 size={12} />
          <span>{t('cost.edit.removeLine')}</span>
        </button>
        <select
          class="select"
          aria-label={t('cost.edit.lineKind')}
          data-testid="budget-line-kind"
          value={current()?.kind ?? 'normal'}
          onChange={(event) => setKind(event.currentTarget.value as MeasurementLine['kind'])}
        >
          <option value="normal">{t('cost.edit.kindNormal')}</option>
          <option value="partial">{t('cost.subtotal')}</option>
          <option value="cumulative">{t('cost.cumulative')}</option>
          <Show when={current()?.kind === 'formula'}>
            <option value="formula">{t('cost.edit.kindFormula')}</option>
          </Show>
        </select>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          aria-expanded={guidsOpen()}
          data-testid="budget-line-guids"
          onClick={() => setGuidsOpen((open) => !open)}
        >
          {t('cost.edit.lineElements', { count: guids().length })}
        </button>
      </div>
      <Show when={guidsOpen()}>
        <div class={edit.guids}>
          <label>
            <span>{t('cost.edit.guidsOf', { row: row() + 1 })}</span>
            <textarea
              class="input"
              rows={3}
              spellcheck={false}
              data-testid="budget-guids"
              value={guids().join('\n')}
              onChange={(event) => {
                setGuids(event.currentTarget.value.split(/[\s,;]+/));
                event.currentTarget.value = guids().join('\n');
              }}
            />
          </label>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="budget-guid-picked"
            disabled={!props.editor.picked() || guids().includes(props.editor.picked()!)}
            title={t('cost.edit.addPickedTitle')}
            onClick={() => setGuids([...guids(), props.editor.picked()!])}
          >
            <Plus size={12} />
            <span>{t('cost.edit.addPicked')}</span>
          </button>
        </div>
      </Show>
      <p class={edit.hint}>{t('cost.edit.linesHint')}</p>
      <div role="status">
        <Show when={note()}>{(text) => <p class={edit.hint}>{text()}</p>}</Show>
      </div>
      <div
        ref={table}
        class={edit.grid}
        tabIndex={0}
        role="group"
        aria-label={t('cost.edit.linesTable')}
        data-testid="budget-lines"
        onKeyDown={(event) => {
          if (grid.onKeyDown(event) || event.target !== table) return;
          if (event.key === 'Delete') (event.preventDefault(), remove());
          else if (event.key === 'Insert' && !event.shiftKey && !event.ctrlKey) (event.preventDefault(), insert());
        }}
        onCopy={(event) => {
          if (event.target instanceof HTMLInputElement || !event.clipboardData) return;
          event.preventDefault();
          event.stopPropagation();
          const all = lines().map((l) => [isFormula(l) ? `=${l.formula ?? ''}` : l.comment, ...l.dims.map((d) => (d === null ? '' : numberText(d)))]);
          event.clipboardData.setData('text/plain', textOfCells(all));
          setNote(t('cost.edit.copiedLines', { count: all.length }));
        }}
        onPaste={(event) => {
          const text = event.clipboardData?.getData('text/plain') ?? '';
          // One value goes into the cell being typed.
          if (event.target instanceof HTMLInputElement && !isTable(text)) return;
          event.preventDefault();
          event.stopPropagation();
          paste(text);
        }}
      >
        <div class={`${styles.line} ${styles.head}`} aria-hidden="true">
          <span>{t('cost.colComment')}</span>
          <span class={styles.num}>{t('cost.colUnits')}</span>
          <span class={styles.num}>{t('cost.colLength')}</span>
          <span class={styles.num}>{t('cost.colWidth')}</span>
          <span class={styles.num}>{t('cost.colHeight')}</span>
          <span class={styles.num}>{t('cost.colPartial')}</span>
        </div>
        <LazyRows items={rows()} rowPx={24}>
          {({ line, at, value }) => (
            <div
              role="listitem"
              class={`${styles.line} ${line.kind === 'partial' || line.kind === 'cumulative' ? styles.subtotal : ''} ${row() === at ? edit.currentRow : ''}`}
              data-testid="budget-line"
            >
              <GridCell {...cells(at)} column="comment" label={t(LABELS.comment)} title={line.comment}>
                {isFormula(line)
                  ? `=${line.formula ?? line.comment}`
                  : line.comment || (line.kind === 'partial' ? t('cost.subtotal') : line.kind === 'cumulative' ? t('cost.cumulative') : '')}
              </GridCell>
              {COLUMNS.slice(1).map((column, i) => (
                <GridCell {...cells(at)} column={column} label={t(LABELS[column])} class={styles.num} numeric>
                  {line.dims[i] === null ? '' : formatPlain(line.dims[i]!)}
                </GridCell>
              ))}
              <span class={styles.num}>{line === BLANK ? '' : formatPlain(roundTo(value, props.budget.decimals.lineQuantity))}</span>
            </div>
          )}
        </LazyRows>
      </div>
    </>
  );
};
