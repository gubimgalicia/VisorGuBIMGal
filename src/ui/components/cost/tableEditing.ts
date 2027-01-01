import { createEffect, createMemo, createSignal, on, onCleanup, untrack, type Accessor } from 'solid-js';
import type { BudgetRow } from '../../../domain/cost/budgetRows';
import { findItem } from '../../../domain/cost/budgetRows';
import type { Certification } from '../../../domain/cost/certification';
import {
  clipOf,
  conflictsOf,
  editBudget,
  EditError,
  hasSum,
  topmost,
  type BudgetChange,
  type BudgetClip
} from '../../../domain/cost/editBudget';
import { costOf, kOf } from '../../../domain/cost/itemCosts';
import { roundTo } from '../../../domain/cost/measurement';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf, type BudgetItem } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import type { BudgetPanelState, BudgetPanelStore } from './budgetBridge';
import type { BudgetPlan } from './BudgetPlanBar';
import { parseAmount } from './costFormat';
import { createEditGrid, type EditGrid } from './editGrid';
import { clipFromBc3, clipToBc3, clipToTable, isBc3Text, numberText } from './editText';

export type EditColumn = 'code' | 'unit' | 'summary' | 'quantity' | 'price' | 'cost' | 'k';
const COLUMNS: readonly EditColumn[] = ['code', 'unit', 'summary', 'quantity', 'price'];
const WITH_COSTS: readonly EditColumn[] = [...COLUMNS, 'cost', 'k'];

/** What the parts of the panel need to change the budget. */
export interface BudgetEditor {
  /** False when it was refused: the reason is on screen. */
  run: (change: BudgetChange) => boolean;
  say: (problem: string | null) => void;
  /** GUID of the element selected in the 3D view. */
  picked: Accessor<string | null>;
}

export type EditDialog =
  | { kind: 'delete'; ids: readonly string[]; items: number; certified: number; linked: number; elsewhere: boolean }
  | { kind: 'conflict'; clip: BudgetClip; parent: string; at: number; codes: readonly string[] }
  | { kind: 'adjust' | 'general' | 'decimals' };

export interface TableEditing {
  editor: BudgetEditor;
  grid: EditGrid<EditColumn>;
  /** Item of the row that the keyboard is on. */
  cursor: Accessor<string | null>;
  problem: Accessor<string | null>;
  dialog: Accessor<EditDialog | null>;
  setDialog: (dialog: EditDialog | null) => void;
  /** The rows that the commands are for: those chosen, or the one of the cursor. */
  chosen: Accessor<ReadonlySet<string>>;
  cut: Accessor<ReadonlySet<string>>;
  canPaste: Accessor<boolean>;
  /** The detail goes to the row of the cursor now, and not when the keyboard stops. */
  settle: () => void;
  /** The mouse goes to a cell. Nothing moves under it, or the second press of a double click is somewhere else. */
  press: (index: number, column: EditColumn, extend: boolean) => void;
  choose: (id: string, event: MouseEvent) => boolean;
  add: (what: 'chapter' | 'subchapter' | 'item') => void;
  remove: () => void;
  removeNow: (ids: readonly string[]) => void;
  duplicate: () => void;
  move: (step: 1 | -1) => void;
  copy: (cutting: boolean) => void;
  paste: () => void;
  /** `rename`: what is here with the same code and other data stays, and what comes gets another code. */
  insert: (clip: BudgetClip, parent: string, at: number, rename?: boolean) => void;
  onKeyDown: (event: KeyboardEvent) => void;
  onCopy: (event: ClipboardEvent, cutting: boolean) => void;
  onPaste: (event: ClipboardEvent) => void;
}

/** Of this page: a budget may be closed and another one opened between copying and pasting. */
const [clipboard, setClipboard] = createSignal<{ id: string; clip: BudgetClip } | null>(null);
const CLIP_TYPE = 'application/x-gubim-budget';
const CLIP_ID = 'application/x-gubim-budget-id';
/** The usual time of a double click. The detail waits for it to open, as it makes the table narrower. */
const DOUBLE_CLICK_MS = 500;
/** More than this goes only from budget to budget of this page: as text it would take seconds. */
const MAX_TEXT = 5000;

/** Items with something certified, and with tasks, among those that go. */
export function touched(
  going: ReadonlySet<string>,
  certifications: readonly Certification[],
  plan: BudgetPlan | null
): { certified: number; linked: number } {
  const certified = new Set<string>();
  for (const { quantities } of certifications) {
    for (const [id, quantity] of Object.entries(quantities)) if (quantity !== 0 && going.has(id)) certified.add(id);
  }
  const linked = plan ? [...plan.allocation.byItem.keys()].filter((id) => going.has(id)).length : 0;
  return { certified: certified.size, linked };
}

/** The commands and the keyboard of the table, while the budget is being edited. */
export function createTableEditing(host: {
  store: BudgetPanelStore;
  state: Accessor<BudgetPanelState>;
  read: Accessor<ReadBudget | null>;
  rows: Accessor<readonly BudgetRow[]>;
  editing: Accessor<boolean>;
  plan: Accessor<BudgetPlan | null>;
  picked: Accessor<string | null>;
  /** The columns of the cost are on screen. */
  costs: Accessor<boolean>;
  toggle: (id: string) => void;
  /** Opens a chapter, so that what goes into it is seen. */
  open: (id: string) => void;
  table: () => HTMLElement | undefined;
}): TableEditing {
  const { store, state, read, rows } = host;
  const [problem, setProblem] = createSignal<string | null>(null);
  const [dialog, setDialog] = createSignal<EditDialog | null>(null);
  const [several, setSeveral] = createSignal<ReadonlySet<string>>(new Set());
  const [cut, setCut] = createSignal<ReadonlySet<string>>(new Set());
  /** Where the keyboard is. The store hears of it when it stops: it paints the model and opens the detail. */
  const [cursor, setCursor] = createSignal<string | null>(null);
  let anchor: string | null = null;
  let telling = 0;
  let pressing = false;
  const tell = (id: string | null) => {
    window.clearTimeout(telling);
    if (state().selectedId !== id) store.select(id);
  };
  onCleanup(() => window.clearTimeout(telling));
  const selectedId = createMemo(() => state().selectedId);
  const revision = createMemo(() => state().revision);
  // The chosen rows go on being the same items, whatever they are called now.
  createEffect(
    on(
      revision,
      () => {
        const { move, revision: now } = state();
        const ids = move && move.to === now ? move.ids : null;
        const follow = (last: ReadonlySet<string>): ReadonlySet<string> => {
          if (last.size === 0) return last;
          return new Set(ids ? [...last].flatMap((id) => (ids.moved.has(id) ? (ids.moved.get(id) ?? []) : [id])) : []);
        };
        setSeveral(follow);
        setCut(new Set<string>());
      },
      { defer: true }
    )
  );
  createEffect(
    on(
      selectedId,
      (id) => {
        window.clearTimeout(telling);
        if (id === untrack(cursor)) return;
        setCursor(id);
        if (id !== null && untrack(several).has(id)) return;
        setSeveral(new Set<string>());
        anchor = id;
      }
    )
  );
  // In another budget the same names are other items: nothing that was cut or chosen goes on being so.
  const opened = createMemo(() => read()?.warnings ?? null);
  createEffect(on([host.editing, opened], () => (setProblem(null), setDialog(null), setCut(new Set<string>()), setSeveral(new Set<string>()))));

  const row = createMemo(() => {
    const id = cursor();
    return id === null || !host.editing() ? -1 : rows().findIndex((r) => r.item.id === id);
  });
  const chosen = createMemo((): ReadonlySet<string> => {
    const id = cursor();
    return several().size > 0 ? several() : new Set(id === null ? [] : [id]);
  });

  const refusal = (reason: string) => (reason === 'noCost' ? t('cost.margins.noCost') : t(`cost.edit.no.${reason as 'notFound'}`));
  /** What is typed in the detail has to be of the item that the table shows as chosen. */
  const settle = () => {
    if (!changing) tell(cursor());
  };
  /** Drawing the rows again takes the focus from the cell: the cursor still has the name from before the change. */
  let changing = false;
  const run = (change: BudgetChange): boolean => {
    settle();
    changing = true;
    let reason: ReturnType<typeof store.edit>;
    try {
      reason = store.edit(change);
    } finally {
      changing = false;
    }
    setProblem(reason && refusal(reason));
    return reason === null;
  };

  const itemAt = (index: number): BudgetItem | undefined => rows()[index]?.item;
  const isBank = () => read()?.budget.kind === 'priceBank';
  const lockOf = (item: BudgetItem, column: EditColumn): 'hasLines' | 'noPrice' | 'chapterCell' | 'noCost' | null => {
    const now = read();
    if (item.chapter) return column === 'code' || column === 'summary' ? null : 'chapterCell';
    if (column === 'quantity') return isBank() ? 'noPrice' : hasSum(item.lines) ? 'hasLines' : null;
    if ((column === 'price' || column === 'cost' || column === 'k') && now?.amounts.percentItems.has(item.id)) return 'noPrice';
    return column === 'k' && now && !costOf(now.budget, item) ? 'noCost' : null;
  };
  const grid = createEditGrid<EditColumn>({
    columns: () => (host.costs() ? WITH_COSTS : COLUMNS),
    first: 'summary',
    rows: () => rows().length,
    row,
    element: host.table,
    onRow(index, extend) {
      const id = itemAt(index)?.id ?? null;
      if (id === null) return;
      if (extend && anchor !== null) {
        const from = rows().findIndex((r) => r.item.id === anchor);
        const [a, b] = [Math.min(from, index), Math.max(from, index)];
        setSeveral(from < 0 ? new Set([id]) : new Set(rows().slice(a, b + 1).map((r) => r.item.id)));
      } else {
        setSeveral(new Set<string>());
        anchor = id;
      }
      setCursor(id);
      if (!pressing) scrollTo(index);
      window.clearTimeout(telling);
      // Undoing may have taken it away in the meantime.
      telling = window.setTimeout(() => row() >= 0 && tell(id), pressing && state().selectedId === null ? DOUBLE_CLICK_MS : 150);
    },
    text(index, column) {
      const item = itemAt(index);
      const now = read();
      if (!item || !now || lockOf(item, column)) return null;
      const concept = conceptOf(now.budget, item.concept);
      switch (column) {
        case 'code':
          return item.code;
        case 'unit':
          return concept?.unit ?? '';
        case 'summary':
          return concept?.summary ?? '';
        case 'quantity':
          return numberText(item.measured ?? item.quantity);
        case 'price':
          return numberText(now.amounts.items.get(item.id)?.price ?? 0);
        case 'cost': {
          const cost = costOf(now.budget, item);
          return cost === undefined ? '' : numberText(cost);
        }
        case 'k': {
          const k = kOf(now.amounts.items.get(item.id)?.price ?? 0, costOf(now.budget, item) ?? 0);
          return k === null ? '' : numberText(roundTo(k, 4));
        }
      }
    },
    onLocked(index, column) {
      const item = itemAt(index);
      const lock = item && lockOf(item, column);
      if (lock) setProblem(refusal(lock));
    },
    commit(index, column, text) {
      const item = itemAt(index);
      if (!item) return false;
      if (column === 'unit' || column === 'summary') return run({ do: 'concept', key: item.concept, fields: { [column]: text } });
      if (column === 'code') return run({ do: 'code', key: item.concept, code: text });
      // Without a cost is not the same as at no cost.
      if (column === 'cost' && text.trim() === '') return run({ do: 'extras', rows: [['costs', item.concept, null]] });
      const value = parseAmount(text, getIntlLocale());
      if (value === null) {
        setProblem(t('cost.edit.notNumber', { text }));
        return false;
      }
      const { budget } = read()!;
      if (column === 'cost') return run({ do: 'extras', rows: [['costs', item.concept, roundTo(value, budget.decimals.itemPrice)]] });
      if (column === 'k') {
        if (value <= 0) return setProblem(refusal('badNumber')), false;
        return run({ do: 'price', id: item.id, price: roundTo((costOf(budget, item) ?? 0) * value, budget.decimals.itemPrice) });
      }
      return run(column === 'price' ? { do: 'price', id: item.id, price: value } : { do: 'quantity', id: item.id, quantity: value });
    }
  });

  const ROW_PX = 26;
  function scrollTo(index: number): void {
    const table = host.table();
    if (!table) return;
    const top = (index + 1) * ROW_PX;
    if (top - ROW_PX < table.scrollTop) table.scrollTop = top - ROW_PX;
    else if (top + ROW_PX > table.scrollTop + table.clientHeight - 16) table.scrollTop = top + ROW_PX - table.clientHeight + 16;
  }

  // A row that the mouse chose at the edge is seen whole once something is typed in it.
  createEffect(on(grid.typing, (text, before) => text !== null && typeof before === 'string' && scrollTo(untrack(row)), { defer: true }));

  /** The columns do not all fit next to the detail: the table goes sideways with the keyboard. */
  createEffect(
    on([grid.column, row], ([column, index]) => {
      if (index < 0) return;
      queueMicrotask(() => {
        const table = host.table();
        const cell = table?.querySelector<HTMLElement>(`[data-testid="budget-row"] [data-col="${column}"]`);
        if (!table || !cell) return;
        const [left, right] = [cell.offsetLeft - table.offsetLeft, cell.offsetLeft - table.offsetLeft + cell.offsetWidth];
        // The first columns give back the start of the row.
        if (left < table.scrollLeft) table.scrollLeft = right <= table.clientWidth ? 0 : left - 8;
        else if (right > table.scrollLeft + table.clientWidth) table.scrollLeft = right - table.clientWidth + 8;
      });
    })
  );

  const parentOf = (id: string): BudgetItem | null => {
    const root = read()?.budget.root;
    if (!root) return null;
    const find = (item: BudgetItem): BudgetItem | null => {
      for (const child of item.children) {
        if (child.id === id) return item;
        if (id.startsWith(`${child.id}/`)) {
          const found = find(child);
          if (found) return found;
        }
      }
      return null;
    };
    return find(root);
  };
  /** Next to the cursor: inside a chapter, at its end; and after anything else. */
  const place = (inside: boolean): { parent: string; at: number } => {
    const root = read()!.budget.root;
    const id = cursor();
    const item = id === null ? null : findItem(root, id);
    if (!item || item === root) return { parent: '', at: root.children.length };
    if (item.chapter && inside) return { parent: item.id, at: item.children.length };
    const parent = parentOf(item.id) ?? root;
    return { parent: parent.id, at: parent.children.indexOf(item) + 1 };
  };

  const add: TableEditing['add'] = (what) => {
    if (!read() || !grid.commit()) return;
    let to = place(what !== 'chapter');
    const item = cursor() === null ? null : findItem(read()!.budget.root, cursor()!);
    if (what === 'chapter' && item && !item.chapter) {
      // After the chapter that the item is in.
      const parent = parentOf(item.id);
      const above = parent && parent.id !== '' ? parentOf(parent.id) : null;
      if (parent && above) to = { parent: above.id, at: above.children.indexOf(parent) + 1 };
    }
    if (to.parent !== '') host.open(to.parent);
    if (!run({ do: 'add', ...to, chapter: what !== 'item' })) return;
    grid.go(row(), 'summary');
    grid.focus();
    grid.start();
  };

  const removeNow: TableEditing['removeNow'] = (ids) => {
    const first = Math.min(...ids.map((id) => rows().findIndex((r) => r.item.id === id)).filter((i) => i >= 0));
    setDialog(null);
    if (!run({ do: 'delete', ids })) return;
    // To the one that takes its place, to go on with the keyboard.
    if (Number.isFinite(first) && rows().length > 0) grid.go(Math.min(first, rows().length - 1));
    grid.focus();
  };
  const remove = (): void => {
    const now = read();
    if (!now || !grid.commit() || chosen().size === 0) return;
    const items = topmost(now.budget.root, chosen());
    const ids = items.map((i) => i.id);
    let going: Set<string>;
    try {
      const { moved } = editBudget(now, { do: 'delete', ids }).ids;
      going = new Set([...moved].flatMap(([id, to]) => (to === null ? [id] : [])));
    } catch (err) {
      if (err instanceof EditError) return void setProblem(refusal(err.reason));
      throw err;
    }
    const count = (item: BudgetItem): number => item.children.reduce((sum, c) => sum + count(c), 1);
    const expected = items.reduce((sum, i) => sum + count(i), 0);
    const { certified, linked } = touched(going, state().certifications, host.plan());
    const elsewhere = going.size > expected;
    if (certified === 0 && linked === 0 && !elsewhere) return removeNow(ids);
    setDialog({ kind: 'delete', ids, items: going.size, certified, linked, elsewhere });
  };

  const duplicate = (): void => {
    if (chosen().size > 0 && grid.commit()) run({ do: 'duplicate', ids: [...chosen()] });
  };
  const move = (step: 1 | -1): void => {
    const now = read();
    if (!now || !grid.commit()) return;
    const items = topmost(now.budget.root, chosen());
    const parents = new Set(items.map((i) => parentOf(i.id)));
    const [parent] = parents;
    if (!parent) return;
    if (parents.size > 1) return void setProblem(t('cost.edit.moveTogether'));
    const at = items.map((i) => parent.children.indexOf(i));
    const to = step < 0 ? Math.min(...at) - 1 : Math.max(...at) + 2;
    if (to < 0 || to > parent.children.length) return;
    run({ do: 'move', ids: items.map((i) => i.id), parent: parent.id, at: to });
  };

  // --- Clipboard ---------------------------------------------------------------
  const take = (cutting: boolean): { id: string; clip: BudgetClip } | null => {
    const now = read();
    if (!now || chosen().size === 0) return null;
    const taken = { id: crypto.randomUUID?.() ?? `${Math.random()}`, clip: clipOf(now.budget, chosen()) };
    setClipboard(taken);
    setCut(cutting ? new Set(taken.clip.items.map((i) => i.id)) : new Set<string>());
    setProblem(null);
    return taken;
  };
  const insert: TableEditing['insert'] = (clip, parent, at, rename = true) => {
    setDialog(null);
    if (parent !== '') host.open(parent);
    run({ do: 'insert', parent, at, clip, conflict: rename ? 'rename' : 'keep' });
    grid.focus();
  };
  const put = (clip: BudgetClip): void => {
    const now = read();
    if (!now || !grid.commit()) return;
    const here = cursor() === null ? null : findItem(now.budget.root, cursor()!);
    // A chapter goes next to another one, and an item into it.
    const to = place(!(clip.items[0]?.chapter && here?.chapter));
    if (cut().size > 0 && clip === clipboard()?.clip) {
      if (to.parent !== '') host.open(to.parent);
      run({ do: 'move', ids: [...cut()], ...to });
      return;
    }
    const codes = conflictsOf(now.budget, clip);
    if (codes.length > 0) setDialog({ kind: 'conflict', clip, ...to, codes });
    else insert(clip, to.parent, to.at);
  };
  const onCopy: TableEditing['onCopy'] = (event, cutting) => {
    const now = read();
    if (!host.editing() || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || !now) return;
    const taken = take(cutting);
    if (!taken || !event.clipboardData) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', clipToTable(taken.clip, now.budget, now.amounts));
    event.clipboardData.setData(CLIP_ID, taken.id);
    // With what another tab, or another day, needs to put them in its budget.
    if (Object.keys(taken.clip.concepts).length <= MAX_TEXT) event.clipboardData.setData(CLIP_TYPE, clipToBc3(taken.clip, now.budget));
  };
  const onPaste: TableEditing['onPaste'] = (event) => {
    if (!host.editing() || event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    const data = event.clipboardData;
    if (!data) return;
    event.preventDefault();
    const mine = clipboard();
    if (mine && data.getData(CLIP_ID) === mine.id) return put(mine.clip);
    const text = data.getData(CLIP_TYPE) || data.getData('text/plain');
    const clip = isBc3Text(text) ? clipFromBc3(text) : null;
    if (clip) put(clip);
    else setProblem(t('cost.edit.nothingToPaste'));
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!host.editing() || grid.onKeyDown(event)) return;
    if (event.target !== host.table()) return;
    const ctrl = event.ctrlKey || event.metaKey;
    const item = itemAt(row());
    const does = (what: () => void) => {
      event.preventDefault();
      event.stopPropagation();
      what();
    };
    const key = event.key.toLowerCase();
    if (event.altKey) {
      if (key === 'arrowup' || key === 'arrowdown') does(() => move(key === 'arrowup' ? -1 : 1));
      else if (key === 'insert') does(() => add('chapter'));
      return;
    }
    if (key === 'delete') does(remove);
    else if (key === 'insert' && !ctrl && !event.shiftKey) does(() => add('item'));
    else if (key === ' ') does(() => item && item.children.length > 0 && host.toggle(item.id));
    else if (ctrl && key === 'd') does(duplicate);
    else if (ctrl && key === 'a') does(() => setSeveral(new Set(rows().map((r) => r.item.id))));
    else if (key === 'escape' && (cut().size > 0 || several().size > 0 || problem())) {
      does(() => (setCut(new Set<string>()), setSeveral(new Set<string>()), setProblem(null)));
    }
  };

  return {
    editor: { run, say: setProblem, picked: host.picked },
    grid,
    cursor,
    problem,
    dialog,
    setDialog,
    chosen,
    cut,
    settle,
    press(index, column, extend) {
      pressing = true;
      grid.go(index, column, extend);
      pressing = false;
      if (state().selectedId !== null) settle();
    },
    canPaste: () => clipboard() !== null,
    choose(id, event) {
      if (!event.ctrlKey && !event.metaKey) return false;
      const next = new Set(chosen());
      if (!next.delete(id)) next.add(id);
      setSeveral(next);
      return true;
    },
    add,
    remove,
    removeNow,
    duplicate,
    move,
    copy(cutting) {
      const now = read();
      const taken = take(cutting);
      grid.focus();
      // The panel can paste it anyway. This is for a spreadsheet, and a browser may not allow it.
      if (taken && now) void navigator.clipboard?.writeText(clipToTable(taken.clip, now.budget, now.amounts)).catch(() => undefined);
    },
    paste() {
      const mine = clipboard();
      if (mine) put(mine.clip);
      grid.focus();
    },
    insert,
    onKeyDown,
    onCopy,
    onPaste
  };
}
