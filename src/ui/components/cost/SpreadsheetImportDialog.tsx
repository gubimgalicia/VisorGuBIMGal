import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { writeBc3 } from '../../../domain/cost/bc3Write';
import {
  buildBudgetFromSpreadsheet,
  defaultImportRates,
  detectHeaderAndMapping,
  readSpreadsheetSource,
  SPREADSHEET_COLUMN_ROLES,
  type CsvDelimiter,
  type DecimalMode,
  type SpreadsheetColumnRole,
  type SpreadsheetImportWarning,
  type SpreadsheetSheetData
} from '../../../domain/cost/spreadsheetBudget';
import type { BudgetRates } from '../../../domain/cost/types';
import { formatFixed, t, type I18nKey } from '../../i18n';
import { AlertTriangle, FileSpreadsheet, Upload, X } from '../icons';
import { LazyRows } from '../LazyRows';
import type { BudgetPanelStore } from './budgetBridge';
import { formatMoney } from './costFormat';
import { keepFocusInside } from './keepFocusInside';
import styles from './SpreadsheetImportDialog.module.css';

const ROW_PX = 26;
const CURRENCIES: readonly string[] = ['EUR', 'USD', 'GBP', ''];

function sanitizeStem(name: string): string {
  return (
    name
      .trim()
      .replace(/\.(xlsx|csv|tsv|txt)$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-') || 'presupuesto'
  );
}

function delimiterDisplay(d: ';' | ',' | '\t' | undefined): string {
  if (d === '\t') return 'Tab';
  return d ?? ';';
}

export interface SpreadsheetImportDialogProps {
  store: BudgetPanelStore;
  onClose: () => void;
}

/**
 * Modal dialog to import a budget from `.xlsx` or `.csv`, letting the user pick sheet/delimiter,
 * assign column roles, verify the live preview & warnings, and open the resulting BC3 budget (A5).
 */
export const SpreadsheetImportDialog: Component<SpreadsheetImportDialogProps> = (props) => {
  let dialogRef!: HTMLDivElement;
  let fileRef!: HTMLInputElement;

  const [sourceFile, setSourceFile] = createSignal<{ name: string; bytes: Uint8Array } | null>(null);
  const [sheetData, setSheetData] = createSignal<SpreadsheetSheetData | null>(null);
  const [readingName, setReadingName] = createSignal<string | null>(null);
  const [readError, setReadError] = createSignal<string | null>(null);

  const [selectedSheet, setSelectedSheet] = createSignal<string>('');
  const [delimiter, setDelimiter] = createSignal<CsvDelimiter>('auto');
  const [headerRow, setHeaderRow] = createSignal<number>(1);
  const [decimalMode, setDecimalMode] = createSignal<DecimalMode>('auto');
  const [mapping, setMapping] = createSignal<Record<number, SpreadsheetColumnRole>>({});
  const [title, setTitle] = createSignal<string>('');
  const [currency, setCurrency] = createSignal<string>('EUR');
  const [rates, setRates] = createSignal<BudgetRates>(defaultImportRates());
  const [showRates, setShowRates] = createSignal(false);
  const [previewTab, setPreviewTab] = createSignal<'preview' | 'warnings'>('preview');
  const [importing, setImporting] = createSignal(false);

  onMount(() => {
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onWindowKeyDown, true));
  });

  const parseBytes = async (
    name: string,
    bytes: Uint8Array,
    opts?: { sheetName?: string; delimiter?: CsvDelimiter }
  ) => {
    setReadingName(name);
    setReadError(null);
    try {
      const parsed = await readSpreadsheetSource(bytes, name, opts);
      const detected = detectHeaderAndMapping(parsed);
      setSourceFile({ name, bytes });
      setSheetData(parsed);
      setSelectedSheet(parsed.sheetName);
      setHeaderRow(detected.headerRow);
      setMapping(detected.mapping);
      if (!title().trim() || !opts) {
        setTitle(sanitizeStem(name));
      }
      setPreviewTab('preview');
    } catch {
      setSheetData(null);
      setReadError(t('costTools.spreadsheetImport.readError', { name }));
    } finally {
      setReadingName(null);
    }
  };

  const onFilePicked = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const bytes = new Uint8Array(await file.arrayBuffer());
    setDelimiter('auto');
    await parseBytes(file.name, bytes);
  };

  const roleOf = (colIdx: number): SpreadsheetColumnRole => mapping()[colIdx] ?? 'ignore';

  const setColumnRole = (colIdx: number, role: SpreadsheetColumnRole) => {
    setMapping((prev) => {
      const next: Record<number, SpreadsheetColumnRole> = { ...prev };
      // Each non-ignore role maps to a single column to prevent ambiguity
      if (role !== 'ignore') {
        for (const [k, v] of Object.entries(next)) {
          if (v === role) next[Number(k)] = 'ignore';
        }
      }
      next[colIdx] = role;
      return next;
    });
  };

  const sampleRows = createMemo(() => {
    const data = sheetData();
    if (!data) return [];
    const hr = headerRow();
    const headerEntry = hr > 0 ? data.rows.find((r) => r.rowNumber === hr) ?? null : null;
    const dataSamples = data.rows.filter((r) => hr <= 0 || r.rowNumber > hr).slice(0, 4);
    return headerEntry ? [headerEntry, ...dataSamples] : dataSamples;
  });

  const preview = createMemo(() => {
    const data = sheetData();
    if (!data) return null;
    return buildBudgetFromSpreadsheet(data, {
      headerRow: headerRow(),
      mapping: mapping(),
      decimalMode: decimalMode(),
      title: title().trim() || sanitizeStem(sourceFile()?.name ?? ''),
      currency: currency(),
      rates: rates()
    });
  });

  const moneyFmt = (val: number) => {
    const b = preview()?.budget;
    return formatMoney(val, b ?? { currency: currency(), decimals: { amount: 2 } });
  };

  const qtyFmt = (val: number) => formatFixed(val, 2, { decimalStyle: 'locale' });

  const formatWarning = (w: SpreadsheetImportWarning): string => {
    const key = `costTools.spreadsheetImport.warn_${w.kind}` as I18nKey;
    return t(key, {
      row: w.rowNumber,
      code: w.code ?? '',
      detail: w.detail ?? '',
      expected: w.expected !== undefined ? moneyFmt(w.expected) : '',
      actual: w.actual !== undefined ? moneyFmt(w.actual) : ''
    });
  };

  const handleImport = async () => {
    const prev = preview();
    if (!prev || prev.stats.items === 0 || importing()) return;
    setImporting(true);
    try {
      const { bytes } = writeBc3(prev.budget, { charset: 'UTF-8' });
      const stem = sanitizeStem(title() || sourceFile()?.name || 'presupuesto');
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const file = new File([copy.buffer], `${stem}.bc3`, { type: 'application/octet-stream' });
      await props.store.open(file);
      props.onClose();
    } finally {
      setImporting(false);
    }
  };

  const updateRate = (field: keyof BudgetRates, raw: string) => {
    const n = Number(raw.replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 100) return;
    setRates((prev) => ({ ...prev, [field]: n }));
  };

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => e.target === e.currentTarget && props.onClose()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.spreadsheetImport.dialogTitle')}
        tabIndex={-1}
        data-testid="spreadsheet-import-dialog"
      >
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.csv,.tsv,.txt"
          hidden
          data-testid="spreadsheet-import-file"
          onChange={(e) => void onFilePicked(e.currentTarget)}
        />

        <div class={styles.header}>
          <FileSpreadsheet size={16} />
          <h2>{t('costTools.spreadsheetImport.dialogTitle')}</h2>
          <Show when={sourceFile()}>
            {(f) => (
              <span class={styles.fileName} title={f().name}>
                {f().name}
              </span>
            )}
          </Show>
          <div class={styles.headerRight}>
            <Show when={sourceFile()}>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="spreadsheet-import-change-file"
                onClick={() => fileRef.click()}
              >
                <Upload size={12} />
                <span>{t('costTools.spreadsheetImport.changeFileBtn')}</span>
              </button>
            </Show>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('costTools.spreadsheetImport.closeLabel')}
              data-testid="spreadsheet-import-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div class={styles.body}>
          <Show when={readError()}>
            {(err) => (
              <div class={styles.errorBanner} role="alert" data-testid="spreadsheet-import-error">
                <AlertTriangle size={14} />
                <span>{err()}</span>
              </div>
            )}
          </Show>

          <Show
            when={sheetData() && preview() ? { data: sheetData()!, prev: preview()! } : null}
            fallback={
              <div class={styles.empty}>
                <Show
                  when={readingName()}
                  fallback={
                    <>
                      <FileSpreadsheet size={28} />
                      <p>{t('costTools.spreadsheetImport.intro')}</p>
                      <button
                        type="button"
                        class="btn btn-primary btn-sm"
                        data-testid="spreadsheet-import-choose"
                        onClick={() => fileRef.click()}
                      >
                        <Upload size={14} />
                        <span>{t('costTools.spreadsheetImport.chooseFileBtn')}</span>
                      </button>
                    </>
                  }
                >
                  {(name) => <p role="status">{t('costTools.spreadsheetImport.reading', { name: name() })}</p>}
                </Show>
              </div>
            }
          >
            {(ready) => {
              const data = () => ready().data;
              const prev = () => ready().prev;
              return (
                <>
                  <div class={styles.controls}>
                    <Show when={data().format === 'xlsx' && data().sheetNames.length > 1}>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.sheetLabel')}</span>
                        <select
                          class="select"
                          data-testid="spreadsheet-import-sheet"
                          value={selectedSheet()}
                          onChange={(e) => {
                            const f = sourceFile();
                            if (!f) return;
                            const nextSheet = e.currentTarget.value;
                            setSelectedSheet(nextSheet);
                            void parseBytes(f.name, f.bytes, { sheetName: nextSheet });
                          }}
                        >
                          <For each={data().sheetNames}>{(name) => <option value={name}>{name}</option>}</For>
                        </select>
                      </label>
                    </Show>

                    <Show when={data().format === 'csv'}>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.delimiterLabel')}</span>
                        <select
                          class="select"
                          data-testid="spreadsheet-import-delimiter"
                          value={delimiter()}
                          onChange={(e) => {
                            const f = sourceFile();
                            if (!f) return;
                            const next = e.currentTarget.value as CsvDelimiter;
                            setDelimiter(next);
                            void parseBytes(f.name, f.bytes, { delimiter: next });
                          }}
                        >
                          <option value="auto">
                            {t('costTools.spreadsheetImport.delimiterAuto', {
                              char: delimiterDisplay(data().detectedDelimiter)
                            })}
                          </option>
                          <option value=";">{t('costTools.spreadsheetImport.delimiterSemicolon')}</option>
                          <option value=",">{t('costTools.spreadsheetImport.delimiterComma')}</option>
                          <option value={'\t'}>{t('costTools.spreadsheetImport.delimiterTab')}</option>
                        </select>
                      </label>
                    </Show>

                    <label class={styles.field}>
                      <span>{t('costTools.spreadsheetImport.headerRowLabel')}</span>
                      <input
                        type="number"
                        class={`input ${styles.numInput}`}
                        min={0}
                        max={Math.max(1, data().rows.at(-1)?.rowNumber ?? 1)}
                        value={headerRow()}
                        data-testid="spreadsheet-import-header-row"
                        onInput={(e) => {
                          const n = Math.max(0, Math.floor(Number(e.currentTarget.value) || 0));
                          setHeaderRow(n);
                        }}
                      />
                    </label>

                    <label class={styles.field}>
                      <span>{t('costTools.spreadsheetImport.decimalLabel')}</span>
                      <select
                        class="select"
                        data-testid="spreadsheet-import-decimal"
                        value={decimalMode()}
                        onChange={(e) => setDecimalMode(e.currentTarget.value as DecimalMode)}
                      >
                        <option value="auto">{t('costTools.spreadsheetImport.decimalAuto')}</option>
                        <option value="comma">{t('costTools.spreadsheetImport.decimalComma')}</option>
                        <option value="dot">{t('costTools.spreadsheetImport.decimalDot')}</option>
                      </select>
                    </label>

                    <label class={styles.field}>
                      <span>{t('costTools.spreadsheetImport.titleLabel')}</span>
                      <input
                        type="text"
                        class={`input ${styles.titleInput}`}
                        value={title()}
                        data-testid="spreadsheet-import-title"
                        onInput={(e) => setTitle(e.currentTarget.value)}
                      />
                    </label>

                    <label class={styles.field}>
                      <span>{t('costTools.spreadsheetImport.currencyLabel')}</span>
                      <select
                        class="select"
                        data-testid="spreadsheet-import-currency"
                        value={currency()}
                        onChange={(e) => setCurrency(e.currentTarget.value)}
                      >
                        <For each={CURRENCIES}>
                          {(c) => (
                            <option value={c}>{c || t('costTools.spreadsheetImport.currencyNone')}</option>
                          )}
                        </For>
                      </select>
                    </label>

                    <button
                      type="button"
                      class="btn btn-secondary btn-xs"
                      aria-expanded={showRates()}
                      data-testid="spreadsheet-import-rates-toggle"
                      onClick={() => setShowRates((v) => !v)}
                    >
                      {t('costTools.spreadsheetImport.ratesToggle')}
                    </button>
                  </div>

                  <Show when={showRates()}>
                    <div class={styles.ratesRow}>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.rateOverhead')}</span>
                        <input
                          type="number"
                          step="0.5"
                          class={`input ${styles.numInput}`}
                          value={rates().overhead}
                          onInput={(e) => updateRate('overhead', e.currentTarget.value)}
                        />
                      </label>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.rateProfit')}</span>
                        <input
                          type="number"
                          step="0.5"
                          class={`input ${styles.numInput}`}
                          value={rates().profit}
                          onInput={(e) => updateRate('profit', e.currentTarget.value)}
                        />
                      </label>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.rateDiscount')}</span>
                        <input
                          type="number"
                          step="0.5"
                          class={`input ${styles.numInput}`}
                          value={rates().discount}
                          onInput={(e) => updateRate('discount', e.currentTarget.value)}
                        />
                      </label>
                      <label class={styles.field}>
                        <span>{t('costTools.spreadsheetImport.rateVat')}</span>
                        <input
                          type="number"
                          step="0.5"
                          class={`input ${styles.numInput}`}
                          value={rates().vat}
                          onInput={(e) => updateRate('vat', e.currentTarget.value)}
                        />
                      </label>
                    </div>
                  </Show>

                  <h3 class={styles.sectionTitle}>
                    <span>{t('costTools.spreadsheetImport.mappingHeading')}</span>
                    <span class={styles.hint}>{t('costTools.spreadsheetImport.mappingHint')}</span>
                  </h3>

                  <div class={styles.mappingWrap} data-testid="spreadsheet-import-mapping">
                    <table class={styles.mappingTable}>
                      <thead>
                        <tr>
                          <For each={data().columnLetters}>
                            {(letter, colIdx) => (
                                <th>
                                  <div class={styles.colTag}>
                                    <span class={styles.colLetter}>
                                      {t('costTools.spreadsheetImport.colHeader', { letter })}
                                    </span>
                                    <select
                                      class={`select ${styles.roleSelect} ${roleOf(colIdx()) !== 'ignore' ? styles.roleActive : ''}`}
                                      aria-label={t('costTools.spreadsheetImport.colHeader', { letter })}
                                      data-testid={`spreadsheet-col-role-${letter}`}
                                      value={roleOf(colIdx())}
                                      onChange={(e) =>
                                        setColumnRole(colIdx(), e.currentTarget.value as SpreadsheetColumnRole)
                                      }
                                    >
                                      <For each={SPREADSHEET_COLUMN_ROLES}>
                                        {(role) => (
                                          <option value={role}>
                                            {t(`costTools.spreadsheetImport.role_${role}` as I18nKey)}
                                          </option>
                                        )}
                                      </For>
                                    </select>
                                  </div>
                                </th>
                              )}
                          </For>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={sampleRows()}>
                          {(row) => (
                            <tr>
                              <For each={data().columnLetters}>
                                {(_, colIdx) => (
                                  <td class={styles.sampleCell} title={row.cells[colIdx()] ?? ''}>
                                    {row.cells[colIdx()] ?? ''}
                                  </td>
                                )}
                              </For>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </div>

                  <div class={styles.tabsRow} role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewTab() === 'preview'}
                      class={`${styles.tabBtn} ${previewTab() === 'preview' ? styles.tabBtnActive : ''}`}
                      data-testid="spreadsheet-import-tab-preview"
                      onClick={() => setPreviewTab('preview')}
                    >
                      {t('costTools.spreadsheetImport.tabPreview', {
                        items: prev().stats.items,
                        chapters: prev().stats.chapters
                      })}
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={previewTab() === 'warnings'}
                      class={`${styles.tabBtn} ${previewTab() === 'warnings' ? styles.tabBtnActive : ''}`}
                      data-testid="spreadsheet-import-tab-warnings"
                      onClick={() => setPreviewTab('warnings')}
                    >
                      {t('costTools.spreadsheetImport.tabWarnings', { count: prev().warnings.length })}
                    </button>
                  </div>

                  <Show
                    when={previewTab() === 'preview'}
                    fallback={
                      <div class={styles.previewWrap} data-testid="spreadsheet-import-warnings-list">
                        <Show
                          when={prev().warnings.length > 0}
                          fallback={<div class={styles.empty}>{t('costTools.spreadsheetImport.noWarnings')}</div>}
                        >
                          <div class={styles.warningsList}>
                            <For each={prev().warnings.slice(0, 200)}>
                              {(w) => (
                                <div class={styles.warnItem} data-warning-kind={w.kind}>
                                  <AlertTriangle size={12} />
                                  <span>{formatWarning(w)}</span>
                                </div>
                              )}
                            </For>
                          </div>
                        </Show>
                      </div>
                    }
                  >
                    <div class={styles.previewWrap} data-lazy-scroll data-testid="spreadsheet-import-preview">
                      <div class={styles.previewHead}>
                        <span>{t('costTools.spreadsheetImport.colRow')}</span>
                        <span>{t('costTools.spreadsheetImport.colKind')}</span>
                        <span>{t('costTools.spreadsheetImport.colCode')}</span>
                        <span>{t('costTools.spreadsheetImport.colUnit')}</span>
                        <span>{t('costTools.spreadsheetImport.colSummary')}</span>
                        <span class={styles.num}>{t('costTools.spreadsheetImport.colQuantity')}</span>
                        <span class={styles.num}>{t('costTools.spreadsheetImport.colPrice')}</span>
                        <span class={styles.num}>{t('costTools.spreadsheetImport.colAmount')}</span>
                      </div>
                      <Show
                        when={prev().rows.length > 0}
                        fallback={<div class={styles.empty}>{t('costTools.spreadsheetImport.noItemsWarning')}</div>}
                      >
                        <LazyRows items={prev().rows} rowPx={ROW_PX}>
                          {(row) => (
                            <div
                              class={`${styles.previewRow} ${
                                row.kind === 'chapter'
                                  ? styles.rowChapter
                                  : row.kind === 'skipped-total'
                                    ? styles.rowSkipped
                                    : row.warningKinds.length > 0
                                      ? styles.rowWarn
                                      : ''
                              }`}
                              data-testid="spreadsheet-preview-row"
                              data-kind={row.kind}
                            >
                              <span class={styles.num}>{row.rowNumber}</span>
                              <span class={styles.ellipsis}>
                                {t(`costTools.spreadsheetImport.kind_${row.kind}` as I18nKey)}
                              </span>
                              <span
                                class={styles.ellipsis}
                                style={{ 'padding-left': `${row.depth * 10}px` }}
                                title={row.code}
                              >
                                {row.code}
                              </span>
                              <span>{row.unit}</span>
                              <span class={styles.ellipsis} title={row.summary}>
                                {row.summary}
                              </span>
                              <span class={styles.num}>{row.kind === 'item' ? qtyFmt(row.quantity) : ''}</span>
                              <span class={styles.num}>{row.kind === 'item' ? moneyFmt(row.price) : ''}</span>
                              <span class={styles.num}>
                                {row.kind === 'skipped-empty' ? '' : moneyFmt(row.amount)}
                              </span>
                            </div>
                          )}
                        </LazyRows>
                      </Show>
                    </div>
                  </Show>
                </>
              );
            }}
          </Show>
        </div>

        <div class={styles.footer}>
          <Show when={preview()}>
            {(prev) => (
              <div class={styles.totalsSummary} data-testid="spreadsheet-import-totals">
                <span>{t('costTools.spreadsheetImport.summaryPem', { amount: moneyFmt(prev().amounts.pem) })}</span>
                <span>
                  {t('costTools.spreadsheetImport.summaryTotal', { amount: moneyFmt(prev().amounts.total) })}
                </span>
                <Show when={prev().stats.skippedTotals > 0}>
                  <span class={styles.mutedChip}>
                    {t('costTools.spreadsheetImport.summarySkipped', { count: prev().stats.skippedTotals })}
                  </span>
                </Show>
              </div>
            )}
          </Show>
          <div class={styles.footerActions}>
            <button type="button" class="btn btn-secondary btn-sm" onClick={() => props.onClose()}>
              {t('costTools.spreadsheetImport.cancelBtn')}
            </button>
            <button
              type="button"
              class="btn btn-primary btn-sm"
              disabled={!preview() || preview()!.stats.items === 0 || importing()}
              data-testid="spreadsheet-import-apply"
              onClick={() => void handleImport()}
            >
              {t(importing() ? 'costTools.spreadsheetImport.importingBtn' : 'costTools.spreadsheetImport.importBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
