import { createEffect, createMemo, createSignal, For, Show, type Component } from 'solid-js';
import {
  AlertTriangle,
  Camera,
  Download,
  Eye,
  MessageSquare,
  Plus,
  Trash2,
  Upload
} from './icons';
import {
  newGuid,
  readBcf,
  writeBcf,
  type BcfComment,
  type BcfProject,
  type BcfTopic,
  type BcfViewpoint
} from '../viewer/bcf';
import {
  BCF_DEFAULT_PRIORITIES,
  BCF_DEFAULT_STATUSES,
  BCF_DEFAULT_TYPES,
  bcfStore
} from '../stores/bcfStore';
import { useStore } from '../stores/useStore';
import type { FilePort } from '../../domain/files/FilePort';
import { t } from '../i18n';

const DEFAULT_TYPES = [...BCF_DEFAULT_TYPES];
const DEFAULT_STATUSES = [...BCF_DEFAULT_STATUSES];
const DEFAULT_PRIORITIES = [...BCF_DEFAULT_PRIORITIES];

const STATUS_KEYS: Record<string, 'bcf.statusOpen' | 'bcf.statusInProgress' | 'bcf.statusResolved' | 'bcf.statusClosed'> = {
  Open: 'bcf.statusOpen',
  InProgress: 'bcf.statusInProgress',
  Resolved: 'bcf.statusResolved',
  Closed: 'bcf.statusClosed'
};

const PRIORITY_KEYS: Record<string, 'bcf.priorityHigh' | 'bcf.priorityNormal' | 'bcf.priorityLow'> = {
  High: 'bcf.priorityHigh',
  Normal: 'bcf.priorityNormal',
  Low: 'bcf.priorityLow'
};

const getStatusLabel = (status: string): string => {
  const key = STATUS_KEYS[status];
  return key ? t(key) : status;
};

const getPriorityLabel = (priority: string): string => {
  const key = PRIORITY_KEYS[priority];
  return key ? t(key) : priority;
};

function snapshotToDataUrl(snapshot: { bytes: Uint8Array; format: 'png' | 'jpg' }): string {
  let binary = '';
  const bytes = snapshot.bytes;
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  const mime = snapshot.format === 'jpg' ? 'image/jpeg' : 'image/png';
  return `data:${mime};base64,${btoa(binary)}`;
}

export interface BcfPanelProps {
  filePort: FilePort;
  onCaptureViewpoint: (index: number) => Promise<BcfViewpoint | null>;
  onApplyViewpoint: (viewpoint: BcfViewpoint) => Promise<void>;
  pendingTopic?: { seq: number; topic: BcfTopic } | null;
}

export const BcfPanel: Component<BcfPanelProps> = (props) => {
  let fileInputRef: HTMLInputElement | undefined;
  let lastPendingSeq = 0;
  const bcfState = useStore(bcfStore);
  const project = () => bcfState().project;
  const activeTopicGuid = () => bcfState().activeTopicGuid;
  const setProject = (next: BcfProject | ((prev: BcfProject) => BcfProject)) => {
    if (typeof next === 'function') {
      bcfStore.updateProject(next);
    } else {
      bcfStore.setProject(next);
    }
  };
  const setActiveTopicGuid = (guid: string | null) => bcfStore.setActiveTopicGuid(guid);
  const [errorText, setErrorText] = createSignal<string | null>(null);
  const [isBusy, setIsBusy] = createSignal<boolean>(false);

  // New topic form state
  const [newTitle, setNewTitle] = createSignal<string>('');
  const [newType, setNewType] = createSignal<string>('Issue');
  const [newStatus, setNewStatus] = createSignal<string>('Open');
  const [newPriority, setNewPriority] = createSignal<string>('Normal');
  const [newAuthor, setNewAuthor] = createSignal<string>('guBIM');
  const [newDescription, setNewDescription] = createSignal<string>('');

  // New comment form state
  const [commentText, setCommentText] = createSignal<string>('');
  const [commentViewpointGuid, setCommentViewpointGuid] = createSignal<string>('');

  const activeTopic = createMemo(
    () => project().topics.find((topic) => topic.guid === activeTopicGuid()) ?? project().topics[0] ?? null
  );

  createEffect(() => {
    const cur = activeTopic();
    const guid = activeTopicGuid();
    if (cur && cur.guid !== guid) {
      setActiveTopicGuid(cur.guid);
    } else if (!cur && guid !== null) {
      setActiveTopicGuid(null);
    }
  });

  createEffect(() => {
    const pending = props.pendingTopic;
    if (!pending || pending.seq === lastPendingSeq) return;
    lastPendingSeq = pending.seq;
    const incoming = pending.topic;
    setProject((prev) => ({
      ...prev,
      extensions: {
        ...prev.extensions,
        topicTypes: prev.extensions.topicTypes.includes(incoming.topicType)
          ? prev.extensions.topicTypes
          : [...prev.extensions.topicTypes, incoming.topicType]
      },
      topics: [
        ...prev.topics,
        { ...incoming, index: incoming.index ?? prev.topics.length + 1 }
      ]
    }));
    setActiveTopicGuid(incoming.guid);
    setErrorText(null);
  });

  const topicTypes = createMemo(() => [...new Set([...DEFAULT_TYPES, ...project().extensions.topicTypes])]);
  const topicStatuses = createMemo(() => [...new Set([...DEFAULT_STATUSES, ...project().extensions.topicStatuses])]);
  const priorities = createMemo(() => [...new Set([...DEFAULT_PRIORITIES, ...project().extensions.priorities])]);

  const handleImportFile = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setIsBusy(true);
    setErrorText(null);
    try {
      const buffer = await file.arrayBuffer();
      const imported = await readBcf(new Uint8Array(buffer));
      setProject(imported);
      setActiveTopicGuid(imported.topics[0]?.guid ?? null);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : t('bcf.readError'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleExportBcf = async () => {
    const curProject = project();
    if (curProject.topics.length === 0) return;
    setIsBusy(true);
    setErrorText(null);
    try {
      const bytes = await writeBcf(curProject);
      const filename = t('bcf.exportFilename');
      if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_last_bcf__ = {
          filename,
          bytes,
          topicCount: curProject.topics.length
        };
      }
      await props.filePort.saveFile({
        defaultName: filename,
        content: bytes,
        mimeType: 'application/octet-stream',
        filterName: 'BCF 3.0',
        extensions: ['bcf']
      });
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : t('bcf.exportError'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleAddTopic = () => {
    const curProject = project();
    const trimmedTitle =
      newTitle().trim() || t('bcf.defaultTopicTitle', { index: curProject.topics.length + 1 });
    const trimmedAuthor = newAuthor().trim() || 'guBIM';
    const trimmedDesc = newDescription().trim();
    const nowIso = new Date().toISOString();
    const guid = newGuid();

    const topic: BcfTopic = {
      guid,
      topicType: newType(),
      topicStatus: newStatus(),
      referenceLinks: [],
      title: trimmedTitle,
      priority: newPriority(),
      index: curProject.topics.length + 1,
      labels: [],
      creationDate: nowIso,
      creationAuthor: trimmedAuthor,
      description: trimmedDesc.length > 0 ? trimmedDesc : undefined,
      documentReferences: [],
      relatedTopics: [],
      comments: [],
      viewpoints: [],
      files: []
    };

    setProject((prev) => ({
      ...prev,
      topics: [...prev.topics, topic]
    }));
    setActiveTopicGuid(guid);
    setNewTitle('');
    setNewDescription('');
    setErrorText(null);
  };

  const handleUpdateTopicStatus = (guid: string, nextStatus: string) => {
    const nowIso = new Date().toISOString();
    setProject((prev) => ({
      ...prev,
      topics: prev.topics.map((topic) =>
        topic.guid === guid ? { ...topic, topicStatus: nextStatus, modifiedDate: nowIso } : topic
      )
    }));
  };

  const handleDeleteTopic = (guid: string) => {
    setProject((prev) => ({
      ...prev,
      topics: prev.topics.filter((topic) => topic.guid !== guid)
    }));
  };

  const handleCaptureViewpoint = async () => {
    const cur = activeTopic();
    if (!cur) return;
    setIsBusy(true);
    setErrorText(null);
    try {
      const nextIndex = cur.viewpoints.length + 1;
      const vp = await props.onCaptureViewpoint(nextIndex);
      if (!vp) return;
      setProject((prev) => ({
        ...prev,
        topics: prev.topics.map((topic) =>
          topic.guid === cur.guid ? { ...topic, viewpoints: [...topic.viewpoints, vp] } : topic
        )
      }));
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : t('bcf.captureViewpointError'));
    } finally {
      setIsBusy(false);
    }
  };

  const handleDeleteViewpoint = (topicGuid: string, vpGuid: string) => {
    setProject((prev) => ({
      ...prev,
      topics: prev.topics.map((topic) =>
        topic.guid === topicGuid
          ? {
              ...topic,
              viewpoints: topic.viewpoints.filter((v) => v.guid !== vpGuid),
              comments: topic.comments.map((c) =>
                c.viewpointGuid === vpGuid ? { ...c, viewpointGuid: undefined } : c
              )
            }
          : topic
      )
    }));
    setCommentViewpointGuid((prev) => (prev === vpGuid ? '' : prev));
  };

  const handleAddComment = () => {
    const cur = activeTopic();
    if (!cur) return;
    const text = commentText().trim();
    if (!text) return;
    const author = newAuthor().trim() || 'guBIM';
    const newComment: BcfComment = {
      guid: newGuid(),
      date: new Date().toISOString(),
      author,
      comment: text,
      viewpointGuid: commentViewpointGuid() || undefined
    };
    setProject((prev) => ({
      ...prev,
      topics: prev.topics.map((topic) =>
        topic.guid === cur.guid ? { ...topic, comments: [...topic.comments, newComment] } : topic
      )
    }));
    setCommentText('');
  };

  return (
    <div class="bcf-panel" style={{ display: 'flex', 'flex-direction': 'column', gap: '10px' }}>
      <input
        ref={fileInputRef}
        class="bcf-file-input"
        type="file"
        accept=".bcf,.bcfzip,.zip"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportFile(e)}
      />

      <Show when={bcfState().notSaved}>
        <p class="session-not-saved" role="status" data-testid="bcf-not-saved">
          <AlertTriangle size={14} />
          <span>{t('bcf.notSaved')}</span>
        </p>
      </Show>

      {/* Import / Export toolbar */}
      <div style={{ display: 'flex', gap: '6px', 'align-items': 'center' }}>
        <button
          type="button"
          class="btn btn-secondary btn-sm bcf-import-btn"
          style={{ flex: 1 }}
          disabled={isBusy()}
          onClick={() => fileInputRef?.click()}
          title={t('bcf.importTitle')}
        >
          <Upload size={13} />
          <span>{t('bcf.importLabel')}</span>
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm bcf-export-btn"
          style={{ flex: 1 }}
          disabled={isBusy() || project().topics.length === 0}
          onClick={() => void handleExportBcf()}
          title={t('bcf.exportTitle')}
        >
          <Download size={13} />
          <span>{t('bcf.exportLabel')}</span>
        </button>
      </div>

      <Show when={errorText()}>
        <div
          class="bcf-error"
          style={{
            padding: '8px',
            'border-radius': '6px',
            'background-color': 'rgba(248, 113, 113, 0.12)',
            color: '#f87171',
            'font-size': '11px'
          }}
        >
          {errorText()}
        </div>
      </Show>

      {/* New topic form */}
      <div
        class="bcf-new-topic-box"
        style={{
          padding: '8px 10px',
          'border-radius': '6px',
          'background-color': 'rgba(30, 41, 59, 0.65)',
          border: '1px solid rgba(255, 255, 255, 0.08)',
          display: 'flex',
          'flex-direction': 'column',
          gap: '6px'
        }}
      >
        <div style={{ 'font-size': '11px', 'font-weight': 600, color: '#cbd5e1' }}>
          {t('bcf.newTopicHeading')}
        </div>
        <input
          type="text"
          class="bcf-new-topic-title"
          placeholder={t('bcf.titlePlaceholder')}
          value={newTitle()}
          onInput={(e) => setNewTitle(e.currentTarget.value)}
          onChange={(e) => setNewTitle(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleAddTopic();
          }}
          style={{
            width: '100%',
            padding: '5px 8px',
            'font-size': '12px',
            'border-radius': '4px',
            border: '1px solid rgba(255,255,255,0.12)',
            'background-color': 'rgba(15, 23, 42, 0.8)',
            color: '#f8fafc'
          }}
        />
        <div style={{ display: 'flex', gap: '4px' }}>
          <select
            class="bcf-new-topic-type"
            value={newType()}
            onChange={(e) => setNewType(e.currentTarget.value)}
            aria-label={t('bcf.typeAriaLabel')}
            style={{
              flex: 1,
              padding: '4px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255,255,255,0.12)',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              color: '#e2e8f0'
            }}
          >
            <For each={topicTypes()}>
              {(topicType) => <option value={topicType}>{topicType}</option>}
            </For>
          </select>
          <select
            class="bcf-new-topic-status"
            value={newStatus()}
            onChange={(e) => setNewStatus(e.currentTarget.value)}
            aria-label={t('bcf.statusAriaLabel')}
            style={{
              flex: 1,
              padding: '4px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255,255,255,0.12)',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              color: '#e2e8f0'
            }}
          >
            <For each={topicStatuses()}>
              {(s) => <option value={s}>{getStatusLabel(s)}</option>}
            </For>
          </select>
          <select
            class="bcf-new-topic-priority"
            value={newPriority()}
            onChange={(e) => setNewPriority(e.currentTarget.value)}
            aria-label={t('bcf.priorityAriaLabel')}
            style={{
              flex: 1,
              padding: '4px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255,255,255,0.12)',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              color: '#e2e8f0'
            }}
          >
            <For each={priorities()}>
              {(p) => <option value={p}>{getPriorityLabel(p)}</option>}
            </For>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '4px' }}>
          <input
            type="text"
            class="bcf-new-topic-author"
            placeholder={t('bcf.authorPlaceholder')}
            value={newAuthor()}
            onInput={(e) => setNewAuthor(e.currentTarget.value)}
            onChange={(e) => setNewAuthor(e.currentTarget.value)}
            style={{
              width: '90px',
              padding: '4px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255,255,255,0.12)',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              color: '#e2e8f0'
            }}
          />
          <input
            type="text"
            class="bcf-new-topic-desc"
            placeholder={t('bcf.descriptionPlaceholder')}
            value={newDescription()}
            onInput={(e) => setNewDescription(e.currentTarget.value)}
            onChange={(e) => setNewDescription(e.currentTarget.value)}
            style={{
              flex: 1,
              padding: '4px 6px',
              'font-size': '11px',
              'border-radius': '4px',
              border: '1px solid rgba(255,255,255,0.12)',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              color: '#e2e8f0'
            }}
          />
        </div>
        <button
          type="button"
          class="btn btn-primary btn-sm bcf-add-topic-btn"
          disabled={isBusy()}
          onClick={handleAddTopic}
        >
          <Plus size={13} />
          <span>{t('bcf.createTopicBtn')}</span>
        </button>
      </div>

      {/* Topic list */}
      <Show
        when={project().topics.length > 0}
        fallback={
          <div style={{ padding: '16px 10px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '12px' }}>
            {t('bcf.emptyBeforeExt')}
            <strong>{t('bcf.emptyExt')}</strong>
            {t('bcf.emptyAfterExt')}
          </div>
        }
      >
        <div class="bcf-topic-list" style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
          <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'font-weight': 600 }}>
            {t('bcf.topicsHeading', { count: project().topics.length, version: project().version })}
          </div>
          <For each={project().topics}>
            {(topic) => {
              const isSelected = () => activeTopic()?.guid === topic.guid;
              return (
                <div
                  class={`bcf-topic-card ${isSelected() ? 'active' : ''}`}
                  data-guid={topic.guid}
                  onClick={() => setActiveTopicGuid(topic.guid)}
                  style={{
                    padding: '8px 10px',
                    'border-radius': '6px',
                    cursor: 'pointer',
                    'background-color': isSelected() ? 'rgba(30, 58, 138, 0.35)' : 'rgba(15, 23, 42, 0.65)',
                    border: `1px solid ${
                      isSelected() ? 'rgba(56, 189, 248, 0.5)' : 'rgba(255, 255, 255, 0.08)'
                    }`
                  }}
                >
                  <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center', gap: '6px' }}>
                    <span
                      class="bcf-topic-title"
                      style={{
                        'font-size': '12px',
                        'font-weight': 600,
                        color: '#f8fafc',
                        overflow: 'hidden',
                        'text-overflow': 'ellipsis'
                      }}
                    >
                      {topic.title || t('bcf.untitledTopic')}
                    </span>
                    <div style={{ display: 'flex', 'align-items': 'center', gap: '4px' }}>
                      <span
                        class="bcf-topic-status-badge"
                        style={{
                          'font-size': '10px',
                          padding: '1px 5px',
                          'border-radius': '4px',
                          'background-color': 'var(--surface-active)',
                          color: 'var(--accent-text)'
                        }}
                      >
                        {getStatusLabel(topic.topicStatus || DEFAULT_STATUSES[0])}
                      </span>
                      <button
                        type="button"
                        class="btn btn-ghost btn-icon bcf-delete-topic-btn"
                        style={{ width: '20px', height: '20px', padding: 0 }}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleDeleteTopic(topic.guid);
                        }}
                        title={t('bcf.deleteTopicTitle')}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', 'margin-top': '4px', 'font-size': '10px', color: 'var(--text-muted)' }}>
                    <span>{topic.topicType || DEFAULT_TYPES[0]}</span>
                    <Show when={topic.priority}>
                      <span>{t('bcf.priorityLine', { priority: getPriorityLabel(topic.priority!) })}</span>
                    </Show>
                    <span>{t('bcf.viewsLine', { count: topic.viewpoints.length })}</span>
                    <span>{t('bcf.commentsLine', { count: topic.comments.length })}</span>
                  </div>
                </div>
              );
            }}
          </For>
        </div>
      </Show>

      {/* Active topic detail */}
      <Show when={activeTopic()}>
        {(topic) => (
          <div
            class="bcf-topic-detail"
            style={{
              padding: '10px',
              'border-radius': '6px',
              'background-color': 'rgba(15, 23, 42, 0.8)',
              border: '1px solid rgba(255, 255, 255, 0.1)',
              display: 'flex',
              'flex-direction': 'column',
              gap: '10px'
            }}
          >
            <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center', gap: '6px' }}>
              <div style={{ 'font-size': '12px', 'font-weight': 600, color: '#e2e8f0' }}>
                {topic().title}
              </div>
              <select
                class="bcf-topic-status-select"
                value={topic().topicStatus || 'Open'}
                onChange={(e) => handleUpdateTopicStatus(topic().guid, e.currentTarget.value)}
                style={{
                  padding: '3px 6px',
                  'font-size': '11px',
                  'border-radius': '4px',
                  border: '1px solid rgba(255,255,255,0.15)',
                  'background-color': 'rgba(30, 41, 59, 0.9)',
                  color: '#f8fafc'
                }}
              >
                <For each={topicStatuses()}>
                  {(s) => <option value={s}>{getStatusLabel(s)}</option>}
                </For>
              </select>
            </div>

            <Show when={topic().description}>
              <div class="bcf-topic-description" style={{ 'font-size': '11px', color: '#cbd5e1' }}>
                {topic().description}
              </div>
            </Show>

            {/* Viewpoints section */}
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
              <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center' }}>
                <span style={{ 'font-size': '11px', 'font-weight': 600, color: 'var(--text-muted)' }}>
                  {t('bcf.viewpointsHeading', { count: topic().viewpoints.length })}
                </span>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm bcf-capture-viewpoint-btn"
                  disabled={isBusy()}
                  onClick={() => void handleCaptureViewpoint()}
                  title={t('bcf.captureViewpointTitle')}
                >
                  <Camera size={12} />
                  <span>{t('bcf.captureViewpointBtn')}</span>
                </button>
              </div>

              <For each={topic().viewpoints}>
                {(vp, idx) => {
                  const thumbUrl = () => (vp.snapshot ? snapshotToDataUrl(vp.snapshot) : null);
                  return (
                    <div
                      class="bcf-viewpoint-card"
                      data-guid={vp.guid}
                      style={{
                        padding: '6px 8px',
                        'border-radius': '6px',
                        'background-color': 'rgba(30, 41, 59, 0.7)',
                        border: '1px solid rgba(255, 255, 255, 0.08)',
                        display: 'flex',
                        gap: '8px',
                        'align-items': 'center'
                      }}
                    >
                      <Show when={thumbUrl()}>
                        {(url) => (
                          <img
                            src={url()}
                            alt={t('bcf.viewpointAlt', { index: idx() + 1 })}
                            class="bcf-viewpoint-thumb"
                            onClick={() => void props.onApplyViewpoint(vp)}
                            style={{
                              width: '64px',
                              height: '42px',
                              'object-fit': 'cover',
                              'border-radius': '4px',
                              cursor: 'pointer',
                              border: '1px solid rgba(255,255,255,0.12)'
                            }}
                          />
                        )}
                      </Show>
                      <div style={{ flex: 1, 'min-width': 0 }}>
                        <div style={{ 'font-size': '11px', 'font-weight': 600, color: '#e2e8f0' }}>
                          {t('bcf.viewpointHeader', { index: vp.index ?? idx() + 1 })}
                          <span style={{ 'font-weight': 400, color: 'var(--text-muted)', 'font-size': '10px' }}>
                            {t('bcf.viewpointKindParen', {
                              kind: vp.camera?.kind === 'orthogonal' ? t('common.orthoShort') : t('common.perspShort')
                            })}
                          </span>
                        </div>
                        <div style={{ display: 'flex', 'flex-wrap': 'wrap', gap: '6px', 'font-size': '10px', color: 'var(--text-muted)', 'margin-top': '2px' }}>
                          <Show when={vp.selection.length > 0}>
                            <span class="bcf-vp-sel-count">{t('bcf.vpSelCount', { count: vp.selection.length })}</span>
                          </Show>
                          <Show when={vp.visibility && vp.visibility.exceptions.length > 0}>
                            <span class="bcf-vp-vis-count">
                              {t('bcf.vpVisCount', {
                                label: vp.visibility!.defaultVisibility
                                  ? t('bcf.vpHiddenLabel')
                                  : t('bcf.vpIsolatedLabel'),
                                count: vp.visibility!.exceptions.length
                              })}
                            </span>
                          </Show>
                          <Show when={vp.coloring.length > 0}>
                            <span class="bcf-vp-color-count">{t('bcf.vpColorCount', { count: vp.coloring.length })}</span>
                          </Show>
                          <Show when={vp.clippingPlanes.length > 0}>
                            <span class="bcf-vp-planes-count">{t('bcf.vpPlanesCount', { count: vp.clippingPlanes.length })}</span>
                          </Show>
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: '4px', 'align-items': 'center' }}>
                        <button
                          type="button"
                          class="btn btn-secondary btn-sm bcf-apply-viewpoint-btn"
                          style={{ padding: '3px 6px', 'font-size': '10px' }}
                          onClick={() => void props.onApplyViewpoint(vp)}
                          title={t('bcf.applyViewpointTitle')}
                        >
                          <Eye size={12} />
                          <span>{t('bcf.applyViewpointBtn')}</span>
                        </button>
                        <button
                          type="button"
                          class="btn btn-ghost btn-icon bcf-delete-viewpoint-btn"
                          style={{ width: '22px', height: '22px', padding: 0 }}
                          onClick={() => handleDeleteViewpoint(topic().guid, vp.guid)}
                          title={t('bcf.deleteViewpointTitle')}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>

            {/* Comments section */}
            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '6px' }}>
              <div style={{ 'font-size': '11px', 'font-weight': 600, color: 'var(--text-muted)', display: 'flex', 'align-items': 'center', gap: '4px' }}>
                <MessageSquare size={12} />
                <span>{t('bcf.commentsHeading', { count: topic().comments.length })}</span>
              </div>

              <For each={topic().comments}>
                {(c) => {
                  const linkedVp = () =>
                    c.viewpointGuid
                      ? topic().viewpoints.find((v) => v.guid === c.viewpointGuid)
                      : undefined;
                  return (
                    <div
                      class="bcf-comment-item"
                      style={{
                        padding: '6px 8px',
                        'border-radius': '4px',
                        'background-color': 'rgba(30, 41, 59, 0.55)',
                        'font-size': '11px'
                      }}
                    >
                      <div style={{ display: 'flex', 'justify-content': 'space-between', color: 'var(--text-muted)', 'font-size': '10px' }}>
                        <strong>{c.author || t('bcf.anonymousAuthor')}</strong>
                        <span>{c.date ? c.date.slice(0, 10) : ''}</span>
                      </div>
                      <div class="bcf-comment-text" style={{ color: '#e2e8f0', 'margin-top': '2px' }}>
                        {c.comment}
                      </div>
                      <Show when={linkedVp()}>
                        {(vp) => (
                          <button
                            type="button"
                            class="btn btn-ghost btn-sm bcf-comment-viewpoint-btn"
                            style={{ 'margin-top': '4px', padding: '1px 5px', 'font-size': '10px', color: 'var(--accent-text)' }}
                            onClick={() => void props.onApplyViewpoint(vp())}
                          >
                            <Eye size={10} />
                            <span>{t('bcf.goToLinkedViewpoint')}</span>
                          </button>
                        )}
                      </Show>
                    </div>
                  );
                }}
              </For>

              <div style={{ display: 'flex', gap: '4px', 'margin-top': '2px' }}>
                <input
                  type="text"
                  class="bcf-comment-input"
                  placeholder={t('bcf.commentPlaceholder')}
                  value={commentText()}
                  onInput={(e) => setCommentText(e.currentTarget.value)}
                  onChange={(e) => setCommentText(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleAddComment();
                  }}
                  style={{
                    flex: 1,
                    padding: '4px 6px',
                    'font-size': '11px',
                    'border-radius': '4px',
                    border: '1px solid rgba(255,255,255,0.12)',
                    'background-color': 'rgba(15, 23, 42, 0.9)',
                    color: '#f8fafc'
                  }}
                />
                <Show when={topic().viewpoints.length > 0}>
                  <select
                    class="bcf-comment-viewpoint-select"
                    value={commentViewpointGuid()}
                    onChange={(e) => setCommentViewpointGuid(e.currentTarget.value)}
                    aria-label={t('bcf.linkViewpointAriaLabel')}
                    style={{
                      width: '82px',
                      padding: '4px',
                      'font-size': '10px',
                      'border-radius': '4px',
                      border: '1px solid rgba(255,255,255,0.12)',
                      'background-color': 'rgba(15, 23, 42, 0.9)',
                      color: '#cbd5e1'
                    }}
                  >
                    <option value="">{t('bcf.noLinkedViewpoint')}</option>
                    <For each={topic().viewpoints}>
                      {(vp, idx) => (
                        <option value={vp.guid}>
                          {t('bcf.viewpointOption', { index: vp.index ?? idx() + 1 })}
                        </option>
                      )}
                    </For>
                  </select>
                </Show>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm bcf-add-comment-btn"
                  onClick={handleAddComment}
                >
                  {t('common.add')}
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>
    </div>
  );
};
