import { For, Show, type Component } from 'solid-js';
import {
  decodeJpegDataUrl,
  DEFAULT_TEMPLATE_ID,
  encodeBase64,
  parseJpegInfo,
  REPORT_CUSTOM_LABEL_KEYS,
  type ReportColumnKey,
  type ReportLogo,
  type ReportTemplate
} from '../../../domain/cost/reportTemplates';
import { t, type I18nKey } from '../../i18n';
import { Download, Save, Trash2, Upload } from '../icons';
import styles from './BudgetReportDialog.module.css';

const COL_LABEL_KEY: Record<ReportColumnKey, I18nKey> = {
  code: 'costTools.reportTemplates.colCode',
  unit: 'costTools.reportTemplates.colUnit',
  description: 'costTools.reportTemplates.colDescription',
  quantity: 'costTools.reportTemplates.colQuantity',
  price: 'costTools.reportTemplates.colPrice',
  amount: 'costTools.reportTemplates.colAmount',
  share: 'costTools.reportTemplates.colShare',
  dims: 'costTools.reportTemplates.colDims',
  priceInWords: 'costTools.reportTemplates.colPriceInWords'
};

/**
 * Converts any browser-decodable image file (PNG, JPEG, WebP, SVG) into a bounded RGB JPEG data URL
 * suitable for both SVG preview and PDF `/DCTDecode` embedding.
 */
async function imageFileToReportLogo(
  file: File,
  position: 'left' | 'right'
): Promise<ReportLogo | null> {
  const rawBytes = new Uint8Array(await file.arrayBuffer());
  // Fast path: already a valid, reasonably sized JPEG
  const directJpeg = parseJpegInfo(rawBytes);
  if (directJpeg && rawBytes.length <= 180 * 1024 && directJpeg.width <= 600 && directJpeg.height <= 300) {
    const dataUrl = `data:image/jpeg;base64,${encodeBase64(rawBytes)}`;
    if (decodeJpegDataUrl(dataUrl)) {
      return { dataUrl, width: directJpeg.width, height: directJpeg.height, position };
    }
  }

  // Normalize PNG/WebP/SVG or large JPEG via an offscreen canvas on white background
  const blobUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('decode failed'));
      el.src = blobUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW <= 0 || natH <= 0) return null;
    const maxW = 420;
    const maxH = 180;
    const scale = Math.min(1, maxW / natW, maxH / natH);
    const w = Math.max(1, Math.round(natW * scale));
    const h = Math.max(1, Math.round(natH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
    const parsed = decodeJpegDataUrl(dataUrl);
    if (!parsed) return null;
    return { dataUrl, width: parsed.width, height: parsed.height, position };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

export interface ReportTemplateEditorProps {
  template: ReportTemplate;
  isSaved: boolean;
  disabled: boolean;
  onChange: (next: ReportTemplate) => void;
  onSave: () => void;
  onSaveAsNew: () => void;
  onDelete: () => void;
  onReset: () => void;
  onExportJson: () => void;
  onImportJson: (text: string) => void;
  onLogoError: () => void;
}

/** Sidebar editor for customizing, saving, and sharing PDF report templates (A6). */
export const ReportTemplateEditor: Component<ReportTemplateEditorProps> = (props) => {
  let logoFileRef!: HTMLInputElement;
  let jsonFileRef!: HTMLInputElement;

  const tpl = () => props.template;
  const patch = (next: Partial<ReportTemplate>) => props.onChange({ ...tpl(), ...next });
  const patchHeader = (next: Partial<ReportTemplate['header']>) =>
    patch({ header: { ...tpl().header, ...next } });
  const patchFooter = (next: Partial<ReportTemplate['footer']>) =>
    patch({ footer: { ...tpl().footer, ...next } });
  const patchCols = (next: Partial<ReportTemplate['columns']>) =>
    patch({ columns: { ...tpl().columns, ...next } });
  const patchTexts = (next: Partial<ReportTemplate['texts']>) =>
    patch({ texts: { ...tpl().texts, ...next } });
  const setColLabel = (key: ReportColumnKey, value: string) => {
    const next = { ...tpl().columnLabels };
    if (value.trim()) next[key] = value;
    else delete next[key];
    patch({ columnLabels: next });
  };

  const handleLogoFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const pos = tpl().logo?.position ?? 'left';
    const logo = await imageFileToReportLogo(file, pos);
    if (!logo) {
      props.onLogoError();
      return;
    }
    patch({ logo });
  };

  const handleJsonFile = async (input: HTMLInputElement) => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const text = await file.text();
    props.onImportJson(text);
  };

  return (
    <div class={styles.tplEditor} data-testid="report-template-editor">
      <input
        ref={logoFileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        hidden
        data-testid="report-logo-file"
        onChange={(e) => void handleLogoFile(e.currentTarget)}
      />
      <input
        ref={jsonFileRef}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="report-template-import-file"
        onChange={(e) => void handleJsonFile(e.currentTarget)}
      />

      <label class={styles.field}>
        <span class={styles.label}>{t('costTools.reportTemplates.nameLabel')}</span>
        <input
          type="text"
          class="input"
          data-testid="report-template-name"
          placeholder={t('costTools.reportTemplates.namePlaceholder')}
          value={tpl().name}
          disabled={props.disabled}
          onInput={(e) => patch({ name: e.currentTarget.value })}
        />
      </label>

      <div class={styles.tplActions}>
        <button
          type="button"
          class="btn btn-primary btn-xs"
          data-testid="report-template-save"
          disabled={props.disabled}
          onClick={() => props.onSave()}
        >
          <Save size={12} />
          <span>{t('costTools.reportTemplates.saveBtn')}</span>
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          data-testid="report-template-save-as"
          disabled={props.disabled}
          onClick={() => props.onSaveAsNew()}
        >
          <span>{t('costTools.reportTemplates.saveAsBtn')}</span>
        </button>
        <Show when={props.isSaved && tpl().id !== DEFAULT_TEMPLATE_ID}>
          <button
            type="button"
            class="btn btn-ghost btn-xs"
            data-testid="report-template-delete"
            title={t('costTools.reportTemplates.deleteBtn')}
            aria-label={t('costTools.reportTemplates.deleteBtn')}
            disabled={props.disabled}
            onClick={() => props.onDelete()}
          >
            <Trash2 size={12} />
          </button>
        </Show>
        <button
          type="button"
          class="btn btn-ghost btn-xs"
          data-testid="report-template-reset"
          disabled={props.disabled}
          onClick={() => props.onReset()}
        >
          {t('costTools.reportTemplates.resetBtn')}
        </button>
      </div>

      <div class={styles.tplActions}>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          data-testid="report-template-export"
          disabled={props.disabled}
          onClick={() => props.onExportJson()}
        >
          <Download size={12} />
          <span>{t('costTools.reportTemplates.exportJsonBtn')}</span>
        </button>
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          data-testid="report-template-import"
          disabled={props.disabled}
          onClick={() => jsonFileRef.click()}
        >
          <Upload size={12} />
          <span>{t('costTools.reportTemplates.importJsonBtn')}</span>
        </button>
      </div>

      {/* Logo section */}
      <div class={styles.tplSection}>
        <span class={styles.sectionLabel}>{t('costTools.reportTemplates.logoHeading')}</span>
        <div class={styles.tplActions}>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="report-logo-upload"
            disabled={props.disabled}
            onClick={() => logoFileRef.click()}
          >
            <Upload size={12} />
            <span>{t('costTools.reportTemplates.logoUploadBtn')}</span>
          </button>
          <Show when={tpl().logo}>
            <select
              class="select"
              aria-label={t('costTools.reportTemplates.logoPositionLabel')}
              data-testid="report-logo-position"
              value={tpl().logo!.position}
              disabled={props.disabled}
              onChange={(e) =>
                patch({
                  logo: { ...tpl().logo!, position: e.currentTarget.value as 'left' | 'right' }
                })
              }
            >
              <option value="left">{t('costTools.reportTemplates.logoPosLeft')}</option>
              <option value="right">{t('costTools.reportTemplates.logoPosRight')}</option>
            </select>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              data-testid="report-logo-remove"
              disabled={props.disabled}
              onClick={() => patch({ logo: null })}
            >
              {t('costTools.reportTemplates.logoRemoveBtn')}
            </button>
          </Show>
        </div>
        <Show when={tpl().logo}>
          {(logo) => (
            <img
              class={styles.logoThumb}
              src={logo().dataUrl}
              alt={t('costTools.reportTemplates.logoHeading')}
              data-testid="report-logo-thumb"
            />
          )}
        </Show>
      </div>

      {/* Header & color */}
      <div class={styles.tplSection}>
        <span class={styles.sectionLabel}>{t('costTools.reportTemplates.headerHeading')}</span>
        <div class={styles.colorRow}>
          <span class={styles.label}>{t('costTools.reportTemplates.accentLabel')}</span>
          <input
            type="color"
            class={styles.colorInput}
            aria-label={t('costTools.reportTemplates.accentLabel')}
            data-testid="report-accent-color"
            value={tpl().accentColor}
            disabled={props.disabled}
            onInput={(e) => patch({ accentColor: e.currentTarget.value })}
          />
        </div>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.subtitleLabel')}</span>
          <input
            type="text"
            class="input"
            data-testid="report-header-subtitle"
            placeholder={t('costTools.reportTemplates.subtitlePlaceholder')}
            value={tpl().header.subtitle}
            disabled={props.disabled}
            onInput={(e) => patchHeader({ subtitle: e.currentTarget.value })}
          />
        </label>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.rightNoteLabel')}</span>
          <input
            type="text"
            class="input"
            data-testid="report-header-right"
            placeholder={t('costTools.reportTemplates.rightNotePlaceholder')}
            value={tpl().header.rightNote}
            disabled={props.disabled}
            onInput={(e) => patchHeader({ rightNote: e.currentTarget.value })}
          />
        </label>
        <label class={styles.checkRow}>
          <input
            type="checkbox"
            checked={tpl().header.showAuthor}
            disabled={props.disabled}
            onChange={(e) => patchHeader({ showAuthor: e.currentTarget.checked })}
          />
          <span>{t('costTools.reportTemplates.showAuthor')}</span>
        </label>
        <label class={styles.checkRow}>
          <input
            type="checkbox"
            checked={tpl().header.showDate}
            disabled={props.disabled}
            onChange={(e) => patchHeader({ showDate: e.currentTarget.checked })}
          />
          <span>{t('costTools.reportTemplates.showDate')}</span>
        </label>
        <label class={styles.checkRow}>
          <input
            type="checkbox"
            checked={tpl().header.showPageNumbers}
            disabled={props.disabled}
            onChange={(e) => patchHeader({ showPageNumbers: e.currentTarget.checked })}
          />
          <span>{t('costTools.reportTemplates.showPageNumbers')}</span>
        </label>
      </div>

      {/* Footer */}
      <div class={styles.tplSection}>
        <span class={styles.sectionLabel}>{t('costTools.reportTemplates.footerHeading')}</span>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.footerLeftLabel')}</span>
          <input
            type="text"
            class="input"
            data-testid="report-footer-left"
            placeholder={t('costTools.reportTemplates.footerLeftPlaceholder')}
            value={tpl().footer.left}
            disabled={props.disabled}
            onInput={(e) => patchFooter({ left: e.currentTarget.value })}
          />
        </label>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.footerRightLabel')}</span>
          <input
            type="text"
            class="input"
            data-testid="report-footer-right"
            placeholder={t('costTools.reportTemplates.footerRightPlaceholder')}
            value={tpl().footer.right}
            disabled={props.disabled}
            onInput={(e) => patchFooter({ right: e.currentTarget.value })}
          />
        </label>
        <span class={styles.hintText}>{t('costTools.reportTemplates.footerHint')}</span>
      </div>

      {/* Columns & custom labels */}
      <div class={styles.tplSection}>
        <span class={styles.sectionLabel}>{t('costTools.reportTemplates.columnsHeading')}</span>
        <div class={styles.checksGrid}>
          {(
            [
              ['showCode', 'costTools.reportTemplates.colCode'],
              ['showUnit', 'costTools.reportTemplates.colUnit'],
              ['showQuantity', 'costTools.reportTemplates.colQuantity'],
              ['showPrice', 'costTools.reportTemplates.colPrice'],
              ['showAmount', 'costTools.reportTemplates.colAmount'],
              ['showShare', 'costTools.reportTemplates.colShare'],
              ['showDims', 'costTools.reportTemplates.colDims'],
              ['showPriceInWords', 'costTools.reportTemplates.colPriceInWords']
            ] as const
          ).map(([colKey, labelKey]) => (
            <label class={styles.checkRow}>
              <input
                type="checkbox"
                data-testid={`report-col-${colKey}`}
                checked={tpl().columns[colKey]}
                disabled={props.disabled}
                onChange={(e) => patchCols({ [colKey]: e.currentTarget.checked })}
              />
              <span>{t(labelKey)}</span>
            </label>
          ))}
        </div>

        <span class={styles.label}>{t('costTools.reportTemplates.customLabelsHeading')}</span>
        <div class={styles.row2}>
          <For each={REPORT_CUSTOM_LABEL_KEYS}>
            {(key) => (
              <input
                type="text"
                class="input"
                aria-label={t(COL_LABEL_KEY[key])}
                placeholder={t(COL_LABEL_KEY[key])}
                data-testid={`report-col-label-${key}`}
                value={tpl().columnLabels[key] ?? ''}
                disabled={props.disabled}
                onInput={(e) => setColLabel(key, e.currentTarget.value)}
              />
            )}
          </For>
        </div>
      </div>

      {/* Custom texts */}
      <div class={styles.tplSection}>
        <span class={styles.sectionLabel}>{t('costTools.reportTemplates.textsHeading')}</span>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.titleOverrideLabel')}</span>
          <input
            type="text"
            class="input"
            data-testid="report-text-title"
            placeholder={t('costTools.reportTemplates.titleOverridePlaceholder')}
            value={tpl().texts.titleOverride}
            disabled={props.disabled}
            onInput={(e) => patchTexts({ titleOverride: e.currentTarget.value })}
          />
        </label>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.introLabel')}</span>
          <textarea
            class={`input ${styles.textarea}`}
            rows={2}
            data-testid="report-text-intro"
            placeholder={t('costTools.reportTemplates.introPlaceholder')}
            value={tpl().texts.introText}
            disabled={props.disabled}
            onInput={(e) => patchTexts({ introText: e.currentTarget.value })}
          />
        </label>
        <label class={styles.field}>
          <span class={styles.label}>{t('costTools.reportTemplates.closingLabel')}</span>
          <textarea
            class={`input ${styles.textarea}`}
            rows={2}
            data-testid="report-text-closing"
            placeholder={t('costTools.reportTemplates.closingPlaceholder')}
            value={tpl().texts.closingText}
            disabled={props.disabled}
            onInput={(e) => patchTexts({ closingText: e.currentTarget.value })}
          />
        </label>
        <div class={styles.row2}>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.reportTemplates.sigLeftLabel')}</span>
            <input
              type="text"
              class="input"
              data-testid="report-sig-left"
              placeholder={t('costTools.reportTemplates.sigLeftPlaceholder')}
              value={tpl().texts.signatureLeft}
              disabled={props.disabled}
              onInput={(e) => patchTexts({ signatureLeft: e.currentTarget.value })}
            />
          </label>
          <label class={styles.field}>
            <span class={styles.label}>{t('costTools.reportTemplates.sigRightLabel')}</span>
            <input
              type="text"
              class="input"
              data-testid="report-sig-right"
              placeholder={t('costTools.reportTemplates.sigRightPlaceholder')}
              value={tpl().texts.signatureRight}
              disabled={props.disabled}
              onInput={(e) => patchTexts({ signatureRight: e.currentTarget.value })}
            />
          </label>
        </div>
      </div>
    </div>
  );
};
