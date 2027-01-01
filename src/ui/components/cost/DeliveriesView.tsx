import { createMemo, Show, type Component } from 'solid-js';
import { extraOf } from '../../../domain/cost/budgetExtras';
import { deliveryProblems, linkedLines, newDelivery } from '../../../domain/cost/invoices';
import type { Delivery } from '../../../domain/cost/purchaseData';
import { namedBy, nextKey, supplierName } from '../../../domain/cost/purchases';
import type { Budget } from '../../../domain/cost/types';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { CheckedLines, ContractField, PaperChecks } from './CheckedLines';
import { createPapers, Field, focusSoon, NoteField, PaperList, SupplierField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const NO_DELIVERY: Delivery = { number: '', date: '', supplier: null, contract: null, note: '', lines: [] };
const LIST = '90px 90px minmax(120px, 1fr) minmax(120px, 1fr) 90px';

function contractName(budget: Budget, key: string | null): string {
  const contract = key === null ? undefined : extraOf(budget, 'contracts', key);
  return contract ? t(`cost.contracts.one.${contract.kind}`, { number: contract.number }) : '';
}

/** What has not come of that contract, or an empty one. */
export function openDelivery(on: Purchases, contract: string | null): void {
  const { budget } = on.read();
  const next = nextKey(budget, 'deliveries');
  if (!on.put('deliveries', next, newDelivery(budget, todayIsoUtc(), contract))) return;
  on.open('deliveries', next);
  focusSoon('delivery-number');
}

export const DeliveriesView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys, key } = createPapers(props.on, 'deliveries');
  const budget = () => props.on.read().budget;
  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="delivery-new" onClick={() => openDelivery(props.on, null)}>
          <Plus size={12} />
          <span>{t('cost.deliveries.create')}</span>
        </button>
      </div>
      <PaperList label={t('cost.deliveries.title')} empty={t('cost.deliveries.none')} keys={keys()} current={key()} columns={LIST} testid="delivery" onChoose={(at) => props.on.open('deliveries', at)}>
        {(at) => {
          const one = createMemo(() => papers().get(at) ?? NO_DELIVERY);
          const count = createMemo(() => deliveryProblems(budget(), at, one()).count);
          return (
            <>
              <span>{one().number || t('cost.checks.noNumber')}</span>
              <span>{one().date}</span>
              <span>{supplierName(budget(), one().supplier)}</span>
              <span>{contractName(budget(), one().contract)}</span>
              <span class={styles.bad}>
                <Show when={count() > 0}>{t('cost.checks.count', { count: count() })}</Show>
              </span>
            </>
          );
        }}
      </PaperList>
      <Show when={key()} keyed>
        {(at) => <Show when={papers().get(at)}>{(one) => <DeliveryForm on={props.on} at={at} delivery={one()} />}</Show>}
      </Show>
    </>
  );
};

const DeliveryForm: Component<{ on: Purchases; at: string; delivery: Delivery }> = (props) => {
  const budget = () => props.on.read().budget;
  const change = (fields: Partial<Delivery>) => props.on.put('deliveries', props.at, { ...props.delivery, ...fields });
  const contract = () => extraOf(budget(), 'contracts', props.delivery.contract ?? '');
  const found = createMemo(() => deliveryProblems(budget(), props.at, props.delivery));
  const used = () => namedBy(budget(), 'deliveries', props.at);
  const lines = createMemo(() => props.delivery.lines.map((l) => ({ ...l, price: 0 })));
  const setContract = (key: string | null) => {
    const next = extraOf(budget(), 'contracts', key ?? '');
    const supplier = next?.supplier ?? props.delivery.supplier;
    const { lines: written } = props.delivery;
    change({ contract: key, supplier, lines: next && written.length === 0 ? newDelivery(budget(), props.delivery.date, key).lines : linkedLines(next, written) });
  };
  return (
    <section class={orders.form} data-lazy-scroll aria-label={t('cost.deliveries.one', { number: props.delivery.number })} data-testid="delivery-form">
      <div class={styles.fields}>
        <Field label={t('cost.purchases.number')} testid="delivery-number" value={props.delivery.number} onWrite={(number) => change({ number })} />
        <Field label={t('cost.purchases.date')} type="date" testid="delivery-date" value={props.delivery.date} onWrite={(date) => change({ date })} />
        <SupplierField on={props.on} testid="delivery-supplier" value={props.delivery.supplier} onChange={(supplier) => change({ supplier })} />
        <ContractField on={props.on} testid="delivery-contract" supplier={props.delivery.supplier} value={props.delivery.contract} onChange={setContract} />
        <NoteField value={props.delivery.note} onWrite={(note) => change({ note })} />
      </div>
      <PaperChecks on={props.on} found={found()} />
      <CheckedLines
        on={props.on}
        priced={false}
        locked={false}
        label={t('cost.deliveries.lines')}
        empty={t('cost.deliveries.noLines')}
        lines={lines()}
        contract={contract()}
        found={found()}
        onChange={(next) => change({ lines: next.map(({ price: _, ...line }) => line) })}
      />
      <div class={orders.bar}>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="delivery-remove" disabled={used() > 0} onClick={() => props.on.put('deliveries', props.at, null)}>
          <Trash2 size={12} />
          <span>{t('cost.deliveries.remove')}</span>
        </button>
        <Show when={used() > 0}>
          <span class={edit.hint}>{t('cost.purchases.inUse', { count: used() })}</span>
        </Show>
      </div>
    </section>
  );
};
