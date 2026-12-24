import { createSignal, For, Show, type Component } from 'solid-js';
import { CheckCircle2, XCircle, MinusCircle, Upload, RefreshCw, Eye } from './icons';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ElementRef, ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { DisplayTarget } from '../viewer/displayRule';
import {
  evaluateIdsDocument,
  extractIdsCandidates,
  parseIdsXml,
  type IdsDocument,
  type IdsReport,
  type IdsSpecResult
} from '../viewer/idsChecker';
import { t } from '../i18n';

interface IdsPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: KernelPort;
  selectedRef: ElementRef | null;
  onSelectElement: (ref: ElementRef) => void;
  onIsolate: (target: DisplayTarget) => void;
}

export const IdsPanel: Component<IdsPanelProps> = (props) => {
  let fileInputRef: HTMLInputElement | undefined;
  const [idsDoc, setIdsDoc] = createSignal<IdsDocument | null>(null);
  const [idsFileName, setIdsFileName] = createSignal<string>('');
  const [report, setReport] = createSignal<IdsReport | null>(null);
  const [isEvaluating, setIsEvaluating] = createSignal<boolean>(false);
  const [errorText, setErrorText] = createSignal<string | null>(null);

  const runEvaluation = async (doc: IdsDocument) => {
    const visibleModels = props.models.filter((m) => m.visible && m.status === 'ready');
    const targetModels =
      visibleModels.length > 0 ? visibleModels : props.models.filter((m) => m.status === 'ready');
    setIsEvaluating(true);
    setErrorText(null);
    try {
      const candidates = targetModels.flatMap((model) =>
        extractIdsCandidates(model.id, model.fileName, props.spatialTrees[model.id])
      );
      for (const candidate of candidates) {
        candidate.details = await props.kernel.getElementDetails({
          modelId: candidate.modelId,
          expressId: candidate.expressId
        });
      }
      const evaluated = evaluateIdsDocument(doc, candidates);
      setReport(evaluated);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : t('ids.evalError'));
    } finally {
      setIsEvaluating(false);
    }
  };

  const handleFileChange = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      const xmlText = await file.text();
      const doc = parseIdsXml(xmlText);
      if (doc.specifications.length === 0) {
        setErrorText(t('ids.emptySpecsError'));
        return;
      }
      setIdsFileName(file.name);
      setIdsDoc(doc);
      await runEvaluation(doc);
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : t('ids.readError'));
    }
  };

  const handleIsolateSpecFailures = (spec: IdsSpecResult) => {
    if (spec.failures.length === 0) return;
    const matches: Record<ModelId, number[]> = {};
    for (const f of spec.failures) {
      if (!matches[f.modelId]) matches[f.modelId] = [];
      matches[f.modelId].push(f.expressId);
    }
    props.onIsolate({ by: 'search', label: t('ids.isolateFailuresLabel', { name: spec.name }), matches });
  };

  return (
    <div class="ids-panel" style={{ display: 'flex', 'flex-direction': 'column', gap: '10px' }}>
      <input
        ref={fileInputRef}
        class="ids-file-input"
        type="file"
        accept=".ids,.xml"
        style={{ display: 'none' }}
        onChange={(e) => void handleFileChange(e)}
      />

      <div style={{ display: 'flex', gap: '6px', 'align-items': 'center' }}>
        <button
          type="button"
          class="btn btn-primary btn-sm ids-open-btn"
          style={{ flex: 1 }}
          disabled={isEvaluating()}
          onClick={() => fileInputRef?.click()}
        >
          <Upload size={13} />
          <span>{idsFileName() ? t('ids.changeFile') : t('ids.openFile')}</span>
        </button>
        <Show when={idsDoc()}>
          <button
            type="button"
            class="btn btn-secondary btn-icon ids-revalidate-btn"
            disabled={isEvaluating()}
            onClick={() => void runEvaluation(idsDoc()!)}
            title={t('ids.revalidateTitle')}
          >
            <RefreshCw size={13} />
          </button>
        </Show>
      </div>

      <Show when={errorText()}>
        <div
          class="ids-error"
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

      <Show when={!report() && !errorText()}>
        <div style={{ padding: '20px 10px', 'text-align': 'center', color: 'var(--text-muted)', 'font-size': '12px' }}>
          {t('ids.emptyBeforeExt')}
          <strong>{t('ids.emptyExt')}</strong>
          {t('ids.emptyAfterExt')}
        </div>
      </Show>

      <Show when={report()}>
        {(rep) => (
          <>
            <div
              class="ids-summary"
              style={{
                padding: '8px 10px',
                'border-radius': '6px',
                'background-color': 'rgba(30, 41, 59, 0.7)',
                border: '1px solid rgba(255, 255, 255, 0.08)'
              }}
            >
              <div style={{ 'font-size': '12px', 'font-weight': 600, color: '#f8fafc' }} class="ids-title">
                {rep().title}
              </div>
              <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'margin-top': '2px' }}>{idsFileName()}</div>
              <div style={{ display: 'flex', gap: '8px', 'margin-top': '6px', 'font-size': '11px' }}>
                <span class="ids-passed-count" style={{ color: '#4ade80', 'font-weight': 600 }}>
                  {t('ids.passedCount', { count: rep().passedSpecs })}
                </span>
                <span class="ids-failed-count" style={{ color: '#f87171', 'font-weight': 600 }}>
                  {t('ids.failedCount', { count: rep().failedSpecs })}
                </span>
                <span class="ids-na-count" style={{ color: 'var(--text-muted)' }}>
                  {t('ids.naCount', { count: rep().notApplicableSpecs })}
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', 'flex-direction': 'column', gap: '8px' }}>
              <For each={rep().specifications}>
                {(spec) => (
                  <div
                    class="ids-spec-card"
                    data-status={spec.status}
                    style={{
                      padding: '8px 10px',
                      'border-radius': '6px',
                      'background-color': 'rgba(15, 23, 42, 0.65)',
                      border: `1px solid ${
                        spec.status === 'pass'
                          ? 'rgba(74, 222, 128, 0.3)'
                          : spec.status === 'fail'
                            ? 'rgba(248, 113, 113, 0.35)'
                            : 'rgba(148, 163, 184, 0.2)'
                      }`
                    }}
                  >
                    <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center', gap: '6px' }}>
                      <div style={{ display: 'flex', 'align-items': 'center', gap: '5px', 'min-width': 0 }}>
                        <Show when={spec.status === 'pass'}>
                          <CheckCircle2 size={14} color="#4ade80" />
                        </Show>
                        <Show when={spec.status === 'fail'}>
                          <XCircle size={14} color="#f87171" />
                        </Show>
                        <Show when={spec.status === 'not-applicable'}>
                          <MinusCircle size={14} color="#94a3b8" />
                        </Show>
                        <span
                          class="ids-spec-name"
                          style={{
                            'font-size': '12px',
                            'font-weight': 600,
                            color: '#e2e8f0',
                            overflow: 'hidden',
                            'text-overflow': 'ellipsis'
                          }}
                        >
                          {spec.name}
                        </span>
                      </div>
                      <span class="tabular-nums" style={{ 'font-size': '11px', color: 'var(--text-muted)', 'white-space': 'nowrap' }}>
                        {t('ids.specRatio', { passed: spec.passedCount, applicable: spec.applicableCount })}
                      </span>
                    </div>

                    <Show when={spec.description}>
                      <div style={{ 'font-size': '11px', color: 'var(--text-muted)', 'margin-top': '4px' }}>
                        {spec.description}
                      </div>
                    </Show>

                    <Show when={spec.cardinalityNote}>
                      <div style={{ 'font-size': '11px', color: '#f87171', 'margin-top': '4px' }}>
                        {spec.cardinalityNote}
                      </div>
                    </Show>

                    <Show when={spec.failures.length > 0}>
                      <div style={{ 'margin-top': '6px' }}>
                        <div style={{ display: 'flex', 'justify-content': 'space-between', 'align-items': 'center', 'margin-bottom': '4px' }}>
                          <span style={{ 'font-size': '11px', color: '#f87171', 'font-weight': 600 }}>
                            {t('ids.failuresCount', { count: spec.failures.length })}
                          </span>
                          <button
                            type="button"
                            class="btn btn-secondary btn-sm ids-isolate-failures-btn"
                            style={{ padding: '2px 6px', 'font-size': '10px' }}
                            onClick={() => handleIsolateSpecFailures(spec)}
                            title={t('ids.isolateFailuresTitle')}
                          >
                            <Eye size={11} />
                            <span>{t('ids.isolateFailuresBtn')}</span>
                          </button>
                        </div>
                        <ul style={{ 'list-style': 'none', padding: 0, margin: 0, display: 'flex', 'flex-direction': 'column', gap: '4px' }}>
                          <For each={spec.failures.slice(0, 50)}>
                            {(f) => {
                              const isSelected = () =>
                                props.selectedRef?.modelId === f.modelId &&
                                props.selectedRef?.expressId === f.expressId;
                              return (
                                <li
                                  class={`ids-failure-item ${isSelected() ? 'selected' : ''}`}
                                  onClick={() => props.onSelectElement({ modelId: f.modelId, expressId: f.expressId })}
                                  style={{
                                    padding: '5px 7px',
                                    'border-radius': '4px',
                                    cursor: 'pointer',
                                    'background-color': isSelected()
                                      ? 'rgba(56, 189, 248, 0.18)'
                                      : 'rgba(30, 41, 59, 0.6)',
                                    border: isSelected()
                                      ? '1px solid rgba(56, 189, 248, 0.5)'
                                      : '1px solid rgba(255, 255, 255, 0.05)',
                                    'font-size': '11px'
                                  }}
                                >
                                  <div style={{ display: 'flex', 'justify-content': 'space-between', color: '#f1f5f9', 'font-weight': 500 }}>
                                    <span>{f.name}</span>
                                    <span style={{ color: 'var(--text-muted)', 'font-size': '10px' }}>
                                      {f.ifcClass} #{f.expressId}
                                    </span>
                                  </div>
                                  <For each={f.reasons}>
                                    {(reason) => (
                                      <div style={{ color: '#fca5a5', 'font-size': '10px', 'margin-top': '2px' }}>
                                        • {reason}
                                      </div>
                                    )}
                                  </For>
                                </li>
                              );
                            }}
                          </For>
                        </ul>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </>
        )}
      </Show>
    </div>
  );
};
