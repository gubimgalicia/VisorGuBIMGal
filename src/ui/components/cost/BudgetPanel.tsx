import { createEffect, createMemo, createSignal, For, Match, on, Show, Switch, untrack, type Component } from 'solid-js';
import type { Bc3Warning } from '../../../domain/cost/bc3Read';
import { budgetRows, findItem, firstExpanded, titleOf, type BudgetRow } from '../../../domain/cost/budgetRows';
import type { Bc3Charset } from '../../../domain/cost/charset';
import { isExtrasFile } from '../../../domain/cost/extrasFile';
import { budgetMargins, costOf, kOf, type BudgetMargins } from '../../../domain/cost/itemCosts';
import { priceSetCount } from '../../../domain/cost/priceSets';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf, type BudgetItem } from '../../../domain/cost/types';
import { formatNumber, t } from '../../i18n';
import { useStore } from '../../stores/useStore';
import type { ItemElements } from '../../viewer/budgetElements';
import { AlertTriangle, ChevronDown, ChevronRight, ExternalLink, FileSpreadsheet, Maximize2, Minimize2, PanelBottom, Pencil, Plus, Save, Search, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import { BudgetEditRow } from './BudgetEditRow';
import { BudgetItemDetail } from './BudgetItemDetail';
import { BudgetPlanBar, type BudgetPlan } from './BudgetPlanBar';
import { BudgetAssistantButton, BudgetReportsButtons, BudgetSpreadsheetImportButton, CarbonFootprintButton, CertificationsView, CompareView, MaintenanceManualButton, ParametricPricesButton, PlanMeasureButton, PriceBanksButton, QualityControlButton, SafetyHealthButton, SpecificationsButton, WasteManagementButton } from './BudgetToolViews';
import type { BudgetPanelStore } from './budgetBridge';
import type { BudgetFiles } from './budgetFiles';
import type { BudgetColors, BudgetTools } from './budgetTools';
import styles from './BudgetPanel.module.css';
import { formatMoney, formatQuantity, formatShare } from './costFormat';
import { EditBar, EditStatus } from './EditBar';
import { EditDialogs, NewBudgetDialog } from './EditDialogs';
import { ChangeOrdersPanel } from './ChangeOrdersPanel';
import { PurchasesPanel } from './PurchasesPanel';
import { ResultsPanel } from './ResultsPanel';
import { CostCell, CostToolDialog, formatK, KCell, MarginBar, MarginCells } from './MarginCells';
import { PriceSetsDialog, setName } from './PriceSetsDialog';
import { createTableEditing, type EditColumn } from './tableEditing';

const ROW_PX = 26;
const CHARSETS: readonly Bc3Charset[] = ['ANSI', '850', '437', 'UTF-8'];

/** Problems that change what the budget says, and not only how the file is written. */
const SERIOUS: ReadonlySet<Bc3Warning['kind']> = new Set([
  'badNumber', 'missingConcept', 'repeatedChapter', 'cycle', 'tooLarge', 'noRoot', 'orphanMeasurement',
  'quantityMismatch', 'yieldMismatch', 'chapterQuantity', 'badFormula', 'looseChapter', 'priceMismatch'
]);

type BudgetView = 'items' | 'compare' | 'certify' | 'orders' | 'purchases' | 'results';
const VIEWS: readonly BudgetView[] = ['items', 'compare', 'certify', 'orders', 'purchases', 'results'];
/** A price bank has nothing to change nor to buy. */
const ONLY_OF_WORKS: readonly BudgetView[] = ['orders', 'purchases', 'results'];
const COLUMN_LABELS = { code: 'cost.colCode', unit: 'cost.colUnit', summary: 'cost.colSummary', quantity: 'cost.colQuantity', price: 'cost.colPrice', cost: 'cost.margins.colCost', k: 'cost.margins.colK' } as const;
const VIEW_LABELS = { items: 'cost.viewItems', compare: 'cost.viewCompare', certify: 'cost.viewCertify', orders: 'cost.orders.view', purchases: 'cost.purchases.view', results: 'cost.results.view' } as const;

/** The budget of a BC3 file: chapters, items, amounts and where each quantity and price come from. */
export const BudgetPanel: Component<{
  store: BudgetPanelStore;
  /** Those of the selected item. */
  elements: ItemElements | null;
  onFrame: () => void;
  onIsolate: () => void;
  /** Null without a plan: the budget is of use on its own. */
  plan: BudgetPlan | null;
  tools: BudgetTools;
  files: BudgetFiles;
  /** Items of the element selected in the 3D view, the most expensive first. */
  marked: readonly string[];
  /** Something about the panel itself, such as a window that the browser did not open. */
  notice?: string | null;
  onDismissNotice?: () => void;
  /** Under the model: to a window of its own, and the size of the panel. */
  onDetach?: () => void;
  maximised?: boolean;
  onMaximise?: (maximised: boolean) => void;
  onClose?: () => void;
  /** In its own window: back under the model. */
  onDock?: () => void;
}> = (props) => {
  let fileRef!: HTMLInputElement;
  let tableRef: HTMLDivElement | undefined;
  const state = useStore(props.store);
  const [query, setQuery] = createSignal('');
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [warningsOpen, setWarningsOpen] = createSignal(false);

  const [onlyPending, setOnlyPending] = createSignal(false);
  const [view, setView] = createSignal<BudgetView>('items');
  const [editing, setEditing] = createSignal(false);
  const [creating, setCreating] = createSignal(false);
  const [costsOn, setCostsOn] = createSignal(false);
  const [tool, setTool] = createSignal(false);
  const [pricesOpen, setPricesOpen] = createSignal(false);

  const read = createMemo(() => state().read);
  const shown = createMemo(() => state().shown);
  /** The columns of the cost. A price bank sells nothing. */
  const costs = createMemo(() => costsOn() && read()?.budget.kind !== 'priceBank');
  const figures = createMemo(() => read(), null, { equals: (a, b) => a?.amounts === b?.amounts && a?.budget.extras?.costs === b?.budget.extras?.costs && a?.budget.root === b?.budget.root });
  const margins = createMemo(() => {
    const now = figures();
    return costs() && now ? budgetMargins(now) : null;
  });
  createEffect(on(shown, () => setView('items'), { defer: true }));
  // Another file, or the same one read again. What is changed here leaves the warnings of the file as they were.
  const opened = createMemo(() => read()?.warnings ?? null);
  createEffect(
    on(opened, () => {
      const now = untrack(read);
      setQuery('');
      setOnlyPending(false);
      setWarningsOpen(false);
      setExpanded(now ? firstExpanded(now.budget.root) : new Set<string>());
    })
  );
  const rows = createMemo(() => {
    const now = read();
    return now ? budgetRows(now.budget, expanded(), query(), onlyPending() ? props.plan?.allocation.pending : undefined) : [];
  });
  const revision = createMemo(() => state().revision);
  // A chapter that has another code is still open.
  createEffect(
    on(
      revision,
      () => {
        const { move, revision: now } = state();
        if (!move || move.to !== now || move.ids.moved.size === 0) return;
        const { moved } = move.ids;
        setExpanded((last) => new Set([...last].flatMap((id) => (moved.has(id) ? (moved.get(id) ?? []) : [id]))));
      },
      { defer: true }
    )
  );
  const selected = createMemo(() => {
    const id = state().selectedId;
    const now = read();
    return now && id !== null ? findItem(now.budget.root, id) : null;
  });

  /** Its chapters open, and the table goes to it. */
  const reveal = (id: string, keepSearch = false): void => {
      const chapters = id.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
      if (!keepSearch && (query().trim() !== '' || onlyPending()) && !rows().some((row) => row.item.id === id)) {
        setQuery('');
        setOnlyPending(false);
      }
      setExpanded((last) => (chapters.every((c) => last.has(c)) ? last : new Set([...last, ...chapters])));
      queueMicrotask(() => {
        const index = rows().findIndex((row) => row.item.id === id);
        if (!tableRef || index < 0) return;
        const top = (index + 1) * ROW_PX;
        const { scrollTop, clientHeight } = tableRef;
        // The titles of the columns stay on top.
        if (top - ROW_PX < scrollTop || top + ROW_PX > scrollTop + clientHeight) {
          tableRef.scrollTop = Math.max(0, top - clientHeight / 2);
        }
      });
  };
  // The item may come from the 3D view.
  const selectedId = createMemo(() => state().selectedId);
  createEffect(on([selectedId, opened], ([id]) => id !== null && reveal(id)));
  const marked = createMemo(() => new Set(props.marked));
  const firstMarked = createMemo(() => props.marked[0]);
  // Looking at an element is no reason to lose what was being searched for.
  createEffect(on(firstMarked, (id) => id !== undefined && untrack(read) && reveal(id, true)));

  const toggle = (id: string) =>
    setExpanded((last) => {
      const next = new Set(last);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const table = createTableEditing({
    store: props.store,
    state,
    read,
    rows,
    editing,
    plan: () => props.plan,
    picked: () => props.files.picked(),
    costs,
    toggle,
    open: (id) => setExpanded((last) => (last.has(id) ? last : new Set([...last, id]))),
    table: () => tableRef
  });
  /** What the keyboard is on, for a screen reader: the focus is on the table and not on the cell. */
  const cursorText = () => {
    const row = rows()[table.grid.row()];
    const now = read();
    if (!row || !now) return '';
    const column = table.grid.column();
    const { item } = row;
    const figures = now.amounts.items.get(item.id);
    const said = {
      code: item.code,
      unit: conceptOf(now.budget, item.concept)?.unit ?? '',
      summary: titleOf(now.budget, item.concept),
      quantity: item.chapter ? '' : formatQuantity(item.quantity, now.budget),
      price: item.chapter ? '' : formatMoney(figures?.price ?? 0, now.budget),
      cost: item.chapter || costOf(now.budget, item) === undefined ? t('cost.margins.without') : formatMoney(costOf(now.budget, item)!, now.budget),
      k: formatK(kOf(margins()?.items.get(item.id)?.sale ?? 0, margins()?.items.get(item.id)?.cost ?? 0))
    }[column];
    return `${item.code}, ${t(COLUMN_LABELS[column])}: ${said}`;
  };
  /** To the next item without a cost, after the selected one, and round again. */
  const nextMissing = (): void => {
    const missing = margins()?.missing ?? [];
    if (missing.length === 0 || !table.grid.commit()) return;
    const left = new Set(missing);
    let first: string | null = null;
    let found: string | null = null;
    let passed = false;
    const from = state().selectedId;
    const visit = (item: BudgetItem): void => {
      if (found !== null) return;
      if (left.has(item.id)) {
        first ??= item.id;
        if (passed) found = item.id;
      }
      if (item.id === from) passed = true;
      item.children.forEach(visit);
    };
    visit(read()!.budget.root);
    const id = found ?? first;
    if (id === null) return;
    props.store.select(id);
    reveal(id);
    if (!editing()) return;
    queueMicrotask(() => {
      table.grid.go(rows().findIndex((r) => r.item.id === id), 'cost');
      table.grid.focus();
    });
  };
  const isUnsaved = () => state().revision !== state().saved;
  const isDataUnsaved = () => state().revision !== state().dataSaved;
  /** The commands of the whole panel. The table and the inputs have had their turn. */
  const onKeyDown = (event: KeyboardEvent): void => {
    if (!read() || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    if (key === 's') {
      event.preventDefault();
      if (table.grid.commit()) props.files.save();
      return;
    }
    const isText = event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
    // The change orders and the purchases are written without «Edit», as the certifications.
    if (isText || !(ONLY_OF_WORKS.includes(view()) || (editing() && view() === 'items'))) return;
    if (key === 'z' || key === 'y') {
      event.preventDefault();
      if (key === 'y' || event.shiftKey) props.store.redoEdit();
      else props.store.undoEdit();
    }
  };

  const replacedText = () => {
    const { replaced, read: now } = state();
    if (!replaced?.kept) return t(replaced?.adoptable ? 'cost.certAsk' : 'cost.edit.replaced');
    const { before, now: after, dataLeft } = replaced;
    const data = dataLeft === undefined ? [] : [t('cost.extras.kept'), ...(dataLeft > 0 ? [t('cost.extras.left', { count: dataLeft })] : [])];
    if (state().certifications.length === 0 && data.length > 0) return data.join(' ');
    if (!now || before === undefined || after === undefined || before === after) return [t('cost.certKept'), ...data].join(' ');
    return [t('cost.certKeptOther', { before: formatMoney(before, now.budget), now: formatMoney(after, now.budget) }), ...data].join(' ');
  };

  const openFile = (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (isExtrasFile(file.name)) props.files.openData(file);
    else void props.store.open(file);
  };

  return (
    <section
      class={styles.panel}
      tabIndex={-1}
      aria-label={t('cost.title')}
      aria-busy={state().reading !== null}
      data-testid="budget-panel"
      onKeyDown={(event) => {
        // The viewer's one-letter CAD shortcuts must not fire from here.
        if (event.key !== 'Escape') event.stopPropagation();
        onKeyDown(event);
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept=".bc3,.datos5d"
        hidden
        data-testid="budget-file"
        onChange={(event) => openFile(event.currentTarget)}
      />
      <div class={styles.toolbar}>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-open" onClick={() => fileRef.click()}>
          <Upload size={12} />
          <span>{t('cost.open')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-new" onClick={() => setCreating(true)}>
          <Plus size={12} />
          <span>{t('cost.edit.new')}</span>
        </button>
        <BudgetSpreadsheetImportButton store={props.store} />
        <Show when={read()}>
          <button
            type="button"
            class={`btn btn-secondary btn-xs ${edit.toggle}`}
            aria-pressed={editing()}
            data-testid="budget-edit"
            title={t('cost.edit.editTitle')}
            onClick={() => {
              if (!table.grid.commit()) return;
              setEditing((on) => !on);
              setOnlyPending(false);
              setView('items');
            }}
          >
            <Pencil size={12} />
            <span>{t('cost.edit.edit')}</span>
          </button>
          <button
            type="button"
            class={`btn btn-secondary btn-xs ${isUnsaved() ? edit.unsaved : ''}`}
            title={t(isUnsaved() ? 'cost.edit.unsavedTitle' : 'cost.edit.saveTitle')}
            disabled={props.files.saving()}
            data-testid="budget-save"
            data-unsaved={isUnsaved() || undefined}
            onClick={() => table.grid.commit() && props.files.save()}
          >
            <Save size={12} />
            <span>{t(props.files.saving() ? 'cost.edit.saving' : isUnsaved() ? 'cost.edit.saveUnsaved' : 'cost.edit.save')}</span>
          </button>
          <Show when={read()?.budget.extras}>
            <button
              type="button"
              class={`btn btn-secondary btn-xs ${isDataUnsaved() ? edit.unsaved : ''}`}
              title={t(isDataUnsaved() ? 'cost.extras.unsavedTitle' : 'cost.extras.saveTitle')}
              disabled={props.files.saving()}
              data-testid="budget-save-data"
              data-unsaved={isDataUnsaved() || undefined}
              onClick={() => table.grid.commit() && props.files.saveData()}
            >
              <Save size={12} />
              <span>{t(isDataUnsaved() ? 'cost.extras.saveUnsaved' : 'cost.extras.save')}</span>
            </button>
          </Show>
        </Show>
        <Show when={state().source}>
          {(source) => (
            <span class={styles.fileName} title={source().name}>
              {source().name}
            </span>
          )}
        </Show>
        <Show when={read()}>
          {(now) => (
            <>
              <div class={styles.views} role="group" aria-label={t('cost.views')}>
                <For each={now().budget.kind === 'priceBank' ? VIEWS.filter((id) => !ONLY_OF_WORKS.includes(id)) : VIEWS}>
                  {(id) => (
                    <button
                      type="button"
                      class="btn btn-secondary btn-xs"
                      aria-pressed={view() === id}
                      data-testid={`budget-view-${id}`}
                      onClick={() => setView(id)}
                    >
                      {t(VIEW_LABELS[id])}
                    </button>
                  )}
                </For>
              </div>
              {/* The certifications have their own, for the one on screen. */}
              <Show when={view() !== 'certify'}>
                <BudgetReportsButtons compact tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <PriceBanksButton compact store={props.store} read={now()} />
                <ParametricPricesButton compact store={props.store} read={now()} />
                <PlanMeasureButton compact store={props.store} read={now()} selectedItemId={state().selectedId} />
                <SpecificationsButton compact tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <WasteManagementButton compact store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <CarbonFootprintButton compact store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <QualityControlButton compact store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <SafetyHealthButton compact store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <MaintenanceManualButton compact store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />
                <BudgetAssistantButton compact store={props.store} read={now()} />
              </Show>
              <Show when={view() === 'items'}>
              <Show when={now().budget.kind !== 'priceBank'}>
                <button
                  type="button"
                  class={`btn btn-secondary btn-xs ${edit.toggle}`}
                  aria-pressed={costsOn()}
                  title={t('cost.margins.showTitle')}
                  data-testid="budget-costs"
                  onClick={() => table.grid.commit() && setCostsOn((on) => !on)}
                >
                  {t('cost.margins.show')}
                </button>
              </Show>
              <Show when={editing() || priceSetCount(now().budget) > 1}>
                <button type="button" class="btn btn-secondary btn-xs" title={t('cost.prices.openTitle')} data-testid="budget-prices" onClick={() => table.grid.commit() && setPricesOpen(true)}>
                  {priceSetCount(now().budget) > 1 ? t('cost.prices.now', { name: setName(now().budget, 0) }) : t('cost.prices.open')}
                </button>
              </Show>
              <label class={styles.search}>
                <Search size={12} />
                <input
                  type="search"
                  class="input"
                  value={query()}
                  placeholder={t('cost.search')}
                  aria-label={t('cost.search')}
                  data-testid="budget-search"
                  onInput={(event) => setQuery(event.currentTarget.value)}
                />
              </label>
              </Show>
              <Show when={props.tools.hasModels()}>
                <label class={styles.field}>
                  <span>{t('cost.colors')}</span>
                  <select
                    class="select"
                    data-testid="budget-colors"
                    value={props.tools.colors()}
                    onChange={(event) => props.tools.setColors(event.currentTarget.value as BudgetColors)}
                  >
                    <option value="item">{t('cost.colorsItem')}</option>
                    <option value="cost">{t('cost.colorsCost')}</option>
                    <option value="certification" disabled={props.tools.certification() === null}>
                      {t('cost.colorsCertification')}
                    </option>
                  </select>
                </label>
              </Show>
              {/* Every row counts under the model. The letters cannot change once something has. */}
              <Show when={!editing()}>
              <label class={styles.field} title={t('cost.charsetTitle')}>
                <span>{t('cost.charset')}</span>
                <select
                  class="select"
                  data-testid="budget-charset"
                  value={state().source?.charset ?? ''}
                  // The changes were made on the letters of now.
                  disabled={state().reading !== null || state().revision !== null || state().past.length + state().future.length > 0}
                  onChange={(event) =>
                    void props.store.setCharset((event.currentTarget.value || null) as Bc3Charset | null)
                  }
                >
                  <option value="">{t('cost.charsetAuto', { name: now().charset })}</option>
                  <For each={CHARSETS}>{(name) => <option value={name}>{name}</option>}</For>
                </select>
              </label>
              </Show>
              <Show when={now().warnings.length > 0}>
                <button
                  type="button"
                  class={`btn btn-secondary btn-xs ${now().warnings.some((w) => SERIOUS.has(w.kind)) ? styles.serious : ''}`}
                  aria-expanded={warningsOpen()}
                  data-testid="budget-warnings-btn"
                  onClick={() => setWarningsOpen((open) => !open)}
                >
                  <AlertTriangle size={12} />
                  <span>{t('cost.warnings', { count: now().warnings.length })}</span>
                </button>
              </Show>
            </>
          )}
        </Show>
        <div class={styles.windowControls}>
          <Show when={state().source}>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              title={t('cost.closeFileTitle')}
              data-testid="budget-close-file"
              onClick={() => props.store.close()}
            >
              {t('cost.closeFile')}
            </button>
          </Show>
          <Show when={props.onDock}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              title={t('cost.dockTitle')}
              data-testid="budget-dock-btn"
              onClick={() => props.onDock?.()}
            >
              <PanelBottom size={12} />
              <span>{t('gantt.dockBtn')}</span>
            </button>
          </Show>
          <Show when={props.onDetach}>
            <button
              type="button"
              class={styles.iconBtn}
              title={t('cost.detachTitle')}
              aria-label={t('cost.detachTitle')}
              data-testid="budget-detach"
              onClick={() => props.onDetach?.()}
            >
              <ExternalLink size={14} />
            </button>
          </Show>
          <Show when={props.onMaximise}>
          <button
            type="button"
            class={styles.iconBtn}
            title={props.maximised ? t('gantt.dockRestore') : t('gantt.dockMaximise')}
            aria-label={props.maximised ? t('gantt.dockRestore') : t('gantt.dockMaximise')}
            data-testid="budget-maximise"
            onClick={() => props.onMaximise?.(!props.maximised)}
          >
            <Show when={props.maximised} fallback={<Maximize2 size={14} />}>
              <Minimize2 size={14} />
            </Show>
          </button>
          </Show>
          <Show when={props.onClose}>
          <button
            type="button"
            class={styles.iconBtn}
            title={t('cost.closePanel')}
            aria-label={t('cost.closePanel')}
            data-testid="budget-close"
            onClick={() => props.onClose?.()}
          >
            <X size={14} />
          </button>
          </Show>
        </div>
      </div>

      <div role="status" class={styles.status}>
        <Show when={state().reading}>{(name) => <p>{t('cost.reading', { name: name() })}</p>}</Show>
        <Show when={props.notice}>
          {(text) => (
            <p class={styles.notice} data-testid="budget-place-notice">
              <AlertTriangle size={14} />
              <span>{text()}</span>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => props.onDismissNotice?.()}
              >
                <X size={12} />
              </button>
            </p>
          )}
        </Show>
        <Show when={props.files.notice()}>
          {(said) => (
            <p class={`${styles.notice} ${said().failed ? '' : edit.said}`} data-testid="budget-file-notice">
              <span>{said().text}</span>
              <button type="button" class={styles.iconBtn} title={t('common.close')} aria-label={t('common.close')} onClick={() => props.files.dismissNotice()}>
                <X size={12} />
              </button>
            </p>
          )}
        </Show>
        <Show when={state().editsLost}>
          <p class={styles.notice} data-testid="budget-edits-lost">
            <AlertTriangle size={14} />
            <span>{t('cost.edit.editsLost')}</span>
            <button type="button" class={styles.iconBtn} title={t('common.close')} aria-label={t('common.close')} onClick={() => props.store.dismissEffect()}>
              <X size={12} />
            </button>
          </p>
        </Show>
        <Show when={state().notSaved}>
          <p class={styles.notice} data-testid="budget-not-saved">
            <AlertTriangle size={14} />
            <span>{t(state().certifications.length > 0 ? 'cost.certsNotKept' : 'cost.notSaved')}</span>
          </p>
        </Show>
        <Show when={state().elsewhere}>
          {(name) => (
            <p class={styles.notice} data-testid="budget-elsewhere">
              <AlertTriangle size={14} />
              <span>{t('cost.elsewhere', { name: name() })}</span>
            </p>
          )}
        </Show>
        <Show when={state().undo}>
            <p class={styles.notice} data-testid="budget-undo">
              <span>{replacedText()}</span>
              <Show when={state().replaced?.adoptable}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="budget-adopt"
                  onClick={() => props.store.adoptCertifications()}
                >
                  {t('cost.certAdopt')}
                </button>
              </Show>
              <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.store.undo()}>
                {t('cost.budgetBack')}
              </button>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => props.store.dismissUndo()}
              >
                <X size={12} />
              </button>
            </p>
        </Show>
        <Show when={state().error}>
          {(error) => (
            <p class={`${styles.notice} ${styles.failed}`} data-testid="budget-error">
              <AlertTriangle size={14} />
              <span>{t(error().notBc3 ? 'cost.notBc3' : 'cost.unreadable', { name: error().name })}</span>
              <button
                type="button"
                class={styles.iconBtn}
                title={t('common.close')}
                aria-label={t('common.close')}
                onClick={() => props.store.dismissError()}
              >
                <X size={12} />
              </button>
            </p>
          )}
        </Show>
      </div>

      <Show
        when={read()}
        fallback={
          <Show when={state().reading === null}>
            <div class={styles.empty} data-testid="budget-empty">
              <FileSpreadsheet size={28} />
              <p>{t('cost.empty')}</p>
              <button type="button" class="btn btn-primary btn-sm" onClick={() => fileRef.click()}>
                <Upload size={14} />
                <span>{t('cost.open')}</span>
              </button>
              <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-new-empty" onClick={() => setCreating(true)}>
                <Plus size={14} />
                <span>{t('cost.edit.newTitle')}</span>
              </button>
              <BudgetSpreadsheetImportButton store={props.store} size="sm" testId="budget-import-sheet-empty" />
            </div>
          </Show>
        }
      >
        {(now) => (
          <>
            <Show when={warningsOpen()}>
              <Warnings warnings={now().warnings} />
            </Show>
            <Show when={view() !== 'items'}>
              <div class={styles.tool}>
                <Switch fallback={<CertificationsView store={props.store} tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />}>
                  <Match when={view() === 'compare'}>
                    <CompareView store={props.store} tools={props.tools} read={now()} />
                  </Match>
                  <Match when={ONLY_OF_WORKS.includes(view()) && now().budget.kind === 'priceBank'}>
                    <p class={styles.none}>{t('cost.orders.notBank')}</p>
                  </Match>
                  <Match when={view() === 'orders'}>
                    <ChangeOrdersPanel store={props.store} read={now()} selectedId={state().selectedId} canUndo={state().past.length > 0} />
                  </Match>
                  <Match when={view() === 'purchases'}>
                    <PurchasesPanel store={props.store} tools={props.tools} read={now()} selectedId={state().selectedId} canUndo={state().past.length > 0} budgetName={state().source?.name ?? ''} />
                  </Match>
                  <Match when={view() === 'results'}>
                    <ResultsPanel store={props.store} tools={props.tools} read={now()} selectedId={state().selectedId} canUndo={state().past.length > 0} budgetName={state().source?.name ?? ''} />
                  </Match>
                </Switch>
              </div>
            </Show>
            <Show when={view() === 'items'}>
            <Totals read={now()} />
            <Show when={costs()}>
              <MarginBar read={now()} margins={margins()} editing={editing()} onNext={nextMissing} onTool={() => table.grid.commit() && setTool(true)} />
            </Show>
            <Show when={editing()}>
              <EditBar table={table} store={props.store} state={state()} read={now()} />
            </Show>
            <Show when={!editing() && props.plan}>
              {(plan) => (
                <BudgetPlanBar
                  plan={plan()}
                  budget={now().budget}
                  onlyPending={onlyPending()}
                  onOnlyPending={setOnlyPending}
                />
              )}
            </Show>
            <div class={styles.main}>
              <div
                ref={tableRef}
                class={`${styles.table} ${costs() ? styles.withCosts : props.plan ? styles.withPlan : ''}`}
                data-lazy-scroll
                data-testid="budget-table"
                tabIndex={editing() ? 0 : undefined}
                role={editing() ? 'group' : undefined}
                aria-label={editing() ? t('cost.edit.tableLabel') : undefined}
                onKeyDown={(event) => table.onKeyDown(event)}
                onFocusOut={() => editing() && table.settle()}
                onCopy={(event) => table.onCopy(event, false)}
                onCut={(event) => table.onCopy(event, true)}
                onPaste={(event) => table.onPaste(event)}
              >
                <div class={`${styles.row} ${styles.head}`} aria-hidden="true">
                  <span>{t('cost.colCode')}</span>
                  <span>{t('cost.colUnit')}</span>
                  <span>{t('cost.colSummary')}</span>
                  <span class={styles.num}>{t('cost.colQuantity')}</span>
                  <span class={styles.num}>{t('cost.colPrice')}</span>
                  <span class={styles.num}>{t('cost.colAmount')}</span>
                  <Show when={costs()}>
                    <span class={styles.num}>{t('cost.margins.colCost')}</span>
                    <span class={styles.num}>{t('cost.margins.k')}</span>
                    <span class={styles.num}>{t('cost.margins.colCostAmount')}</span>
                    <span class={styles.num}>{t('cost.margins.margin')}</span>
                    <span class={styles.num}>{t('cost.margins.colMarginShare')}</span>
                  </Show>
                  <Show when={!costs()}>
                    <span class={styles.num}>{t('cost.colShare')}</span>
                  </Show>
                  <Show when={props.plan && !costs()}>
                    <span class={styles.num}>{t('cost.colScheduled')}</span>
                  </Show>
                </div>
                <Show when={rows().length > 0} fallback={<p class={styles.none}>{t(now().budget.root.children.length === 0 ? 'cost.edit.nothingYet' : onlyPending() && query().trim() === '' ? 'cost.nonePending' : 'cost.noMatches')}</p>}>
                  <LazyRows items={rows()} rowPx={ROW_PX}>
                    {(row) => (
                      <Show
                        when={editing()}
                        fallback={
                          <Row
                            row={row}
                            read={now()}
                            plan={props.plan}
                            margins={costs() ? margins() : undefined}
                            selected={state().selectedId === row.item.id}
                            marked={marked().has(row.item.id)}
                            onSelect={(id) => props.store.select(id)}
                            searching={query().trim() !== '' || onlyPending()}
                            onToggle={() => toggle(row.item.id)}
                          />
                        }
                      >
                        <BudgetEditRow
                          row={row}
                          read={now()}
                          table={table}
                          marked={marked().has(row.item.id)}
                          searching={query().trim() !== '' || onlyPending()}
                          scheduled={props.plan ? scheduledShare(props.plan, row.item, now()) : null}
                          margins={costs() ? margins() : undefined}
                          onToggle={() => toggle(row.item.id)}
                          onGo={(column, extend) => {
                            table.grid.go(rows().findIndex((r) => r.item.id === row.item.id), column as EditColumn, extend);
                            table.settle();
                          }}
                        />
                      </Show>
                    )}
                  </LazyRows>
                </Show>
              </div>
              <Show when={selected()}>
                {(item) => (
                  <BudgetItemDetail
                    read={now()}
                    item={item()}
                    elements={props.elements}
                    plan={props.plan}
                    editor={editing() ? table.editor : null}
                    store={props.store}
                    onSaveFile={props.tools.saveFile}
                    onFrame={() => props.onFrame()}
                    onIsolate={() => props.onIsolate()}
                    onClose={() => props.store.select(null)}
                  />
                )}
              </Show>
            </div>
            <Show when={pricesOpen()}>
              <PriceSetsDialog store={props.store} read={now()} editing={editing()} canUndo={state().past.length > 0} onClose={() => setPricesOpen(false)} />
            </Show>
            <Show when={editing()}>
              <p class={edit.srOnly} role="status">
                {cursorText()}
              </p>
              <EditStatus table={table} state={state()} read={now()} />
              <EditDialogs table={table} read={now()} selectedId={state().selectedId} certifications={state().certifications} />
              <Show when={tool() && costs()}>
                <CostToolDialog store={props.store} read={now()} selectedId={state().selectedId} onClose={() => setTool(false)} />
              </Show>
            </Show>
            </Show>
          </>
        )}
      </Show>
      <Show when={creating()}>
        <NewBudgetDialog
          onClose={() => setCreating(false)}
          onCreate={(title) => {
            setCreating(false);
            setEditing(true);
            setView('items');
            props.files.create(title);
          }}
        />
      </Show>
    </section>
  );
};

/** An item may cost nothing yet and have its tasks. */
function scheduledShare({ allocation }: BudgetPlan, item: BudgetItem, read: ReadBudget): string {
  const tasks = allocation.byItem.get(item.id);
  if (tasks) return formatShare(tasks.reduce((sum, c) => sum + c.share, 0), 1);
  return formatShare(allocation.scheduled.get(item.id) ?? 0, read.amounts.items.get(item.id)?.amount ?? 0);
}

const Row: Component<{
  row: BudgetRow;
  read: ReadBudget;
  plan: BudgetPlan | null;
  margins: BudgetMargins | null | undefined;
  selected: boolean;
  /** It measures the element selected in the 3D view. */
  marked: boolean;
  onSelect: (id: string | null) => void;
  searching: boolean;
  onToggle: () => void;
}> = (props) => {
  const item = () => props.row.item;
  const budget = () => props.read.budget;
  const amount = () => props.read.amounts.items.get(item().id);
  /** The items of a price bank have a price and nothing to multiply it by. */
  const isBank = () => budget().kind === 'priceBank';
  const title = () => titleOf(budget(), item().concept) || t('cost.untitled');
  return (
    <div
      role="listitem"
      class={`${styles.row} ${item().chapter ? styles.chapter : ''} ${props.selected ? styles.selected : ''} ${props.marked ? styles.marked : ''}`}
      data-marked={props.marked || undefined}
      data-testid="budget-row"
      data-item-id={item().id}
    >
      <span class={styles.code} style={{ 'padding-left': `${props.row.depth * 14}px` }}>
        <Show when={item().children.length > 0} fallback={<span class={styles.leaf} />}>
          <button
            type="button"
            class={styles.iconBtn}
            aria-expanded={props.row.expanded}
            aria-label={t(props.row.expanded ? 'cost.collapse' : 'cost.expand', { name: title() })}
            // A search opens every chapter that leads to a result.
            disabled={props.searching}
            onClick={() => props.onToggle()}
          >
            <Show when={props.row.expanded} fallback={<ChevronRight size={13} />}>
              <ChevronDown size={13} />
            </Show>
          </button>
        </Show>
        <span title={item().code}>{item().code}</span>
      </span>
      <span>{conceptOf(budget(), item().concept)?.unit}</span>
      <button
        type="button"
        class={styles.name}
        title={title()}
        aria-pressed={props.selected}
        onClick={() => props.onSelect(props.selected ? null : item().id)}
      >
        {title()}
      </button>
      <span class={styles.num}>{item().chapter || isBank() ? '' : formatQuantity(item().quantity, budget())}</span>
      <span class={styles.num}>{item().chapter ? '' : formatMoney(amount()?.price ?? 0, budget())}</span>
      <span class={styles.num}>{isBank() ? '' : formatMoney(amount()?.amount ?? 0, budget())}</span>
      <Show
        when={props.margins !== undefined}
        fallback={<span class={`${styles.num} ${styles.share}`}>{isBank() ? '' : formatShare(amount()?.amount ?? 0, props.read.amounts.pem)}</span>}
      >
        <span class={styles.num}>
          <CostCell read={props.read} item={item()} />
        </span>
        <span class={styles.num}>
          <KCell item={item()} margins={props.margins ?? null} />
        </span>
        <MarginCells read={props.read} item={item()} margins={props.margins ?? null} />
      </Show>
      <Show when={props.margins === undefined && props.plan}>
        {(plan) => (
          <span class={`${styles.num} ${styles.share}`} data-testid="budget-row-scheduled">
            {scheduledShare(plan(), item(), props.read)}
          </span>
        )}
      </Show>
    </div>
  );
};

const Totals: Component<{ read: ReadBudget }> = (props) => {
  const budget = () => props.read.budget;
  const amounts = () => props.read.amounts;
  const money = (value: number) => formatMoney(value, budget());
  const rate = (value: number) => formatNumber(value, { maximumFractionDigits: 2 });
  return (
    <Switch>
      {/* The items of a price bank have no quantities: adding them up means nothing. */}
      <Match when={budget().kind === 'priceBank'}>
        <p class={styles.notice}>{t('cost.priceBank')}</p>
      </Match>
      <Match when={budget().kind !== 'priceBank'}>
        <dl class={styles.totals} data-testid="budget-totals">
          <div>
            <dt title={t('cost.pemTitle')}>{t('cost.pem')}</dt>
            <dd data-testid="budget-pem">{money(amounts().pem)}</dd>
          </div>
          <Show when={amounts().overhead !== 0}>
            <div>
              <dt>{t('cost.overhead', { rate: rate(budget().rates.overhead) })}</dt>
              <dd>{money(amounts().overhead)}</dd>
            </div>
          </Show>
          <Show when={amounts().profit !== 0}>
            <div>
              <dt>{t('cost.profit', { rate: rate(budget().rates.profit) })}</dt>
              <dd>{money(amounts().profit)}</dd>
            </div>
          </Show>
          <Show when={amounts().pec !== amounts().pem}>
            <div>
              <dt title={t('cost.pecTitle')}>{t('cost.pec')}</dt>
              <dd>{money(amounts().pec)}</dd>
            </div>
          </Show>
          <Show when={amounts().discount !== 0}>
            <div>
              <dt>{t('cost.discount', { rate: rate(budget().rates.discount) })}</dt>
              <dd>{money(-amounts().discount)}</dd>
            </div>
          </Show>
          <Show when={amounts().vat !== 0}>
            <div>
              <dt>{t('cost.vat', { rate: rate(budget().rates.vat) })}</dt>
              <dd>{money(amounts().vat)}</dd>
            </div>
          </Show>
          <Show when={amounts().total !== amounts().pem}>
            <div class={styles.grandTotal}>
              <dt>{t('cost.total')}</dt>
              <dd>{money(amounts().total)}</dd>
            </div>
          </Show>
        </dl>
        <Show when={!amounts().agrees}>
          <p class={styles.notice} role="alert" data-testid="budget-disagrees">
            <AlertTriangle size={14} />
            <span>{t('cost.disagrees', { stated: money(amounts().stated ?? 0), sum: money(amounts().pem) })}</span>
          </p>
        </Show>
        <Show when={amounts().agrees && amounts().stated !== null && amounts().stated !== amounts().pem}>
          <p class={styles.none} data-testid="budget-rounding">
            {t('cost.roundingGap', { stated: money(amounts().stated ?? 0), gap: money((amounts().stated ?? 0) - amounts().pem) })}
          </p>
        </Show>
      </Match>
    </Switch>
  );
};

const Warnings: Component<{ warnings: readonly Bc3Warning[] }> = (props) => (
  <ul class={styles.warnings} data-testid="budget-warnings">
    <For each={[...props.warnings].sort((a, b) => Number(SERIOUS.has(b.kind)) - Number(SERIOUS.has(a.kind)))}>
      {(warning) => (
        <li>
          <strong class={SERIOUS.has(warning.kind) ? styles.serious : ''}>
            {t(`cost.warn.${warning.kind}`)}
            {warning.count > 1 ? ` (${formatNumber(warning.count)})` : ''}
          </strong>
          <Show when={warning.samples.some((s) => s.about)}>
            <span>
              {' '}
              {warning.samples
                .filter((s) => s.about)
                .slice(0, 5)
                .map((s) => (s.record > 0 ? t('cost.warnSample', { about: s.about, record: s.record }) : s.about))
                .join('; ')}
              {warning.count > 5 ? '…' : ''}
            </span>
          </Show>
        </li>
      )}
    </For>
  </ul>
);
