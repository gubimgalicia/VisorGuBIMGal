import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, type Component } from 'solid-js';
import { findItem } from '../../../domain/cost/budgetRows';
import type { InsertConflict } from '../../../domain/cost/editBudget';
import { roundTo } from '../../../domain/cost/measurement';
import {
  defaultParametricSelection,
  evaluateParametric,
  parametricConceptsOf,
  prepareParametricInsert,
  type ParametricDefinition
} from '../../../domain/cost/parametricPrices';
import { budgetChapters } from '../../../domain/cost/priceBank';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf } from '../../../domain/cost/types';
import { getIntlLocale, t, type I18nKey } from '../../i18n';
import { AlertTriangle, Check, Sliders, X } from '../icons';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney, formatPlain, parseAmount } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './ParametricPriceDialog.module.css';

const CONFLICT_ACTIONS: readonly InsertConflict[] = ['keep', 'replace', 'rename'];
const ACTION_KEYS: Record<InsertConflict, I18nKey> = {
  keep: 'costTools.banks.actionKeep',
  replace: 'costTools.banks.actionReplace',
  rename: 'costTools.banks.actionRename'
};

/**
 * Interactive configurator for FIEBDC-3 parametric prices (`~P`): lets the user choose parameter
 * options/values, previews the resolved concrete item (code, summary, text, breakdown and exact price)
 * and inserts it into the target budget in a single undo step via `store.edit`.
 */
export const ParametricPriceDialog: Component<{
  store: BudgetPanelStore;
  /** Budget where the concrete generated item will be inserted. */
  targetRead: ReadBudget;
  /** Bank or budget containing the `~P` parametric definitions (defaults to `targetRead`). */
  sourceRead?: ReadBudget;
  /** Optional parametric concept code to select initially. */
  initialCode?: string;
  /** Optional initial target chapter id. */
  initialChapterId?: string;
  onInserted?: (code: string, chapterId: string) => void;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const sourceRead = () => props.sourceRead ?? props.targetRead;
  const definitions = createMemo(() => parametricConceptsOf(sourceRead().budget));

  const [selectedCode, setSelectedCode] = createSignal<string>(
    props.initialCode ?? definitions()[0]?.code ?? ''
  );
  const activeDef = createMemo<ParametricDefinition | null>(() => {
    const defs = definitions();
    return defs.find((d) => d.code === selectedCode()) ?? defs[0] ?? null;
  });

  const [selection, setSelection] = createSignal<Record<string, number>>(
    activeDef() ? defaultParametricSelection(activeDef()!) : {}
  );
  const [quantityText, setQuantityText] = createSignal('1');
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [resolutions, setResolutions] = createSignal<Record<string, InsertConflict>>({});

  const chapters = createMemo(() => budgetChapters(props.targetRead.budget));
  const [targetChapterId, setTargetChapterId] = createSignal<string>(
    props.initialChapterId ?? chapters()[1]?.id ?? chapters()[0]?.id ?? ''
  );

  // Reset defaults when switching parametric concept
  createEffect(
    on(
      () => activeDef()?.code,
      () => {
        const def = activeDef();
        setSelection(def ? defaultParametricSelection(def) : {});
        setResolutions({});
        setNotice(null);
      }
    )
  );

  // Keep target chapter valid if the budget changes
  createEffect(() => {
    const list = chapters();
    if (!list.some((c) => c.id === targetChapterId())) {
      setTargetChapterId(list[1]?.id ?? list[0]?.id ?? '');
    }
  });

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onWindowKeyDown, true));
  });

  const parsedQty = createMemo(() => {
    const n = parseAmount(quantityText(), getIntlLocale());
    return n !== null && n >= 0 ? n : null;
  });

  const evaluated = createMemo(() => {
    const def = activeDef();
    if (!def) return null;
    const src = sourceRead();
    return evaluateParametric(src.budget, src.amounts, def, selection(), {
      budget: props.targetRead.budget,
      amounts: props.targetRead.amounts
    });
  });

  const prepared = createMemo(() => {
    const ev = evaluated();
    if (!ev) return null;
    const src = sourceRead();
    return prepareParametricInsert(
      props.targetRead.budget,
      props.targetRead.amounts,
      src.budget,
      src.amounts,
      ev,
      parsedQty() ?? 1
    );
  });

  // Sync default conflict resolutions whenever conflicts change
  createEffect(() => {
    const prep = prepared();
    if (!prep || prep.conflicts.length === 0) return;
    setResolutions((prev) => {
      const next: Record<string, InsertConflict> = {};
      for (const c of prep.conflicts) {
        next[c.key] = prev[c.key] ?? 'rename';
      }
      return next;
    });
  });

  const lineAmount = createMemo(() => {
    const ev = evaluated();
    const qty = parsedQty();
    if (!ev || qty === null) return 0;
    return roundTo(qty * ev.unitPrice, props.targetRead.budget.decimals.amount);
  });

  const updateParam = (id: string, value: number) => {
    setSelection((prev) => ({ ...prev, [id]: value }));
    setNotice(null);
  };

  const handleInsert = () => {
    const prep = prepared();
    const qty = parsedQty();
    if (!prep || !prep.evaluated.valid) return;
    if (qty === null) {
      setNotice({ kind: 'error', text: t('costTools.parametric.badQuantity') });
      return;
    }
    const chapterId = targetChapterId();
    const parent = findItem(props.targetRead.budget.root, chapterId);
    const at = parent ? parent.children.length : 0;
    const change = prep.buildChange(chapterId, at, resolutions());
    if (!change) return;
    const refusal = props.store.edit(change);
    if (refusal) {
      setNotice({ kind: 'error', text: t('costTools.banks.copyError', { reason: t(`cost.edit.no.${refusal}`) }) });
      return;
    }
    const insertedCode = prep.evaluated.code;
    setNotice({
      kind: 'info',
      text: t('costTools.parametric.insertedNotice', { code: insertedCode })
    });
    props.onInserted?.(insertedCode, chapterId);
  };

  const targetBudget = () => props.targetRead.budget;
  const conceptLabel = (def: ParametricDefinition) => {
    const c = conceptOf(sourceRead().budget, def.code);
    return c?.summary ? `${def.code} — ${c.summary}` : def.code;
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
        aria-label={t('costTools.parametric.dialogTitle')}
        tabIndex={-1}
        data-testid="parametric-dialog"
        onKeyDown={(event) => {
          if (event.key !== 'Escape') event.stopPropagation();
        }}
      >
        {/* Header */}
        <div class={styles.header}>
          <h2 class={styles.title}>
            <Sliders size={15} />
            <span>{t('costTools.parametric.dialogTitle')}</span>
            <span class={styles.badge}>{t('costTools.parametric.badge')}</span>
          </h2>
          <button
            type="button"
            class={`btn btn-ghost btn-xs ${styles.closeBtn}`}
            aria-label={t('common.close')}
            title={t('common.close')}
            data-testid="parametric-close"
            onClick={() => props.onClose()}
          >
            <X size={14} />
          </button>
        </div>

        {/* Concept, target chapter & quantity */}
        <div class={styles.topBar}>
          <Show when={definitions().length > 1}>
            <label class={styles.field}>
              <span class={styles.fieldLabel}>{t('costTools.parametric.conceptLabel')}</span>
              <select
                class={`select ${styles.selectWide}`}
                data-testid="parametric-concept-select"
                value={activeDef()?.code ?? ''}
                onChange={(e) => setSelectedCode(e.currentTarget.value)}
              >
                <For each={definitions()}>
                  {(def) => (
                    <option value={def.code} selected={def.code === activeDef()?.code}>
                      {conceptLabel(def)}
                    </option>
                  )}
                </For>
              </select>
            </label>
          </Show>
          <label class={styles.field}>
            <span class={styles.fieldLabel}>{t('costTools.parametric.targetChapterLabel')}</span>
            <select
              class={`select ${styles.selectWide}`}
              data-testid="parametric-target-chapter"
              value={targetChapterId()}
              onChange={(e) => setTargetChapterId(e.currentTarget.value)}
            >
              <For each={chapters()}>
                {(ch) => (
                  <option value={ch.id} selected={ch.id === targetChapterId()}>
                    {`${'· '.repeat(ch.depth)}${ch.code}${ch.summary ? ` — ${ch.summary}` : ''}`}
                  </option>
                )}
              </For>
            </select>
          </label>
          <label class={styles.field}>
            <span class={styles.fieldLabel}>{t('costTools.parametric.quantityLabel')}</span>
            <input
              type="text"
              inputmode="decimal"
              class={`input ${styles.qtyInput}`}
              data-testid="parametric-quantity"
              value={quantityText()}
              onInput={(e) => setQuantityText(e.currentTarget.value)}
            />
          </label>
        </div>

        {/* Banners */}
        <Show
          when={
            prepared()?.currencyMismatch ||
            (evaluated() && !evaluated()!.valid) ||
            (evaluated() && evaluated()!.missingChildren.length > 0) ||
            notice()
          }
        >
          <div class={styles.banners}>
            <Show when={prepared()?.currencyMismatch}>
              {(cm) => (
                <div class={styles.warnBanner} role="alert" data-testid="parametric-currency-warning">
                  <AlertTriangle size={14} />
                  <span>
                    {t('costTools.banks.warnCurrencyMismatch', {
                      bank: cm().bank || t('costTools.banks.warnCurrencyUnknown'),
                      target: cm().target || t('costTools.banks.warnCurrencyUnknown')
                    })}
                  </span>
                </div>
              )}
            </Show>
            <Show when={evaluated() && !evaluated()!.valid}>
              <div class={styles.errorBanner} role="alert" data-testid="parametric-invalid-banner">
                <AlertTriangle size={14} />
                <span>
                  {evaluated()!.invalidReason || t('costTools.parametric.invalidCombination')}
                </span>
              </div>
            </Show>
            <Show when={evaluated() && evaluated()!.missingChildren.length > 0}>
              <div class={styles.warnBanner} role="status" data-testid="parametric-missing-warning">
                <AlertTriangle size={14} />
                <span>
                  {t('costTools.parametric.missingChildrenWarning', {
                    codes: evaluated()!.missingChildren.join(', ')
                  })}
                </span>
              </div>
            </Show>
            <Show when={notice()}>
              {(n) => (
                <div
                  class={n().kind === 'error' ? styles.errorBanner : styles.infoBanner}
                  role={n().kind === 'error' ? 'alert' : 'status'}
                  data-testid="parametric-notice"
                >
                  <span>{n().text}</span>
                </div>
              )}
            </Show>
          </div>
        </Show>

        {/* Body */}
        <Show
          when={activeDef() && evaluated()}
          fallback={
            <div style={{ padding: '20px', 'text-align': 'center', color: 'var(--text-secondary)' }}>
              {t('costTools.parametric.emptyState')}
            </div>
          }
        >
          <div class={styles.body}>
            {/* Left: parameter selectors */}
            <div class={styles.paramsPane} data-testid="parametric-params">
              <h3 class={styles.sectionHeading}>{t('costTools.parametric.parametersHeading')}</h3>
              <Show
                when={activeDef()!.parameters.length > 0}
                fallback={<p style={{ color: 'var(--text-secondary)', margin: 0 }}>{t('costTools.parametric.noParameters')}</p>}
              >
                <For each={activeDef()!.parameters}>
                  {(param) => (
                    <div class={styles.paramGroup}>
                      <label class={styles.paramLabel} for={`param-${param.id}`}>
                        <span>{param.name}</span>
                        <span class={styles.paramId}>{`$${param.id}`}</span>
                      </label>
                      <Show
                        when={param.kind === 'range' && param.range}
                        fallback={
                          <select
                            id={`param-${param.id}`}
                            class="select"
                            data-testid={`parametric-param-${param.id}`}
                            value={selection()[param.id] ?? 1}
                            onChange={(e) => updateParam(param.id, Number(e.currentTarget.value))}
                          >
                            <For each={param.options}>
                              {(opt) => (
                                <option
                                  value={opt.index}
                                  selected={(selection()[param.id] ?? 1) === opt.index}
                                >
                                  {`${opt.letter}) ${opt.label}`}
                                </option>
                              )}
                            </For>
                          </select>
                        }
                      >
                        {(rng) => (
                          <div class={styles.rangeRow}>
                            <input
                              id={`param-${param.id}`}
                              type="range"
                              class={styles.rangeSlider}
                              min={rng().min}
                              max={rng().max}
                              step={rng().step}
                              value={selection()[param.id] ?? rng().defaultValue}
                              onInput={(e) => updateParam(param.id, Number(e.currentTarget.value))}
                            />
                            <input
                              type="number"
                              class={`input ${styles.rangeNum}`}
                              data-testid={`parametric-param-${param.id}`}
                              min={rng().min}
                              max={rng().max}
                              step={rng().step}
                              value={selection()[param.id] ?? rng().defaultValue}
                              onInput={(e) => {
                                const n = Number(e.currentTarget.value);
                                if (Number.isFinite(n)) updateParam(param.id, n);
                              }}
                            />
                          </div>
                        )}
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </div>

            {/* Right: live preview */}
            <div class={styles.previewPane} data-testid="parametric-preview">
              <h3 class={styles.sectionHeading}>{t('costTools.parametric.previewHeading')}</h3>
              <div class={styles.resultCard}>
                <div class={styles.resultHead}>
                  <span class={styles.resultCode} data-testid="parametric-result-code">
                    {evaluated()!.code}
                  </span>
                  <Show when={evaluated()!.unit}>
                    <span class={styles.resultUnit} data-testid="parametric-result-unit">
                      {evaluated()!.unit}
                    </span>
                  </Show>
                  <div class={styles.resultPrices}>
                    <span class={styles.priceMain} data-testid="parametric-result-price">
                      {formatMoney(
                        evaluated()!.unitPrice,
                        targetBudget(),
                        Math.abs(targetBudget().decimals.itemPrice)
                      )}
                    </span>
                    <Show when={parsedQty() !== null && parsedQty() !== 1}>
                      <span class={styles.priceSub} data-testid="parametric-result-amount">
                        {t('costTools.parametric.amountPreview', {
                          amount: formatMoney(lineAmount(), targetBudget())
                        })}
                      </span>
                    </Show>
                  </div>
                </div>
                <p class={styles.resultSummary} data-testid="parametric-result-summary">
                  {evaluated()!.summary}
                </p>
                <Show when={evaluated()!.text}>
                  <p class={styles.resultText} data-testid="parametric-result-text">
                    {evaluated()!.text}
                  </p>
                </Show>
              </div>

              {/* Breakdown preview */}
              <Show when={evaluated()!.breakdownPreview.length > 0}>
                <h3 class={styles.sectionHeading}>{t('costTools.parametric.breakdownHeading')}</h3>
                <div class={styles.tableWrap}>
                  <table class={styles.breakdownTable} data-testid="parametric-breakdown-table">
                    <thead>
                      <tr>
                        <th>{t('cost.colCode')}</th>
                        <th>{t('cost.colUnit')}</th>
                        <th>{t('cost.colSummary')}</th>
                        <th class={styles.num}>{t('cost.colYield')}</th>
                        <th class={styles.num}>{t('cost.colPrice')}</th>
                        <th class={styles.num}>{t('cost.colAmount')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={evaluated()!.breakdownPreview}>
                        {(line) => (
                          <tr class={line.missing ? styles.missingRow : undefined}>
                            <td class={styles.codeCell}>{line.code}</td>
                            <td>{line.unit}</td>
                            <td>
                              {line.summary ||
                                (line.missing ? t('costTools.parametric.missingConceptTag') : '')}
                            </td>
                            <td class={styles.num}>
                              {line.percent ? `${formatPlain(line.quantity * 100)} %` : formatPlain(line.quantity)}
                            </td>
                            <td class={styles.num}>
                              {formatMoney(
                                line.price,
                                targetBudget(),
                                Math.abs(targetBudget().decimals.breakdownAmount)
                              )}
                            </td>
                            <td class={styles.num}>
                              {formatMoney(
                                line.amount,
                                targetBudget(),
                                Math.abs(targetBudget().decimals.breakdownAmount)
                              )}
                            </td>
                          </tr>
                        )}
                      </For>
                      <Show when={evaluated()!.indirectCost !== 0}>
                        <tr>
                          <td colSpan={5}>
                            {t('cost.indirect', { rate: formatPlain(targetBudget().rates.indirect) })}
                          </td>
                          <td class={styles.num}>
                            {formatMoney(
                              evaluated()!.indirectCost,
                              targetBudget(),
                              Math.abs(targetBudget().decimals.breakdownAmount)
                            )}
                          </td>
                        </tr>
                      </Show>
                    </tbody>
                  </table>
                </div>
              </Show>

              {/* Inline conflict resolution if generated code or resources already exist with different values */}
              <Show when={prepared() && prepared()!.conflicts.length > 0}>
                <div class={styles.conflictsBox} data-testid="parametric-conflicts">
                  <h3 class={styles.sectionHeading}>{t('costTools.parametric.conflictsHeading')}</h3>
                  <For each={prepared()!.conflicts}>
                    {(c) => (
                      <div class={styles.conflictItem} data-testid={`parametric-conflict-${c.key}`}>
                        <div>
                          <span class={styles.codeCell}>{c.targetCode}</span>
                          {' · '}
                          <span>
                            {`${t('costTools.banks.oursLabel')} ${
                              c.targetPrice !== null ? formatMoney(c.targetPrice, targetBudget()) : '—'
                            } / ${t('costTools.banks.bankLabel')} ${
                              c.bankPrice !== null ? formatMoney(c.bankPrice, targetBudget()) : '—'
                            }`}
                          </span>
                        </div>
                        <div class={styles.conflictBtns}>
                          <For each={CONFLICT_ACTIONS}>
                            {(act) => (
                              <button
                                type="button"
                                class={`btn btn-xs ${(resolutions()[c.key] ?? 'rename') === act ? 'btn-primary' : 'btn-secondary'}`}
                                data-testid={`parametric-conflict-${c.key}-${act}`}
                                onClick={() => setResolutions((prev) => ({ ...prev, [c.key]: act }))}
                              >
                                {t(ACTION_KEYS[act])}
                              </button>
                            )}
                          </For>
                        </div>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>
          </div>
        </Show>

        {/* Footer */}
        <div class={styles.footer}>
          <span class={styles.fieldLabel}>{t('costTools.parametric.footerHint')}</span>
          <div class={styles.footerActions}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              data-testid="parametric-cancel"
              onClick={() => props.onClose()}
            >
              {t('common.close')}
            </button>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              disabled={!evaluated()?.valid || parsedQty() === null}
              data-testid="parametric-insert-btn"
              onClick={handleInsert}
            >
              <Check size={12} />
              <span>{t('costTools.parametric.insertBtn')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
