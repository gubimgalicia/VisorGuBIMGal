import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { searchable, titleOf } from '../../../domain/cost/budgetRows';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import {
  buildSpecifications,
  specificationsToHtml,
  specificationsToMarkdown
} from '../../../domain/cost/specifications';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { getIntlLocale, t } from '../../i18n';
import { priceBankStore } from '../../stores/priceBankStore';
import { useStore } from '../../stores/useStore';
import { generateBudgetPdfInWorker } from '../../viewer/budgetReportRunner';
import { AlertTriangle, Download, FileText, Printer, Search, X } from '../icons';
import { keepFocusInside } from './keepFocusInside';
import { LazyRows } from '../LazyRows';
import styles from './SpecificationsDialog.module.css';

function sanitizeStem(name: string): string {
  const clean = name
    .trim()
    .replace(/\.bc3$/i, '')
    .replace(/[\\/:*?"<>|]+/g, '-');
  return clean || 'pliego';
}

/**
 * Interactive Technical Specifications ("Pliego de Condiciones" — C1) composer and exporter.
 * Combines budget chapter/item texts, FIEBDC-3 `~L`/`~Q`/`~J` clauses, breakdown resource texts,
 * and open BC3 price banks, exporting to PDF, standalone HTML or Markdown.
 */
export const SpecificationsDialog: Component<{
  read: ReadBudget;
  budgetName: string;
  onSaveFile: (options: SaveFileOptions) => Promise<boolean>;
  onClose: () => void;
}> = (props) => {
  let dialogRef!: HTMLDivElement;

  const bankState = useStore(priceBankStore);
  const readyBanks = createMemo(() =>
    bankState().banks.flatMap((b) => (b.status === 'ready' && b.read ? [{ name: b.name, budget: b.read.budget }] : []))
  );

  const topChapters = createMemo(() => props.read.budget.root.children.filter((c) => c.chapter));
  const [selectedChapters, setSelectedChapters] = createSignal<ReadonlySet<string>>(
    new Set(topChapters().map((c) => c.id))
  );
  const [includeLongTexts, setIncludeLongTexts] = createSignal(true);
  const [includeBc3Clauses, setIncludeBc3Clauses] = createSignal(true);
  const [includeBanks, setIncludeBanks] = createSignal(true);
  const [includeResources, setIncludeResources] = createSignal(false);
  const [includeGeneral, setIncludeGeneral] = createSignal(true);
  const [customGeneral, setCustomGeneral] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [notice, setNotice] = createSignal<{ kind: 'info' | 'error'; text: string } | null>(null);

  onMount(() => {
    void priceBankStore.restore();
    const opener = document.activeElement;
    onCleanup(() => opener instanceof HTMLElement && opener.isConnected && opener.focus({ preventScroll: true }));
    dialogRef?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Tab') return keepFocusInside(event, dialogRef);
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const toggleChapter = (id: string) => {
    setSelectedChapters((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const specDoc = createMemo(() => {
    const chIds = topChapters().length > 0 ? [...selectedChapters()] : undefined;
    if (chIds && chIds.length === 0) {
      return buildSpecifications(
        { ...props.read.budget, root: { ...props.read.budget.root, children: [] } },
        { includeGeneralConditions: includeGeneral(), generalConditionsText: customGeneral(), locale: getIntlLocale() }
      );
    }
    return buildSpecifications(props.read.budget, {
      chapterIds: chIds,
      includeLongTexts: includeLongTexts(),
      includeBc3Clauses: includeBc3Clauses(),
      banks: includeBanks() ? readyBanks() : [],
      includeResources: includeResources(),
      includeGeneralConditions: includeGeneral(),
      generalConditionsText: customGeneral(),
      locale: getIntlLocale()
    });
  });

  const filteredChapters = createMemo(() => {
    const words = searchable(query()).split(/\s+/).filter(Boolean);
    const doc = specDoc();
    if (words.length === 0) return doc.chapters;
    return doc.chapters
      .map((ch) => {
        const chHay = searchable(`${ch.code} ${ch.title} ${ch.longText} ${ch.clauses.map((c) => c.text).join(' ')}`);
        if (words.every((w) => chHay.includes(w))) return ch;
        const matchingItems = ch.items.filter((it) => {
          const hay = searchable(
            `${it.code} ${it.summary} ${it.longText} ${it.clauses.map((c) => `${c.sectionTitle} ${c.text}`).join(' ')}`
          );
          return words.every((w) => hay.includes(w));
        });
        return matchingItems.length > 0 ? { ...ch, items: matchingItems } : null;
      })
      .filter((ch): ch is NonNullable<typeof ch> => ch !== null);
  });

  const stem = () => `${sanitizeStem(props.budgetName || props.read.budget.header.title)}-pliego`;

  const handleExportPdf = async () => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.pdf`;
    try {
      const generated = await generateBudgetPdfInWorker(props.read.budget, props.read.amounts, {
        kind: 'specifications',
        paper: 'A4',
        orientation: 'portrait',
        locale: getIntlLocale(),
        header: { project: specDoc().projectTitle },
        specificationsDoc: specDoc()
      });
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: generated.bytes,
        mimeType: 'application/pdf',
        filterName: t('costTools.specs.pdfFilterName'),
        extensions: ['pdf']
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.specs.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.specs.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportText = async (ext: 'html' | 'md') => {
    if (busy()) return;
    setBusy(true);
    setNotice(null);
    const fileName = `${stem()}.${ext}`;
    try {
      const content =
        ext === 'html'
          ? specificationsToHtml(specDoc(), getIntlLocale())
          : specificationsToMarkdown(specDoc(), getIntlLocale());
      const ok = await props.onSaveFile({
        defaultName: fileName,
        content: new TextEncoder().encode(content),
        mimeType: ext === 'html' ? 'text/html;charset=utf-8' : 'text/markdown;charset=utf-8',
        filterName: t(ext === 'html' ? 'costTools.specs.htmlFilterName' : 'costTools.specs.mdFilterName'),
        extensions: [ext]
      });
      if (ok) setNotice({ kind: 'info', text: t('costTools.specs.exportedNotice', { name: fileName }) });
    } catch {
      setNotice({ kind: 'error', text: t('costTools.specs.exportFailed', { name: fileName }) });
    } finally {
      setBusy(false);
    }
  };

  const missingPreview = () => {
    const codes = specDoc().missingCodes;
    return codes.length <= 6 ? codes.join(', ') : `${codes.slice(0, 6).join(', ')}…`;
  };

  return (
    <div
      class={styles.backdrop}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.specs.dialogTitle')}
        tabIndex={-1}
        data-testid="specs-dialog"
        onKeyDown={(e) => {
          if (e.key !== 'Escape') e.stopPropagation();
        }}
      >
        <div class={styles.header}>
          <h2 class={styles.title}>
            <FileText size={15} />
            <span>{t('costTools.specs.dialogTitle')}</span>
          </h2>
          <div class={styles.headerActions}>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              disabled={busy()}
              data-testid="specs-export-pdf"
              onClick={() => void handleExportPdf()}
            >
              <Printer size={12} />
              <span>{t('costTools.specs.exportPdfBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              disabled={busy()}
              data-testid="specs-export-html"
              onClick={() => void handleExportText('html')}
            >
              <Download size={12} />
              <span>{t('costTools.specs.exportHtmlBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              disabled={busy()}
              data-testid="specs-export-md"
              onClick={() => void handleExportText('md')}
            >
              <Download size={12} />
              <span>{t('costTools.specs.exportMdBtn')}</span>
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              aria-label={t('common.close')}
              title={t('common.close')}
              data-testid="specs-close"
              onClick={() => props.onClose()}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div class={styles.body}>
          {/* Left sidebar: sources & chapter filter */}
          <aside class={styles.sidebar}>
            <h3 class={styles.sectionHeading}>{t('costTools.specs.sourcesHeading')}</h3>
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={includeLongTexts()}
                data-testid="specs-opt-longtext"
                onChange={(e) => setIncludeLongTexts(e.currentTarget.checked)}
              />
              <span>{t('costTools.specs.includeLongTexts')}</span>
            </label>
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={includeBc3Clauses()}
                data-testid="specs-opt-bc3"
                onChange={(e) => setIncludeBc3Clauses(e.currentTarget.checked)}
              />
              <span>{t('costTools.specs.includeBc3Clauses')}</span>
            </label>
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={includeBanks()}
                data-testid="specs-opt-banks"
                onChange={(e) => setIncludeBanks(e.currentTarget.checked)}
              />
              <span>{t('costTools.specs.includeBanks', { count: readyBanks().length })}</span>
            </label>
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={includeResources()}
                data-testid="specs-opt-resources"
                onChange={(e) => setIncludeResources(e.currentTarget.checked)}
              />
              <span>{t('costTools.specs.includeResources')}</span>
            </label>
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                checked={includeGeneral()}
                data-testid="specs-opt-general"
                onChange={(e) => setIncludeGeneral(e.currentTarget.checked)}
              />
              <span>{t('costTools.specs.includeGeneral')}</span>
            </label>
            <Show when={includeGeneral()}>
              <textarea
                class={`input ${styles.generalArea}`}
                aria-label={t('costTools.specs.generalTextLabel')}
                placeholder={t('costTools.specs.defaultGeneralText')}
                data-testid="specs-general-text"
                value={customGeneral()}
                onInput={(e) => setCustomGeneral(e.currentTarget.value)}
              />
            </Show>

            <Show when={topChapters().length > 0}>
              <div class={styles.sectionHeading}>
                <span>{t('costTools.specs.chaptersHeading')}</span>
                <span style={{ display: 'inline-flex', gap: '4px' }}>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    onClick={() => setSelectedChapters(new Set(topChapters().map((c) => c.id)))}
                  >
                    {t('costTools.specs.chaptersAll')}
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-xs"
                    onClick={() => setSelectedChapters(new Set<string>())}
                  >
                    {t('costTools.specs.chaptersNone')}
                  </button>
                </span>
              </div>
              <div class={styles.chapterList} data-testid="specs-chapter-list">
                <For each={topChapters()}>
                  {(ch) => (
                    <label class={styles.checkRow}>
                      <input
                        type="checkbox"
                        checked={selectedChapters().has(ch.id)}
                        onChange={() => toggleChapter(ch.id)}
                      />
                      <span>{`${ch.code} — ${titleOf(props.read.budget, ch.concept)}`}</span>
                    </label>
                  )}
                </For>
              </div>
            </Show>
          </aside>

          {/* Main preview pane */}
          <div class={styles.main}>
            <div class={styles.statsBar}>
              <span data-testid="specs-stats">
                {t('costTools.specs.statsSummary', {
                  chapters: specDoc().stats.chapterCount,
                  items: specDoc().stats.itemCount,
                  withClauses: specDoc().stats.itemsWithClauses,
                  withText: specDoc().stats.itemsWithTextOnly,
                  missing: specDoc().stats.itemsMissingSpecs
                })}
              </span>
              <Show when={specDoc().stats.enrichedFromBanks > 0}>
                <span class={styles.badge} data-testid="specs-enriched-badge">
                  {t('costTools.specs.statsEnriched', { count: specDoc().stats.enrichedFromBanks })}
                </span>
              </Show>
              <label class={styles.searchWrap}>
                <Search size={12} />
                <input
                  type="search"
                  class={styles.searchInput}
                  placeholder={t('costTools.specs.searchPlaceholder')}
                  aria-label={t('costTools.specs.searchPlaceholder')}
                  data-testid="specs-search"
                  value={query()}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                />
              </label>
            </div>

            <Show when={specDoc().stats.itemsMissingSpecs > 0}>
              <div class={styles.warnBanner} role="status" data-testid="specs-missing-banner">
                <AlertTriangle size={13} />
                <span>
                  {t('costTools.specs.missingBanner', {
                    count: specDoc().stats.itemsMissingSpecs,
                    codes: missingPreview()
                  })}
                </span>
              </div>
            </Show>

            <Show when={notice()}>
              {(n) => (
                <div
                  class={n().kind === 'error' ? styles.errorBanner : styles.statusBanner}
                  role={n().kind === 'error' ? 'alert' : 'status'}
                  data-testid="specs-notice"
                >
                  {n().text}
                </div>
              )}
            </Show>

            <div class={styles.previewScroll} data-lazy-scroll data-testid="specs-preview">
              <Show when={specDoc().generalConditions && !query().trim()}>
                <section class={styles.docBlock}>
                  <h3 class={styles.partTitle}>{`1. ${t('costTools.specs.partGeneral')}`}</h3>
                  <p class={styles.textBody}>{specDoc().generalConditions}</p>
                </section>
              </Show>

              <Show
                when={filteredChapters().length > 0}
                fallback={<p class={styles.missingText}>{t('costTools.specs.emptyPreview')}</p>}
              >
                <For each={filteredChapters()}>
                  {(ch, i) => (
                    <section class={styles.docBlock} data-testid={`specs-chapter-${ch.code}`}>
                      <h3 class={styles.chapterHead}>{`${ch.code} — ${ch.title}`}</h3>
                      <Show when={ch.longText}>
                        <p class={styles.textBody}>{ch.longText}</p>
                      </Show>
                      <Show when={ch.clauses.length > 0}>
                        <ul class={styles.clauseList}>
                          <For each={ch.clauses}>
                            {(c) => (
                              <li>
                                <strong>{`${c.sectionTitle || t('costTools.specs.clauseGeneral')}: `}</strong>
                                <span>{c.text}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                      <LazyRows items={ch.items} rowPx={90} waits={i() > 0}>
                        {(item) => (
                          <div class={styles.itemCard} data-testid={`specs-item-${item.code}`}>
                            <div class={styles.itemHead}>
                              <span class={styles.code}>{item.code}</span>
                              <Show when={item.unit}>
                                <span class={styles.unit}>{item.unit}</span>
                              </Show>
                              <strong>{item.summary}</strong>
                              <Show when={item.longTextBankName || item.clauses.some((c) => c.bankName)}>
                                <span class={styles.bankPill}>
                                  {t('costTools.specs.fromBankBadge', {
                                    name: item.longTextBankName || item.clauses.find((c) => c.bankName)?.bankName || ''
                                  })}
                                </span>
                              </Show>
                            </div>
                            <Show when={item.longText}>
                              <p class={styles.textBody}>{item.longText}</p>
                            </Show>
                            <Show when={item.clauses.length > 0}>
                              <ul class={styles.clauseList}>
                                <For each={item.clauses}>
                                  {(c) => (
                                    <li>
                                      <strong>{`${c.sectionTitle || t('costTools.specs.clauseGeneral')}: `}</strong>
                                      <span>{c.text}</span>
                                    </li>
                                  )}
                                </For>
                              </ul>
                            </Show>
                            <Show when={item.missingSpec}>
                              <p class={styles.missingText}>{t('costTools.specs.noSpecNote')}</p>
                            </Show>
                          </div>
                        )}
                      </LazyRows>
                    </section>
                  )}
                </For>
              </Show>

              <Show when={specDoc().resources.length > 0}>
                <section class={styles.docBlock} data-testid="specs-resources-section">
                  <h3 class={styles.partTitle}>{t('costTools.specs.partResources')}</h3>
                  <LazyRows items={specDoc().resources} rowPx={60}>
                    {(res) => (
                      <div class={styles.itemCard}>
                        <div class={styles.itemHead}>
                          <span class={styles.code}>{res.code}</span>
                          <Show when={res.unit}>
                            <span class={styles.unit}>{res.unit}</span>
                          </Show>
                          <strong>{res.summary}</strong>
                        </div>
                        <Show when={res.longText}>
                          <p class={styles.textBody}>{res.longText}</p>
                        </Show>
                        <Show when={res.clauses.length > 0}>
                          <ul class={styles.clauseList}>
                            <For each={res.clauses}>
                              {(c) => (
                                <li>
                                  <strong>{`${c.sectionTitle || t('costTools.specs.clauseGeneral')}: `}</strong>
                                  <span>{c.text}</span>
                                </li>
                              )}
                            </For>
                          </ul>
                        </Show>
                      </div>
                    )}
                  </LazyRows>
                </section>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
