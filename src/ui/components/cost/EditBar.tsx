import { Show, type Component, type JSX } from 'solid-js';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import { t } from '../../i18n';
import { ArrowDown, ArrowUp, ClipboardPaste, Copy, CopyPlus, FolderPlus, Plus, Redo2, Scissors, Settings2, Sliders, Trash2, Undo2 } from '../icons';
import edit from './BudgetEdit.module.css';
import styles from './BudgetPanel.module.css';
import type { BudgetPanelState, BudgetPanelStore } from './budgetBridge';
import { formatMoney } from './costFormat';
import type { TableEditing } from './tableEditing';

const Tool: Component<{ title: string; testid: string; disabled?: boolean; onClick: () => void; children: JSX.Element }> = (props) => (
  <button
    type="button"
    class={styles.iconBtn}
    title={props.title}
    aria-label={props.title}
    disabled={props.disabled}
    data-testid={props.testid}
    onClick={() => props.onClick()}
  >
    {props.children}
  </button>
);

/** What can be done with the rows. */
export const EditBar: Component<{ table: TableEditing; store: BudgetPanelStore; state: BudgetPanelState; read: ReadBudget }> = (props) => {
  const none = () => props.table.chosen().size === 0;
  return (
    <div class={edit.bar} data-testid="budget-edit-bar" role="toolbar" aria-label={t('cost.edit.tools')}>
      <button type="button" class="btn btn-secondary btn-xs" title={t('cost.edit.addItemTitle')} data-testid="budget-add-item" onClick={() => props.table.add('item')}>
        <Plus size={12} />
        <span>{t('cost.edit.addItem')}</span>
      </button>
      <button type="button" class="btn btn-secondary btn-xs" title={t('cost.edit.addChapterTitle')} data-testid="budget-add-chapter" onClick={() => props.table.add('chapter')}>
        <FolderPlus size={12} />
        <span>{t('cost.edit.addChapter')}</span>
      </button>
      <button type="button" class="btn btn-secondary btn-xs" disabled={none()} data-testid="budget-add-subchapter" onClick={() => props.table.add('subchapter')}>
        <FolderPlus size={12} />
        <span>{t('cost.edit.addSubchapter')}</span>
      </button>
      <span class={edit.group}>
        <Tool title={t('cost.edit.duplicate')} testid="budget-duplicate" disabled={none()} onClick={props.table.duplicate}>
          <CopyPlus size={14} />
        </Tool>
        <Tool title={t('cost.edit.up')} testid="budget-up" disabled={none()} onClick={() => props.table.move(-1)}>
          <ArrowUp size={14} />
        </Tool>
        <Tool title={t('cost.edit.down')} testid="budget-down" disabled={none()} onClick={() => props.table.move(1)}>
          <ArrowDown size={14} />
        </Tool>
        <Tool title={t('cost.edit.cut')} testid="budget-cut" disabled={none()} onClick={() => props.table.copy(true)}>
          <Scissors size={14} />
        </Tool>
        <Tool title={t('cost.edit.copy')} testid="budget-copy" disabled={none()} onClick={() => props.table.copy(false)}>
          <Copy size={14} />
        </Tool>
        <Tool title={t('cost.edit.paste')} testid="budget-paste" disabled={!props.table.canPaste()} onClick={props.table.paste}>
          <ClipboardPaste size={14} />
        </Tool>
        <Tool title={t('cost.edit.deleteTitle')} testid="budget-delete" disabled={none()} onClick={props.table.remove}>
          <Trash2 size={14} />
        </Tool>
      </span>
      <span class={edit.group}>
        <Tool title={t('cost.edit.undo')} testid="budget-undo-edit" disabled={props.state.past.length === 0} onClick={() => props.store.undoEdit()}>
          <Undo2 size={14} />
        </Tool>
        <Tool title={t('cost.edit.redo')} testid="budget-redo-edit" disabled={props.state.future.length === 0} onClick={() => props.store.redoEdit()}>
          <Redo2 size={14} />
        </Tool>
      </span>
      <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-adjust" disabled={props.read.budget.kind === 'priceBank'} onClick={() => props.table.setDialog({ kind: 'adjust' })}>
        <Sliders size={12} />
        <span>{t('cost.edit.adjust')}</span>
      </button>
      <button type="button" class="btn btn-secondary btn-xs" data-testid="budget-general" onClick={() => props.table.setDialog({ kind: 'general' })}>
        <Settings2 size={12} />
        <span>{t('cost.edit.general')}</span>
      </button>
      <button type="button" class="btn btn-secondary btn-xs" title={t('cost.decimals.openTitle')} data-testid="budget-decimals" onClick={() => props.table.setDialog({ kind: 'decimals' })}>
        {t('cost.decimals.open')}
      </button>
    </div>
  );
};

/** What the last change did to the money, or why it could not be. Below, so that the rows never move under the mouse. */
export const EditStatus: Component<{ table: TableEditing; state: BudgetPanelState; read: ReadBudget }> = (props) => {
  const money = (value: number) => formatMoney(value, props.read.budget);
  const delta = (value: number) => `${value > 0 ? '+' : ''}${money(value)}`;
  return (
    <div class={edit.status}>
      <span role="status" class={edit.effect} data-testid="budget-effect">
        <Show when={props.table.chosen().size > 1}>{t('cost.edit.chosen', { count: props.table.chosen().size })} </Show>
        <Show when={props.state.effect}>
          {(effect) => (
            <>
              <Show when={effect().before !== effect().now}>
                {t('cost.edit.pemChange', { before: money(effect().before), now: money(effect().now), delta: delta(effect().now - effect().before) })}{' '}
              </Show>
              <Show when={effect().certified}>
                {(c) => <strong class={styles.serious}>{t('cost.edit.certChange', { number: c().number, before: money(c().before), now: money(c().now) })}</strong>}
              </Show>
            </>
          )}
        </Show>
      </span>
      <Show when={props.table.problem()}>
        {(text) => (
          <span role="alert" class={edit.problem} data-testid="budget-edit-problem">
            {text()}
          </span>
        )}
      </Show>
    </div>
  );
};
