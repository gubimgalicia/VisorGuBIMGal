import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { accountChart, booksOf, booksWorkbook, entriesCsv, LEFT_OUT, partiesOf, type BookLabels, type BookProblem, type Entry } from '../../../domain/cost/accounting';
import { addMonths } from '../../../domain/cost/cashFlow';
import { addDays } from '../../../domain/cost/invoices';
import { ACCOUNTS, BOOKS, isAccount, type AccountChart } from '../../../domain/cost/purchaseData';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { formatDay, t } from '../../i18n';
import { FileSpreadsheet } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { Figure, NumberField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const GRID = { 'grid-template-columns': '50px 90px 100px minmax(200px, 1fr) 110px 110px', 'min-width': '720px' };
const PARTIES = { 'grid-template-columns': 'minmax(160px, 1fr) 110px 150px', 'min-width': '440px' };
const PROBLEMS = 100;

/** The three months, of those that are declared together, that have that day in them. */
function quarterOf(date: string): { from: string; to: string } {
  const month = Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1;
  const from = `${date.slice(0, 4)}-${String(month).padStart(2, '0')}-01`;
  return { from, to: addDays(addMonths(from, 3), -1) };
}

/** The invoices and their entries, into a file for who keeps the books. */
export const AccountingView: Component<{ on: Purchases }> = (props) => {
  const budget = () => props.on.read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const [range, setRange] = createSignal(quarterOf(todayIsoUtc()));
  const [showChart, setShowChart] = createSignal(false);
  const [saving, setSaving] = createSignal(false);
  const chart = createMemo(() => accountChart(budget()));
  const books = createMemo(() => booksOf(budget(), range().from, range().to));
  const parties = createMemo(() => partiesOf(budget()));
  const partyKeys = createMemo(() => [...parties().keys()], [], { equals: (a, b) => a.length === b.length && a.every((k, i) => k === b[i]) });
  const lines = createMemo(() => books().entries.flatMap((entry) => entry.lines.map((line, i) => ({ entry, line, first: i === 0 }))));
  const change = (fields: Partial<AccountChart>) => props.on.run({ do: 'extras', rows: [['accounts', BOOKS, { ...chart(), ...fields }]] });
  const move = (months: number) => setRange(({ from }) => quarterOf(addMonths(from || todayIsoUtc(), months)));
  const isBackwards = () => range().from !== '' && range().to !== '' && range().to < range().from;

  const conceptOf = (entry: Entry) => t(`cost.accounting.concept.${entry.kind}`, { number: entry.document || t('cost.checks.noNumber'), name: entry.name });
  const labels = (): BookLabels => ({
    received: t('cost.accounting.received'),
    issued: t('cost.accounting.issued'),
    entries: t('cost.accounting.entries'),
    sum: t('cost.contracts.total'),
    concept: conceptOf,
    book: {
      date: t('cost.purchases.date'), number: t('cost.purchases.number'), name: t('cost.accounting.name'), taxId: t('cost.suppliers.taxId'), account: t('cost.accounting.account'), base: t('cost.contracts.base'),
      vatPercent: t('cost.contracts.vat'), vat: t('cost.accounting.vat'), total: t('cost.contracts.total'), retention: t('cost.contracts.kept'), due: t('cost.accounting.net'), dueDate: t('cost.invoices.due'), paid: t('cost.invoices.paidOn')
    },
    entry: {
      number: t('cost.accounting.entry'), date: t('cost.purchases.date'), account: t('cost.accounting.account'), concept: t('cost.accounting.text'), document: t('cost.accounting.document'), debit: t('cost.accounting.debit'), credit: t('cost.accounting.credit')
    }
  });
  const save = async (kind: 'xlsx' | 'csv') => {
    setSaving(true);
    props.on.say(null);
    try {
      const isBook = kind === 'xlsx';
      const content = isBook ? await booksWorkbook(books(), labels()) : entriesCsv(books(), labels(), budget().decimals.amount);
      const name = [t(isBook ? 'cost.accounting.file' : 'cost.accounting.entries'), props.on.budgetName().replace(/\.bc3$/i, ''), range().from, range().to].filter(Boolean).join(' ');
      await props.on.tools.saveFile?.({
        defaultName: `${name.replace(/[\\/:*?"<>|]+/g, '-')}.${kind}`,
        content,
        mimeType: isBook ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv;charset=utf-8',
        filterName: t(isBook ? 'costTools.reports.xlsxFilterName' : 'cost.accounting.csvFilter'),
        extensions: [kind]
      });
    } catch (err) {
      console.error('Accounting:', err);
      props.on.say(t('cost.purchases.notSaved'));
    } finally {
      setSaving(false);
    }
  };
  const writeAccount = (input: HTMLInputElement, now: () => string, put: (account: string) => void) => {
    const text = input.value.trim();
    if (text !== now() && !isAccount(text)) props.on.say(t('cost.accounting.badAccount', { text }));
    else if (text !== now()) put(text);
    input.value = now();
  };
  const setParty = (key: string, account: string | null) => {
    const { [key]: _, ...rest } = chart().parties;
    change({ parties: account === null ? rest : { ...rest, [key]: account } });
  };
  const problemText = (p: BookProblem) => t(`cost.accounting.problem.${p.kind}`, { number: p.number || t('cost.checks.noNumber') });

  return (
    <>
      <div class={orders.bar}>
        <button type="button" class="btn btn-secondary btn-xs" title={t('cost.accounting.before')} aria-label={t('cost.accounting.before')} data-testid="accounting-before" onClick={() => move(-3)}>
          ‹
        </button>
        <input type="date" class="input" style={{ width: '135px' }} aria-label={t('cost.accounting.from')} data-testid="accounting-from" value={range().from} onChange={(event) => setRange((r) => ({ ...r, from: event.currentTarget.value }))} />
        <input type="date" class="input" style={{ width: '135px' }} aria-label={t('cost.accounting.to')} data-testid="accounting-to" value={range().to} onChange={(event) => setRange((r) => ({ ...r, to: event.currentTarget.value }))} />
        <button type="button" class="btn btn-secondary btn-xs" title={t('cost.accounting.after')} aria-label={t('cost.accounting.after')} data-testid="accounting-after" onClick={() => move(3)}>
          ›
        </button>
        <button type="button" class="btn btn-primary btn-xs" title={t('cost.accounting.xlsxTitle')} disabled={saving() || books().entries.length === 0} data-testid="accounting-xlsx" onClick={() => void save('xlsx')}>
          <FileSpreadsheet size={12} />
          <span>{t('cost.accounting.xlsx')}</span>
        </button>
        <button type="button" class="btn btn-secondary btn-xs" title={t('cost.accounting.csvTitle')} disabled={saving() || books().entries.length === 0} data-testid="accounting-csv" onClick={() => void save('csv')}>
          {t('cost.accounting.csv')}
        </button>
        <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-expanded={showChart()} data-testid="accounting-chart" onClick={() => setShowChart(!showChart())}>
          {t('cost.accounting.accounts')}
        </button>
      </div>
      <dl class={orders.totals}>
        <Figure label={t('cost.accounting.received')} value={String(books().received.length)} testid="accounting-received" />
        <Figure label={t('cost.accounting.issued')} value={String(books().issued.length)} testid="accounting-issued" />
        <Figure label={t('cost.accounting.entries')} value={String(books().entries.length)} testid="accounting-entries" />
        <Figure label={t('cost.accounting.debit')} value={money(books().debit)} testid="accounting-debit" />
        <Figure label={t('cost.accounting.credit')} value={money(books().credit)} testid="accounting-credit" />
      </dl>
      <div class={orders.form} data-lazy-scroll data-testid="accounting-view">
        <Show when={isBackwards()}>
          <p class={edit.problem}>{t('cost.accounting.backwards')}</p>
        </Show>
        <Show when={showChart()}>
          <div class={styles.fields} data-testid="accounting-accounts">
            <For each={ACCOUNTS}>
              {(use) => (
                <label>
                  <span>{t(`cost.accounting.use.${use}`)}</span>
                  <input type="text" inputmode="numeric" class="input" data-field={use} value={chart().accounts[use]} onChange={(event) => writeAccount(event.currentTarget, () => chart().accounts[use], (account) => change({ accounts: { ...chart().accounts, [use]: account } }))} />
                </label>
              )}
            </For>
            <label title={t('cost.accounting.digitsTitle')}>
              <span>{t('cost.accounting.digits')}</span>
              <NumberField on={props.on} field="digits" label={t('cost.accounting.digits')} value={chart().digits} onWrite={(digits) => (Number.isInteger(digits) && digits! >= 3 && digits! <= 15 ? change({ digits: digits! }) : props.on.say(t('cost.accounting.badDigits')))} />
            </label>
          </div>
          <p class={edit.hint}>{t('cost.accounting.accountsHint')}</p>
          <div class={styles.table} role="group" aria-label={t('cost.accounting.parties')}>
            <For each={partyKeys()}>
              {(key) => (
                <Show when={parties().get(key)}>
                  {(party) => (
                    <div role="listitem" class={styles.grid} style={PARTIES} data-testid="accounting-party" data-key={key}>
                      <span title={party().name}>{party().name || t('cost.suppliers.unnamed')}</span>
                      <span>{party().taxId}</span>
                      <input
                        type="text"
                        inputmode="numeric"
                        class="input"
                        aria-label={t('cost.accounting.accountOf', { name: party().name })}
                        title={t(party().written ? 'cost.accounting.writtenTitle' : 'cost.accounting.givenTitle')}
                        value={party().account}
                        onChange={(event) => {
                          if (event.currentTarget.value.trim() === '' && party().written) setParty(key, null);
                          else if (event.currentTarget.value.trim() !== '') writeAccount(event.currentTarget, () => party().account, (account) => setParty(key, account));
                          event.currentTarget.value = party().account;
                        }}
                      />
                    </div>
                  )}
                </Show>
              )}
            </For>
          </div>
        </Show>
        <Show when={books().problems.length > 0}>
          <ul class={styles.checks} aria-label={t('cost.accounting.problems')} data-testid="accounting-problems">
            <For each={books().problems.slice(0, PROBLEMS)}>{(p) => <li classList={{ [styles.bad]: LEFT_OUT.has(p.kind) }}>{problemText(p)}</li>}</For>
            <Show when={books().problems.length > PROBLEMS}>
              <li>{t('cost.accounting.more', { count: books().problems.length - PROBLEMS })}</li>
            </Show>
          </ul>
        </Show>
        <p class={edit.hint}>{t('cost.accounting.hint')}</p>
        <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.accounting.entries')} data-testid="accounting-table">
          <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={GRID} aria-hidden="true">
            <span>{t('cost.accounting.entry')}</span>
            <span>{t('cost.purchases.date')}</span>
            <span>{t('cost.accounting.account')}</span>
            <span>{t('cost.accounting.text')}</span>
            <span class={orders.num}>{t('cost.accounting.debit')}</span>
            <span class={orders.num}>{t('cost.accounting.credit')}</span>
          </div>
          <Show when={lines().length > 0} fallback={<p class={edit.hint}>{t('cost.accounting.none')}</p>}>
            <LazyRows items={lines()} rowPx={28}>
              {(row) => (
                <div role="listitem" class={styles.grid} style={GRID} data-testid="accounting-line" data-entry={row.entry.number}>
                  <span>{row.first ? row.entry.number : ''}</span>
                  <span>{row.first ? formatDay(row.entry.date) : ''}</span>
                  <span>{row.line.account}</span>
                  <span title={conceptOf(row.entry)}>{conceptOf(row.entry)}</span>
                  <span class={orders.num}>{row.line.debit === 0 ? '' : money(row.line.debit)}</span>
                  <span class={orders.num}>{row.line.credit === 0 ? '' : money(row.line.credit)}</span>
                </div>
              )}
            </LazyRows>
          </Show>
        </div>
      </div>
    </>
  );
};
