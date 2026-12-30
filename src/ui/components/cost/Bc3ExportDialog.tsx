import { createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { Bc3WriteWarning } from '../../../domain/cost/bc3Write';
import type { Bc3Charset } from '../../../domain/cost/charset';
import type { SelectionSet, SelectionSetMatches } from '../../../domain/selection/selectionSets';
import { formatFixed, t } from '../../i18n';
import {
  buildBudgetFromQto,
  exportQtoToBc3,
  type QtoBudgetItemPreview,
  type QtoBudgetMeasure,
  type QtoBudgetResult,
  type QtoExclusionReason
} from '../../viewer/qtoBudget';
import type { QtoElementRow, QtoGroupBy } from '../../viewer/qtoEngine';
import { AlertTriangle, ChevronDown, ChevronRight, Download, X } from '../icons';
import { LazyRows } from '../LazyRows';
import styles from './Bc3ExportDialog.module.css';

export interface Bc3ExportDialogProps {
  rows: readonly QtoElementRow[];
  defaultGroupBy: QtoGroupBy;
  defaultTitle?: string;
  pkBinSizeM?: number;
  selectionSets?: readonly { set: SelectionSet; result: SelectionSetMatches }[];
  hiddenModelsOmitted?: number;
  onIncludeHiddenModels?: () => void;
  loadingHidden?: boolean;
  onExport: (payload: {
    bytes: Uint8Array;
    filename: string;
    preview: QtoBudgetResult;
    warnings: readonly Bc3WriteWarning[];
  }) => void | Promise<void>;
  onClose: () => void;
}

const EXCLUSION_REASONS: readonly QtoExclusionReason[] = [
  'open-mesh',
  'no-geometry',
  'no-usable-area',
  'no-usable-length',
  'no-weight',
  'non-positive'
];

function reasonLabel(reason: QtoExclusionReason, count: number): string {
  switch (reason) {
    case 'open-mesh':
      return t('costTools.bc3Export.reasonOpenMesh', { count });
    case 'no-geometry':
      return t('costTools.bc3Export.reasonNoGeometry', { count });
    case 'no-usable-area':
      return t('costTools.bc3Export.reasonNoUsableArea', { count });
    case 'no-usable-length':
      return t('costTools.bc3Export.reasonNoUsableLength', { count });
    case 'no-weight':
      return t('costTools.bc3Export.reasonNoWeight', { count });
    case 'non-positive':
      return t('costTools.bc3Export.reasonNonPositive', { count });
  }
}

function originText(item: QtoBudgetItemPreview): string {
  if (item.countOriginCount > 0 && item.ifcOriginCount === 0 && item.meshOriginCount === 0) {
    return t('costTools.bc3Export.originCount', { count: item.countOriginCount });
  }
  if (item.ifcOriginCount > 0 && item.meshOriginCount > 0) {
    return t('costTools.bc3Export.originMixed', {
      ifc: item.ifcOriginCount,
      mesh: item.meshOriginCount
    });
  }
  if (item.meshOriginCount > 0) {
    return t('costTools.bc3Export.originMesh', { count: item.meshOriginCount });
  }
  return t('costTools.bc3Export.originIfc', { count: item.ifcOriginCount });
}


function defaultBc3Filename(title: string): string {
  const stem = title
    .trim()
    .replace(/\.ifc$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return stem ? `${stem}.bc3` : t('costTools.bc3Export.defaultFilename');
}

/** Preview and configuration modal for exporting QTO measurements to FIEBDC-3 (`.bc3`). */
export const Bc3ExportDialog: Component<Bc3ExportDialogProps> = (props) => {
  const [title, setTitle] = createSignal(props.defaultTitle ?? '');
  const [groupBy, setGroupBy] = createSignal<QtoGroupBy>(props.defaultGroupBy);
  const [measure, setMeasure] = createSignal<QtoBudgetMeasure>('auto');
  const [charset, setCharset] = createSignal<Bc3Charset>('ANSI');
  const [showExcluded, setShowExcluded] = createSignal(true);
  const [saving, setSaving] = createSignal(false);
  const quantityText = (value: number) =>
    formatFixed(value, preview().budget.decimals.quantity, { decimalStyle: 'locale' });
  /** Letters that the chosen set does not have. The user decides before saving. */
  const [lostLetters, setLostLetters] = createSignal<string | null>(null);
  let titleRef: HTMLInputElement | undefined;
  let dialogRef!: HTMLDivElement;

  onMount(() => {
    const opener = document.activeElement;
    titleRef?.focus();
    onCleanup(() => opener instanceof HTMLElement && opener.focus());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
      if (e.key !== 'Tab') return;
      // The keyboard stays in the dialog: behind it nothing can be used.
      const stops = [...dialogRef.querySelectorAll<HTMLElement>('button, input, select, [tabindex="0"]')].filter(
        (el) => !el.hasAttribute('disabled') && el.offsetParent !== null
      );
      const end = e.shiftKey ? stops[0] : stops.at(-1);
      if (document.activeElement !== end && dialogRef.contains(document.activeElement)) return;
      e.preventDefault();
      (e.shiftKey ? stops.at(-1) : stops[0])?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const preview = createMemo(() =>
    buildBudgetFromQto(props.rows, {
      groupBy: groupBy(),
      measure: measure(),
      title: title().trim() || undefined,
      pkBinSizeM: props.pkBinSizeM,
      selectionSets: props.selectionSets,
      noPkLabel: t('qto.noPk'),
      noSetLabel: t('qto.noSelectionSet'),
      unclassifiedLabel: t('csv.unclassified')
    })
  );

  const activeReasons = createMemo(() => {
    const counts = preview().excludedByReason;
    return EXCLUSION_REASONS.filter((r) => counts[r] > 0).map((reason) => ({
      reason,
      count: counts[reason]
    }));
  });

  const handleSave = async (anyway = false) => {
    if (saving() || preview().items.length === 0) return;
    setSaving(true);
    try {
      const { preview: built, written } = exportQtoToBc3(props.rows, {
        groupBy: groupBy(),
        measure: measure(),
        title: title().trim() || undefined,
        pkBinSizeM: props.pkBinSizeM,
        selectionSets: props.selectionSets,
        noPkLabel: t('qto.noPk'),
        noSetLabel: t('qto.noSelectionSet'),
        unclassifiedLabel: t('csv.unclassified'),
        charset: charset()
      });
      const lost = written.warnings.find((w) => w.kind === 'charset');
      if (lost && !anyway) {
        setLostLetters([...new Set(lost.samples.map((s) => s.about))].join(' '));
        return;
      }
      await props.onExport({
        warnings: written.warnings,
        bytes: written.bytes,
        filename: defaultBc3Filename(title() || built.budget.header.title),
        preview: built
      });
      props.onClose();
    } finally {
      setSaving(false);
    }
  };

  // Out of the side panel: inside it, the toolbar of the 3D view is drawn over the dialog.
  return (
    <Portal>
    <div
      class={styles.backdrop}
      data-testid="bc3-export-dialog"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div
        ref={dialogRef}
        class={styles.dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bc3-export-dialog-title"
      >
        <div class={styles.header}>
          <h2 id="bc3-export-dialog-title" class={styles.title}>
            {t('costTools.bc3Export.dialogTitle')}
          </h2>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            aria-label={t('costTools.bc3Export.closeLabel')}
            onClick={() => props.onClose()}
          >
            <X size={14} />
          </button>
        </div>

        <div class={styles.body}>
          <div class={styles.controls}>
            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.bc3Export.titleLabel')}</span>
              <input
                type="text"
                class="input"
                ref={titleRef}
                data-testid="bc3-export-title"
                value={title()}
                placeholder={t('costTools.bc3Export.titlePlaceholder')}
                onInput={(e) => setTitle(e.currentTarget.value)}
              />
            </label>

            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.bc3Export.chaptersByLabel')}</span>
              <select
                class="select"
                data-testid="bc3-export-groupby"
                value={groupBy()}
                onChange={(e) => setGroupBy(e.currentTarget.value as QtoGroupBy)}
              >
                <option value="storey">{t('qto.groupStorey')}</option>
                <option value="class">{t('qto.groupClass')}</option>
                <option value="material">{t('qto.groupMaterial')}</option>
                <option value="pkBin">{t('qto.groupPkBin')}</option>
                <option value="selectionSet">{t('qto.groupSelectionSet')}</option>
              </select>
            </label>

            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.bc3Export.measureLabel')}</span>
              <select
                class="select"
                data-testid="bc3-export-measure"
                value={measure()}
                onChange={(e) => setMeasure(e.currentTarget.value as QtoBudgetMeasure)}
              >
                <option value="auto">{t('costTools.bc3Export.measureAuto')}</option>
                <option value="volume">{t('costTools.bc3Export.measureVolume')}</option>
                <option value="area">{t('costTools.bc3Export.measureArea')}</option>
                <option value="length">{t('costTools.bc3Export.measureLength')}</option>
                <option value="weight">{t('costTools.bc3Export.measureWeight')}</option>
                <option value="count">{t('costTools.bc3Export.measureCount')}</option>
              </select>
            </label>

            <label class={styles.field}>
              <span class={styles.label}>{t('costTools.bc3Export.charsetLabel')}</span>
              <select
                class="select"
                data-testid="bc3-export-charset"
                value={charset()}
                onChange={(e) => {
                  setLostLetters(null);
                  setCharset(e.currentTarget.value as Bc3Charset);
                }}
              >
                <option value="ANSI">{t('costTools.bc3Export.charsetAnsi')}</option>
                <option value="850">{t('costTools.bc3Export.charset850')}</option>
                <option value="UTF-8">{t('costTools.bc3Export.charsetUtf8')}</option>
              </select>
            </label>
          </div>

          <Show when={(props.hiddenModelsOmitted ?? 0) > 0 && props.onIncludeHiddenModels}>
            <div class={styles.hiddenBanner}>
              <span class={styles.hiddenBannerText}>
                <AlertTriangle size={13} />
                <span>
                  {t('costTools.bc3Export.hiddenModelsNotice', {
                    count: props.hiddenModelsOmitted ?? 0
                  })}
                </span>
              </span>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                disabled={props.loadingHidden}
                onClick={() => props.onIncludeHiddenModels?.()}
              >
                {props.loadingHidden
                  ? t('costTools.bc3Export.loadingHiddenBtn')
                  : t('costTools.bc3Export.includeHiddenBtn')}
              </button>
            </div>
          </Show>

          <Show when={lostLetters()}>
            {(letters) => (
              <div class={styles.hiddenBanner} role="alert" data-testid="bc3-export-letters">
                <span class={styles.hiddenBannerText}>
                  <AlertTriangle size={13} />
                  <span>{t('costTools.bc3Export.lostLetters', { letters: letters() })}</span>
                </span>
                <button
                  type="button"
                  class="btn btn-primary btn-xs"
                  onClick={() => {
                    setCharset('UTF-8');
                    setLostLetters(null);
                    void handleSave();
                  }}
                >
                  {t('costTools.bc3Export.saveUtf8')}
                </button>
                <button type="button" class="btn btn-secondary btn-xs" onClick={() => void handleSave(true)}>
                  {t('costTools.bc3Export.saveAnyway')}
                </button>
              </div>
            )}
          </Show>

          <div class={styles.summaryBar} data-testid="bc3-export-summary">
            <span class={styles.chip}>
              {t('costTools.bc3Export.summaryChapters', { count: preview().chapters.length })}
            </span>
            <span class={styles.chip}>
              {t('costTools.bc3Export.summaryItems', { count: preview().items.length })}
            </span>
            <span class={`${styles.chip} ${styles.chipOk}`}>
              {t('costTools.bc3Export.summaryIncluded', { count: preview().includedCount })}
            </span>
            <Show when={preview().excluded.length > 0}>
              <span class={`${styles.chip} ${styles.chipWarn}`}>
                <AlertTriangle size={11} />
                <span>
                  {t('costTools.bc3Export.summaryExcluded', { count: preview().excluded.length })}
                </span>
              </span>
            </Show>
          </div>

          <Show
            when={
              preview().doubtfulVolumeCount > 0 ||
              preview().missingGuidCount > 0 ||
              preview().duplicateCount > 0 ||
              preview().multiSetCount > 0
            }
          >
            <div class={styles.warnings}>
              <Show when={preview().doubtfulVolumeCount > 0}>
                <div class={styles.warningItem}>
                  <AlertTriangle size={12} />
                  <span>
                    {t('costTools.bc3Export.warningDoubtfulVolume', {
                      count: preview().doubtfulVolumeCount
                    })}
                  </span>
                </div>
              </Show>
              <Show when={preview().missingGuidCount > 0}>
                <div class={styles.warningItem}>
                  <AlertTriangle size={12} />
                  <span>
                    {t('costTools.bc3Export.warningMissingGuid', {
                      count: preview().missingGuidCount
                    })}
                  </span>
                </div>
              </Show>
              <Show when={preview().duplicateCount > 0}>
                <div class={styles.warningItem} data-testid="bc3-export-duplicates">
                  <AlertTriangle size={12} />
                  <span>{t('costTools.bc3Export.warningDuplicates', { count: preview().duplicateCount })}</span>
                </div>
              </Show>
              <Show when={preview().multiSetCount > 0}>
                <div class={styles.warningItem}>
                  <AlertTriangle size={12} />
                  <span>
                    {t('costTools.bc3Export.warningMultiSet', { count: preview().multiSetCount })}
                  </span>
                </div>
              </Show>
            </div>
          </Show>

          <div class={styles.section}>
            <div class={styles.sectionHead}>
              <span>{t('costTools.bc3Export.previewHeading')}</span>
            </div>
            <div class={styles.tableWrap}>
              <div class={styles.tableHeader}>
                <span>{t('costTools.bc3Export.colCode')}</span>
                <span>{t('costTools.bc3Export.colSummary')}</span>
                <span>{t('costTools.bc3Export.colUnit')}</span>
                <span class={styles.numCell}>{t('costTools.bc3Export.colQuantity')}</span>
                <span class={styles.numCell}>{t('costTools.bc3Export.colElements')}</span>
                <span>{t('costTools.bc3Export.colOrigin')}</span>
              </div>
              <Show
                when={preview().items.length > 0}
                fallback={<div class={styles.empty}>{t('costTools.bc3Export.noItemsEmpty')}</div>}
              >
                <div class={styles.scrollArea} data-lazy-scroll>
                  <LazyRows items={preview().items} rowPx={29}>
                    {(item) => (
                      <div class={styles.tableRow} role="listitem">
                        <span class={styles.codeCell}>{item.code}</span>
                        <span class={styles.summaryCell} title={item.summary}>
                          {item.summary}
                        </span>
                        <span>{item.unit}</span>
                        <span class={styles.numCell}>{quantityText(item.quantity)}</span>
                        <span class={styles.numCell}>{item.elementCount}</span>
                        <span class={styles.originCell}>{originText(item)}</span>
                      </div>
                    )}
                  </LazyRows>
                </div>
              </Show>
            </div>
          </div>

          <Show when={preview().excluded.length > 0}>
            <div class={styles.section} data-testid="bc3-export-excluded">
              <div class={styles.sectionHead}>
                <button
                  type="button"
                  class={styles.toggleBtn}
                  onClick={() => setShowExcluded((v) => !v)}
                >
                  <Show when={showExcluded()} fallback={<ChevronRight size={13} />}>
                    <ChevronDown size={13} />
                  </Show>
                  <span>
                    {t('costTools.bc3Export.excludedHeading', {
                      count: preview().excluded.length
                    })}
                  </span>
                </button>
              </div>
              <p class={styles.excludedNote}>{t('costTools.bc3Export.excludedNote')}</p>
              <div class={styles.reasonPills}>
                <For each={activeReasons()}>
                  {(entry) => (
                    <span class={`${styles.chip} ${styles.chipWarn}`}>
                      {reasonLabel(entry.reason, entry.count)}
                    </span>
                  )}
                </For>
              </div>
              <Show when={showExcluded()}>
                <div class={styles.tableWrap}>
                  <div class={styles.scrollArea} data-lazy-scroll>
                    <LazyRows items={preview().excluded} rowPx={27}>
                      {(elem) => (
                        <div class={styles.excludedRow} role="listitem">
                          <span class={styles.excludedName} title={elem.name}>
                            {elem.name}
                          </span>
                          <span class={styles.excludedMeta}>
                            {t('costTools.bc3Export.excludedRowMeta', {
                              ifcClass: elem.ifcClass,
                              chapter: elem.chapterLabel
                            })}
                          </span>
                        </div>
                      )}
                    </LazyRows>
                  </div>
                </div>
              </Show>
            </div>
          </Show>
        </div>

        <div class={styles.footer}>
          <button type="button" class="btn btn-secondary btn-xs" onClick={() => props.onClose()}>
            {t('costTools.bc3Export.cancelBtn')}
          </button>
          <button
            type="button"
            class="btn btn-primary btn-xs"
            data-testid="bc3-export-confirm-btn"
            disabled={saving() || preview().items.length === 0}
            onClick={() => void handleSave()}
          >
            <Download size={12} />
            <span>{t('costTools.bc3Export.exportBtn')}</span>
          </button>
        </div>
      </div>
    </div>
    </Portal>
  );
};
