import { createEffect, createSignal, on, onMount, Show, untrack, type Accessor, type Component, type JSX } from 'solid-js';
import styles from './BudgetEdit.module.css';

export interface EditGrid<C extends string> {
  /** The cell that the keyboard is on. */
  row: Accessor<number>;
  column: Accessor<C>;
  go: (row: number, column?: C, extend?: boolean) => void;
  /** What is being typed, or null. */
  typing: Accessor<string | null>;
  /** Begins to type in the cell of now. False when it cannot be changed. */
  start: (text?: string) => boolean;
  setTyping: (text: string) => void;
  /** False: it was refused, and what was typed is still there. */
  commit: () => boolean;
  cancel: () => void;
  focus: () => void;
  /** True when the key was for the grid. */
  onKeyDown: (event: KeyboardEvent) => boolean;
  invalid: Accessor<boolean>;
}

/**
 * A table that is edited as a spreadsheet: the arrows move, typing or Enter begins, Enter and Tab keep it and
 * go on, Escape leaves it as it was. Only the cell being typed has an input, so it serves for any length, and
 * the focus is on the table, which stays when its rows are drawn again.
 */
export function createEditGrid<C extends string>(options: {
  /** They may change while the table is open. */
  columns: readonly C[] | Accessor<readonly C[]>;
  rows: Accessor<number>;
  row: Accessor<number>;
  onRow: (row: number, extend: boolean) => void;
  /** The text to type over, or null when the cell cannot be changed. */
  text: (row: number, column: C) => string | null;
  /** Called when the user wants to change a cell that cannot be. */
  onLocked?: (row: number, column: C) => void;
  /** False when it cannot be. */
  commit: (row: number, column: C, text: string) => boolean;
  element: () => HTMLElement | undefined;
  first?: C;
}): EditGrid<C> {
  const { rows, row } = options;
  const columnsNow = (): readonly C[] => (typeof options.columns === 'function' ? options.columns() : options.columns);
  const [chosen, setColumn] = createSignal<C>(options.first ?? columnsNow()[0]);
  /** One that is no longer there leaves the keyboard on the first. */
  const column = (): C => (columnsNow().includes(chosen()) ? chosen() : (options.first ?? columnsNow()[0]));
  const [typing, setTyping] = createSignal<string | null>(null);
  const [invalid, setInvalid] = createSignal(false);
  let initial = '';
  let at = { row: -1, column: columnsNow()[0] };
  let busy = false;

  const focus = () => options.element()?.focus({ preventScroll: true });
  const go = (next: number, to?: C, extend = false) => {
    if (to !== undefined) setColumn(() => to);
    if (rows() > 0) options.onRow(Math.min(Math.max(0, next), rows() - 1), extend);
  };
  const start = (text?: string): boolean => {
    const now = options.text(row(), column());
    if (now === null) {
      if (row() >= 0) options.onLocked?.(row(), column());
      return false;
    }
    initial = now;
    at = { row: row(), column: column() };
    setInvalid(false);
    setTyping(text ?? now);
    return true;
  };
  const cancel = () => {
    setInvalid(false);
    setTyping(null);
  };
  const commit = (): boolean => {
    const text = typing();
    if (text === null || busy) return true;
    // Drawing the rows again takes the input away, and that is no second time.
    busy = true;
    try {
      if (text !== initial && !options.commit(at.row, at.column, text)) {
        setInvalid(true);
        return false;
      }
      cancel();
      return true;
    } finally {
      busy = false;
    }
  };
  // Somebody else has taken the table to another place.
  createEffect(on(row, (now) => typing() !== null && !busy && now !== at.row && cancel(), { defer: true }));

  /** The next cell that can be changed, in this row or the ones after it. */
  const next = (step: 1 | -1) => {
    const columns = columnsNow();
    let index = columns.indexOf(column()) + step;
    let line = row();
    for (let tries = 0; tries < columns.length * 3; tries++, index += step) {
      if (index < 0 || index >= columns.length) {
        line += step;
        index = step > 0 ? 0 : columns.length - 1;
        if (line < 0 || line >= rows()) return;
      }
      if (options.text(line, columns[index]) === null) continue;
      return go(line, columns[index]);
    }
  };
  const PAGE = 15;
  const onKeyDown = (event: KeyboardEvent): boolean => {
    const { key } = event;
    const columns = columnsNow();
    const isInput = event.target instanceof HTMLInputElement;
    const handled = () => {
      event.preventDefault();
      event.stopPropagation();
      return true;
    };
    if (typing() !== null) {
      if (key === 'Escape') {
        cancel();
        focus();
        return handled();
      }
      if (key !== 'Enter' && key !== 'Tab') return isInput;
      if (commit()) {
        focus();
        if (key === 'Tab') next(event.shiftKey ? -1 : 1);
        else go(row() + (event.shiftKey ? -1 : 1));
      }
      return handled();
    }
    if (event.target !== options.element() || event.altKey) return false;
    const ctrl = event.ctrlKey || event.metaKey;
    const to = (line: number) => (go(line, undefined, event.shiftKey), handled());
    const side = columns.indexOf(column());
    switch (key) {
      case 'ArrowUp':
        return to(row() < 0 ? 0 : row() - 1);
      case 'ArrowDown':
        return to(row() + 1);
      case 'PageUp':
        return to(row() - PAGE);
      case 'PageDown':
        return to(row() + PAGE);
      case 'ArrowLeft':
      case 'ArrowRight': {
        if (ctrl) return false;
        const other = columns[side + (key === 'ArrowLeft' ? -1 : 1)];
        if (other !== undefined) setColumn(() => other);
        return handled();
      }
      case 'Home':
        if (ctrl) return to(0);
        setColumn(() => columns[0]);
        return handled();
      case 'End':
        if (ctrl) return to(rows() - 1);
        setColumn(() => columns.at(-1)!);
        return handled();
      case 'Enter':
      case 'F2':
        if (ctrl || event.shiftKey) return false;
        start();
        return handled();
    }
    // What is typed takes the place of what there was, as in a spreadsheet.
    if (key.length === 1 && key !== ' ' && !ctrl) {
      start(key);
      return handled();
    }
    return false;
  };

  return { row, column, go, typing, start, setTyping, commit, cancel, focus, onKeyDown, invalid };
}

/** A cell of the grid: what it says, or the input while it is typed. */
export const GridCell: Component<{
  grid: EditGrid<string>;
  /** The cursor is in this row. */
  here: boolean;
  /** Takes the cursor to this row. */
  onGo: (column: string, extend: boolean) => void;
  column: string;
  label: string;
  class?: string;
  title?: string;
  /** Aligns and types as a figure. */
  numeric?: boolean;
  style?: JSX.CSSProperties;
  children: JSX.Element;
}> = (props) => {
  const isHere = () => props.here && props.grid.column() === props.column;
  return (
    <span
      class={`${props.class ?? ''} ${styles.cell} ${isHere() ? styles.current : ''}`}
      style={props.style}
      title={props.title}
      data-col={props.column}
      onMouseDown={(event) => {
        if (event.button !== 0 || event.target instanceof HTMLInputElement) return;
        // The focus goes to the table and not to the cell.
        event.preventDefault();
        if (!props.grid.commit()) return;
        props.onGo(props.column, event.shiftKey);
        props.grid.focus();
      }}
      onDblClick={() => props.grid.typing() === null && isHere() && props.grid.start()}
    >
      <Show when={isHere() && props.grid.typing() !== null} fallback={props.children}>
        <CellInput grid={props.grid} label={props.label} numeric={props.numeric} />
      </Show>
    </span>
  );
};

const CellInput: Component<{ grid: EditGrid<string>; label: string; numeric?: boolean }> = (props) => {
  let input!: HTMLInputElement;
  onMount(() => {
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  });
  return (
    <input
      ref={input}
      type="text"
      inputmode={props.numeric ? 'decimal' : undefined}
      autocomplete="off"
      spellcheck={!props.numeric}
      class={`input ${styles.typing} ${props.numeric ? styles.figure : ''}`}
      aria-label={props.label}
      aria-invalid={props.grid.invalid() || undefined}
      data-testid="budget-cell-input"
      value={untrack(() => props.grid.typing() ?? '')}
      onInput={(event) => props.grid.setTyping(event.currentTarget.value)}
      onBlur={() => {
        // Not when the whole window loses the focus: the user is coming back to it.
        if (document.hasFocus() && !props.grid.commit()) props.grid.cancel();
      }}
    />
  );
};
