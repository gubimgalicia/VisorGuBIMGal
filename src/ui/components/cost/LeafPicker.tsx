import { createMemo, createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import { budgetRows, findItem, titleOf } from '../../../domain/cost/budgetRows';
import type { Budget, BudgetItem } from '../../../domain/cost/types';
import { conceptOf } from '../../../domain/cost/types';
import { findPayer } from '../../../domain/cost/workResults';
import { t } from '../../i18n';

/** With more, a list is slow to open and nobody finds anything in it: the code is written instead. */
const MAX_LISTED = 400;
const SUGGESTED = 12;
const NONE: ReadonlySet<string> = new Set();

/** An item of the budget, without its chapters. */
export const LeafPicker: Component<{
  budget: Budget;
  /** Those that can be chosen. */
  items: readonly BudgetItem[];
  value: string;
  /** What choosing none is called. Without it, there is always one. */
  none?: string;
  withUnit?: boolean;
  label?: string;
  class?: string;
  testid?: string;
  onPick: (id: string) => void;
  /** What is written is no item, and why. */
  onRefuse: (text: string) => void;
}> = (props) => {
  const list = createUniqueId();
  const [text, setText] = createSignal('');
  const ids = createMemo(() => new Set(props.items.map((item) => item.id)));
  const nameOf = (item: BudgetItem) => {
    const unit = props.withUnit ? ` (${conceptOf(props.budget, item.concept)?.unit ?? ''})` : '';
    return `${item.code}${unit} — ${titleOf(props.budget, item.concept)}`;
  };
  const suggested = () =>
    text().trim().length < 2 ? [] : budgetRows(props.budget, NONE, text()).map((r) => r.item).filter((item) => ids().has(item.id)).slice(0, SUGGESTED);
  const shown = () => {
    const item = props.value === '' ? null : findItem(props.budget.root, props.value);
    return item ? nameOf(item) : '';
  };
  const write = (input: HTMLInputElement) => {
    const written = input.value.trim();
    setText('');
    if (written !== shown()) {
      const found = written === '' && props.none !== undefined ? '' : findPayer(props.budget.root, written);
      if (typeof found === 'object') props.onRefuse(t(`cost.results.payer.${found.refused}`, { text: written }));
      else if (found !== '' && !ids().has(found)) props.onRefuse(t('cost.results.payer.none', { text: written }));
      else props.onPick(found);
    }
    input.value = shown();
  };
  return (
    <Show
      when={props.items.length > MAX_LISTED}
      fallback={
        <select class={props.class ?? 'select'} aria-label={props.label} data-testid={props.testid} value={props.value} onChange={(e) => props.onPick(e.currentTarget.value)}>
          <Show when={props.none !== undefined}>
            <option value="">{props.none}</option>
          </Show>
          <For each={props.items}>
            {(item) => (
              <option value={item.id} selected={item.id === props.value}>
                {nameOf(item)}
              </option>
            )}
          </For>
        </select>
      }
    >
      <input
        type="text"
        class="input"
        list={list}
        autocomplete="off"
        aria-label={props.label}
        title={shown()}
        placeholder={props.none ?? props.label}
        data-testid={props.testid}
        value={shown()}
        onFocus={(event) => event.currentTarget.select()}
        onInput={(event) => setText(event.currentTarget.value)}
        onChange={(event) => write(event.currentTarget)}
      />
      <datalist id={list}>
        <For each={suggested()}>{(item) => <option value={item.id}>{nameOf(item)}</option>}</For>
      </datalist>
    </Show>
  );
};
