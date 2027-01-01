import { createEffect, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, Show, type Component, type JSX } from 'solid-js';
import { Portal } from 'solid-js/web';
import { adjustBudget, type Adjustment, type AdjustOptions } from '../../../domain/cost/adjustBudget';
import { budgetRows, findItem, titleOf } from '../../../domain/cost/budgetRows';
import type { Certification } from '../../../domain/cost/certification';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { BudgetItem, BudgetRates } from '../../../domain/cost/types';
import { getIntlLocale, t } from '../../i18n';
import { X } from '../icons';
import { LazyRows } from '../LazyRows';
import dialogStyles from './Bc3ExportDialog.module.css';
import edit from './BudgetEdit.module.css';
import { formatMoney, parseAmount } from './costFormat';
import { DecimalsDialog } from './DecimalsDialog';
import { numberText } from './editText';
import type { EditDialog, TableEditing } from './tableEditing';

/** Over everything, with the keyboard inside until it is closed. */
export const Modal: Component<{ title: string; testid: string; wide?: boolean; onClose: () => void; footer: JSX.Element; children: JSX.Element }> = (props) => {
  let dialog!: HTMLDivElement;
  const id = createUniqueId();
  onMount(() => {
    const opener = document.activeElement;
    (dialog.querySelector<HTMLElement>('[data-autofocus]') ?? dialog).focus();
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
  });
  const onKeyDown = (event: KeyboardEvent) => {
    // Neither the panel nor the viewer has to hear it.
    event.stopPropagation();
    if (event.key === 'Escape') return props.onClose();
    if (event.key !== 'Tab') return;
    const stops = [...dialog.querySelectorAll<HTMLElement>('button, input, select, [tabindex="0"]')].filter(
      (el) => !el.hasAttribute('disabled') && el.offsetParent !== null
    );
    const end = event.shiftKey ? stops[0] : stops.at(-1);
    if (document.activeElement !== end && document.activeElement !== dialog) return;
    event.preventDefault();
    (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
  };
  return (
    <Portal>
      <div class={dialogStyles.backdrop} on:keydown={onKeyDown}>
        <div ref={dialog} class={`${dialogStyles.dialog} ${edit.dialog} ${props.wide ? edit.wide : ''}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1} data-testid={props.testid}>
          <div class={dialogStyles.header}>
            <h2 id={id} class={dialogStyles.title}>
              {props.title}
            </h2>
            <button type="button" class="btn btn-ghost btn-icon" aria-label={t('common.close')} onClick={() => props.onClose()}>
              <X size={14} />
            </button>
          </div>
          <div class={dialogStyles.body}>{props.children}</div>
          <div class={dialogStyles.footer}>{props.footer}</div>
        </div>
      </div>
    </Portal>
  );
};

const Cancel: Component<{ onClose: () => void; focus?: boolean }> = (props) => (
  <button type="button" class="btn btn-ghost btn-sm" data-testid="budget-dialog-cancel" data-autofocus={props.focus || undefined} onClick={() => props.onClose()}>
    {t('common.cancel')}
  </button>
);

export const NewBudgetDialog: Component<{ onCreate: (title: string) => void; onClose: () => void }> = (props) => {
  const [title, setTitle] = createSignal('');
  const create = () => props.onCreate(title().trim() || t('cost.edit.newName'));
  return (
    <Modal
      title={t('cost.edit.newTitle')}
      testid="budget-new-dialog"
      onClose={props.onClose}
      footer={
        <>
          <Cancel onClose={props.onClose} />
          <button type="button" class="btn btn-primary btn-sm" data-testid="budget-new-create" onClick={create}>
            {t('cost.edit.create')}
          </button>
        </>
      }
    >
      <label class={dialogStyles.field}>
        <span class={dialogStyles.label}>{t('cost.edit.workTitle')}</span>
        <input
          type="text"
          class="input"
          data-autofocus
          data-testid="budget-new-title"
          placeholder={t('cost.edit.newName')}
          onInput={(event) => setTitle(event.currentTarget.value)}
          on:keydown={(event) => event.key === 'Enter' && create()}
        />
      </label>
      <p class={edit.hint}>{t('cost.edit.newHint')}</p>
    </Modal>
  );
};

/** The questions of the table, and its tools with figures. */
export const EditDialogs: Component<{ table: TableEditing; read: ReadBudget; selectedId: string | null; certifications: readonly Certification[] }> = (props) => {
  const close = () => props.table.setDialog(null);
  const of = <K extends EditDialog['kind']>(kind: K) => {
    const now = props.table.dialog();
    return now?.kind === kind ? (now as Extract<EditDialog, { kind: K }>) : null;
  };
  return (
    <>
      <Show when={of('delete')}>
        {(ask) => (
          <Modal
            title={t('cost.edit.deleteTitle')}
            testid="budget-delete-dialog"
            onClose={close}
            footer={
              <>
                <Cancel onClose={close} focus />
                <button type="button" class="btn btn-primary btn-sm" data-testid="budget-delete-confirm" onClick={() => props.table.removeNow(ask().ids)}>
                  {t('cost.edit.delete')}
                </button>
              </>
            }
          >
            <p class={edit.said}>{t('cost.edit.deleteItems', { count: ask().items })}</p>
            <ul class={edit.said}>
              <Show when={ask().certified > 0}>
                <li>{t('cost.edit.deleteCertified', { count: ask().certified })}</li>
              </Show>
              <Show when={ask().linked > 0}>
                <li>{t('cost.edit.deleteLinked', { count: ask().linked })}</li>
              </Show>
              <Show when={ask().elsewhere}>
                <li>{t('cost.edit.deleteElsewhere')}</li>
              </Show>
            </ul>
            <p class={edit.hint}>{t('cost.edit.deleteUndo')}</p>
          </Modal>
        )}
      </Show>
      <Show when={of('conflict')}>
        {(ask) => {
          const insert = (rename: boolean) => props.table.insert(ask().clip, ask().parent, ask().at, rename);
          return (
            <Modal
              title={t('cost.edit.conflictTitle')}
              testid="budget-conflict-dialog"
              onClose={close}
              footer={
                <>
                  <Cancel onClose={close} />
                  <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-conflict-keep" onClick={() => insert(false)}>
                    {t('cost.edit.conflictKeep')}
                  </button>
                  <button type="button" class="btn btn-primary btn-sm" data-autofocus data-testid="budget-conflict-rename" onClick={() => insert(true)}>
                    {t('cost.edit.conflictRename')}
                  </button>
                </>
              }
            >
              <p class={edit.said}>
                {t('cost.edit.conflictText', { count: ask().codes.length })} {ask().codes.slice(0, 8).join(', ')}
                {ask().codes.length > 8 ? '…' : ''}
              </p>
            </Modal>
          );
        }}
      </Show>
      <Show when={of('general')}>
        <GeneralDialog table={props.table} read={props.read} onClose={close} />
      </Show>
      <Show when={of('decimals')}>
        <DecimalsDialog table={props.table} read={props.read} certifications={props.certifications} onClose={close} />
      </Show>
      <Show when={of('adjust')}>
        <AdjustDialog table={props.table} read={props.read} selectedId={props.selectedId} onClose={close} />
      </Show>
    </>
  );
};

const RATES = ['indirect', 'overhead', 'profit', 'discount', 'vat'] as const;

const GeneralDialog: Component<{ table: TableEditing; read: ReadBudget; onClose: () => void }> = (props) => {
  const { budget } = props.read;
  const title = titleOf(budget, budget.root.concept);
  const [texts, setTexts] = createSignal<Record<string, string>>({
    title,
    currency: budget.currency,
    ...Object.fromEntries(RATES.map((name) => [name, numberText(budget.rates[name])]))
  });
  const [problem, setProblem] = createSignal<string | null>(null);
  const type = (name: string, value: string) => (setProblem(null), setTexts((all) => ({ ...all, [name]: value })));
  const apply = () => {
    const rates: Partial<BudgetRates> = {};
    for (const name of RATES) {
      const text = texts()[name];
      const value = text.trim() === '' ? 0 : parseAmount(text.replace(/%\s*$/, ''), getIntlLocale());
      if (value === null || value < 0 || value > 100) return setProblem(t('cost.edit.badRate', { name: t(`cost.edit.rate.${name}`), text }));
      rates[name] = value;
    }
    const currency = texts().currency.trim().toUpperCase();
    if (currency !== budget.currency && !/^[A-Z]{3}$/.test(currency)) return setProblem(t('cost.edit.badCurrency'));
    const { run } = props.table.editor;
    if (!run({ do: 'general', rates, ...(currency !== budget.currency ? { currency } : {}) })) return setProblem(props.table.problem());
    if (texts().title !== title) run({ do: 'concept', key: budget.root.concept, fields: { summary: texts().title } });
    props.onClose();
  };
  return (
    <Modal
      title={t('cost.edit.general')}
      testid="budget-general-dialog"
      onClose={props.onClose}
      footer={
        <>
          <Cancel onClose={props.onClose} />
          <button type="button" class="btn btn-primary btn-sm" data-testid="budget-general-apply" onClick={apply}>
            {t('cost.edit.apply')}
          </button>
        </>
      }
    >
      <label class={dialogStyles.field}>
        <span class={dialogStyles.label}>{t('cost.edit.workTitle')}</span>
        <input type="text" class="input" data-autofocus data-testid="budget-general-title" value={title} onInput={(event) => type('title', event.currentTarget.value)} />
      </label>
      <div class={dialogStyles.controls}>
        <For each={RATES}>
          {(name) => (
            <label class={dialogStyles.field}>
              <span class={dialogStyles.label}>{t(`cost.edit.rate.${name}`)} (%)</span>
              <input
                type="text"
                inputmode="decimal"
                class="input"
                data-testid={`budget-rate-${name}`}
                value={texts()[name]}
                onInput={(event) => type(name, event.currentTarget.value)}
              />
            </label>
          )}
        </For>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.edit.currency')}</span>
          <input type="text" class="input" maxlength={3} data-testid="budget-currency" value={budget.currency} onInput={(event) => type('currency', event.currentTarget.value)} />
        </label>
      </div>
      <p class={edit.hint}>{t('cost.edit.generalHint')}</p>
      <p role="alert" class={edit.problem}>
        {problem()}
      </p>
    </Modal>
  );
};

/** Every chapter and item in there open, or only what is looked for. */
const allOf = (item: BudgetItem, found: Set<string> = new Set()): Set<string> => {
  if (item.children.length > 0) found.add(item.id);
  for (const child of item.children) allOf(child, found);
  return found;
};

const AdjustDialog: Component<{ table: TableEditing; read: ReadBudget; selectedId: string | null; onClose: () => void }> = (props) => {
  const chapterOf = (id: string | null): BudgetItem | null => {
    for (let at = id ?? ''; at !== ''; at = at.slice(0, Math.max(0, at.lastIndexOf('/')))) {
      const item = findItem(props.read.budget.root, at);
      if (item?.chapter) return item;
    }
    return null;
  };
  const chapter = chapterOf(props.selectedId);
  const [scope, setScope] = createSignal('');
  const [figure, setFigure] = createSignal<AdjustOptions['figure']>('pem');
  const [text, setText] = createSignal('');
  const [excluded, setExcluded] = createSignal<ReadonlySet<string>>(new Set());
  const [query, setQuery] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [result, setResult] = createSignal<Adjustment | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const money = (value: number) => formatMoney(value, props.read.budget);
  const now = () => {
    const { amounts } = props.read;
    return scope() !== '' ? (amounts.items.get(scope())?.amount ?? 0) : amounts[figure()];
  };
  const open = createMemo(() => allOf(props.read.budget.root));
  const rows = createMemo(() => {
    const all = budgetRows(props.read.budget, open(), query());
    return scope() === '' ? all : all.filter((r) => r.item.id === scope() || r.item.id.startsWith(`${scope()}/`));
  });
  // The result is of what was asked, and of that budget.
  createEffect(on([scope, figure, text, excluded, () => props.read], () => (setResult(null), setProblem(null)), { defer: true }));

  const isLeft = (id: string) => id.split('/').some((_, i, all) => excluded().has(all.slice(0, i + 1).join('/')));
  const leave = (id: string, left: boolean) => {
    const next = new Set([...excluded()].filter((e) => e !== id && !e.startsWith(`${id}/`)));
    if (left) next.add(id);
    setExcluded(next);
  };
  let timer = 0;
  onCleanup(() => window.clearTimeout(timer));
  const calculate = () => {
    const target = parseAmount(text(), getIntlLocale());
    if (target === null) return setProblem(t('cost.edit.notNumber', { text: text() }));
    const { read } = props;
    const options: AdjustOptions = { scope: scope(), figure: scope() === '' ? figure() : 'pem', target, excluded: excluded() };
    setBusy(true);
    // First the screen says that it is working: a big budget takes a couple of seconds.
    timer = window.setTimeout(() => {
      try {
        const found = adjustBudget(read, options);
        if ('refused' in found) setProblem(t(`cost.edit.adjustNo.${found.refused}`));
        else setResult(found);
      } finally {
        setBusy(false);
      }
    }, 30);
  };
  const apply = () => {
    const found = result();
    if (found && props.table.editor.run(found.change)) props.onClose();
    else setProblem(props.table.problem());
  };
  return (
    <Modal
      title={t('cost.edit.adjust')}
      testid="budget-adjust-dialog"
      onClose={props.onClose}
      footer={
        <>
          <Cancel onClose={props.onClose} />
          <button type="button" class="btn btn-secondary btn-sm" data-testid="budget-adjust-calculate" disabled={busy() || text().trim() === ''} onClick={calculate}>
            {t(busy() ? 'cost.edit.calculating' : 'cost.edit.calculate')}
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-testid="budget-adjust-apply" disabled={!result() || result()!.count === 0} onClick={apply}>
            {t('cost.edit.adjustApply')}
          </button>
        </>
      }
    >
      <div class={dialogStyles.controls}>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.edit.adjustScope')}</span>
          <select class="select" data-testid="budget-adjust-scope" value={scope()} onChange={(event) => (setScope(event.currentTarget.value), setExcluded(new Set<string>()))}>
            <option value="">{t('cost.edit.wholeBudget')}</option>
            <Show when={chapter}>{(c) => <option value={c().id}>{`${c().code} ${titleOf(props.read.budget, c().concept)}`}</option>}</Show>
          </select>
        </label>
        <Show when={scope() === ''}>
          <label class={dialogStyles.field}>
            <span class={dialogStyles.label}>{t('cost.edit.adjustFigure')}</span>
            <select class="select" data-testid="budget-adjust-figure" value={figure()} onChange={(event) => setFigure(event.currentTarget.value as AdjustOptions['figure'])}>
              <option value="pem">{t('cost.pem')}</option>
              <option value="pec">{t('cost.pec')}</option>
              <option value="total">{t('cost.edit.totalWithVat')}</option>
            </select>
          </label>
        </Show>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.edit.adjustTarget', { now: money(now()) })}</span>
          <input
            type="text"
            inputmode="decimal"
            class="input"
            data-autofocus
            data-testid="budget-adjust-target"
            onInput={(event) => setText(event.currentTarget.value)}
            on:keydown={(event) => event.key === 'Enter' && text().trim() !== '' && !busy() && calculate()}
          />
        </label>
      </div>
      <div class={edit.leave}>
        <label class={dialogStyles.field}>
          <span class={dialogStyles.label}>{t('cost.edit.leaveOut', { count: excluded().size })}</span>
          <input type="search" class="input" placeholder={t('cost.search')} data-testid="budget-adjust-search" onInput={(event) => setQuery(event.currentTarget.value)} />
        </label>
        <div class={edit.leaveList} data-lazy-scroll>
          <LazyRows items={rows()} rowPx={24}>
            {({ item, depth }) => (
              <label role="listitem" class={edit.leaveRow} style={{ 'padding-left': `${depth * 14 + 6}px` }} data-item-id={item.id}>
                <input
                  type="checkbox"
                  checked={isLeft(item.id)}
                  // What is in a chapter that stays out is out with it.
                  disabled={isLeft(item.id) && !excluded().has(item.id)}
                  onChange={(event) => leave(item.id, event.currentTarget.checked)}
                />
                <span>
                  {item.code} · {titleOf(props.read.budget, item.concept)}
                </span>
                <span class={edit.figures}>{money(props.read.amounts.items.get(item.id)?.amount ?? 0)}</span>
              </label>
            )}
          </LazyRows>
        </div>
      </div>
      <div role="status" aria-live="polite">
        <Show when={result()}>
          {(found) => (
            <dl class={edit.result} data-testid="budget-adjust-result">
              <div>
                <dt>{t('cost.edit.before')}</dt>
                <dd>{money(found().before)}</dd>
              </div>
              <div>
                <dt>{t('cost.edit.after')}</dt>
                <dd data-testid="budget-adjust-reached">{money(found().reached)}</dd>
              </div>
              <div>
                <dt>{t('cost.edit.gap')}</dt>
                <dd data-testid="budget-adjust-gap">{money(found().gap)}</dd>
              </div>
              <div>
                <dt>{t('cost.edit.pricesChanged')}</dt>
                <dd>{found().count}</dd>
              </div>
            </dl>
          )}
        </Show>
        <Show when={(result()?.shared ?? 0) > 0}>
          <p class={edit.hint}>{t('cost.edit.adjustShared', { count: result()!.shared })}</p>
        </Show>
      </div>
      <p role="alert" class={edit.problem}>
        {problem()}
      </p>
      <p class={edit.hint}>{t('cost.edit.adjustHint')}</p>
    </Modal>
  );
};
