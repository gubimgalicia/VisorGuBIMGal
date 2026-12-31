import { For, Show, type Component } from 'solid-js';
import { linkedLines, type LineProblem, type PaperProblem, type PaperProblems } from '../../../domain/cost/invoices';
import type { Contract, InvoiceLine } from '../../../domain/cost/purchaseData';
import { lineAmount, papersOf, supplierName } from '../../../domain/cost/purchases';
import type { Budget } from '../../../domain/cost/types';
import { t } from '../../i18n';
import { Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { numberText } from './editText';
import { LineAdder, LineCells, LineRows, NumberField, priceText, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const NO_LINE: InvoiceLine = { id: '', kind: 'other', ref: null, code: '', unit: '', summary: '', quantity: 0, price: 0 };
const WITH_PRICE = { 'grid-template-columns': '90px minmax(150px, 1fr) 50px 90px 100px 110px 30px', 'min-width': '690px' };
const NO_PRICE = { 'grid-template-columns': '90px minmax(150px, 1fr) 50px 90px 30px', 'min-width': '470px' };

export function paperProblemText(budget: Budget, problem: PaperProblem): string {
  const money = (value: number) => formatMoney(value, budget);
  switch (problem.kind) {
    case 'vat':
    case 'retention':
      return t(`cost.checks.${problem.kind}`, { agreed: numberText(problem.agreed) });
    case 'stated':
      return t('cost.checks.stated', { stated: money(problem.stated), total: money(problem.total) });
    case 'invoicedTwice':
    case 'otherDelivery':
      return t(`cost.checks.${problem.kind}`, { number: problem.number });
    case 'overCertified':
    case 'underCertified':
      return t(`cost.checks.${problem.kind}`, { certified: money(problem.certified), invoiced: money(problem.invoiced) });
    default:
      return t(`cost.checks.${problem.kind}`);
  }
}

function lineProblemText(problem: LineProblem): string {
  switch (problem.kind) {
    case 'notOrdered':
      return t('cost.checks.notOrdered');
    case 'unit':
      return t('cost.checks.unit', { unit: problem.unit });
    case 'overOrdered':
      return t('cost.checks.overOrdered', { ordered: numberText(problem.ordered), now: numberText(problem.now) });
    case 'overDelivered':
      return t('cost.checks.overDelivered', { delivered: numberText(problem.delivered), now: numberText(problem.now) });
    case 'price':
      return t('cost.checks.price', { agreed: priceText(problem.agreed) });
  }
}

/** What does not agree in the paper as a whole. */
export const PaperChecks: Component<{ on: Purchases; found: PaperProblems }> = (props) => (
  <Show when={props.found.paper.length > 0}>
    <ul class={`${edit.problem} ${styles.checks}`} data-testid="paper-problems">
      <For each={props.found.paper}>{(problem) => <li data-kind={problem.kind}>{paperProblemText(props.on.read().budget, problem)}</li>}</For>
    </ul>
  </Show>
);

/** The contract or order that a paper comes from: those of its supplier, or all of them when it has none yet. */
export const ContractField: Component<{ on: Purchases; testid: string; disabled?: boolean; supplier: string | null; value: string | null; onChange: (key: string | null) => void }> = (props) => {
  const budget = () => props.on.read().budget;
  const shown = () => papersOf(budget(), 'contracts').filter(([key, c]) => key === props.value || (c.status !== 'cancelled' && (props.supplier === null || c.supplier === props.supplier)));
  return (
    <label class={styles.wide}>
      <span>{t('cost.checks.contract')}</span>
      <select class="select" disabled={props.disabled} data-testid={props.testid} value={props.value ?? ''} onChange={(event) => props.onChange(event.currentTarget.value || null)}>
        <option value="">{t('cost.checks.noContract')}</option>
        <For each={shown()}>
          {([key, c]) => (
            <option value={key} selected={key === props.value}>
              {[t(`cost.contracts.one.${c.kind}`, { number: c.number }), c.title || supplierName(budget(), c.supplier)].filter(Boolean).join(' · ')}
            </option>
          )}
        </For>
      </select>
    </label>
  );
};

/** The lines of a delivery note or, `priced`, of an invoice. Each one with what does not agree with its contract. */
export const CheckedLines: Component<{
  on: Purchases;
  priced: boolean;
  locked: boolean;
  label: string;
  empty: string;
  lines: readonly InvoiceLine[];
  contract: Contract | undefined;
  found: PaperProblems;
  onChange: (lines: InvoiceLine[]) => void;
}> = (props) => {
  const budget = () => props.on.read().budget;
  const lineAt = (i: number) => props.lines[i] ?? NO_LINE;
  const columns = () => (props.priced ? WITH_PRICE : NO_PRICE);
  /** Something written that is called as in the contract is that of the contract. */
  const linked = (line: InvoiceLine) => (line.of === undefined ? linkedLines(props.contract, [line])[0] : line);
  const setLine = (i: number, fields: Partial<InvoiceLine>) => props.onChange(props.lines.map((l, n) => (n === i ? linked({ ...l, ...fields }) : l)));
  return (
    <>
      <Show when={props.lines.length > 0} fallback={<p class={edit.hint}>{props.empty}</p>}>
        <div class={styles.table} role="group" aria-label={props.label} data-testid="checked-lines">
          <div class={`${styles.grid} ${styles.head}`} style={columns()} aria-hidden="true">
            <span>{t('cost.colCode')}</span>
            <span>{t('cost.colSummary')}</span>
            <span>{t('cost.colUnit')}</span>
            <span class={orders.num}>{t('cost.colQuantity')}</span>
            <Show when={props.priced}>
              <span class={orders.num}>{t('cost.colPrice')}</span>
              <span class={orders.num}>{t('cost.colAmount')}</span>
            </Show>
            <span />
          </div>
          <LineRows count={props.lines.length}>
            {(i) => {
              const line = () => lineAt(i);
              return (
                <div role="listitem" data-testid="checked-line" data-line={i}>
                  <div class={styles.grid} style={columns()}>
                    <LineCells line={line()} locked={props.locked} on={props.on} onChange={(fields) => setLine(i, fields)} />
                    <Show when={props.priced}>
                      <Show when={!props.locked} fallback={<span class={orders.num}>{priceText(line().price)}</span>}>
                        <NumberField on={props.on} field="price" label={t('cost.contracts.priceOf', { code: line().code || line().summary })} value={line().price} empty={0} onWrite={(price) => setLine(i, { price: price! })} />
                      </Show>
                      <span class={orders.num}>{formatMoney(lineAmount(budget(), line().quantity, line().price), budget())}</span>
                    </Show>
                    <button type="button" class="btn btn-ghost btn-xs" disabled={props.locked} title={t('cost.purchases.removeLine')} aria-label={t('cost.purchases.removeLine')} onClick={() => props.onChange(props.lines.filter((_, n) => n !== i))}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                  <For each={props.found.lines.get(line().id)}>
                    {(problem) => (
                      <p class={edit.problem} data-testid="line-problem" data-kind={problem.kind}>
                        {lineProblemText(problem)}
                      </p>
                    )}
                  </For>
                </div>
              );
            }}
          </LineRows>
        </div>
      </Show>
      <Show when={!props.locked}>
        <LineAdder on={props.on} lines={props.lines} onAdd={(lines) => props.onChange([...props.lines, ...lines.map((l) => linked({ ...l, price: 0 }))])} />
      </Show>
    </>
  );
};
