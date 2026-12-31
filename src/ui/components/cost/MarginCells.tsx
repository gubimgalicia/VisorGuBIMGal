import { createSignal, onCleanup, Show, type Component } from 'solid-js';
import { applyK, costOf, kOf, marginOf, type BudgetMargins, type CostTool, type CostToolResult } from '../../../domain/cost/itemCosts';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { findItem, titleOf } from '../../../domain/cost/budgetRows';
import type { BudgetItem } from '../../../domain/cost/types';
import { formatNumber, getIntlLocale, t } from '../../i18n';
import dialogStyles from './Bc3ExportDialog.module.css';
import edit from './BudgetEdit.module.css';
import styles from './BudgetPanel.module.css';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney, formatShare, parseAmount } from './costFormat';
import { Modal } from './EditDialogs';

export const formatK = (k: number | null): string => (k === null ? '' : formatNumber(k, { minimumFractionDigits: 2, maximumFractionDigits: 3 }));

/** What one unit costs. */
export const CostCell: Component<{ read: ReadBudget; item: BudgetItem }> = (props) => {
  const cost = () => (props.item.chapter ? undefined : costOf(props.read.budget, props.item));
  return <>{cost() === undefined ? '' : formatMoney(cost()!, props.read.budget, Math.abs(props.read.budget.decimals.itemPrice))}</>;
};

/** With an asterisk when it is only of a part: colour alone would not say it. */
export const KCell: Component<{ item: BudgetItem; margins: BudgetMargins | null }> = (props) => {
  const margin = () => props.margins?.items.get(props.item.id);
  const k = () => kOf(margin()?.sale ?? 0, margin()?.cost ?? 0);
  return (
    <span title={k() !== null && margin()!.missing > 0 ? t('cost.margins.partial', { count: margin()!.missing }) : undefined}>
      {formatK(k())}
      {k() !== null && margin()!.missing > 0 ? ' *' : ''}
    </span>
  );
};

/** What it all costs, and what is left of the sale. */
export const MarginCells: Component<{ read: ReadBudget; item: BudgetItem; margins: BudgetMargins | null }> = (props) => {
  const margin = () => {
    const found = props.margins?.items.get(props.item.id);
    return found && (found.cost !== 0 || found.sale !== 0) ? found : null;
  };
  const value = () => (margin() ? marginOf(margin()!, props.read.budget) : 0);
  return (
    <>
      <span class={styles.num} data-testid="budget-row-cost">
        {margin() ? formatMoney(margin()!.cost, props.read.budget) : ''}
      </span>
      <span class={`${styles.num} ${value() < 0 ? styles.loss : ''}`} data-testid="budget-row-margin">
        {margin() ? formatMoney(value(), props.read.budget) : ''}
      </span>
      <span class={`${styles.num} ${value() < 0 ? styles.loss : styles.share}`}>{margin() ? formatShare(value(), margin()!.sale) : ''}</span>
    </>
  );
};

/** Cost, K and margin of the whole, under its totals. */
export const MarginBar: Component<{ read: ReadBudget; margins: BudgetMargins | null; editing: boolean; onNext: () => void; onTool: () => void }> = (props) => {
  const money = (value: number) => formatMoney(value, props.read.budget);
  const total = () => props.margins!.items.get('')!;
  const margin = () => marginOf(total(), props.read.budget);
  const contract = () => marginOf({ sale: props.margins!.contract, cost: total().cost }, props.read.budget);
  return (
    <div class={styles.plan} data-testid="budget-margins" role="group" aria-label={t('cost.margins.title')}>
      <Show when={props.margins} fallback={<span>{t(props.editing ? 'cost.margins.noneYet' : 'cost.margins.noneEdit')}</span>}>
        <span>
          {t('cost.margins.cost')} <strong data-testid="budget-cost-total">{money(total().cost)}</strong>
        </span>
        <span title={t('cost.margins.kTitle')}>
          {t('cost.margins.k')} <strong data-testid="budget-k-total">{formatK(kOf(total().sale, total().cost)) || '–'}</strong>
        </span>
        <span title={t('cost.margins.marginTitle')}>
          {t('cost.margins.margin')}{' '}
          <strong class={margin() < 0 ? styles.loss : ''} data-testid="budget-margin-total">
            {money(margin())} {total().sale !== 0 ? `(${formatShare(margin(), total().sale)})` : ''}
          </strong>
        </span>
        <span title={t('cost.margins.contractTitle')}>
          {t('cost.margins.contract')}{' '}
          <strong class={contract() < 0 ? styles.loss : ''} data-testid="budget-margin-contract">
            {money(contract())} {props.margins!.contract !== 0 ? `(${formatShare(contract(), props.margins!.contract)})` : ''}
          </strong>
        </span>
        <Show when={total().missing > 0}>
          <button type="button" class={`btn btn-secondary btn-xs ${styles.serious}`} title={t('cost.margins.missingTitle')} data-testid="budget-cost-missing" onClick={() => props.onNext()}>
            {t('cost.margins.missing', { count: total().missing })}
          </button>
        </Show>
      </Show>
      <Show when={props.editing}>
        <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-k-tool" onClick={() => props.onTool()}>
          {t('cost.margins.tool')}
        </button>
      </Show>
    </div>
  );
};

/** Costs out of the prices with a K, or prices out of the costs. */
export const CostToolDialog: Component<{ store: BudgetPanelStore; read: ReadBudget; selectedId: string | null; onClose: () => void }> = (props) => {
  /** The chapter of what is selected. */
  const chapter = (() => {
    for (let at = props.selectedId ?? ''; at !== ''; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
      const item = findItem(props.read.budget.root, at);
      if (item?.chapter) return item;
    }
    return null;
  })();
  const [write, setWrite] = createSignal<CostTool['write']>('costs');
  const [scope, setScope] = createSignal('');
  const [text, setText] = createSignal('');
  const [overwrite, setOverwrite] = createSignal(false);
  const [found, setFound] = createSignal<(CostToolResult & { of: ReadBudget }) | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  /** The result is of what was asked, and of that budget. */
  const result = () => (found()?.of === props.read ? found() : null);
  const asked = (what: () => void) => (what(), setFound(null), setProblem(null));
  const money = (value: number) => formatMoney(value, props.read.budget);
  let timer = 0;
  onCleanup(() => window.clearTimeout(timer));
  const calculate = () => {
    const k = parseAmount(text(), getIntlLocale());
    if (k === null) return setProblem(t('cost.edit.notNumber', { text: text() }));
    const { read } = props;
    const tool: CostTool = { write: write(), scope: scope(), k, overwrite: overwrite() };
    setBusy(true);
    // First the screen says that it is working.
    timer = window.setTimeout(() => {
      try {
        const next = applyK(read, tool);
        if ('refused' in next) setProblem(t(next.refused === 'badNumber' ? 'cost.margins.badK' : write() === 'costs' ? 'cost.margins.noPrices' : 'cost.margins.noCosts'));
        else setFound({ ...next, of: read });
      } finally {
        setBusy(false);
      }
    }, 30);
  };
  const apply = () => {
    const now = result();
    const refused = now ? props.store.edit(now.change) : 'notFound';
    if (refused === null) props.onClose();
    else setProblem(t(`cost.edit.no.${refused}`));
  };
  return (
    <Modal
      title={t('cost.margins.tool')}
      testid="budget-k-dialog"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" class="btn btn-ghost btn-sm" onClick={() => props.onClose()}>
            {t('common.cancel')}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-k-calculate" disabled={busy() || text().trim() === ''} onClick={calculate}>
            {t(busy() ? 'cost.edit.calculating' : 'cost.edit.calculate')}
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-testid="budget-k-apply" disabled={!result() || result()!.count === 0} onClick={apply}>
            {t('cost.edit.apply')}
          </button>
        </>
      }
    >
      <div class={dialogStyles.controls}>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.margins.write')}</span>
          <select class="select" data-testid="budget-k-write" value={write()} onChange={(event) => asked(() => setWrite(event.currentTarget.value as CostTool['write']))}>
            <option value="costs">{t('cost.margins.writeCosts')}</option>
            <option value="prices">{t('cost.margins.writePrices')}</option>
          </select>
        </label>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.edit.adjustScope')}</span>
          <select class="select" data-testid="budget-k-scope" value={scope()} onChange={(event) => asked(() => setScope(event.currentTarget.value))}>
            <option value="">{t('cost.edit.wholeBudget')}</option>
            <Show when={chapter}>{(c) => <option value={c().id}>{`${c().code} ${titleOf(props.read.budget, c().concept)}`}</option>}</Show>
          </select>
        </label>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.margins.k')}</span>
          <input
            type="text"
            inputmode="decimal"
            class="input"
            data-autofocus
            data-testid="budget-k-value"
            placeholder={formatNumber(1.19, { minimumFractionDigits: 2 })}
            onInput={(event) => asked(() => setText(event.currentTarget.value))}
            on:keydown={(event) => event.key === 'Enter' && text().trim() !== '' && !busy() && calculate()}
          />
        </label>
      </div>
      <Show when={write() === 'costs'}>
        <label class={edit.check}>
          <input type="checkbox" checked={overwrite()} data-testid="budget-k-overwrite" onChange={(event) => asked(() => setOverwrite(event.currentTarget.checked))} />
          <span>{t('cost.margins.overwrite')}</span>
        </label>
      </Show>
      <div role="status" aria-live="polite" data-testid="budget-k-result">
        <Show when={result()}>
          {(now) => (
            <>
              <p class={edit.said}>{t(write() === 'costs' ? 'cost.margins.willCost' : 'cost.margins.willPrice', { count: now().count })}</p>
              <Show when={write() === 'prices'}>
                <p class={edit.said}>{t('cost.margins.pem', { before: money(now().before), now: money(now().now) })}</p>
              </Show>
              <Show when={now().without > 0}>
                <p class={edit.hint}>{t(write() === 'costs' ? 'cost.margins.withoutPrice' : 'cost.margins.withoutCost', { count: now().without })}</p>
              </Show>
              <Show when={now().shared > 0}>
                <p class={edit.hint}>{t('cost.edit.adjustShared', { count: now().shared })}</p>
              </Show>
            </>
          )}
        </Show>
      </div>
      <p role="alert" class={edit.problem}>
        {problem()}
      </p>
      <p class={edit.hint}>{t(write() === 'costs' ? 'cost.margins.costsHint' : 'cost.margins.pricesHint')}</p>
    </Modal>
  );
};
