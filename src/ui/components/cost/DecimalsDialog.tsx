import { createEffect, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import { DECIMAL_FIELDS, MAX_DECIMALS, previewDecimals, type DecimalField, type DecimalsPreview } from '../../../domain/cost/budgetDecimals';
import { EditError } from '../../../domain/cost/editBudget';
import type { Certification } from '../../../domain/cost/certification';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { Budget, BudgetDecimals } from '../../../domain/cost/types';
import { t } from '../../i18n';
import dialogStyles from './Bc3ExportDialog.module.css';
import edit from './BudgetEdit.module.css';
import { formatMoney } from './costFormat';
import { Modal } from './EditDialogs';
import type { TableEditing } from './tableEditing';

/** The decimals of the budget, with what the total would be before anything changes. */
export const DecimalsDialog: Component<{ table: TableEditing; read: ReadBudget; certifications: readonly Certification[]; onClose: () => void }> = (props) => {
  const shown = (field: DecimalField) => Math.abs(props.read.budget.decimals[field]);
  const [chosen, setChosen] = createSignal<Partial<Record<DecimalField, number>>>({});
  const [found, setFound] = createSignal<{ of: ReadBudget; asked: object; preview: DecimalsPreview | null } | null>(null);
  const [problem, setProblem] = createSignal<string | null>(null);
  const value = (field: DecimalField) => chosen()[field] ?? shown(field);
  /** Only what is another number: a file may say «at most two», and that is two on screen. */
  const wanted = (): Partial<BudgetDecimals> => Object.fromEntries(DECIMAL_FIELDS.filter((f) => value(f) !== shown(f)).map((f) => [f, value(f)]));
  const isSame = () => Object.keys(wanted()).length === 0;
  /** The result is of what is chosen, and of that budget. */
  const result = () => (found()?.of === props.read && found()?.asked === chosen() ? found()!.preview : null);
  createEffect(
    on([chosen, () => props.read], ([asked, read]) => {
      setProblem(null);
      if (isSame()) return;
      // First the screen says that it is working: a big budget takes a moment.
      const timer = window.setTimeout(() => {
        try {
          setFound({ of: read, asked, preview: previewDecimals(read, wanted(), props.certifications) });
        } catch (err) {
          if (!(err instanceof EditError)) throw err;
          setProblem(t(`cost.edit.no.${err.reason}`));
        }
      }, 60);
      onCleanup(() => window.clearTimeout(timer));
    })
  );
  const apply = () => {
    const now = result();
    if (now && props.table.editor.run(now.change)) props.onClose();
    else setProblem(props.table.problem());
  };
  /** Each total with the decimals that it would have. */
  const money = (amount: number, decimals: number) => formatMoney(amount, props.read.budget as Budget, decimals);
  const moneyBefore = (amount: number) => money(amount, shown('amount'));
  const moneyAfter = (amount: number) => money(amount, value('amount'));
  const rows = (now: DecimalsPreview) =>
    ([['pem', 'cost.pem'], ['pec', 'cost.pec'], ['total', 'cost.edit.totalWithVat']] as const).map(([key, label]) => {
      const [before, after] = [now.before[key], now.after[key]];
      const most = Math.max(shown('amount'), value('amount'));
      const delta = after - before;
      return { key, label, before: moneyBefore(before), after: moneyAfter(after), delta: `${delta > 0 ? '+' : ''}${money(Math.abs(delta) < 0.5 * 10 ** -most ? 0 : delta, most)}` };
    });

  return (
    <Modal
      title={t('cost.decimals.title')}
      testid="budget-decimals-dialog"
      onClose={props.onClose}
      footer={
        <>
          <button type="button" class="btn btn-ghost btn-sm" onClick={() => props.onClose()}>
            {t('common.cancel')}
          </button>
          <button type="button" class="btn btn-primary btn-sm" data-testid="budget-decimals-apply" disabled={!result()} onClick={apply}>
            {t('cost.edit.apply')}
          </button>
        </>
      }
    >
      <div class={edit.decimals}>
        <For each={DECIMAL_FIELDS}>
          {(field, i) => (
            <label class={dialogStyles.field}>
              <span class={dialogStyles.label}>{t(`cost.decimals.field.${field}`)}</span>
              <select
                class="select"
                data-autofocus={i() === 0 || undefined}
                data-testid={`budget-decimals-${field}`}
                value={value(field)}
                onChange={(event) => setChosen({ ...chosen(), [field]: Number(event.currentTarget.value) })}
              >
                <For each={Array.from({ length: Math.max(MAX_DECIMALS, shown(field)) + 1 }, (_, n) => n)}>{(n) => <option value={n}>{n}</option>}</For>
              </select>
            </label>
          )}
        </For>
      </div>
      <div role="status" aria-live="polite" data-testid="budget-decimals-result">
        <Show when={!isSame()} fallback={<p class={edit.said}>{t('cost.decimals.choose')}</p>}>
          <Show when={result()} fallback={<p class={edit.said}>{problem() ? '' : t('cost.edit.calculating')}</p>}>
            {(now) => (
              <>
                <table class={edit.preview}>
                  <thead>
                    <tr>
                      <td />
                      <th scope="col">{t('cost.edit.before')}</th>
                      <th scope="col">{t('cost.edit.after')}</th>
                      <th scope="col">{t('cost.decimals.difference')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={rows(now())}>
                      {(row) => (
                        <tr data-testid={`budget-decimals-${row.key}`}>
                          <th scope="row">{t(row.label)}</th>
                          <td>{row.before}</td>
                          <td>{row.after}</td>
                          <td>{row.delta}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
                <p class={edit.said}>{t('cost.decimals.items', { prices: now().prices, quantities: now().quantities, amounts: now().amounts })}</p>
                <Show when={now().cut > 0}>
                  <p class={edit.problem}>{t('cost.decimals.cut', { count: now().cut })}</p>
                </Show>
                <Show when={now().certified}>
                  {(c) => <p class={edit.problem}>{t('cost.edit.certChange', { number: c().number, before: moneyBefore(c().before), now: moneyAfter(c().now) })}</p>}
                </Show>
              </>
            )}
          </Show>
        </Show>
      </div>
      <p role="alert" class={edit.problem}>
        {problem()}
      </p>
      <p class={edit.hint}>{t('cost.decimals.hint')}</p>
    </Modal>
  );
};
