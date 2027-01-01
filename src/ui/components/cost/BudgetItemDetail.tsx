import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { breakdownAmounts } from '../../../domain/cost/amounts';
import { titleOf } from '../../../domain/cost/budgetRows';
import { attachmentsOf, matchBc3Attachments } from '../../../domain/cost/itemAttachments';
import { usesOf } from '../../../domain/cost/editBudget';
import { lineValue, roundTo } from '../../../domain/cost/measurement';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { conceptOf, type BudgetItem, type MeasurementLine } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { getIntlLocale, t } from '../../i18n';
import type { ItemElements } from '../../viewer/budgetElements';
import { Eye, Focus, X } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './BudgetPanel.module.css';
import type { BudgetPlan } from './BudgetPlanBar';
import { ItemTasks } from './ItemTasks';
import { ItemAttachmentsTab } from './ItemAttachmentsTab';
import type { BudgetPanelStore } from './budgetBridge';
import edit from './BudgetEdit.module.css';
import { BreakdownEditor } from './BreakdownEditor';
import { formatMoney, formatPlain, formatQuantity, parseAmount } from './costFormat';
import { numberText } from './editText';
import { LinesEditor } from './LinesEditor';
import type { BudgetEditor } from './tableEditing';

type Tab = 'measurement' | 'breakdown' | 'text' | 'tasks' | 'attachments';

interface MeasuredLine {
  line: MeasurementLine;
  /** What it adds or, in a subtotal, what has been added so far. */
  value: number;
}

/** A subtotal counts from the one before; a cumulative one, from the beginning. */
function measuredLines(lines: readonly MeasurementLine[], decimals: number): MeasuredLine[] {
  let total = 0;
  let sinceLast = 0;
  return lines.map((line) => {
    if (line.kind === 'cumulative') return { line, value: total };
    if (line.kind === 'partial') {
      const value = sinceLast;
      sinceLast = 0;
      return { line, value };
    }
    const value = roundTo(lineValue(line) ?? 0, decimals);
    total += value;
    sinceLast += value;
    return { line, value };
  });
}

/** Where the quantity and the price of an item come from, and its full text. */
export const BudgetItemDetail: Component<{
  read: ReadBudget;
  item: BudgetItem;
  /** Null: no model is open, or they are being looked for. */
  elements: ItemElements | null;
  plan: BudgetPlan | null;
  /** Null: it is only looked at. */
  editor: BudgetEditor | null;
  /** Budget panel store for attaching images/files (A7). */
  store?: BudgetPanelStore;
  onSaveFile?: (options: SaveFileOptions) => Promise<boolean>;
  onFrame: () => void;
  onIsolate: () => void;
  onClose: () => void;
}> = (props) => {
  const budget = () => props.read.budget;
  const concept = () => conceptOf(budget(), props.item.concept);
  const isPercent = () => props.read.amounts.percentItems.has(props.item.id);
  /** Its price, its text and its breakdown are the same in all of them. */
  const places = createMemo(() => (props.editor ? usesOf(budget(), props.item.concept).places : 1));
  const attachmentCount = createMemo(
    () =>
      attachmentsOf(budget(), props.item.concept).length +
      matchBc3Attachments(budget(), props.item.concept).filter((m) => !m.linked).length
  );
  const tabs = createMemo((): Tab[] => [
    ...(props.item.chapter ? [] : (['measurement'] as const)),
    ...((concept()?.breakdown.length ?? 0) > 0 || (props.editor && !props.item.chapter && !isPercent()) ? (['breakdown'] as const) : []),
    ...(concept()?.text || props.editor ? (['text'] as const) : []),
    ...(props.plan && !props.item.chapter ? (['tasks'] as const) : []),
    ...(props.store || attachmentCount() > 0 ? (['attachments'] as const) : [])
  ]);
  const [chosen, setChosen] = createSignal<Tab>('measurement');
  /** The chosen one stays while going through items, when the next one has it. */
  const tab = () => (tabs().includes(chosen()) ? chosen() : tabs()[0]);
  const lines = createMemo(() => measuredLines(props.item.lines, budget().decimals.lineQuantity));
  const breakdown = createMemo(() => (tab() === 'breakdown' ? breakdownAmounts(budget(), props.item.concept) : null));
  const price = () => props.read.amounts.items.get(props.item.id)?.price ?? 0;
  const indirect = () => {
    const direct = breakdown()?.direct ?? 0;
    return props.read.amounts.basis.addIndirect
      ? roundTo((direct * budget().rates.indirect) / 100, budget().decimals.breakdownAmount)
      : 0;
  };
  const money = (value: number) => formatMoney(value, budget());
  /** Prices of materials often have more decimals than the budget. */
  const partial = (value: number) => formatMoney(value, budget(), Math.abs(budget().decimals.breakdownAmount));
  const label = { measurement: 'cost.tabMeasurement', breakdown: 'cost.tabBreakdown', text: 'cost.tabText', tasks: 'cost.tabTasks', attachments: 'costTools.attachments.tabLabel' } as const;

  return (
    <aside class={styles.detail} data-testid="budget-detail" aria-label={titleOf(budget(), props.item.concept)}>
      <header class={styles.detailHead}>
        <strong>
          {props.item.code} · {titleOf(budget(), props.item.concept) || t('cost.untitled')}
        </strong>
        <button
          type="button"
          class={styles.iconBtn}
          title={t('common.close')}
          aria-label={t('common.close')}
          onClick={() => props.onClose()}
        >
          <X size={14} />
        </button>
      </header>
      <Show when={props.elements}>
        {(elements) => (
          <div class={styles.elements} data-testid="budget-elements">
            <span>
              {elements().found > 0
                ? t('cost.elements', { count: elements().found })
                : elements().missing > 0
                  ? ''
                  : t('cost.elementsNone')}
              {elements().found > 0 && elements().missing > 0 ? ' · ' : ''}
              <Show when={elements().missing > 0}>
                <strong class={styles.serious}>{t('cost.elementsMissing', { count: elements().missing })}</strong>
              </Show>
              <Show when={elements().byProperty}>
                <br />
                {t('cost.elementsByProperty')}
              </Show>
            </span>
            <Show when={elements().found > 0}>
              <span class={styles.elementActions}>
                <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-frame" onClick={() => props.onFrame()}>
                  <Focus size={12} />
                  <span>{t('cost.frame')}</span>
                </button>
                <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-isolate" onClick={() => props.onIsolate()}>
                  <Eye size={12} />
                  <span>{t('cost.isolate')}</span>
                </button>
              </span>
            </Show>
          </div>
        )}
      </Show>
      <Show when={places() > 1}>
        <p class={edit.hint} data-testid="budget-places">
          {t('cost.edit.places', { count: places() })}
        </p>
      </Show>
      <Show when={tabs().length > 0} fallback={<p class={styles.none}>{t('cost.noDetail')}</p>}>
        <div class={styles.tabs} role="group" aria-label={t('cost.detail')}>
          <For each={tabs()}>
            {(id) => (
              <button
                type="button"
                class={tab() === id ? styles.tabActive : styles.tab}
                aria-pressed={tab() === id}
                data-testid={`budget-tab-${id}`}
                onClick={() => setChosen(id)}
              >
                {id === 'attachments' && attachmentCount() > 0
                  ? t('costTools.attachments.tabLabelCount', { count: attachmentCount() })
                  : t(label[id])}
              </button>
            )}
          </For>
        </div>
        <div class={styles.detailBody} data-lazy-scroll>
          <Show when={tab() === 'attachments' && props.store}>
            {(store) => (
              <ItemAttachmentsTab
                store={store()}
                read={props.read}
                item={props.item}
                onSaveFile={props.onSaveFile}
              />
            )}
          </Show>
          <Show when={tab() === 'tasks' && props.plan}>
            {(plan) => (
              <ItemTasks
                plan={plan()}
                item={props.item}
                budget={budget()}
                amount={props.read.amounts.items.get(props.item.id)?.amount ?? 0}
              />
            )}
          </Show>
          <Show when={tab() === 'text'}>
            <Show when={props.editor} fallback={<p class={styles.text}>{concept()?.text}</p>}>
              {(editor) => (
                <textarea
                  class={`input ${edit.longText}`}
                  aria-label={t('cost.tabText')}
                  data-testid="budget-long-text"
                  value={concept()?.text ?? ''}
                  onChange={(event) => editor().run({ do: 'concept', key: props.item.concept, fields: { text: event.currentTarget.value } })}
                />
              )}
            </Show>
          </Show>
          <Show when={tab() === 'measurement'}>
            <Show when={props.editor}>{(editor) => <LinesEditor item={props.item} budget={budget()} editor={editor()} />}</Show>
            <Show when={!props.editor && lines().length === 0}>
              <p class={styles.none}>{t('cost.onlyTotal')}</p>
            </Show>
            <Show when={!props.editor && lines().length > 0}>
              <div class={`${styles.line} ${styles.head}`} aria-hidden="true">
                <span>{t('cost.colComment')}</span>
                <span class={styles.num}>{t('cost.colUnits')}</span>
                <span class={styles.num}>{t('cost.colLength')}</span>
                <span class={styles.num}>{t('cost.colWidth')}</span>
                <span class={styles.num}>{t('cost.colHeight')}</span>
                <span class={styles.num}>{t('cost.colPartial')}</span>
              </div>
              <LazyRows items={lines()} rowPx={24}>
                {({ line, value }) => (
                  <div
                    role="listitem"
                    class={`${styles.line} ${line.kind === 'partial' || line.kind === 'cumulative' ? styles.subtotal : ''}`}
                    data-testid="budget-line"
                  >
                    <span title={line.comment}>
                      {line.comment ||
                        (line.kind === 'partial' ? t('cost.subtotal') : line.kind === 'cumulative' ? t('cost.cumulative') : '')}
                    </span>
                    <For each={line.dims}>{(d) => <span class={styles.num}>{d === null ? '' : formatPlain(d)}</span>}</For>
                    <span class={styles.num}>{formatPlain(roundTo(value, budget().decimals.lineQuantity))}</span>
                  </div>
                )}
              </LazyRows>
            </Show>
            <Show when={props.editor}>
              {(editor) => (
                <label class={styles.foot}>
                  <span>{t('cost.factor')}</span>
                  <input
                    type="text"
                    inputmode="decimal"
                    class={`input ${edit.foot}`}
                    data-testid="budget-factor"
                    value={numberText(props.item.factor ?? 1)}
                    onChange={(event) => {
                      const text = event.currentTarget.value;
                      const factor = parseAmount(text, getIntlLocale());
                      if (factor === null) editor().say(t('cost.edit.notNumber', { text }));
                      else editor().run({ do: 'factor', id: props.item.id, factor });
                      event.currentTarget.value = numberText(props.item.factor ?? 1);
                    }}
                  />
                </label>
              )}
            </Show>
            <Show when={!props.editor && props.item.factor !== undefined}>
              <p class={styles.foot}>
                <span>{t('cost.factor')}</span>
                <span class={styles.num}>{formatPlain(props.item.factor ?? 1)}</span>
              </p>
            </Show>
            <p class={`${styles.foot} ${styles.footTotal}`}>
              <span>{t('cost.colQuantity')}</span>
              <span class={styles.num}>
                {formatQuantity(props.item.quantity, budget())} {concept()?.unit}
              </span>
            </p>
          </Show>
          <Show when={breakdown()}>
            {(shown) => (
              <>
                <Show
                  when={!props.editor}
                  fallback={<BreakdownEditor concept={props.item.concept} parts={shown().lines} budget={budget()} editor={props.editor!} money={partial} />}
                >
                <div class={`${styles.part} ${styles.head}`} aria-hidden="true">
                  <span>{t('cost.colCode')}</span>
                  <span>{t('cost.colSummary')}</span>
                  <span class={styles.num}>{t('cost.colYield')}</span>
                  <span class={styles.num}>{t('cost.colPrice')}</span>
                  <span class={styles.num}>{t('cost.colAmount')}</span>
                </div>
                <LazyRows items={shown().lines} rowPx={24}>
                  {(part) => (
                    <div role="listitem" class={styles.part} data-testid="budget-part">
                      <span title={part.line.code}>{part.line.code}</span>
                      <span title={titleOf(budget(), part.line.code)}>{titleOf(budget(), part.line.code)}</span>
                      <span class={styles.num}>
                        {part.percent
                          ? `${formatPlain(part.quantity * 100)} %`
                          : `${formatPlain(part.quantity)} ${conceptOf(budget(), part.line.code)?.unit ?? ''}`}
                      </span>
                      <span class={styles.num}>{partial(part.price)}</span>
                      <span class={styles.num}>{partial(part.amount)}</span>
                    </div>
                  )}
                </LazyRows>
                </Show>
                <Show when={indirect() !== 0}>
                  <p class={styles.foot}>
                    <span>{t('cost.indirect', { rate: formatPlain(budget().rates.indirect) })}</span>
                    <span class={styles.num}>{partial(indirect())}</span>
                  </p>
                </Show>
                <p class={`${styles.foot} ${styles.footTotal}`}>
                  <span>{t('cost.colPrice')}</span>
                  <span class={styles.num}>{money(price())}</span>
                </p>
                <Show when={shown().lines.length > 0 && roundTo(shown().direct + indirect(), budget().decimals.itemPrice) !== price()}>
                  <p class={styles.none} data-testid="budget-written-price">
                    {t('cost.writtenPrice', { sum: money(shown().direct + indirect()) })}
                  </p>
                </Show>
              </>
            )}
          </Show>
        </div>
      </Show>
    </aside>
  );
};
