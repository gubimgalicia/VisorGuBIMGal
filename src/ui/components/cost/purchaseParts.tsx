import { createMemo, createSignal, For, Show, type Accessor, type Component, type JSX } from 'solid-js';
import type { ExtraRow, ExtraTables } from '../../../domain/cost/budgetExtras';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import { leavesOf } from '../../../domain/cost/costLinks';
import type { BudgetChange } from '../../../domain/cost/editBudget';
import type { PurchaseLine } from '../../../domain/cost/purchaseData';
import { materialLine, nextLineId, otherLine, papersOf, resourcesOf, supplierName, workLine, workOf, type PurchaseTable } from '../../../domain/cost/purchases';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { BudgetItem } from '../../../domain/cost/types';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import { Plus } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetTools } from './budgetTools';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney, parseAmount } from './costFormat';
import { numberText } from './editText';
import styles from './Purchases.module.css';

const FOUND = 8;

/** What every view of the purchases works with. */
export interface Purchases {
  read: Accessor<ReadBudget>;
  tools: BudgetTools;
  budgetName: Accessor<string>;
  /** The item that is selected in the budget. */
  selectedId: Accessor<string | null>;
  /** False when it cannot be, and it says why. */
  run: (change: BudgetChange) => boolean;
  put: <T extends PurchaseTable>(table: T, key: string, paper: ExtraTables[T] | null) => boolean;
  say: (text: string | null) => void;
  /** The one that is open in each view. */
  chosen: (table: PurchaseTable) => string | null;
  /** Goes to the view of that table, with that one open. */
  open: (table: PurchaseTable, key: string | null) => void;
}

export interface PurchasesProps {
  store: BudgetPanelStore;
  tools: BudgetTools;
  read: ReadBudget;
  selectedId: string | null;
  canUndo: boolean;
  budgetName: string;
}
/** For a panel with views of those papers. `show`: goes to the view of a table. */
export function createPurchases(props: PurchasesProps, show: (table: PurchaseTable) => void): { on: Purchases; problem: Accessor<string | null>; say: (text: string | null) => void } {
  const [chosen, setChosen] = createSignal<Partial<Record<PurchaseTable, string | null>>>({});
  const [problem, say] = createSignal<string | null>(null);
  const run = (change: BudgetChange): boolean => {
    const refused = props.store.edit(change);
    say(refused && t(`cost.edit.no.${refused}`));
    return refused === null;
  };
  const on: Purchases = {
    read: () => props.read,
    tools: props.tools,
    budgetName: () => props.budgetName,
    selectedId: () => props.selectedId,
    run,
    put: (table, key, paper) => run({ do: 'extras', rows: [[table, key, paper] as unknown as ExtraRow] }),
    say,
    chosen: (table) => chosen()[table] ?? null,
    open: (table, key) => {
      if (key !== null) setChosen((now) => ({ ...now, [table]: key }));
      show(table);
    }
  };
  return { on, problem, say };
}

/** Those of a table, and the one that is open: the last one when none has been chosen. */
export function createPapers<T extends PurchaseTable>(on: Purchases, table: T) {
  const papers = createMemo(() => new Map(papersOf(on.read().budget, table)));
  const keys = createMemo(() => [...papers().keys()], [], { equals: (a, b) => a.length === b.length && a.every((key, i) => key === b[i]) });
  const key = createMemo(() => (papers().has(on.chosen(table) ?? '') ? on.chosen(table) : (keys().at(-1) ?? null)));
  return { papers, keys, key };
}

export const signedMoney = (value: number, read: ReadBudget): string => `${value > 0 ? '+' : ''}${formatMoney(value, read.budget)}`;
/** A price keeps the decimals that it was written with. */
export const priceText = (value: number): string => formatNumber(value, { minimumFractionDigits: 2, maximumFractionDigits: 6 });
/** Goes to it once it is on screen. */
export const focusSoon = (testid: string): void => queueMicrotask(() => document.querySelector<HTMLElement>(`[data-testid="${testid}"]`)?.focus());

export const PaperList: Component<{
  label: string;
  empty: string;
  keys: readonly string[];
  current: string | null;
  columns: string;
  testid: string;
  onChoose: (key: string) => void;
  children: (key: string) => JSX.Element;
}> = (props) => (
  <div class={orders.list} role="list" aria-label={props.label} data-lazy-scroll>
    <Show when={props.keys.length > 0} fallback={<p class={edit.hint}>{props.empty}</p>}>
      <LazyRows items={props.keys} rowPx={27}>
        {(key) => (
          <div role="listitem">
            <button type="button" class={orders.order} style={{ 'grid-template-columns': props.columns }} aria-pressed={props.current === key} data-testid={props.testid} data-key={key} onClick={() => props.onChoose(key)}>
              {props.children(key)}
            </button>
          </div>
        )}
      </LazyRows>
    </Show>
  </div>
);

export const Field: Component<{ label: string; title?: string; value: string; testid?: string; type?: 'text' | 'date' | 'email' | 'tel'; disabled?: boolean; wide?: boolean; onWrite: (text: string) => void }> = (props) => (
  <label title={props.title} classList={{ [styles.wide]: props.wide }}>
    <span>{props.label}</span>
    <input type={props.type ?? 'text'} class="input" disabled={props.disabled} data-testid={props.testid} value={props.value} onChange={(event) => props.onWrite(event.currentTarget.value.trim())} />
  </label>
);

export const NoteField: Component<{ value: string; testid?: string; onWrite: (text: string) => void }> = (props) => (
  <label class={orders.whole}>
    <span>{t('cost.purchases.note')}</span>
    <textarea class="input" rows={2} data-testid={props.testid} value={props.value} onChange={(event) => props.onWrite(event.currentTarget.value)} />
  </label>
);

export const Figure: Component<{ label: string; value: string; testid?: string; title?: string; bad?: boolean }> = (props) => (
  <div title={props.title}>
    <dt>{props.label}</dt>
    <dd data-testid={props.testid} classList={{ [styles.bad]: props.bad }}>
      {props.value}
    </dd>
  </div>
);

/** A figure to write. `empty`: what nothing written means; without it, it goes back to the one that it had. */
export const NumberField: Component<{
  value: number | null;
  empty?: number | null;
  label: string;
  field?: string;
  disabled?: boolean;
  placeholder?: string;
  title?: string;
  on: Pick<Purchases, 'say'>;
  onWrite: (value: number | null) => void;
  /** Several cells of a spreadsheet, one under another. */
  onPasteColumn?: (values: Array<number | null>) => void;
}> = (props) => {
  const shown = () => (props.value === null ? '' : numberText(props.value));
  const write = (input: HTMLInputElement) => {
    const text = input.value.trim();
    const value = text === '' ? (props.empty === undefined ? props.value : props.empty) : parseAmount(text.replace(/^\+/, ''), getIntlLocale());
    if (value === null && text !== '') props.on.say(t('cost.edit.notNumber', { text }));
    else if (value !== props.value) props.onWrite(value);
    input.value = shown();
  };
  const paste = (event: ClipboardEvent) => {
    const cells = (event.clipboardData?.getData('text/plain') ?? '').replace(/(\r?\n)+$/, '').split(/\r?\n/);
    if (!props.onPasteColumn || cells.length < 2) return;
    event.preventDefault();
    const values = cells.map((cell) => (cell.trim() === '' ? null : parseAmount(cell.trim(), getIntlLocale())));
    const wrong = cells.find((cell, i) => cell.trim() !== '' && values[i] === null);
    if (wrong !== undefined) props.on.say(t('cost.edit.notNumber', { text: wrong.trim() }));
    else props.onPasteColumn(values);
  };
  return (
    <input
      type="text"
      inputmode="decimal"
      class={`input ${orders.num}`}
      disabled={props.disabled}
      data-field={props.field}
      placeholder={props.placeholder}
      title={props.title}
      aria-label={props.label}
      value={shown()}
      onChange={(event) => write(event.currentTarget)}
      onPaste={paste}
    />
  );
};

/** Between 0 and 100. */
export const PercentField: Component<{ on: Pick<Purchases, 'say'>; label: string; field: string; title?: string; disabled?: boolean; value: number; onWrite: (value: number) => void }> = (props) => (
  <label title={props.title}>
    <span>{props.label}</span>
    <NumberField on={props.on} field={props.field} label={props.label} disabled={props.disabled} value={props.value} empty={0} onWrite={(value) => (value! >= 0 && value! <= 100 ? props.onWrite(value!) : props.on.say(t('cost.purchases.badPercent')))} />
  </label>
);

export const SupplierField: Component<{ on: Purchases; testid: string; disabled?: boolean; value: string | null; onChange: (key: string | null) => void }> = (props) => (
  <label class={styles.wide}>
    <span>{t('cost.suppliers.one')}</span>
    <select class="select" disabled={props.disabled} data-testid={props.testid} value={props.value ?? ''} onChange={(event) => props.onChange(event.currentTarget.value || null)}>
      <option value="">{t('cost.requests.supplier')}</option>
      <For each={papersOf(props.on.read().budget, 'suppliers').map(([key]) => key)}>
        {(key) => (
          <option value={key} selected={key === props.value}>
            {supplierName(props.on.read().budget, key) || t('cost.suppliers.unnamed')}
          </option>
        )}
      </For>
    </select>
  </label>
);

type LineText = 'code' | 'summary' | 'unit';
interface LineProps {
  line: PurchaseLine;
  locked: boolean;
  onChange: (fields: Partial<PurchaseLine>) => void;
}
const LINE_TEXTS: ReadonlyArray<readonly [LineText, 'cost.colCode' | 'cost.colSummary' | 'cost.colUnit']> = [['code', 'cost.colCode'], ['summary', 'cost.colSummary'], ['unit', 'cost.colUnit']];

/** The first cells of a line. What is of the budget is called as it was when it came; anything else is written. */
export const LineCells: Component<LineProps & { on: Purchases }> = (props) => (
  <>
    <For each={LINE_TEXTS}>{([field, label]) => <TextCell {...props} field={field} label={t(label)} />}</For>
    <Show when={!props.locked} fallback={<span class={orders.num}>{numberText(props.line.quantity)}</span>}>
      <NumberField on={props.on} field="quantity" label={t('cost.purchases.quantityOf', { code: props.line.code })} value={props.line.quantity} empty={0} onWrite={(quantity) => props.onChange({ quantity: quantity! })} />
    </Show>
  </>
);

const TextCell: Component<LineProps & { field: LineText; label: string }> = (props) => (
  <Show when={props.line.kind === 'other' && !props.locked} fallback={<span title={props.line[props.field]}>{props.line[props.field]}</span>}>
    <input type="text" class="input" data-field={props.field} aria-label={props.label} value={props.line[props.field]} onChange={(event) => props.onChange({ [props.field]: event.currentTarget.value.trim() })} />
  </Show>
);

/** The lines by their place: one that changes keeps its row, and the keyboard with it. */
export const LineRows: Component<{ count: number; children: (at: number) => JSX.Element }> = (props) => {
  const places = createMemo(() => Array.from({ length: props.count }, (_, i) => i), [], { equals: (a, b) => a.length === b.length });
  return (
    <LazyRows items={places()} rowPx={29}>
      {(at) => props.children(at)}
    </LazyRows>
  );
};

/** To add works, materials, whole chapters or anything else. */
export const LineAdder: Component<{ on: Purchases; lines: readonly PurchaseLine[]; named?: readonly string[]; onAdd: (lines: PurchaseLine[]) => void }> = (props) => {
  const [query, setQuery] = createSignal('');
  const [chapter, setChapter] = createSignal('');
  const read = () => props.on.read();
  const isBought = (item: BudgetItem) => !read().amounts.percentItems.has(item.id);
  const selected = createMemo(() => {
    const id = props.on.selectedId();
    const item = id === null ? undefined : workOf(read().budget, id);
    return item && isBought(item) ? item : null;
  });
  const chapters = createMemo(() => {
    const all: Array<{ item: BudgetItem; text: string }> = [];
    const visit = (item: BudgetItem) => {
      if (!item.chapter) return;
      if (item.id) all.push({ item, text: `${item.code} ${titleOf(read().budget, item.concept)}` });
      item.children.forEach(visit);
    };
    visit(read().budget.root);
    return all;
  });
  const found = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    if (words.length === 0) return [];
    const { budget } = read();
    const matches = (code: string, summary: string) => {
      const text = searchable(`${code} ${summary}`);
      return words.every((w) => text.includes(w));
    };
    const some: Array<{ text: string; kind: 'work' | 'material'; line: (id: string) => PurchaseLine }> = [];
    for (const item of leavesOf(budget.root)) {
      if (some.length === FOUND) break;
      const title = titleOf(budget, item.concept);
      if (isBought(item) && matches(item.code, title)) some.push({ kind: 'work', text: `${item.code} ${title}`, line: (id) => workLine(budget, item, id) });
    }
    const works = some.length;
    for (const r of resourcesOf(read())) {
      if (some.length === works + FOUND) break;
      if (matches(r.code, r.summary)) some.push({ kind: 'material', text: `${r.code} ${r.summary}`, line: (id) => materialLine(r, id) });
    }
    return some;
  });
  const add = (make: Array<(id: string) => PurchaseLine>) => {
    let next = Number(nextLineId(props.lines, props.named).slice(1));
    const added = make.map((line) => line(`l${next++}`));
    setQuery('');
    props.onAdd(added);
  };
  const addChapter = () => {
    const from = chapters().find((c) => c.item.id === chapter());
    if (!from) return;
    const here = new Set(props.lines.flatMap((l) => (l.kind === 'work' ? [l.ref] : [])));
    const items = leavesOf(from.item).filter((item) => isBought(item) && item.quantity !== 0 && !here.has(item.id));
    if (items.length === 0) props.on.say(t('cost.purchases.nothingToAdd'));
    else add(items.map((item) => (id) => workLine(read().budget, item, id)));
  };
  return (
    <>
      <div class={orders.bar}>
        <Show when={selected()}>
          {(item) => (
            <button type="button" class="btn btn-secondary btn-xs" data-testid="purchase-add-selected" title={titleOf(read().budget, item().concept)} onClick={() => add([(id) => workLine(read().budget, item(), id)])}>
              <Plus size={12} />
              <span>{t('cost.purchases.add', { code: item().code })}</span>
            </button>
          )}
        </Show>
        <input type="search" class="input" value={query()} placeholder={t('cost.purchases.search')} aria-label={t('cost.purchases.search')} data-testid="purchase-search" onInput={(event) => setQuery(event.currentTarget.value)} />
        <select class="select" aria-label={t('cost.purchases.chapter')} data-testid="purchase-chapter" value={chapter()} onChange={(event) => setChapter(event.currentTarget.value)}>
          <option value="">{t('cost.purchases.chapter')}</option>
          <For each={chapters()}>{(c) => <option value={c.item.id}>{c.text}</option>}</For>
        </select>
        <button type="button" class="btn btn-secondary btn-xs" disabled={chapter() === ''} data-testid="purchase-add-chapter" onClick={addChapter}>
          <Plus size={12} />
          <span>{t('cost.purchases.addChapter')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" title={t('cost.purchases.addOtherTitle')} data-testid="purchase-add-other" onClick={() => add([otherLine])}>
          <Plus size={12} />
          <span>{t('cost.purchases.addOther')}</span>
        </button>
      </div>
      <Show when={query().trim() !== ''}>
        <div class={orders.found}>
          <For each={found()} fallback={<p class={edit.hint}>{t('cost.noMatches')}</p>}>
            {(one) => (
              <button type="button" class="btn btn-ghost btn-xs" data-testid="purchase-found" data-kind={one.kind} onClick={() => add([one.line])}>
                {one.text}
                <Show when={one.kind === 'material'}>
                  <em class={styles.tag}>{t('cost.purchases.material')}</em>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
};
