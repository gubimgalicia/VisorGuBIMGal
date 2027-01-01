import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import { breakdownAmounts } from '../../../domain/cost/amounts';
import { findItem, firstExpanded, titleOf } from '../../../domain/cost/budgetRows';
import type { Bc3Charset } from '../../../domain/cost/charset';
import {
  isParametricConcept,
  parametricConceptsOf,
  parametricOf
} from '../../../domain/cost/parametricPrices';
import {
  budgetChapters,
  compareBudgetWithBank,
  conceptPriceInfo,
  currencyMismatchOf,
  decimalsMismatchOf,
  indirectOf,
  prepareBankCopy,
  previewBankPriceUpdate,
  searchBankRows,
  type BankConflictAction,
  type ConflictDifference,
  type PreparedBankCopy
} from '../../../domain/cost/priceBank';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf, type Budget } from '../../../domain/cost/types';
import type { BankSaveFailureReason } from '../../../infrastructure/cost/priceBankStorage';
import { t, type I18nKey } from '../../i18n';
import { priceBankStore, type OpenPriceBank } from '../../stores/priceBankStore';
import { useStore } from '../../stores/useStore';
import { AlertTriangle, ChevronDown, ChevronRight, Copy, FolderTree, GitCompareArrows, Search, Sliders, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney, formatPlain, formatQuantity } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import { ParametricPriceDialog } from './ParametricPriceDialog';
import styles from './PriceBanksPanel.module.css';

const ROW_PX = 26;
const CHARSETS: readonly Bc3Charset[] = ['ANSI', '850', '437', 'UTF-8'];
const CONFLICT_ACTIONS: readonly BankConflictAction[] = ['keep', 'replace', 'rename'];
const MAX_SEARCH_ROWS = 500;

const ACTION_KEYS: Record<BankConflictAction, I18nKey> = {
  keep: 'costTools.banks.actionKeep',
  replace: 'costTools.banks.actionReplace',
  rename: 'costTools.banks.actionRename'
};

const DIFF_KEYS: Record<ConflictDifference, I18nKey> = {
  price: 'costTools.banks.diff_price',
  summary: 'costTools.banks.diff_summary',
  text: 'costTools.banks.diff_text',
  unit: 'costTools.banks.diff_unit',
  breakdown: 'costTools.banks.diff_breakdown'
};

const NOT_SAVED_KEYS: Record<BankSaveFailureReason, I18nKey> = {
  'too-large': 'costTools.banks.warnNotSavedTooLarge',
  quota: 'costTools.banks.warnNotSavedQuota',
  unavailable: 'costTools.banks.warnNotSavedUnavailable'
};

function formatSignedMoney(value: number, budget: Budget): string {
  const formatted = formatMoney(Math.abs(value), budget);
  if (value > 0) return `+${formatted}`;
  if (value < 0) return `−${formatted}`;
  return formatMoney(0, budget);
}

function currencyLabel(code: string): string {
  return code || t('costTools.banks.warnCurrencyUnknown');
}

function formatUnpricedPreview(codes: readonly string[]): string {
  return codes.length <= 4 ? codes.join(', ') : `${codes.slice(0, 4).join(', ')}…`;
}

interface PendingCopy {
  prepared: PreparedBankCopy;
  bankItemId: string;
  targetChapterId: string;
  resolutions: Record<string, BankConflictAction>;
}

/**
 * Read-only BC3 price banks browser & price comparison panel shown alongside the active budget.
 * Uses `props.store.edit(...)` so every copy or price update is a single undo step and works
 * identically in the main viewer and in the detached budget window.
 */
export const PriceBanksPanel: Component<{
  store: BudgetPanelStore;
  read: ReadBudget;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;
  let fileInputRef!: HTMLInputElement;
  let conflictRef!: HTMLDivElement;
  let treeRef: HTMLDivElement | undefined;

  const bankState = useStore(priceBankStore);
  const [mode, setMode] = createSignal<'browse' | 'compare'>('browse');
  const [query, setQuery] = createSignal('');
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedBankItemId, setSelectedBankItemId] = createSignal<string | null>(null);
  const [targetChapterId, setTargetChapterId] = createSignal<string>(
    budgetChapters(props.read.budget)[1]?.id ?? ''
  );
  const [draggingId, setDraggingId] = createSignal<string | null>(null);
  const [dragOverChapter, setDragOverChapter] = createSignal<string | null>(null);
  const [pendingCopy, setPendingCopy] = createSignal<PendingCopy | null>(null);
  const [parametricCode, setParametricCode] = createSignal<string | null>(null);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  // Compare prices tab state
  const [onlyDiffers, setOnlyDiffers] = createSignal(true);
  const [selectedPriceKeys, setSelectedPriceKeys] = createSignal<ReadonlySet<string>>(new Set());

  onMount(() => {
    void priceBankStore.restore();
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (parametricCode() !== null) return;
      if (event.key === 'Tab') return keepFocusInside(event, pendingCopy() ? conflictRef : dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      if (pendingCopy()) setPendingCopy(null);
      else props.onClose();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onWindowKeyDown, true));
  });

  const activeBank = createMemo<OpenPriceBank | null>(() => {
    const { banks, activeId } = bankState();
    return banks.find((b) => b.id === activeId) ?? banks[0] ?? null;
  });

  const activeRead = createMemo<ReadBudget | null>(() => {
    const bank = activeBank();
    return bank?.status === 'ready' ? bank.read : null;
  });

  // The bank is another object when it has been stored, and still the same bank: a memo tells only another one.
  const activeBankId = createMemo(() => activeBank()?.id);
  // Reset expansion & selection when switching active bank
  createEffect(
    on(
      activeBankId,
      () => {
        const read = activeRead();
        setQuery('');
        setSelectedBankItemId(null);
        setExpanded(read ? firstExpanded(read.budget.root) : new Set<string>());
      }
    )
  );
  createEffect(
    on(
      () => activeRead()?.budget,
      (budget) => {
        if (!budget) return;
        setExpanded(firstExpanded(budget.root));
        const first = budget.root.children[0]?.id ?? null;
        if (!selectedBankItemId()) setSelectedBankItemId(first);
      }
    )
  );

  // Chapters in the target budget (default to first chapter if present, else root)
  const targetChapters = createMemo(() => budgetChapters(props.read.budget));
  createEffect(() => {
    const chapters = targetChapters();
    const cur = targetChapterId();
    if (!chapters.some((c) => c.id === cur)) {
      setTargetChapterId(chapters[1]?.id ?? chapters[0]?.id ?? '');
    }
  });

  const currencyMismatch = createMemo(() => {
    const b = activeRead()?.budget;
    return b ? currencyMismatchOf(b, props.read.budget) : null;
  });

  const decimalsMismatch = createMemo(() => {
    const b = activeRead()?.budget;
    return b ? decimalsMismatchOf(b.decimals, props.read.budget.decimals) : false;
  });

  /** Our indirect costs, when those of the bank are others: what is copied gets ours. */
  const otherIndirect = createMemo(() => {
    const bank = activeRead();
    const ours = indirectOf(props.read);
    return bank && indirectOf(bank) !== ours ? formatPlain(ours) : null;
  });

  const searchResult = createMemo(() => {
    const b = activeRead()?.budget;
    if (!b) return { rows: [], totalMatches: 0, truncated: false };
    return searchBankRows(b, expanded(), query(), MAX_SEARCH_ROWS);
  });

  const selectedBankItem = createMemo(() => {
    const b = activeRead()?.budget;
    const id = selectedBankItemId();
    return b && id ? findItem(b.root, id) : null;
  });

  const selectedConcept = createMemo(() => {
    const b = activeRead()?.budget;
    const item = selectedBankItem();
    return b && item ? conceptOf(b, item.concept) ?? null : null;
  });

  const selectedPriceInfo = createMemo(() => {
    const r = activeRead();
    const item = selectedBankItem();
    if (!r || !item) return { price: null, hasPrice: false };
    return conceptPriceInfo(r.budget, r.amounts, item.concept);
  });

  const activeParametrics = createMemo(() => {
    const b = activeRead()?.budget;
    return b ? parametricConceptsOf(b) : [];
  });

  const selectedParametric = createMemo(() => {
    const b = activeRead()?.budget;
    const item = selectedBankItem();
    return b && item ? parametricOf(b, item.concept) : null;
  });

  const selectedBreakdown = createMemo(() => {
    const b = activeRead()?.budget;
    const item = selectedBankItem();
    if (!b || !item || item.chapter) return null;
    const concept = conceptOf(b, item.concept);
    if (!concept || concept.breakdown.length === 0) return null;
    return breakdownAmounts(b, item.concept);
  });

  const toggleExpand = (id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const chapterLabelOf = (chapterId: string): string => {
    const ch = targetChapters().find((c) => c.id === chapterId);
    return ch ? (ch.summary ? `${ch.code} — ${ch.summary}` : ch.code) : chapterId;
  };

  const executePreparedCopy = (
    prepared: PreparedBankCopy,
    chapterId: string,
    resolutions: BankConflictAction | Readonly<Record<string, BankConflictAction>>
  ) => {
    const targetChapter = findItem(props.read.budget.root, chapterId);
    const at = targetChapter ? targetChapter.children.length : 0;
    const change = prepared.buildChange(chapterId, at, resolutions);
    if (!change) {
      setNotice({ kind: 'info', text: t('costTools.banks.copyNoOpNotice') });
      setPendingCopy(null);
      return;
    }
    const refusal = props.store.edit(change);
    if (refusal) {
      setNotice({ kind: 'error', text: t('costTools.banks.copyError', { reason: t(`cost.edit.no.${refusal}`) }) });
      return;
    }
    setPendingCopy(null);
    const copiedMsg = t('costTools.banks.copiedNotice', {
      chapter: chapterLabelOf(chapterId),
      count: prepared.itemCount
    });
    const unpricedMsg =
      prepared.unpricedCodes.length > 0
        ? ` ${t('costTools.banks.warnUnpriced', {
            count: prepared.unpricedCodes.length,
            codes: formatUnpricedPreview(prepared.unpricedCodes)
          })}`
        : '';
    setNotice({
      kind: 'info',
      text: `${copiedMsg}${unpricedMsg}`
    });
  };

  const startCopy = (bankItemId: string, destChapterId: string) => {
    const bankRead = activeRead();
    if (!bankRead) return;
    const item = findItem(bankRead.budget.root, bankItemId);
    const paramDef = item ? parametricOf(bankRead.budget, item.concept) : null;
    if (paramDef) {
      setTargetChapterId(destChapterId);
      setParametricCode(paramDef.code);
      return;
    }
    const prepared = prepareBankCopy(
      props.read.budget,
      props.read.amounts,
      bankRead.budget,
      bankRead.amounts,
      [bankItemId]
    );
    if (prepared.conflicts.length > 0) {
      const initial: Record<string, BankConflictAction> = {};
      for (const c of prepared.conflicts) initial[c.key] = 'rename';
      setPendingCopy({ prepared, bankItemId, targetChapterId: destChapterId, resolutions: initial });
      conflictRef.focus();
      return;
    }
    executePreparedCopy(prepared, destChapterId, 'rename');
  };

  // The budget changed while the question was open, in another tab for example: ask about what it is now.
  createEffect(
    on(
      () => props.read.budget,
      () => {
        const asked = pendingCopy();
        if (!asked) return;
        setPendingCopy(null);
        if (findItem(props.read.budget.root, asked.targetChapterId)) startCopy(asked.bankItemId, asked.targetChapterId);
      },
      { defer: true }
    )
  );

  const applyAllConflicts = (action: BankConflictAction) => {
    const cur = pendingCopy();
    if (!cur) return;
    const next: Record<string, BankConflictAction> = {};
    for (const c of cur.prepared.conflicts) next[c.key] = action;
    setPendingCopy({ ...cur, resolutions: next });
  };

  const setConflictAction = (key: string, action: BankConflictAction) => {
    const cur = pendingCopy();
    if (!cur) return;
    setPendingCopy({ ...cur, resolutions: { ...cur.resolutions, [key]: action } });
  };

  const goTo = (id: string, row: number) => {
    setSelectedBankItemId(id);
    if (!treeRef) return;
    const top = row * ROW_PX;
    if (top < treeRef.scrollTop) treeRef.scrollTop = top;
    else if (top + ROW_PX > treeRef.scrollTop + treeRef.clientHeight) treeRef.scrollTop = top + ROW_PX - treeRef.clientHeight;
  };

  const handleTreeKeyDown = (event: KeyboardEvent) => {
    const rows = searchResult().rows;
    if (rows.length === 0) return;
    const curId = selectedBankItemId();
    const idx = curId ? rows.findIndex((r) => r.item.id === curId) : -1;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      const next = rows[Math.min(rows.length - 1, idx + 1)];
      if (next) goTo(next.item.id, Math.min(rows.length - 1, idx + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      const prev = rows[Math.max(0, idx <= 0 ? 0 : idx - 1)];
      if (prev) goTo(prev.item.id, Math.max(0, idx - 1));
    } else if (event.key === 'ArrowRight' && idx >= 0) {
      const row = rows[idx];
      if (row.item.children.length > 0 && !row.expanded) {
        event.preventDefault();
        toggleExpand(row.item.id);
      }
    } else if (event.key === 'ArrowLeft' && idx >= 0) {
      const row = rows[idx];
      if (row.item.children.length > 0 && row.expanded) {
        event.preventDefault();
        toggleExpand(row.item.id);
      }
    } else if (
      (event.key === 'Enter' || ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'c')) &&
      curId
    ) {
      event.preventDefault();
      startCopy(curId, targetChapterId());
    }
  };

  // Price comparison memo
  const comparison = createMemo(() => {
    const bankRead = activeRead();
    if (!bankRead || mode() !== 'compare') return null;
    return compareBudgetWithBank(props.read.budget, props.read.amounts, bankRead.budget, bankRead.amounts);
  });

  // Pre-select differing rows whenever the comparison changes
  createEffect(
    on(
      () => [activeRead()?.budget, mode(), props.read.budget] as const,
      () => {
        const cmp = comparison();
        if (!cmp) {
          setSelectedPriceKeys(new Set<string>());
          return;
        }
        // Prices in another currency are only taken one by one.
        setSelectedPriceKeys(new Set(cmp.currencyMismatch ? [] : cmp.rows.filter((r) => r.differs).map((r) => r.targetKey)));
      }
    )
  );

  const visibleCompareRows = createMemo(() => {
    const cmp = comparison();
    if (!cmp) return [];
    return onlyDiffers() ? cmp.rows.filter((r) => r.differs || r.otherUnit !== null || !r.bankHasPrice) : cmp.rows;
  });

  const pricePreview = createMemo(() => {
    const cmp = comparison();
    const sel = selectedPriceKeys();
    if (!cmp || sel.size === 0) return null;
    return previewBankPriceUpdate(props.read.budget, props.read.amounts, cmp, sel);
  });

  const togglePriceKey = (key: string) => {
    setSelectedPriceKeys((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  };

  const applyPriceUpdates = () => {
    const preview = pricePreview();
    if (!preview) return;
    const refusal = props.store.edit(preview.change);
    if (refusal) {
      setNotice({ kind: 'error', text: t('costTools.banks.copyError', { reason: t(`cost.edit.no.${refusal}`) }) });
      return;
    }
    setNotice({
      kind: 'info',
      text: t('costTools.banks.compareAppliedNotice', {
        count: preview.updatedCount,
        delta: formatSignedMoney(preview.pemDelta, props.read.budget)
      })
    });
  };

  const handleOpenFiles = (input: HTMLInputElement) => {
    const files = Array.from(input.files ?? []);
    input.value = '';
    for (const file of files) {
      void priceBankStore.openFile(file);
    }
  };

  return (
    <div
      class={styles.backdrop}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.banks.dialogTitle')}
        tabIndex={-1}
        data-testid="price-banks-dialog"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        }}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".bc3"
          multiple
          hidden
          data-testid="price-bank-file-input"
          onChange={(event) => handleOpenFiles(event.currentTarget)}
        />

        {/* Header */}
        <div class={styles.header}>
          <h2 class={styles.title}>
            <FolderTree size={15} />
            <span>{t('costTools.banks.dialogTitle')}</span>
            <span class={styles.readOnlyTag}>{t('costTools.banks.readOnlyTag')}</span>
          </h2>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="price-bank-add-btn"
              onClick={() => fileInputRef.click()}
            >
              <Upload size={12} />
              <span>{t('costTools.banks.addBankBtn')}</span>
            </button>
            <Show when={activeRead()}>
              <button
                type="button"
                class={`btn btn-xs ${mode() === 'browse' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="price-bank-tab-browse"
                onClick={() => setMode('browse')}
              >
                <Copy size={12} />
                <span>{t('costTools.banks.tabBrowse')}</span>
              </button>
              <button
                type="button"
                class={`btn btn-xs ${mode() === 'compare' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="price-bank-tab-compare"
                onClick={() => setMode('compare')}
              >
                <GitCompareArrows size={12} />
                <span>{t('costTools.banks.tabCompare')}</span>
              </button>
              <Show when={activeParametrics().length > 0}>
                <button
                  type="button"
                  class="btn btn-secondary btn-xs"
                  data-testid="price-bank-parametric-btn"
                  title={t('costTools.parametric.openTitle')}
                  onClick={() =>
                    setParametricCode(selectedParametric()?.code ?? activeParametrics()[0]!.code)
                  }
                >
                  <Sliders size={12} />
                  <span>{`${t('costTools.parametric.openBtn')} (${activeParametrics().length})`}</span>
                </button>
              </Show>
            </Show>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="price-banks-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* Open banks strip */}
        <Show when={bankState().banks.length > 0}>
          <div class={styles.tabsBar} role="tablist" aria-label={t('costTools.banks.dialogTitle')}>
            <For each={bankState().banks}>
              {(bank) => (
                <div
                  role="tab"
                  aria-selected={activeBank()?.id === bank.id}
                  tabIndex={0}
                  class={`${styles.bankTab} ${activeBank()?.id === bank.id ? styles.bankTabActive : ''}`}
                  data-testid={`price-bank-tab-${bank.name}`}
                  onClick={() => priceBankStore.select(bank.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      priceBankStore.select(bank.id);
                    }
                  }}
                >
                  <span>{bank.name}</span>
                  <button
                    type="button"
                    class={styles.bankTabClose}
                    title={t('costTools.banks.closeBankTitle')}
                    aria-label={t('costTools.banks.closeBankTitle')}
                    onClick={(e) => {
                      e.stopPropagation();
                      priceBankStore.close(bank.id);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </For>
            <Show when={activeBank()?.status === 'ready' && activeRead()}>
              {(read) => (
                <select
                  class="select"
                  style={{ 'margin-left': 'auto', 'font-size': '11px' }}
                  aria-label={t('costTools.banks.charsetLabel')}
                  value={activeBank()?.charset ?? ''}
                  onChange={(e) => {
                    const b = activeBank();
                    if (b) void priceBankStore.setCharset(b.id, (e.currentTarget.value || null) as Bc3Charset | null);
                  }}
                >
                  <option value="">{t('costTools.banks.charsetAuto', { name: read().charset })}</option>
                  <For each={CHARSETS}>{(cs) => <option value={cs}>{cs}</option>}</For>
                </select>
              )}
            </Show>
          </div>
        </Show>

        {/* Warnings & notices */}
        <Show
          when={
            (activeBank()?.status === 'ready' && !activeBank()?.savedInSession) ||
            currencyMismatch() ||
            decimalsMismatch() ||
            otherIndirect() !== null ||
            notice()
          }
        >
          <div class={styles.banners}>
            <Show when={activeBank()?.status === 'ready' && !activeBank()?.savedInSession && activeBank()?.notSavedReason}>
              {(reason) => (
                <div class={styles.warningBanner} role="status" data-testid="bank-not-saved-warning">
                  <AlertTriangle size={14} />
                  <span>{t(NOT_SAVED_KEYS[reason()])}</span>
                </div>
              )}
            </Show>
            <Show when={currencyMismatch()}>
              {(cm) => (
                <div class={styles.warningBanner} role="alert" data-testid="bank-currency-warning">
                  <AlertTriangle size={14} />
                  <span>
                    {t('costTools.banks.warnCurrencyMismatch', {
                      bank: currencyLabel(cm().bank),
                      target: currencyLabel(cm().target)
                    })}
                  </span>
                </div>
              )}
            </Show>
            <Show when={decimalsMismatch()}>
              <div class={styles.warningBanner} role="status" data-testid="bank-decimals-warning">
                <AlertTriangle size={14} />
                <span>{t('costTools.banks.warnDecimalsMismatch')}</span>
              </div>
            </Show>
            <Show when={otherIndirect() !== null}>
              <div class={styles.statusBanner} role="status" data-testid="bank-indirect-note">
                <span>{t('costTools.banks.warnIndirect', { percent: otherIndirect()! })}</span>
              </div>
            </Show>
            <Show when={notice()}>
              {(n) => (
                <div
                  class={n().kind === 'error' ? styles.errorBanner : styles.statusBanner}
                  role={n().kind === 'error' ? 'alert' : 'status'}
                  data-testid="bank-notice"
                >
                  <span>{n().text}</span>
                  <button
                    type="button"
                    class={styles.bankTabClose}
                    aria-label={t('common.close')}
                    onClick={() => setNotice(null)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )}
            </Show>
          </div>
        </Show>

        {/* Main body */}
        <Show
          when={activeBank()}
          fallback={
            <div class={styles.emptyState}>
              <p>{t('costTools.banks.emptyIntro')}</p>
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-testid="price-bank-empty-open"
                onClick={() => fileInputRef.click()}
              >
                <Upload size={14} />
                <span>{t('costTools.banks.addBankBtn')}</span>
              </button>
            </div>
          }
        >
          {(bank) => (
            <Show
              when={bank().status === 'ready' && bank().read}
              fallback={
                <div class={styles.emptyState} role="status">
                  <Show
                    when={bank().status === 'reading'}
                    fallback={
                      <p>
                        {t(bank().error?.notBc3 ? 'costTools.banks.errorNotBc3' : 'costTools.banks.errorRead')}
                      </p>
                    }
                  >
                    <p>{t('costTools.banks.readingBank', { name: bank().name })}</p>
                  </Show>
                </div>
              }
            >
              {(bankRead) => (
                <Show
                  when={mode() === 'browse'}
                  fallback={
                    /* Compare prices tab */
                    <div class={styles.compareWrap} data-testid="bank-compare-view">
                      <Show when={comparison()}>
                        {(cmp) => (
                          <>
                            <div class={styles.compareToolbar}>
                              <span class={styles.compareSummaryText} data-testid="bank-compare-summary">
                                {t('costTools.banks.compareSummary', {
                                  matched: cmp().matchedCount,
                                  differs: cmp().differingCount,
                                  unpriced: cmp().unpricedInBankCount,
                                  unmatched: cmp().unmatchedCount
                                })}
                              </span>
                              <label style={{ display: 'inline-flex', 'align-items': 'center', gap: '4px' }}>
                                <input
                                  type="checkbox"
                                  checked={onlyDiffers()}
                                  onChange={(e) => setOnlyDiffers(e.currentTarget.checked)}
                                />
                                <span>{t('costTools.banks.compareOnlyDiffers')}</span>
                              </label>
                              <button
                                type="button"
                                class="btn btn-secondary btn-xs"
                                onClick={() =>
                                  setSelectedPriceKeys(
                                    new Set(cmp().rows.filter((r) => r.differs).map((r) => r.targetKey))
                                  )
                                }
                              >
                                {t('costTools.banks.compareSelectDiffers')}
                              </button>
                              <button
                                type="button"
                                class="btn btn-secondary btn-xs"
                                onClick={() => setSelectedPriceKeys(new Set<string>())}
                              >
                                {t('costTools.banks.compareSelectNone')}
                              </button>
                            </div>
                            <div class={styles.compareScroll}>
                              <Show
                                when={visibleCompareRows().length > 0}
                                fallback={<div class={styles.emptyState}>{t(cmp().matchedCount > 0 ? 'costTools.banks.compareSame' : 'costTools.banks.compareEmpty')}</div>}
                              >
                                <>
                                  <div class={`${styles.compareRow} ${styles.compareHead}`}>
                                      <span />
                                      <span>{t('costTools.banks.colCode')}</span>
                                      <span>{t('costTools.banks.colUnit')}</span>
                                      <span>{t('costTools.banks.colSummary')}</span>
                                      <span class={styles.num}>{t('costTools.banks.colQuantity')}</span>
                                      <span class={styles.num}>{t('costTools.banks.colCurrentPrice')}</span>
                                      <span class={styles.num}>{t('costTools.banks.colBankPrice')}</span>
                                      <span class={styles.num}>{t('costTools.banks.colDelta')}</span>
                                      <span class={styles.num}>{t('costTools.banks.colImpact')}</span>
                                  </div>
                                    <LazyRows items={visibleCompareRows()} rowPx={ROW_PX}>
                                      {(row) => (
                                        <div role="listitem" class={styles.compareRow} data-testid={`bank-compare-row-${row.targetCode}`}>
                                          <span>
                                            <input
                                              type="checkbox"
                                              disabled={!row.bankHasPrice}
                                              checked={selectedPriceKeys().has(row.targetKey)}
                                              aria-label={row.targetCode}
                                              onChange={() => togglePriceKey(row.targetKey)}
                                            />
                                          </span>
                                          <span class={styles.codeCell}>
                                            <span>{row.targetCode}</span>
                                            <Show when={row.matchedByAlias}>
                                              <span class={styles.aliasPill}>
                                                {t('costTools.banks.aliasBadge', { code: row.bankCode })}
                                              </span>
                                            </Show>
                                          </span>
                                          <span class={styles.unitCell} title={row.otherUnit !== null ? t('costTools.banks.otherUnit', { unit: row.otherUnit }) : undefined}>
                                            {row.unit}
                                            <Show when={row.otherUnit !== null}>
                                              <span class={styles.diffPill}>{row.otherUnit}</span>
                                            </Show>
                                          </span>
                                          <span title={row.summary}>{row.summary}</span>
                                          <span class={styles.num}>{formatQuantity(row.quantity, props.read.budget)}</span>
                                          <span class={styles.num}>
                                            {formatMoney(row.currentPrice, props.read.budget, Math.abs(props.read.budget.decimals.itemPrice))}
                                          </span>
                                          <span class={styles.num}>
                                            <Show
                                              when={row.bankHasPrice && row.bankPrice !== null}
                                              fallback={<span class={styles.noPriceTag}>{t('costTools.banks.detailNoPrice')}</span>}
                                            >
                                              {formatMoney(row.bankPrice!, props.read.budget, Math.abs(props.read.budget.decimals.itemPrice))}
                                            </Show>
                                          </span>
                                          <span
                                            class={`${styles.num} ${row.priceDelta > 0 ? styles.deltaUp : row.priceDelta < 0 ? styles.deltaDown : ''}`}
                                          >
                                            <Show when={row.bankHasPrice}>
                                              {formatSignedMoney(row.priceDelta, props.read.budget)}
                                            </Show>
                                          </span>
                                          <span
                                            class={`${styles.num} ${row.amountDelta > 0 ? styles.deltaUp : row.amountDelta < 0 ? styles.deltaDown : ''}`}
                                          >
                                            <Show when={row.bankHasPrice}>
                                              {formatSignedMoney(row.amountDelta, props.read.budget)}
                                            </Show>
                                          </span>
                                        </div>
                                      )}
                                    </LazyRows>
                                </>
                              </Show>
                            </div>
                            <div class={styles.compareFooter} data-testid="bank-compare-preview">
                              <div class={styles.previewFigures}>
                                <Show
                                  when={pricePreview()}
                                  fallback={<span>{t('costTools.banks.compareSelectPrompt')}</span>}
                                >
                                  {(pv) => (
                                    <>
                                      <span>
                                        {t('costTools.banks.comparePreviewPem', {
                                          before: formatMoney(pv().beforePem, props.read.budget),
                                          after: formatMoney(pv().afterPem, props.read.budget),
                                          delta: formatSignedMoney(pv().pemDelta, props.read.budget)
                                        })}
                                      </span>
                                      <span>
                                        {t('costTools.banks.comparePreviewTotal', {
                                          before: formatMoney(pv().beforeTotal, props.read.budget),
                                          after: formatMoney(pv().afterTotal, props.read.budget),
                                          delta: formatSignedMoney(pv().totalDelta, props.read.budget)
                                        })}
                                      </span>
                                    </>
                                  )}
                                </Show>
                              </div>
                              <button
                                type="button"
                                class="btn btn-primary btn-xs"
                                disabled={!pricePreview()}
                                data-testid="bank-compare-apply"
                                onClick={applyPriceUpdates}
                              >
                                {t('costTools.banks.compareApplyBtn', { count: pricePreview()?.updatedCount ?? 0 })}
                              </button>
                            </div>
                          </>
                        )}
                      </Show>
                    </div>
                  }
                >
                  {/* Browse & copy tab */}
                  <>
                    <div class={styles.controlsBar}>
                      <label class={styles.searchWrap}>
                        <Search size={13} />
                        <input
                          type="search"
                          class={`input ${styles.searchInput}`}
                          value={query()}
                          placeholder={t('costTools.banks.searchPlaceholder')}
                          aria-label={t('costTools.banks.searchLabel')}
                          data-testid="bank-search"
                          onInput={(e) => setQuery(e.currentTarget.value)}
                        />
                      </label>
                      <label class={styles.targetWrap}>
                        <span>{t('costTools.banks.targetChapterLabel')}</span>
                        <select
                          class={`select ${styles.targetSelect}`}
                          data-testid="bank-target-chapter"
                          value={targetChapterId()}
                          onChange={(e) => setTargetChapterId(e.currentTarget.value)}
                        >
                          <For each={targetChapters()}>
                            {(ch) => (
                              <option value={ch.id} selected={ch.id === targetChapterId()}>
                                {`${'· '.repeat(ch.depth)}${ch.code}${ch.summary ? ` — ${ch.summary}` : ''}`}
                              </option>
                            )}
                          </For>
                        </select>
                      </label>
                      <button
                        type="button"
                        class="btn btn-primary btn-xs"
                        disabled={!selectedBankItem()}
                        data-testid="bank-copy-btn"
                        onClick={() => {
                          const item = selectedBankItem();
                          if (item) startCopy(item.id, targetChapterId());
                        }}
                      >
                        <Show when={selectedParametric()} fallback={<Copy size={12} />}>
                          <Sliders size={12} />
                        </Show>
                        <span>
                          {t(
                            selectedParametric()
                              ? 'costTools.parametric.configureBtn'
                              : selectedBankItem()?.chapter
                                ? 'costTools.banks.copyChapterBtn'
                                : 'costTools.banks.copyBtn'
                          )}
                        </span>
                      </button>
                    </div>

                    <div class={styles.browseBody}>
                      {/* Virtualized tree */}
                      <div class={styles.treePane}>
                        <Show when={query().trim() !== ''}>
                          <div class={styles.treeMeta} data-testid="bank-search-meta">
                            {t(
                              searchResult().truncated ? 'costTools.banks.searchTruncated' : 'costTools.banks.searchCount',
                              {
                                shown: searchResult().rows.length,
                                total: searchResult().totalMatches
                              }
                            )}
                          </div>
                        </Show>
                        <div
                          ref={treeRef}
                          class={styles.treeScroll}
                          data-lazy-scroll=""
                          tabIndex={0}
                          role="tree"
                          aria-label={t('costTools.banks.dialogTitle')}
                          data-testid="bank-tree"
                          onKeyDown={handleTreeKeyDown}
                        >
                          <Show
                            when={searchResult().rows.length > 0}
                            fallback={<div class={styles.emptyState}>{t('costTools.banks.noMatches')}</div>}
                          >
                            <LazyRows items={searchResult().rows} rowPx={ROW_PX}>
                              {(row) => {
                                const concept = conceptOf(bankRead().budget, row.item.concept);
                                const priceInfo = row.item.chapter
                                  ? null
                                  : conceptPriceInfo(bankRead().budget, bankRead().amounts, row.item.concept);
                                return (
                                  <div
                                    role="treeitem"
                                    aria-selected={selectedBankItemId() === row.item.id}
                                    draggable={true}
                                    class={`${styles.treeRow} ${selectedBankItemId() === row.item.id ? styles.treeRowSelected : ''} ${row.item.chapter ? styles.treeRowChapter : ''}`}
                                    style={{ 'padding-left': `${8 + row.depth * 14}px` }}
                                    data-testid={`bank-row-${row.item.code}`}
                                    onClick={() => setSelectedBankItemId(row.item.id)}
                                    onDblClick={() => {
                                      if (row.item.children.length > 0) toggleExpand(row.item.id);
                                      else startCopy(row.item.id, targetChapterId());
                                    }}
                                    onDragStart={(e) => {
                                      setDraggingId(row.item.id);
                                      e.dataTransfer?.setData('text/plain', row.item.id);
                                      if (e.dataTransfer) e.dataTransfer.effectAllowed = 'copy';
                                    }}
                                    onDragEnd={() => {
                                      setDraggingId(null);
                                      setDragOverChapter(null);
                                    }}
                                  >
                                    <Show
                                      when={row.item.children.length > 0}
                                      fallback={<span />}
                                    >
                                      <button
                                        type="button"
                                        class={styles.chevronBtn}
                                        tabIndex={-1}
                                        aria-label={row.item.code}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleExpand(row.item.id);
                                        }}
                                      >
                                        <Show when={row.expanded} fallback={<ChevronRight size={13} />}>
                                          <ChevronDown size={13} />
                                        </Show>
                                      </button>
                                    </Show>
                                    <span class={styles.codeCell}>
                                      {row.item.code}
                                      <Show when={isParametricConcept(bankRead().budget, row.item.concept)}>
                                        <span class={styles.aliasPill} data-testid={`bank-param-badge-${row.item.code}`}>
                                          {t('costTools.parametric.badge')}
                                        </span>
                                      </Show>
                                    </span>
                                    <span class={styles.unitCell}>{concept?.unit ?? ''}</span>
                                    <span class={styles.summaryCell}>{titleOf(bankRead().budget, row.item.concept)}</span>
                                    <span class={styles.priceCell}>
                                      <Show when={!row.item.chapter}>
                                        <Show
                                          when={priceInfo?.hasPrice && priceInfo.price !== null}
                                          fallback={<span class={styles.noPriceTag}>{t('costTools.banks.detailNoPrice')}</span>}
                                        >
                                          {formatMoney(
                                            priceInfo!.price!,
                                            bankRead().budget,
                                            Math.abs(bankRead().budget.decimals.itemPrice)
                                          )}
                                        </Show>
                                      </Show>
                                    </span>
                                  </div>
                                );
                              }}
                            </LazyRows>
                          </Show>
                        </div>
                      </div>

                      {/* Item detail + drag drop zone */}
                      <div class={styles.detailPane} data-testid="bank-detail">
                        <Show
                          when={selectedBankItem() && selectedConcept()}
                          fallback={<p class={styles.shortcutHint}>{t('costTools.banks.detailEmpty')}</p>}
                        >
                          <div class={styles.detailHeader}>
                            <span class={styles.detailCode}>{selectedBankItem()!.code}</span>
                            <Show when={selectedConcept()!.unit}>
                              <span class={styles.detailMeta}>
                                {`${t('costTools.banks.detailUnit')}: ${selectedConcept()!.unit}`}
                              </span>
                            </Show>
                            <Show when={!selectedBankItem()!.chapter}>
                              <span class={styles.detailMeta}>
                                {`${t('costTools.banks.detailPrice')}: ${
                                  selectedPriceInfo().hasPrice && selectedPriceInfo().price !== null
                                    ? formatMoney(
                                        selectedPriceInfo().price!,
                                        bankRead().budget,
                                        Math.abs(bankRead().budget.decimals.itemPrice)
                                      )
                                    : t('costTools.banks.detailNoPrice')
                                }`}
                              </span>
                            </Show>
                          </div>
                          <Show when={selectedConcept()!.aliases?.length}>
                            <div class={styles.detailMeta}>
                              {t('costTools.banks.detailAliases', { aliases: selectedConcept()!.aliases!.join(', ') })}
                            </div>
                          </Show>
                          <p class={styles.detailSummary}>{selectedConcept()!.summary}</p>
                          <Show when={selectedConcept()!.text}>
                            <h3 class={styles.sectionHeading}>{t('costTools.banks.detailTextHeading')}</h3>
                            <p class={styles.detailLongText} data-testid="bank-detail-text">
                              {selectedConcept()!.text}
                            </p>
                          </Show>
                          <Show when={!selectedBankItem()!.chapter}>
                            <h3 class={styles.sectionHeading}>{t('costTools.banks.detailBreakdownHeading')}</h3>
                            <Show
                              when={selectedBreakdown()}
                              fallback={<p class={styles.shortcutHint}>{t('costTools.banks.detailNoBreakdown')}</p>}
                            >
                              {(bd) => (
                                <table class={styles.breakdownTable} data-testid="bank-detail-breakdown">
                                  <thead>
                                    <tr>
                                      <th>{t('costTools.banks.colCode')}</th>
                                      <th>{t('costTools.banks.colUnit')}</th>
                                      <th>{t('costTools.banks.colSummary')}</th>
                                      <th class={styles.num}>{t('costTools.banks.colYield')}</th>
                                      <th class={styles.num}>{t('costTools.banks.colPrice')}</th>
                                      <th class={styles.num}>{t('costTools.banks.colAmount')}</th>
                                    </tr>
                                  </thead>
                                  <tbody>
                                    <For each={bd().lines}>
                                      {(line) => {
                                        const res = conceptOf(bankRead().budget, line.line.code);
                                        return (
                                          <tr>
                                            <td class={styles.codeCell}>{res?.code ?? line.line.code}</td>
                                            <td class={styles.unitCell}>{res?.unit ?? ''}</td>
                                            <td>{res?.summary ?? ''}</td>
                                            <td class={styles.num}>
                                              {line.percent ? `${formatPlain(line.quantity * 100)} %` : formatPlain(line.quantity)}
                                            </td>
                                            <td class={styles.num}>
                                              {formatMoney(
                                                line.price,
                                                bankRead().budget,
                                                Math.abs(bankRead().budget.decimals.simplePrice)
                                              )}
                                            </td>
                                            <td class={styles.num}>
                                              {formatMoney(line.amount, bankRead().budget)}
                                            </td>
                                          </tr>
                                        );
                                      }}
                                    </For>
                                  </tbody>
                                </table>
                              )}
                            </Show>
                          </Show>
                        </Show>

                        {/* Drag-and-drop target chapters */}
                        <div class={styles.dropZone} data-testid="bank-drop-targets">
                          <h3 class={styles.sectionHeading}>{t('costTools.banks.dropZoneTitle')}</h3>
                          <div class={styles.dropChips}>
                            <For each={targetChapters()}>
                              {(ch) => (
                                <button
                                  type="button"
                                  class={`${styles.dropChip} ${targetChapterId() === ch.id ? styles.dropChipSelected : ''} ${dragOverChapter() === ch.id ? styles.dropChipActive : ''}`}
                                  title={t('costTools.banks.dropChapterHint', { code: ch.code })}
                                  data-testid={`bank-drop-${ch.id || 'root'}`}
                                  onClick={() => setTargetChapterId(ch.id)}
                                  onDragOver={(e) => {
                                    e.preventDefault();
                                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
                                    setDragOverChapter(ch.id);
                                  }}
                                  onDragLeave={() => {
                                    if (dragOverChapter() === ch.id) setDragOverChapter(null);
                                  }}
                                  onDrop={(e) => {
                                    e.preventDefault();
                                    setDragOverChapter(null);
                                    const droppedId = draggingId() || e.dataTransfer?.getData('text/plain') || '';
                                    setDraggingId(null);
                                    if (droppedId) {
                                      setTargetChapterId(ch.id);
                                      startCopy(droppedId, ch.id);
                                    }
                                  }}
                                >
                                  {`${ch.code}${ch.summary ? ` · ${ch.summary}` : ''}`}
                                </button>
                              )}
                            </For>
                          </div>
                          <p class={styles.shortcutHint}>{t('costTools.banks.copyShortcutHint')}</p>
                        </div>
                      </div>
                    </div>
                  </>
                </Show>
              )}
            </Show>
          )}
        </Show>

        {/* Parametric price configurator sub-dialog (A9) */}
        <Show when={parametricCode() !== null && activeRead()}>
          {(bankRead) => (
            <ParametricPriceDialog
              store={props.store}
              targetRead={props.read}
              sourceRead={bankRead()}
              initialCode={parametricCode()!}
              initialChapterId={targetChapterId()}
              onInserted={(code, chId) => {
                setNotice({
                  kind: 'info',
                  text: `${t('costTools.parametric.insertedNotice', { code })} (${chapterLabelOf(chId)})`
                });
              }}
              onClose={() => setParametricCode(null)}
            />
          )}
        </Show>

        {/* Conflict resolution sub-dialog */}
        <Show when={pendingCopy()}>
          {(pending) => (
            <div class={styles.conflictBackdrop} data-testid="bank-conflict-dialog">
              <div ref={conflictRef} tabIndex={-1} class={styles.conflictDialog} role="dialog" aria-modal="true" aria-label={t('costTools.banks.conflictTitle')}>
                <div class={styles.conflictHeader}>
                  <h3 class={styles.conflictTitle}>{t('costTools.banks.conflictTitle')}</h3>
                  <span class={styles.detailMeta}>{t('costTools.banks.conflictIntro')}</span>
                  <Show when={pending().prepared.unpricedCodes.length > 0}>
                    <div class={styles.warningBanner}>
                      <AlertTriangle size={13} />
                      <span>
                        {t('costTools.banks.warnUnpriced', {
                          count: pending().prepared.unpricedCodes.length,
                          codes: formatUnpricedPreview(pending().prepared.unpricedCodes)
                        })}
                      </span>
                    </div>
                  </Show>
                </div>
                <div class={styles.conflictAllBar}>
                  <span>{t('costTools.banks.conflictAllLabel')}</span>
                  <For each={CONFLICT_ACTIONS}>
                    {(action) => (
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid={`bank-conflict-all-${action}`}
                        onClick={() => applyAllConflicts(action)}
                      >
                        {t(ACTION_KEYS[action])}
                      </button>
                    )}
                  </For>
                </div>
                <div class={styles.conflictList}>
                  <For each={pending().prepared.conflicts}>
                    {(conflict) => (
                      <div class={styles.conflictCard} data-testid={`bank-conflict-${conflict.key}`}>
                        <div class={styles.conflictCardHead}>
                          <span class={styles.detailCode}>{conflict.targetCode}</span>
                          <Show when={conflict.matchedByAlias}>
                            <span class={styles.aliasPill}>
                              {t('costTools.banks.aliasBadge', { code: conflict.bankCode })}
                            </span>
                          </Show>
                          <For each={conflict.differences}>
                            {(diff) => <span class={styles.diffPill}>{t(DIFF_KEYS[diff])}</span>}
                          </For>
                        </div>
                        <div class={styles.conflictSide}>
                          <strong>{t('costTools.banks.oursLabel')}</strong>{' '}
                          {`${conflict.targetSummary} · ${
                            conflict.targetPrice !== null
                              ? formatMoney(conflict.targetPrice, props.read.budget)
                              : t('costTools.banks.detailNoPrice')
                          }`}
                        </div>
                        <div class={styles.conflictSide}>
                          <strong>{t('costTools.banks.bankLabel')}</strong>{' '}
                          {`${conflict.bankSummary} · ${
                            conflict.bankPrice !== null
                              ? formatMoney(conflict.bankPrice, props.read.budget)
                              : t('costTools.banks.detailNoPrice')
                          }`}
                        </div>
                        <div class={styles.conflictActions}>
                          <For each={CONFLICT_ACTIONS}>
                            {(action) => (
                              <button
                                type="button"
                                class={`btn btn-xs ${pending().resolutions[conflict.key] === action ? 'btn-primary' : 'btn-secondary'}`}
                                data-testid={`bank-conflict-${conflict.key}-${action}`}
                                onClick={() => setConflictAction(conflict.key, action)}
                              >
                                {t(ACTION_KEYS[action])}
                              </button>
                            )}
                          </For>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
                <div class={styles.conflictFooter}>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="bank-conflict-cancel"
                    onClick={() => setPendingCopy(null)}
                  >
                    {t('costTools.banks.cancelBtn')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-primary btn-xs"
                    data-testid="bank-conflict-apply"
                    onClick={() =>
                      executePreparedCopy(pending().prepared, pending().targetChapterId, pending().resolutions)
                    }
                  >
                    {t('costTools.banks.applyCopyBtn')}
                  </button>
                </div>
              </div>
            </div>
          )}
        </Show>
      </div>
    </div>
  );
};
