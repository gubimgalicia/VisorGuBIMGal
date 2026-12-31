import { Show, type Component } from 'solid-js';
import type { Supplier } from '../../../domain/cost/purchaseData';
import { namedBy, nextKey, sameSupplier, supplierName } from '../../../domain/cost/purchases';
import { t } from '../../i18n';
import { Plus, Trash2 } from '../icons';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { createPapers, Field, focusSoon, NoteField, PaperList, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

export const newSupplier = (name = ''): Supplier => ({ name, taxId: '', trade: '', contact: '', email: '', phone: '', note: '' });

/** Who sells or does something for the work. */
export const SuppliersView: Component<{ on: Purchases }> = (props) => {
  const { papers, keys, key } = createPapers(props.on, 'suppliers');
  const budget = () => props.on.read().budget;
  const create = () => {
    const next = nextKey(budget(), 'suppliers');
    if (!props.on.put('suppliers', next, newSupplier())) return;
    props.on.open('suppliers', next);
    focusSoon('supplier-name');
  };
  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-primary btn-xs" data-testid="supplier-new" onClick={create}>
          <Plus size={12} />
          <span>{t('cost.suppliers.create')}</span>
        </button>
      </div>
      <PaperList label={t('cost.suppliers.title')} empty={t('cost.suppliers.none')} keys={keys()} current={key()} columns="minmax(140px, 2fr) 110px minmax(100px, 1fr) minmax(100px, 1fr)" testid="supplier" onChoose={(at) => props.on.open('suppliers', at)}>
        {(at) => {
          const one = () => papers().get(at) ?? newSupplier();
          return (
            <>
              <span title={one().name}>{one().name || t('cost.suppliers.unnamed')}</span>
              <span>{one().taxId}</span>
              <span title={one().trade}>{one().trade}</span>
              <span>{one().phone || one().email}</span>
            </>
          );
        }}
      </PaperList>
      <Show when={key()} keyed>
        {(at) => <Show when={papers().get(at)}>{(one) => <SupplierForm on={props.on} at={at} supplier={one()} />}</Show>}
      </Show>
    </>
  );
};

const SupplierForm: Component<{ on: Purchases; at: string; supplier: Supplier }> = (props) => {
  const budget = () => props.on.read().budget;
  const change = (fields: Partial<Supplier>) => props.on.put('suppliers', props.at, { ...props.supplier, ...fields });
  const twin = () => sameSupplier(budget(), props.supplier, props.at);
  const used = () => namedBy(budget(), 'suppliers', props.at);
  const remove = () => props.on.put('suppliers', props.at, null);
  return (
    <section class={orders.form} aria-label={props.supplier.name || t('cost.suppliers.unnamed')} data-testid="supplier-form">
      <div class={styles.fields}>
        <Field wide label={t('cost.suppliers.name')} testid="supplier-name" value={props.supplier.name} onWrite={(name) => change({ name })} />
        <Field label={t('cost.suppliers.taxId')} testid="supplier-tax" value={props.supplier.taxId} onWrite={(taxId) => change({ taxId })} />
        <Field label={t('cost.suppliers.trade')} testid="supplier-trade" value={props.supplier.trade} onWrite={(trade) => change({ trade })} />
        <Field label={t('cost.suppliers.contact')} value={props.supplier.contact} onWrite={(contact) => change({ contact })} />
        <Field label={t('cost.suppliers.phone')} type="tel" value={props.supplier.phone} onWrite={(phone) => change({ phone })} />
        <Field wide label={t('cost.suppliers.email')} type="email" value={props.supplier.email} onWrite={(email) => change({ email })} />
        <NoteField value={props.supplier.note} onWrite={(note) => change({ note })} />
      </div>
      <Show when={twin()}>
        {(other) => (
          <p class={edit.problem} data-testid="supplier-twin">
            {t('cost.suppliers.twin', { name: supplierName(budget(), other()) })}
          </p>
        )}
      </Show>
      <div class={orders.bar}>
        <button type="button" class="btn btn-ghost btn-xs" data-testid="supplier-remove" disabled={used() > 0} onClick={remove}>
          <Trash2 size={12} />
          <span>{t('cost.suppliers.remove')}</span>
        </button>
        <Show when={used() > 0}>
          <span class={edit.hint}>{t('cost.purchases.inUse', { count: used() })}</span>
        </Show>
      </div>
    </section>
  );
};
