import { createEffect, createMemo, createSignal, For, onCleanup, onMount, Show, type Component } from 'solid-js';
import { withRows, type ExtraRow } from '../../../domain/cost/budgetExtras';
import {
  addAttachmentRows,
  attachmentFileOf,
  attachmentsOf,
  matchBc3Attachments,
  MAX_ATTACHMENT_BYTES,
  removeAttachmentRows,
  updateAttachmentRows,
  type ItemAttachment
} from '../../../domain/cost/itemAttachments';
import type { ReadBudget } from '../../../domain/cost/readBudget';
import type { BudgetItem } from '../../../domain/cost/types';
import type { SaveFileOptions } from '../../../domain/files/FilePort';
import { WebFilePort } from '../../../infrastructure/files/WebFilePort';
import { t } from '../../i18n';
import { AlertTriangle, Download, ExternalLink, FileText, Trash2, Upload, X } from '../icons';
import type { BudgetPanelStore } from './budgetBridge';
import { keepFocusInside } from './keepFocusInside';
import styles from './ItemAttachmentsTab.module.css';

const fallbackFilePort = new WebFilePort();

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export interface ItemAttachmentsTabProps {
  store: BudgetPanelStore;
  read: ReadBudget;
  item: BudgetItem;
  onSaveFile?: (options: SaveFileOptions) => Promise<boolean>;
}

/**
 * Manages images and files attached to a budget concept (`Budget.extras.attachments` + `files`),
 * plus external BC3 `~G` / `~F` file references with 1-click linking from disk (A7).
 */
export const ItemAttachmentsTab: Component<ItemAttachmentsTabProps> = (props) => {
  let fileInputRef!: HTMLInputElement;
  let linkInputRef!: HTMLInputElement;
  const [linkTargetRef, setLinkTargetRef] = createSignal<string | null>(null);
  const [dragging, setDragging] = createSignal(false);
  const [notice, setNotice] = createSignal<{ text: string; failed: boolean } | null>(null);
  const [lightbox, setLightbox] = createSignal<{ name: string; url: string } | null>(null);

  const conceptKey = () => props.item.concept;
  const list = createMemo(() => attachmentsOf(props.read.budget, conceptKey()));
  const bc3Matches = createMemo(() => matchBc3Attachments(props.read.budget, conceptKey()));

  // Manage object URLs for image thumbnails and revoke them cleanly on change/unmount
  const pictures = createMemo(
    () => list().flatMap((att) => (att.kind === 'image' ? [{ id: att.id, data: attachmentFileOf(props.read.budget, att.fileKey)?.data }] : [])),
    [],
    { equals: (a, b) => a.length === b.length && a.every((x, i) => x.id === b[i].id && x.data === b[i].data) }
  );
  const [thumbUrls, setThumbUrls] = createSignal<Record<string, string>>({});
  createEffect(() => {
    const urls = Object.fromEntries(pictures().flatMap(({ id, data }) => (data ? [[id, URL.createObjectURL(data)]] : [])));
    setThumbUrls(urls);
    onCleanup(() => Object.values(urls).forEach((url) => URL.revokeObjectURL(url)));
  });

  const attachFiles = async (files: readonly File[], bc3Ref?: string) => {
    if (files.length === 0) return;
    setNotice(null);
    // Reading takes a while, and another item may be chosen meanwhile.
    const key = conceptKey();
    const read = await Promise.all(
      files.map(async (file) => ({
        name: file.name,
        // One that is too large is not read: its size is enough to say so.
        blob: file.size > MAX_ATTACHMENT_BYTES ? file : new Blob([await file.arrayBuffer()], { type: file.type || 'application/octet-stream' })
      }))
    ).catch(() => null);
    if (!read) return void setNotice({ text: t('costTools.attachments.saveFailed'), failed: true });

    const rows: ExtraRow[] = [];
    let extras = props.read.budget.extras;
    let added = 0;
    for (const { name, blob } of read) {
      const res = addAttachmentRows({ extras }, key, { name, blob, includeInReport: true, bc3Ref });
      if (!res.ok) {
        setNotice({
          text: t(res.reason === 'tooLarge' ? 'costTools.attachments.tooLargeError' : 'costTools.attachments.emptyFileError', { name }),
          failed: true
        });
        continue;
      }
      rows.push(...res.rows);
      extras = withRows(extras, res.rows);
      added++;
    }

    if (rows.length > 0) {
      const refusal = props.store.edit({ do: 'extras', rows });
      if (refusal) {
        setNotice({ text: t('costTools.attachments.saveFailed'), failed: true });
      } else if (added === read.length) {
        setNotice({ text: t('costTools.attachments.addedNotice', { count: added }), failed: false });
      }
    }
  };

  const handleCaptionChange = (att: ItemAttachment, caption: string) => {
    const rows = updateAttachmentRows(props.read.budget, conceptKey(), att.id, { caption });
    if (rows.length > 0) props.store.edit({ do: 'extras', rows });
  };

  const handleToggleReport = (att: ItemAttachment, includeInReport: boolean) => {
    const rows = updateAttachmentRows(props.read.budget, conceptKey(), att.id, { includeInReport });
    if (rows.length > 0) props.store.edit({ do: 'extras', rows });
  };

  const handleRemove = (att: ItemAttachment) => {
    const rows = removeAttachmentRows(props.read.budget, conceptKey(), att.id);
    if (rows.length > 0) {
      props.store.edit({ do: 'extras', rows });
      setNotice({ text: t('costTools.attachments.removedNotice', { name: att.name }), failed: false });
    }
  };

  const handleDownload = async (att: ItemAttachment) => {
    const fileEntry = attachmentFileOf(props.read.budget, att.fileKey);
    if (!fileEntry) return;
    const bytes = new Uint8Array(await fileEntry.data.arrayBuffer());
    const ext = att.name.includes('.') ? att.name.split('.').pop()!.toLowerCase() : undefined;
    const saveFile = props.onSaveFile ?? ((opts: SaveFileOptions) => fallbackFilePort.saveFile(opts));
    await saveFile({
      defaultName: att.name,
      content: bytes,
      mimeType: att.mimeType || 'application/octet-stream',
      filterName: att.name,
      extensions: ext ? [ext] : []
    });
  };

  return (
    <div class={styles.wrap} data-testid="item-attachments-tab">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        data-testid="attachment-file-input"
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          void attachFiles(picked);
        }}
      />
      <input
        ref={linkInputRef}
        type="file"
        hidden
        data-testid="attachment-link-input"
        onChange={(e) => {
          const picked = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = '';
          const refName = linkTargetRef();
          setLinkTargetRef(null);
          if (picked.length > 0) void attachFiles([picked[0]], refName ?? undefined);
        }}
      />

      <div
        class={`${styles.dropZone} ${dragging() ? styles.dropActive : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const dropped = Array.from(e.dataTransfer?.files ?? []);
          void attachFiles(dropped);
        }}
      >
        <button
          type="button"
          class="btn btn-secondary btn-xs"
          data-testid="attachment-add-btn"
          onClick={() => fileInputRef.click()}
        >
          <Upload size={12} />
          <span>{t('costTools.attachments.addBtn')}</span>
        </button>
        <p class={styles.hint}>{t('costTools.attachments.dropHint')}</p>
      </div>

      <Show when={notice()}>
        {(n) => (
          <div
            class={`${styles.notice} ${n().failed ? styles.noticeError : ''}`}
            role={n().failed ? 'alert' : 'status'}
            data-testid="attachment-notice"
          >
            <Show when={n().failed}>
              <AlertTriangle size={12} />
            </Show>
            <span>{n().text}</span>
            <button
              type="button"
              class={styles.iconBtn}
              aria-label={t('common.close')}
              onClick={() => setNotice(null)}
            >
              <X size={12} />
            </button>
          </div>
        )}
      </Show>

      <Show
        when={list().length > 0}
        fallback={<p class={styles.empty}>{t('costTools.attachments.empty')}</p>}
      >
        <div class={styles.list} data-testid="attachment-list">
          <For each={list().map((a) => a.id)}>
            {(id) => {
              const found = list().find((a) => a.id === id)!;
              const att = createMemo((last: ItemAttachment) => list().find((a) => a.id === id) ?? last, found);
              const url = () => thumbUrls()[id];
              return (
                <div class={styles.card} data-testid={`attachment-row-${att().id}`} data-kind={att().kind}>
                  <button
                    type="button"
                    class={styles.thumbBtn}
                    title={att().kind === 'image' ? t('costTools.attachments.previewTitle', { name: att().name }) : att().name}
                    disabled={att().kind !== 'image' || !url()}
                    onClick={() => {
                      const u = url();
                      if (att().kind === 'image' && u) setLightbox({ name: att().name, url: u });
                    }}
                  >
                    <Show when={att().kind === 'image' && url()} fallback={<FileText size={20} />}>
                      {(u) => <img class={styles.thumbImg} src={u()} alt={att().caption || att().name} />}
                    </Show>
                  </button>
                  <div class={styles.cardBody}>
                    <div class={styles.cardTop}>
                      <span class={styles.fileName} title={att().name}>
                        {att().name}
                      </span>
                      <span class={styles.sizeTag}>{formatSize(att().size)}</span>
                    </div>
                    <input
                      type="text"
                      class={`input ${styles.captionInput}`}
                      placeholder={t('costTools.attachments.captionPlaceholder')}
                      aria-label={t('costTools.attachments.captionPlaceholder')}
                      data-testid={`attachment-caption-${att().id}`}
                      value={att().caption ?? ''}
                      onChange={(e) => handleCaptionChange(att(), e.currentTarget.value)}
                    />
                    <div class={styles.cardFoot}>
                      <label class={styles.checkLabel}>
                        <input
                          type="checkbox"
                          checked={att().includeInReport}
                          data-testid={`attachment-in-report-${att().id}`}
                          onChange={(e) => handleToggleReport(att(), e.currentTarget.checked)}
                        />
                        <span>{t('costTools.attachments.inReportLabel')}</span>
                      </label>
                      <div class={styles.cardActions}>
                        <button
                          type="button"
                          class={styles.iconBtn}
                          title={t('costTools.attachments.downloadBtn')}
                          aria-label={t('costTools.attachments.downloadBtn')}
                          data-testid={`attachment-download-${att().id}`}
                          onClick={() => void handleDownload(att())}
                        >
                          <Download size={12} />
                        </button>
                        <button
                          type="button"
                          class={styles.iconBtn}
                          title={t('costTools.attachments.removeBtn')}
                          aria-label={t('costTools.attachments.removeBtn')}
                          data-testid={`attachment-remove-${att().id}`}
                          onClick={() => handleRemove(att())}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={bc3Matches().length > 0}>
        <div class={styles.bc3Section} data-testid="attachment-bc3-refs">
          <span class={styles.sectionHeading}>{t('costTools.attachments.bc3RefsHeading')}</span>
          <For each={bc3Matches()}>
            {(m) => (
              <div class={styles.bc3Row} data-testid="attachment-bc3-ref-row" data-linked={m.linked ? 'true' : 'false'}>
                <span class={styles.bc3Name} title={m.ref.description ? `${m.ref.fileName} — ${m.ref.description}` : m.ref.fileName}>
                  {m.ref.fileName}
                </span>
                <Show
                  when={m.linked}
                  fallback={
                    <>
                      <span class={styles.statusMissing}>{t('costTools.attachments.bc3RefMissing')}</span>
                      <button
                        type="button"
                        class="btn btn-secondary btn-xs"
                        data-testid="attachment-bc3-link-btn"
                        onClick={() => {
                          setLinkTargetRef(m.ref.fileName);
                          linkInputRef.click();
                        }}
                      >
                        {t('costTools.attachments.bc3RefAttachBtn')}
                      </button>
                    </>
                  }
                >
                  <span class={styles.statusLinked}>{t('costTools.attachments.bc3RefLinked')}</span>
                </Show>
                <Show when={m.ref.url}>
                  {(href) => (
                    <a
                      href={href()}
                      target="_blank"
                      rel="noopener noreferrer"
                      class={styles.iconBtn}
                      title={t('costTools.attachments.bc3RefOpenUrl')}
                      aria-label={t('costTools.attachments.bc3RefOpenUrl')}
                    >
                      <ExternalLink size={12} />
                    </a>
                  )}
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>

      <p class={styles.hint}>{t('costTools.attachments.bc3Notice')}</p>

      <Show when={lightbox()}>
        {(img) => <ImageLightbox name={img().name} url={img().url} onClose={() => setLightbox(null)} />}
      </Show>
    </div>
  );
};

const ImageLightbox: Component<{ name: string; url: string; onClose: () => void }> = (props) => {
  let boxRef!: HTMLDivElement;
  onMount(() => {
    const prev = document.activeElement;
    onCleanup(() => prev instanceof HTMLElement && prev.isConnected && prev.focus({ preventScroll: true }));
    boxRef.focus();
  });
  return (
    <div
      class={styles.lightboxBackdrop}
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          props.onClose();
        } else if (e.key === 'Tab') {
          keepFocusInside(e, boxRef);
        }
      }}
    >
      <div
        ref={boxRef}
        class={styles.lightbox}
        role="dialog"
        aria-modal="true"
        aria-label={t('costTools.attachments.previewTitle', { name: props.name })}
        tabIndex={-1}
        data-testid="attachment-lightbox"
      >
        <div class={styles.lightboxHead}>
          <strong>{props.name}</strong>
          <button type="button" class={styles.iconBtn} aria-label={t('common.close')} onClick={() => props.onClose()}>
            <X size={14} />
          </button>
        </div>
        <img class={styles.lightboxImg} src={props.url} alt={props.name} />
      </div>
    </div>
  );
};
