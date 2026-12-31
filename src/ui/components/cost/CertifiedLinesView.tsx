import { createEffect, createMemo, Show, type Component } from 'solid-js';
import { certifiedPem, type Certification } from '../../../domain/cost/certification';
import { certifyElements, certifyLines, linesOf, type LineRow } from '../../../domain/cost/certifiedLines';
import type { BudgetAmounts } from '../../../domain/cost/amounts';
import type { Budget, BudgetItem } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import { AlertTriangle } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './CertificationPanel.module.css';
import { formatMoney, formatPlain, parseAmount } from './costFormat';

/** Under the row of an item: what is certified of each line of its measurement. */
export const CertifiedLinesView: Component<{
  budget: Budget;
  item: BudgetItem;
  certification: Certification;
  previous?: Certification | null;
  canEdit: boolean;
  onChange: (next: Certification) => void;
  onSay: (text: string | null) => void;
}> = (props) => {
  const now = createMemo(() => linesOf(props.budget, props.item, props.certification));
  const before = createMemo(() => new Map(linesOf(props.budget, props.item, props.previous).rows.flatMap((r) => (r.at === null ? [] : [[r.at, r.quantity] as const]))));
  // The rows are their places and not their figures: the keyboard stays where it is after a change.
  const places = createMemo(() => now().rows.map((_, i) => i), [], { equals: (a, b) => a.length === b.length });
  const change = (rows: ReadonlyMap<number, number>, rest?: number) => {
    const next = certifyLines(props.budget, props.certification, [{ item: props.item, rows, rest }]);
    if (next !== props.certification) props.onChange(next);
  };
  const all = (on: boolean) => change(new Map(now().rows.map((r, i) => [i, on ? (r.at === null ? r.quantity : r.whole) : 0])), on ? undefined : 0);
  /** The number typed, or null: then it says why and the field goes back to what it was. */
  const typed = (input: HTMLInputElement, old: number): number | null => {
    const text = input.value.trim();
    const value = text === '' ? 0 : parseAmount(text, getIntlLocale());
    if (value === null) props.onSay(t('cost.certNotNumber', { code: props.item.code, text }));
    if (value === null || value === old) {
      input.value = formatPlain(old);
      return null;
    }
    props.onSay(null);
    return value;
  };
  const nameOf = (row: LineRow, place: number) => row.line.comment.trim() || t('cost.certLines.line', { number: place + 1 });
  return (
    <div class={styles.lines} role="group" aria-label={t('cost.certLines.of', { code: props.item.code })} data-testid="cert-lines">
      <Show when={props.canEdit}>
        <div class={styles.linesBar}>
          <button type="button" class="btn btn-secondary btn-xs" data-testid="cert-lines-all" onClick={() => all(true)}>
            {t('cost.certLines.all')}
          </button>
          <button type="button" class="btn btn-secondary btn-xs" data-testid="cert-lines-none" onClick={() => all(false)}>
            {t('cost.certLines.none')}
          </button>
          <Show when={props.item.factor !== undefined}>
            <span class={styles.lineNote}>{t('cost.certLines.factor', { factor: formatPlain(props.item.factor!) })}</span>
          </Show>
        </div>
      </Show>
      <div class={`${styles.lineRow} ${styles.lineHead}`} aria-hidden="true">
        <span />
        <span>{t('cost.certLines.colLine')}</span>
        <span class={styles.numCell}>{t('cost.certLines.colWhole')}</span>
        <span class={styles.numCell}>{t('cost.certLines.colBefore')}</span>
        <span class={styles.numCell}>{t('cost.certLines.colNow')}</span>
      </div>
      <LazyRows items={places()} rowPx={27}>
        {(place) => {
          const row = () => now().rows[place];
          const isText = () => row().whole === 0 && row().quantity === 0;
          return (
            <Show when={row()}>
              <div class={styles.lineRow} role="listitem" data-testid="cert-line" data-gone={row().at === null || undefined}>
                <Show when={!isText()} fallback={<span />}>
                  <input
                    type="checkbox"
                    data-testid="cert-line-check"
                    aria-label={t('cost.certLines.check', { line: nameOf(row(), place) })}
                    disabled={!props.canEdit}
                    checked={row().quantity === row().whole}
                    ref={(box) => createEffect(() => (box.indeterminate = row() !== undefined && row().quantity !== 0 && row().quantity !== row().whole))}
                    onChange={(event) => change(new Map([[place, event.currentTarget.checked ? row().whole : 0]]))}
                  />
                </Show>
                <span class={isText() ? styles.lineText : styles.lineName} title={nameOf(row(), place)}>
                  {nameOf(row(), place)}
                  <Show when={row().at === null}>
                    <em class={styles.lineGone}> · {t('cost.certLines.gone')}</em>
                  </Show>
                </span>
                <span class={styles.numCell}>{isText() || row().at === null ? '' : formatPlain(row().whole)}</span>
                <span class={styles.numCell}>{row().at !== null && before().get(row().at!) ? formatPlain(before().get(row().at!)!) : ''}</span>
                <span class={styles.numCell}>
                  <Show when={!isText()}>
                    <Show when={props.canEdit} fallback={formatPlain(row().quantity)}>
                      <input
                        type="text"
                        inputmode="decimal"
                        class={`input ${styles.qtyEdit}`}
                        data-testid="cert-line-quantity"
                        aria-label={t('cost.certLines.quantity', { line: nameOf(row(), place) })}
                        value={formatPlain(row().quantity)}
                        onChange={(event) => {
                          const { currentTarget: input } = event;
                          const value = typed(input, row().quantity);
                          if (value === null) return;
                          const { whole, at } = row();
                          change(new Map([[place, value]]));
                          const saved = now().rows[place]?.quantity ?? 0;
                          if (input.isConnected) input.value = formatPlain(saved);
                          if (at !== null && Math.abs(saved) > Math.abs(whole)) props.onSay(t('cost.certLines.over', { line: nameOf(now().rows[place], place) }));
                        }}
                      />
                    </Show>
                  </Show>
                </span>
              </div>
            </Show>
          );
        }}
      </LazyRows>
      <Show when={now().rest !== 0}>
        <div class={styles.lineRow} data-testid="cert-rest">
          <span />
          <span class={styles.lineName} title={t('cost.certLines.restTitle')}>
            {t('cost.certLines.rest')}
          </span>
          <span />
          <span />
          <span class={styles.numCell}>
            <Show when={props.canEdit} fallback={formatPlain(now().rest)}>
              <input
                type="text"
                inputmode="decimal"
                class={`input ${styles.qtyEdit}`}
                data-testid="cert-rest-quantity"
                aria-label={t('cost.certLines.rest')}
                title={t('cost.certLines.restTitle')}
                value={formatPlain(now().rest)}
                onChange={(event) => {
                  const value = typed(event.currentTarget, now().rest);
                  if (value !== null) change(new Map(), value);
                }}
              />
            </Show>
          </span>
        </div>
      </Show>
    </div>
  );
};

/** The elements that are being chosen in the 3D view, and what certifying them would come to. */
export const PickedElementsBar: Component<{
  budget: Budget;
  amounts: BudgetAmounts;
  certification: Certification;
  picked: readonly string[];
  onPicked: (guids: readonly string[] | null) => void;
  onChange: (next: Certification) => void;
}> = (props) => {
  const found = (on: boolean) => certifyElements({ budget: props.budget, percentItems: props.amounts.percentItems }, props.certification, new Set(props.picked), on);
  const on = createMemo(() => found(true));
  const off = createMemo(() => found(false));
  const amountOf = (next: Certification) => certifiedPem(props.budget, props.amounts, next) - certifiedPem(props.budget, props.amounts, props.certification);
  const money = (value: number) => `${value > 0 ? '+' : ''}${formatMoney(value, props.budget)}`;
  const apply = (next: Certification) => {
    props.onChange(next);
    props.onPicked([]);
  };
  return (
    <div class={styles.picking} data-testid="cert-picking">
      <span role="status">
        <Show when={props.picked.length > 0} fallback={t('cost.certLines.pickHint')}>
          {t('cost.certLines.picked', { count: props.picked.length })} {t('cost.certLines.pickedLines', { count: on().lines })}
          <Show when={on().several > 0}>
            <span class={styles.chipWarn}>
              {' '}
              <AlertTriangle size={12} /> {t('cost.certLines.several', { count: on().several })}
            </span>
          </Show>
          <Show when={on().without > 0}>
            <span class={styles.chipWarn}>
              {' '}
              <AlertTriangle size={12} /> {t('cost.certLines.without', { count: on().without })}
            </span>
          </Show>
        </Show>
      </span>
      <Show when={props.picked.length > 0}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="cert-pick-on" disabled={on().certification === props.certification} onClick={() => apply(on().certification)}>
          {t('cost.certLines.certify')}
          {on().certification === props.certification ? '' : ` (${money(amountOf(on().certification))})`}
        </button>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="cert-pick-off" disabled={off().certification === props.certification} onClick={() => apply(off().certification)}>
          {t('cost.certLines.uncertify')}
        </button>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="cert-pick-last" onClick={() => props.onPicked(props.picked.slice(0, -1))}>
          {t('cost.certLines.dropLast')}
        </button>
      </Show>
      <button type="button" class="btn btn-ghost btn-xs" data-testid="cert-pick-end" onClick={() => props.onPicked(null)}>
        {t('cost.certLines.endPicking')}
      </button>
    </div>
  );
};
