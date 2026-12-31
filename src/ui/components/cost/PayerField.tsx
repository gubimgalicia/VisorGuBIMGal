import { createSignal, createUniqueId, For, Show, type Component } from 'solid-js';
import { budgetRows, findItem, titleOf } from '../../../domain/cost/budgetRows';
import { findPayer } from '../../../domain/cost/workResults';
import { t } from '../../i18n';
import orders from './ChangeOrdersPanel.module.css';
import type { Purchases } from './purchaseParts';

const SUGGESTED = 12;
const NONE: ReadonlySet<string> = new Set();

/** The item or the chapter that a cost is for: its code, with what is being written suggested. */
export const PayerField: Component<{ on: Purchases; label: string; testid: string; placeholder?: string; value: string | null; onWrite: (id: string | null) => void }> = (props) => {
  const list = createUniqueId();
  const [text, setText] = createSignal('');
  const budget = () => props.on.read().budget;
  const suggested = () => (text().trim().length < 2 ? [] : budgetRows(budget(), NONE, text()).slice(0, SUGGESTED).map((r) => r.item));
  const shown = () => (props.value === null ? '' : (findItem(budget().root, props.value)?.code ?? ''));
  const title = () => {
    const item = props.value === null ? null : findItem(budget().root, props.value);
    return item ? `${item.id} · ${titleOf(budget(), item.concept)}` : undefined;
  };
  const write = (input: HTMLInputElement) => {
    const written = input.value.trim();
    const found = written === '' ? null : written === shown() ? props.value : findPayer(budget().root, written);
    if (found !== null && typeof found === 'object') props.on.say(t(`cost.results.payer.${found.refused}`, { text: written }));
    else if (found !== props.value) props.onWrite(found);
    setText('');
    input.value = shown();
  };
  const selected = () => {
    const id = props.on.selectedId();
    return id !== null && id !== '' && id !== props.value ? findItem(budget().root, id) : null;
  };
  return (
    <span class={orders.bar} style={{ 'flex-wrap': 'nowrap' }}>
      <input
        type="text"
        class="input"
        list={list}
        autocomplete="off"
        style={{ width: '120px' }}
        aria-label={props.label}
        title={title()}
        placeholder={props.placeholder}
        data-testid={props.testid}
        value={shown()}
        onInput={(event) => setText(event.currentTarget.value)}
        onChange={(event) => write(event.currentTarget)}
      />
      <datalist id={list}>
        <For each={suggested()}>{(item) => <option value={item.id}>{`${item.code} ${titleOf(budget(), item.concept)}`}</option>}</For>
      </datalist>
      <Show when={selected()}>
        {(item) => (
          <button type="button" class="btn btn-ghost btn-xs" title={t('cost.results.payer.useTitle', { name: titleOf(budget(), item().concept) })} data-testid={`${props.testid}-selected`} onClick={() => props.onWrite(item().id)}>
            {t('cost.results.payer.use', { code: item().code })}
          </button>
        )}
      </Show>
    </span>
  );
};
