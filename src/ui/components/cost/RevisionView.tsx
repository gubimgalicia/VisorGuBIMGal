import { createMemo, createSignal, For, Show, type Component } from 'solid-js';
import { extraTable, type ExtraRow } from '../../../domain/cost/budgetExtras';
import { newIssued, revisionLine } from '../../../domain/cost/invoices';
import { FORMULAS } from '../../../domain/cost/priceFormulas';
import { LAST_INDEX } from '../../../domain/cost/priceIndices';
import { pastedIndices, priceRevision, revisionToInvoice, weightsOf, type RevisedPeriod } from '../../../domain/cost/priceRevision';
import { nextKey, nextNumber, papersOf } from '../../../domain/cost/purchases';
import { MATERIALS, MAX_EXEMPT_MONTHS, MAX_K_DECIMALS, NEW_TERMS, REVISION, weightSum, type Material, type RevisionTerms } from '../../../domain/cost/revisionData';
import { todayIsoUtc } from '../../../domain/schedule4d/schedule';
import { formatDay, formatMonth, formatNumber, t } from '../../i18n';
import { Trash2 } from '../icons';
import { LazyRows } from '../LazyRows';
import edit from './BudgetEdit.module.css';
import orders from './ChangeOrdersPanel.module.css';
import { formatMoney } from './costFormat';
import { Field, Figure, NumberField, PercentField, type Purchases } from './purchaseParts';
import styles from './Purchases.module.css';

const GRID = { 'grid-template-columns': '60px 90px 150px 110px 120px 90px 110px minmax(120px, 1fr)', 'min-width': '910px' };
const PARTS = { 'grid-template-columns': 'minmax(140px, 1fr) 70px 90px 90px 90px', 'min-width': '520px' };
const CHAPTERS = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;
const OWN = 'own';
const monthName = (month: string): string => formatMonth(`${month}-01`);

/** What the prices of a public contract change with the official indices, certification by certification. */
export const RevisionView: Component<{ on: Purchases }> = (props) => {
  const budget = () => props.on.read().budget;
  const money = (value: number) => formatMoney(value, budget());
  const revision = createMemo(() => priceRevision(props.on.read(), props.on.tools.certifications()));
  const terms = () => revision()?.terms ?? NEW_TERMS;
  const [showTerms, setShowTerms] = createSignal(revision()?.since === '');
  const [showIndices, setShowIndices] = createSignal(false);
  const [chosen, setChosen] = createSignal<number | null>(null);
  const [notice, setNotice] = createSignal<string | null>(null);
  const [text, setText] = createSignal('');
  const change = (fields: Partial<RevisionTerms>) => (setNotice(null), props.on.run({ do: 'extras', rows: [['revision', REVISION, { ...terms(), ...fields }]] }));
  const whole = (field: 'exemptMonths' | 'decimals', most: number) => (value: number | null) =>
    Number.isInteger(value) && value! >= 0 && value! <= most ? change({ [field]: value! }) : props.on.say(t('cost.cash.badCount', { most }));

  const choose = (code: string) => {
    if (code === '') return props.on.run({ do: 'extras', rows: [['revision', REVISION, null]] });
    if (!revision()) setShowTerms(true);
    // One of its own starts from the one that there was.
    return change(code === OWN ? { formula: '', weights: weightsOf(terms()) } : { formula: code, weights: {} });
  };
  const setWeight = (material: Material, percent: number) => {
    const { [material]: _, ...rest } = terms().weights;
    const weights = percent === 0 ? rest : { ...rest, [material]: Math.round(percent * 1e4) / 1e6 };
    if (weightSum(weights) > 1) props.on.say(t('cost.revision.over'));
    else change({ weights });
  };
  const setOwn = (number: number, fields: RevisionTerms['own'][string]) => {
    const { [number]: now, ...rest } = terms().own;
    const next = Object.fromEntries(Object.entries({ ...now, ...fields }).filter(([, value]) => value !== undefined));
    change({ own: Object.keys(next).length > 0 ? { ...rest, [number]: next } : rest });
  };

  const numbers = createMemo(() => revision()?.periods.map((p) => p.number) ?? [], [], { equals: (a, b) => a.length === b.length && a.every((n, i) => n === b[i]) });
  const periods = createMemo(() => new Map(revision()?.periods.map((p) => [p.number, p])));
  const current = createMemo(() => periods().get(chosen() ?? -1) ?? null);
  const notes = (p: RevisedPeriod): string =>
    [
      ...(p.coefficient === null ? [t('cost.revision.noIndex')] : []),
      ...(p.coefficient?.provisional ? [t('cost.revision.provisionalOf', { month: monthName(p.coefficient.to) })] : []),
      ...(p.straddles ? [t('cost.revision.straddles')] : []),
      ...(p.long ? [t('cost.revision.long')] : []),
      ...(p.revisable === 0 && p.net !== 0 ? [t('cost.revision.exemptPart')] : [])
    ].join(' ');
  /** What is missing to work it out. */
  const missing = () => {
    const now = revision();
    if (!now) return null;
    if (Object.keys(weightsOf(now.terms)).length === 0) return t('cost.revision.noWeights');
    if (now.since === '') return t('cost.revision.noDate');
    return null;
  };

  const invoice = () => {
    const last = numbers().at(-1);
    if (last === undefined) return;
    const amount = revisionToInvoice(budget(), revision(), last);
    const before = papersOf(budget(), 'invoices').flatMap(([, i]) => (i.kind === 'issued' ? [i] : []));
    const { customer = '', taxId = '' } = before.at(-1) ?? {};
    const number = nextNumber(before.map((i) => i.number));
    const paper = { ...newIssued(budget(), todayIsoUtc(), last), number, customer, taxId, lines: [revisionLine('l1', t('cost.revision.line'), amount)] };
    if (props.on.put('invoices', nextKey(budget(), 'invoices'), paper)) setNotice(t('cost.revision.invoiceMade', { number }));
  };

  const own = () => Object.keys(extraTable(budget(), 'indices')).sort();
  const readIndices = () => {
    const found = pastedIndices(budget(), text());
    setNotice(null);
    if (found.wrong.length > 0) return props.on.say(t('cost.revision.wrongRows', { count: found.wrong.length, first: found.wrong[0].slice(0, 80) }));
    if (found.rows.length === 0) return props.on.say(t('cost.revision.noTable'));
    if (!props.on.run({ do: 'extras', rows: found.rows })) return;
    setText('');
    setNotice(t('cost.revision.taken', { count: found.months.length, from: monthName(found.months[0]), to: monthName(found.months.at(-1)!) }));
  };
  const removeIndices = () => props.on.run({ do: 'extras', rows: own().map((month): ExtraRow => ['indices', month, null]) });

  return (
    <>
      <div class={orders.bar}>
        <label class={edit.check}>
          <span>{t('cost.revision.formula')}</span>
          <select class="select" style={{ width: '260px' }} data-testid="revision-formula" value={revision() ? terms().formula || OWN : ''} onChange={(event) => choose(event.currentTarget.value)}>
            <option value="">{t('cost.revision.none')}</option>
            <option value={OWN}>{t('cost.revision.own')}</option>
            <For each={CHAPTERS}>
              {(chapter) => (
                <optgroup label={t(`cost.revision.chapter.c${chapter}`)}>
                  <For each={FORMULAS.filter((f) => f.code.startsWith(chapter))}>
                    {(f) => (
                      <option value={f.code} selected={f.code === terms().formula}>
                        {`${f.code}. ${f.name}`}
                      </option>
                    )}
                  </For>
                </optgroup>
              )}
            </For>
          </select>
        </label>
        <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-expanded={showTerms()} disabled={!revision()} data-testid="revision-terms" onClick={() => setShowTerms(!showTerms())}>
          {t('cost.cash.terms')}
        </button>
        <button type="button" class={`btn btn-secondary btn-xs ${edit.toggle}`} aria-expanded={showIndices()} data-testid="revision-indices" onClick={() => setShowIndices(!showIndices())}>
          {t('cost.revision.indices')}
        </button>
        <button type="button" class="btn btn-primary btn-xs" title={t('cost.revision.invoiceTitle')} disabled={!revision() || revision()!.pending === 0} data-testid="revision-invoice" onClick={invoice}>
          {t('cost.revision.invoice')}
        </button>
      </div>
      <Show when={revision()}>
        {(now) => (
          <dl class={orders.totals}>
            <Figure label={t('cost.revision.total')} title={t('cost.revision.totalTitle')} value={money(now().total)} testid="revision-total" />
            {/* Two that cancel each other out are still provisional. */}
            <Show when={now().periods.some((p) => p.coefficient?.provisional && p.amount !== 0)}>
              <Figure label={t('cost.revision.provisional')} title={t('cost.revision.provisionalTitle')} value={money(now().provisional)} testid="revision-provisional" />
            </Show>
            <Figure label={t('cost.revision.invoiced')} value={money(now().invoiced)} testid="revision-invoiced" />
            <Figure label={t('cost.revision.pending')} title={t('cost.revision.pendingTitle')} value={money(now().pending)} testid="revision-pending" />
          </dl>
        )}
      </Show>
      <p role="status" class={edit.hint} data-testid="revision-notice">
        {notice()}
      </p>
      <div class={orders.form} data-lazy-scroll data-testid="revision-view">
        <Show when={showTerms() && revision()}>
          {(now) => (
            <>
              <div class={styles.fields} data-testid="revision-terms-form">
                <Field label={t('cost.revision.signed')} title={t('cost.revision.signedTitle')} type="date" testid="revision-signed" value={terms().signed} onWrite={(signed) => change({ signed })} />
                <Field label={t('cost.revision.offers')} title={t('cost.revision.offersTitle')} type="date" testid="revision-offers" value={terms().offers} onWrite={(offers) => change({ offers })} />
                <label title={t('cost.revision.baseTitle')}>
                  <span>{t('cost.revision.base')}</span>
                  <input type="month" class="input" data-testid="revision-base" value={now().base} onChange={(event) => change({ base: event.currentTarget.value })} />
                </label>
                <PercentField on={props.on} field="exempt" label={t('cost.revision.exempt')} title={t('cost.revision.exemptTitle', { amount: money(now().exempt) })} value={terms().exempt} onWrite={(exempt) => change({ exempt })} />
                <label title={t('cost.revision.exemptMonthsTitle')}>
                  <span>{t('cost.revision.exemptMonths')}</span>
                  <NumberField on={props.on} field="exemptMonths" label={t('cost.revision.exemptMonths')} value={terms().exemptMonths} empty={0} onWrite={whole('exemptMonths', MAX_EXEMPT_MONTHS)} />
                </label>
                <label title={t('cost.revision.contractTitle')}>
                  <span>{t('cost.revision.contract')}</span>
                  <NumberField on={props.on} field="contract" label={t('cost.revision.contract')} value={terms().contract} empty={null} placeholder={money(now().contract)} onWrite={(contract) => change({ contract })} />
                </label>
                <label title={t('cost.revision.decimalsTitle')}>
                  <span>{t('cost.revision.decimals')}</span>
                  <NumberField on={props.on} field="decimals" label={t('cost.revision.decimals')} value={terms().decimals} onWrite={whole('decimals', MAX_K_DECIMALS)} />
                </label>
              </div>
              <Show when={terms().formula === ''}>
                <div class={styles.fields} role="group" aria-label={t('cost.revision.weights')} data-testid="revision-weights">
                  <For each={MATERIALS}>
                    {(m) => <PercentField on={props.on} field={`weight-${m}`} label={`${m}. ${t(`cost.revision.material.${m}`)}`} value={Math.round((terms().weights[m] ?? 0) * 1e6) / 1e4} onWrite={(percent) => setWeight(m, percent)} />}
                  </For>
                </div>
                <p class={edit.hint}>{t('cost.revision.weightsHint', { fixed: formatNumber(100 - weightSum(terms().weights) * 100, { maximumFractionDigits: 4 }) })}</p>
              </Show>
              <p class={edit.hint}>{t('cost.revision.lawHint')}</p>
            </>
          )}
        </Show>
        <Show when={showIndices()}>
          <p class={edit.hint}>{t('cost.revision.indicesHint', { month: monthName(LAST_INDEX) })}</p>
          <textarea class="input" rows={3} aria-label={t('cost.revision.paste')} placeholder={t('cost.revision.paste')} data-testid="revision-paste" value={text()} onInput={(event) => setText(event.currentTarget.value)} />
          <div class={orders.bar}>
            <button type="button" class="btn btn-secondary btn-xs" disabled={text().trim() === ''} data-testid="revision-read" onClick={readIndices}>
              {t('cost.revision.read')}
            </button>
            <Show when={own().length > 0}>
              <span>{t('cost.revision.ownIndices', { count: own().length, from: monthName(own()[0]), to: monthName(own().at(-1)!) })}</span>
              <button type="button" class="btn btn-ghost btn-xs" data-testid="revision-remove-indices" onClick={removeIndices}>
                <Trash2 size={12} />
                <span>{t('cost.revision.removeIndices')}</span>
              </button>
            </Show>
          </div>
        </Show>
        <Show when={missing()}>
          <p class={edit.problem} data-testid="revision-missing">
            {missing()}
          </p>
        </Show>
        <Show when={revision()} fallback={<p class={edit.hint}>{t('cost.revision.hint')}</p>}>
          <div class={styles.results} data-lazy-scroll role="group" aria-label={t('cost.revision.byCertification')} data-testid="revision-table">
            <div class={`${styles.grid} ${styles.head} ${styles.sticky}`} style={GRID} aria-hidden="true">
              <span>{t('cost.purchases.number')}</span>
              <span>{t('cost.purchases.date')}</span>
              <span>{t('cost.revision.month')}</span>
              <span class={orders.num}>{t('cost.revision.net')}</span>
              <span class={orders.num}>{t('cost.revision.revisable')}</span>
              <span class={orders.num}>{t('cost.revision.k')}</span>
              <span class={orders.num}>{t('cost.revision.amount')}</span>
              <span>{t('cost.revision.notes')}</span>
            </div>
            <Show when={numbers().length > 0} fallback={<p class={edit.hint}>{t('cost.revision.noCertifications')}</p>}>
              <LazyRows items={numbers()} rowPx={29}>
                {(number) => (
                  <Show when={periods().get(number)}>
                    {(p) => (
                      <div role="listitem" class={`${styles.grid} ${styles.result}`} classList={{ [styles.chosen]: chosen() === number }} style={GRID} data-testid="revision-period" data-number={number}>
                        <button type="button" class={styles.choose} aria-pressed={chosen() === number} title={t('cost.revision.detail', { number })} aria-label={t('cost.revision.detail', { number })} onClick={() => setChosen(chosen() === number ? null : number)}>
                          {number}
                        </button>
                        <span>{formatDay(p().date)}</span>
                        <input type="month" class="input" aria-label={t('cost.revision.monthOf', { number })} title={t('cost.revision.monthTitle')} data-column="month" value={p().month} onChange={(event) => (setOwn(number, { month: event.currentTarget.value || undefined }), (event.currentTarget.value = p().month))} />
                        <span class={orders.num} data-column="net">{money(p().net)}</span>
                        <NumberField on={props.on} field="revisable" label={t('cost.revision.revisableOf', { number })} title={t('cost.revision.revisableTitle')} value={p().revisable} empty={null} onWrite={(amount) => setOwn(number, { amount: amount ?? undefined })} />
                        <span class={orders.num} data-column="k">{p().coefficient ? formatNumber(p().coefficient!.k, { minimumFractionDigits: terms().decimals, maximumFractionDigits: terms().decimals }) : '–'}</span>
                        <span class={orders.num} data-column="amount">{p().coefficient ? money(p().amount) : '–'}</span>
                        <span title={notes(p())} data-column="notes">{notes(p())}</span>
                      </div>
                    )}
                  </Show>
                )}
              </LazyRows>
            </Show>
          </div>
        </Show>
        <Show when={current()}>
          {(p) => (
            <section class={styles.moves} data-lazy-scroll aria-label={t('cost.revision.detail', { number: p().number })} data-testid="revision-detail">
              <strong>{t('cost.revision.detail', { number: p().number })}</strong>
              <Show when={notes(p()) !== ''}>
                <p class={edit.hint}>{notes(p())}</p>
              </Show>
              <Show when={p().coefficient}>
                {(c) => (
                  <>
                    <div class={`${styles.grid} ${styles.head}`} style={PARTS} aria-hidden="true">
                      <span>{t('cost.revision.materialName')}</span>
                      <span class={orders.num}>{t('cost.revision.weight')}</span>
                      <span class={orders.num}>{monthName(c().from)}</span>
                      <span class={orders.num}>{monthName(c().to)}</span>
                      <span class={orders.num}>{t('cost.revision.part')}</span>
                    </div>
                    <For each={c().parts}>
                      {(part) => (
                        <div role="listitem" class={styles.grid} style={PARTS} data-testid="revision-part">
                          <span>{`${part.material}. ${t(`cost.revision.material.${part.material}`)}`}</span>
                          <span class={orders.num}>{formatNumber(part.weight, { maximumFractionDigits: 6 })}</span>
                          <span class={orders.num}>{formatNumber(part.from, { maximumFractionDigits: 3 })}</span>
                          <span class={orders.num}>{formatNumber(part.to, { maximumFractionDigits: 3 })}</span>
                          <span class={orders.num}>{formatNumber((part.weight * part.to) / part.from, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}</span>
                        </div>
                      )}
                    </For>
                    <div role="listitem" class={styles.grid} style={PARTS}>
                      <span>{t('cost.revision.fixed')}</span>
                      <span class={orders.num}>{formatNumber(c().fixed, { maximumFractionDigits: 6 })}</span>
                      <span />
                      <span />
                      <span class={orders.num}>{formatNumber(c().fixed, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}</span>
                    </div>
                  </>
                )}
              </Show>
            </section>
          )}
        </Show>
      </div>
    </>
  );
};
