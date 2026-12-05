import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Download,
  FileCode,
  FileSpreadsheet,
  FileUp,
  Play,
  Plus,
  Trash2,
  X
} from './icons';
import type { FilePort, SaveFileOptions } from '../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  exportMsProjectXml,
  exportScheduleCsv,
  parseMsProjectXmlDetailed,
  parseScheduleCsv,
  parseScheduleJson,
  serializeScheduleJson
} from '../../domain/schedule4d/exchange';
import {
  addDaysIso,
  build4dVisualSnapshot,
  diffDaysIso,
  evaluateStepState,
  generateScheduleFromModel,
  resolveScheduleDates,
  resolveScheduleElementMatches,
  todayIsoUtc,
  type AutoScheduleStrategy
} from '../../domain/schedule4d/schedule';
import {
  STEP_COLORS,
  type ScheduleStep,
  type StepKind
} from '../../domain/schedule4d/types';
import type { DisplayTarget } from '../viewer/displayRule';
import {
  alignmentStore,
  schedule4dStore,
  selectionSetsStore,
  useStore,
  type Unscheduled4dMode
} from '../stores';
import { t } from '../i18n';

interface Schedule4dPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh'>;
  filePort?: Pick<FilePort, 'saveFile'>;
  onIsolate: (target: DisplayTarget) => void;
}

const PLAY_SPEEDS: readonly number[] = [1, 5, 15, 30];

async function saveOutputWithFallback(
  filePort: Pick<FilePort, 'saveFile'> | undefined,
  options: SaveFileOptions
): Promise<void> {
  if (filePort) {
    await filePort.saveFile(options);
    return;
  }
  const blobPart =
    typeof options.content === 'string'
      ? options.content
      : (options.content as Uint8Array<ArrayBuffer>);
  const blob = new Blob([blobPart], { type: options.mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = options.defaultName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const Schedule4dPanel: Component<Schedule4dPanelProps> = (props) => {
  let fileInputRef: HTMLInputElement | undefined;
  const s4dState = useStore(schedule4dStore);
  const setsState = useStore(selectionSetsStore);
  const alignmentState = useStore(alignmentStore);

  const readyModels = createMemo(() => props.models.filter((m) => m.status === 'ready'));
  const modelSig = createMemo(() => readyModels().map((m) => `${m.id}:${m.meshCount}`).join('|'));
  const savedSets = () => setsState().sets;

  const [autoStrategy, setAutoStrategy] = createSignal<AutoScheduleStrategy>('storey');
  const [playing, setPlaying] = createSignal(false);
  const [speedDaysPerSec, setSpeedDaysPerSec] = createSignal<number>(5);
  const [resolving, setResolving] = createSignal(false);
  const [statusMsg, setStatusMsg] = createSignal<string | null>(null);
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);

  // New step form state
  const [formOpen, setFormOpen] = createSignal(false);
  const [draftName, setDraftName] = createSignal('');
  const [draftPhase, setDraftPhase] = createSignal('');
  const [draftKind, setDraftKind] = createSignal<StepKind>('construct');
  const [draftStart, setDraftStart] = createSignal(todayIsoUtc());
  const [draftDuration, setDraftDuration] = createSignal(14);
  const [draftPredId, setDraftPredId] = createSignal('');
  const [draftLag, setDraftLag] = createSignal(0);
  const [draftSetId, setDraftSetId] = createSignal('');
  const [draftClass, setDraftClass] = createSignal('');
  const [draftPsetExpr, setDraftPsetExpr] = createSignal('');

  const resolved = createMemo(() => {
    const sched = s4dState().schedule;
    return sched ? resolveScheduleDates(sched) : null;
  });

  const currentDayIndex = createMemo(() => {
    const r = resolved();
    if (!r) return 0;
    const d = diffDaysIso(r.minDate, s4dState().activeDate);
    return Math.max(0, Math.min(r.totalDays, d));
  });

  // Automatically resolve IFC element matches whenever schedule, models, or F6 sets change.
  let resolveTicket = 0;
  createEffect(
    on(
      [() => s4dState().schedule, modelSig, () => setsState().sets],
      ([sched]) => {
        if (!sched || readyModels().length === 0) return;
        const ticket = ++resolveTicket;
        setResolving(true);
        void resolveScheduleElementMatches(sched, {
          models: readyModels(),
          spatialTrees: props.spatialTrees,
          kernel: props.kernel,
          selectionSets: savedSets(),
          alignments: alignmentState().entries.map((e) => e.alignment),
          activeAlignmentName: (
            alignmentState().entries.find((e) => e.id === alignmentState().activeId) ??
            alignmentState().entries[0]
          )?.alignment.name
        })
          .then((matches) => {
            if (ticket === resolveTicket) {
              schedule4dStore.setStepMatches(matches);
            }
          })
          .finally(() => {
            if (ticket === resolveTicket) setResolving(false);
          });
      }
    )
  );

  // Playback timer
  createEffect(() => {
    if (!playing()) return;
    const r = resolved();
    if (!r) {
      setPlaying(false);
      return;
    }
    const tickMs = Math.max(40, Math.round(1000 / Math.max(1, speedDaysPerSec())));
    const handle = window.setInterval(() => {
      const cur = resolved();
      if (!cur) {
        setPlaying(false);
        return;
      }
      const nextDay = diffDaysIso(cur.minDate, schedule4dStore.getState().activeDate) + 1;
      if (nextDay > cur.totalDays) {
        setPlaying(false);
        return;
      }
      schedule4dStore.setActiveDate(addDaysIso(cur.minDate, nextDay));
    }, tickMs);
    onCleanup(() => window.clearInterval(handle));
  });

  const snapshot = createMemo(() => {
    const r = resolved();
    if (!r) return null;
    const st = s4dState();
    return build4dVisualSnapshot(
      r.schedule,
      st.activeDate,
      st.stepMatches,
      readyModels().map((m) => m.id),
      {
        ghostPending: st.ghostPending,
        colorCompletedOriginal: st.colorCompletedOriginal,
        unscheduledMode: st.unscheduledMode
      }
    );
  });

  const stepMatchCount = (stepId: string): number => {
    const byModel = s4dState().stepMatches[stepId];
    if (!byModel) return 0;
    return Object.values(byModel).reduce((sum, ids) => sum + ids.length, 0);
  };

  const handleImportFile = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const text = await file.text();
      const lower = file.name.toLowerCase();
      let parsed;
      if (lower.endsWith('.xml')) {
        const imported = parseMsProjectXmlDetailed(text);
        parsed = imported.schedule;
        const notices: string[] = [];
        if (imported.warnings.nonFinishToStartLinks > 0) {
          notices.push(
            t('schedule4d.importNonFsLinks', { count: imported.warnings.nonFinishToStartLinks })
          );
        }
        if (imported.warnings.percentLags > 0) {
          notices.push(t('schedule4d.importPercentLags', { count: imported.warnings.percentLags }));
        }
        if (notices.length > 0) setStatusMsg(notices.join(' '));
      } else if (lower.endsWith('.csv')) {
        parsed = parseScheduleCsv(text, file.name.replace(/\.csv$/i, ''));
      } else {
        parsed = parseScheduleJson(text);
      }
      schedule4dStore.setSchedule(parsed, { enable: true });
    } catch (err) {
      setErrorMsg(
        t('schedule4d.importError', {
          message: err instanceof Error ? err.message : t('common.unknownError')
        })
      );
    }
  };

  const handleAutoGenerate = () => {
    setErrorMsg(null);
    setStatusMsg(null);
    const sched = generateScheduleFromModel(readyModels(), props.spatialTrees, autoStrategy(), {
      selectionSets: savedSets()
    });
    schedule4dStore.setSchedule(sched, { enable: true });
  };

  const handleExport = async (format: 'json' | 'xml' | 'csv') => {
    const r = resolved();
    if (!r) return;
    if (format === 'json') {
      const filename = t('schedule4d.jsonFilename');
      await saveOutputWithFallback(props.filePort, {
        defaultName: filename,
        content: serializeScheduleJson(r.schedule),
        mimeType: 'application/json;charset=utf-8',
        filterName: 'JSON',
        extensions: ['json']
      });
      setStatusMsg(t('schedule4d.exportedStatus', { filename }));
    } else if (format === 'xml') {
      const filename = t('schedule4d.xmlFilename');
      await saveOutputWithFallback(props.filePort, {
        defaultName: filename,
        content: exportMsProjectXml(r.schedule),
        mimeType: 'application/xml;charset=utf-8',
        filterName: 'MS Project XML',
        extensions: ['xml']
      });
      setStatusMsg(t('schedule4d.exportedStatus', { filename }));
    } else {
      const filename = t('schedule4d.csvFilename');
      await saveOutputWithFallback(props.filePort, {
        defaultName: filename,
        content: exportScheduleCsv(r.schedule),
        mimeType: 'text/csv;charset=utf-8',
        filterName: 'CSV',
        extensions: ['csv']
      });
      setStatusMsg(t('schedule4d.exportedStatus', { filename }));
    }
  };

  const handleStepDelta = (delta: number) => {
    const r = resolved();
    if (!r) return;
    const next = Math.max(0, Math.min(r.totalDays, currentDayIndex() + delta));
    schedule4dStore.setActiveDate(addDaysIso(r.minDate, next));
  };

  const handleTogglePlay = () => {
    const r = resolved();
    if (!r) return;
    if (!playing()) {
      if (!s4dState().enabled) schedule4dStore.setEnabled(true);
      if (currentDayIndex() >= r.totalDays) {
        schedule4dStore.setActiveDate(r.minDate);
      }
      setPlaying(true);
    } else {
      setPlaying(false);
    }
  };

  const handleJumpToStep = (step: ScheduleStep) => {
    setPlaying(false);
    schedule4dStore.setActiveDate(step.start_date);
    if (!s4dState().enabled) {
      const matches = s4dState().stepMatches[step.id];
      if (matches && Object.keys(matches).length > 0) {
        props.onIsolate({ by: 'search', label: step.name, matches });
      }
    }
  };

  const openNewStepForm = () => {
    const r = resolved();
    const lastStep = r?.schedule.steps[r.schedule.steps.length - 1];
    setDraftName('');
    setDraftPhase(lastStep?.phase ?? '');
    setDraftKind('construct');
    setDraftStart(lastStep?.end_date ?? todayIsoUtc());
    setDraftDuration(14);
    setDraftPredId(lastStep?.id ?? '');
    setDraftLag(0);
    setDraftSetId('');
    setDraftClass('');
    setDraftPsetExpr('');
    setFormOpen(true);
  };

  const handleSaveStep = (event: SubmitEvent) => {
    event.preventDefault();
    if (!draftName().trim()) return;
    const count = (s4dState().schedule?.steps.length ?? 0) + 1;
    const id = `T${count}_${Date.now().toString(36).slice(-3)}`;
    const dur = Math.max(1, Math.round(draftDuration()));
    const rawPset = draftPsetExpr().trim();
    let pset_filter;
    if (rawPset) {
      const eq = rawPset.indexOf('=');
      const prop = eq >= 0 ? rawPset.slice(0, eq).trim() : rawPset;
      const val = eq >= 0 ? rawPset.slice(eq + 1).trim() : '';
      if (prop) pset_filter = { property: prop, value: val };
    }
    const step: ScheduleStep = {
      id,
      name: draftName().trim(),
      phase: draftPhase().trim() || t('schedule4d.defaultPhase'),
      kind: draftKind(),
      duration_days: dur,
      start_date: draftStart(),
      end_date: addDaysIso(draftStart(), dur),
      depends_on: draftPredId() ? [draftPredId()] : [],
      lag_days: Math.round(draftLag()),
      color: STEP_COLORS[count % STEP_COLORS.length],
      ifc_guids: [],
      selection_set_id: draftSetId() || undefined,
      ifc_classes: draftClass().trim() ? [draftClass().trim()] : undefined,
      pset_filter
    };
    schedule4dStore.upsertStep(step);
    setFormOpen(false);
  };

  return (
    <div class="s4d-panel" data-testid="schedule4d-panel">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.xml,.csv"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportFile(e)}
      />

      {/* Top import & auto-generation bar */}
      <div class="s4d-top-box">
        <div class="s4d-toolbar">
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="s4d-import-btn"
            onClick={() => fileInputRef?.click()}
            title={t('schedule4d.importTitle')}
          >
            <FileUp size={12} />
            <span>{t('schedule4d.importBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-secondary btn-xs"
            data-testid="s4d-new-step-btn"
            onClick={openNewStepForm}
          >
            <Plus size={12} />
            <span>{t('schedule4d.newStepBtn')}</span>
          </button>
          <Show when={resolved()}>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              onClick={() => {
                setPlaying(false);
                schedule4dStore.clearAll();
              }}
              title={t('schedule4d.clearTitle')}
            >
              <Trash2 size={12} />
              <span>{t('schedule4d.clearBtn')}</span>
            </button>
          </Show>
        </div>

        <Show when={readyModels().length > 0}>
          <div class="s4d-autogen-row">
            <select
              class="select"
              data-testid="s4d-autogen-strategy"
              value={autoStrategy()}
              onChange={(e) => setAutoStrategy(e.currentTarget.value as AutoScheduleStrategy)}
              aria-label={t('schedule4d.autoGenLabel')}
            >
              <option value="storey">{t('schedule4d.autoGenStorey')}</option>
              <option value="class">{t('schedule4d.autoGenClass')}</option>
              <option value="selectionSets">{t('schedule4d.autoGenSets')}</option>
            </select>
            <button
              type="button"
              class="btn btn-primary btn-xs"
              data-testid="s4d-autogen-btn"
              onClick={handleAutoGenerate}
            >
              <Activity size={12} />
              <span>{t('schedule4d.autoGenBtn')}</span>
            </button>
          </div>
        </Show>
      </div>

      <Show when={errorMsg()}>
        <div class="search-error">{errorMsg()}</div>
      </Show>
      <Show when={statusMsg()}>
        <div class="qto-status">{statusMsg()}</div>
      </Show>
      <Show when={resolving()}>
        <div class="search-busy">{t('schedule4d.resolvingMatches')}</div>
      </Show>

      {/* Inline New Step Form */}
      <Show when={formOpen()}>
        <form class="selset-form" onSubmit={handleSaveStep} data-testid="s4d-step-form">
          <div class="selset-form-header">
            <span>{t('schedule4d.stepFormTitle')}</span>
            <button
              type="button"
              class="btn btn-ghost btn-icon"
              onClick={() => setFormOpen(false)}
              title={t('schedule4d.cancelBtn')}
            >
              <X size={12} />
            </button>
          </div>

          <label class="selset-field">
            <span class="selset-label">{t('schedule4d.stepNameLabel')}</span>
            <input
              class="input"
              value={draftName()}
              onInput={(e) => setDraftName(e.currentTarget.value)}
              placeholder={t('schedule4d.stepNamePlaceholder')}
            />
          </label>

          <div class="s4d-grid-2">
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepPhaseLabel')}</span>
              <input
                class="input"
                value={draftPhase()}
                onInput={(e) => setDraftPhase(e.currentTarget.value)}
                placeholder={t('schedule4d.stepPhasePlaceholder')}
              />
            </label>
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepKindLabel')}</span>
              <select
                class="select"
                value={draftKind()}
                onChange={(e) => setDraftKind(e.currentTarget.value as StepKind)}
              >
                <option value="construct">{t('schedule4d.kindConstruct')}</option>
                <option value="demolish">{t('schedule4d.kindDemolish')}</option>
                <option value="temporary">{t('schedule4d.kindTemporary')}</option>
              </select>
            </label>
          </div>

          <div class="s4d-grid-2">
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepStartLabel')}</span>
              <input
                type="date"
                class="input"
                value={draftStart()}
                onInput={(e) => setDraftStart(e.currentTarget.value)}
              />
            </label>
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepDurationLabel')}</span>
              <input
                type="number"
                min={1}
                class="input"
                value={draftDuration()}
                onInput={(e) => setDraftDuration(Number(e.currentTarget.value) || 1)}
              />
            </label>
          </div>

          <div class="s4d-grid-2">
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepPredLabel')}</span>
              <select
                class="select"
                value={draftPredId()}
                onChange={(e) => setDraftPredId(e.currentTarget.value)}
              >
                <option value="">{t('schedule4d.stepPredNone')}</option>
                <For each={resolved()?.schedule.steps ?? []}>
                  {(st) => <option value={st.id}>{st.name}</option>}
                </For>
              </select>
            </label>
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepLagLabel')}</span>
              <input
                type="number"
                class="input"
                value={draftLag()}
                onInput={(e) => setDraftLag(Number(e.currentTarget.value) || 0)}
              />
            </label>
          </div>

          <Show when={savedSets().length > 0}>
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepBindSetLabel')}</span>
              <select
                class="select"
                value={draftSetId()}
                onChange={(e) => setDraftSetId(e.currentTarget.value)}
              >
                <option value="">{t('schedule4d.stepBindSetNone')}</option>
                <For each={savedSets()}>{(s) => <option value={s.id}>{s.name}</option>}</For>
              </select>
            </label>
          </Show>

          <div class="s4d-grid-2">
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepBindClassLabel')}</span>
              <input
                class="input"
                value={draftClass()}
                onInput={(e) => setDraftClass(e.currentTarget.value)}
                placeholder={t('schedule4d.stepBindClassPlaceholder')}
              />
            </label>
            <label class="selset-field">
              <span class="selset-label">{t('schedule4d.stepBindPsetLabel')}</span>
              <input
                class="input"
                value={draftPsetExpr()}
                onInput={(e) => setDraftPsetExpr(e.currentTarget.value)}
                placeholder={t('schedule4d.stepBindPsetPlaceholder')}
              />
            </label>
          </div>

          <div class="selset-form-actions">
            <button type="submit" class="btn btn-primary btn-xs" disabled={!draftName().trim()}>
              {t('schedule4d.saveStepBtn')}
            </button>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              onClick={() => setFormOpen(false)}
            >
              {t('schedule4d.cancelBtn')}
            </button>
          </div>
        </form>
      </Show>

      <Show
        when={resolved()}
        fallback={
          <Show when={!formOpen()}>
            <div class="qto-empty">
              {readyModels().length === 0 ? t('schedule4d.needModel') : t('schedule4d.emptyHint')}
            </div>
          </Show>
        }
      >
        {(res) => (
          <>
            <Show when={res().cyclicStepIds.length > 0}>
              <div class="search-error">
                {t('schedule4d.cycleWarning', { count: res().cyclicStepIds.length })}
              </div>
            </Show>

            {/* 4D Timeline Player */}
            <div class="s4d-player-box">
              <div class="s4d-player-top">
                <button
                  type="button"
                  class={`btn btn-xs ${s4dState().enabled ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="s4d-toggle-3d"
                  onClick={() => {
                    const next = !s4dState().enabled;
                    if (!next) setPlaying(false);
                    schedule4dStore.setEnabled(next);
                  }}
                >
                  <Activity size={12} />
                  <span>
                    {s4dState().enabled ? t('schedule4d.disable3dBtn') : t('schedule4d.enable3dBtn')}
                  </span>
                </button>
                <span class="s4d-date-badge tabular-nums" data-testid="s4d-active-date">
                  {s4dState().activeDate}
                </span>
              </div>

              <div class="s4d-playback-row">
                <button
                  type="button"
                  class="btn btn-secondary btn-icon"
                  onClick={() => handleStepDelta(-1)}
                  title={t('schedule4d.prevDayTitle')}
                >
                  <ChevronLeft size={12} />
                </button>
                <button
                  type="button"
                  class={`btn btn-icon ${playing() ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="s4d-play-btn"
                  onClick={handleTogglePlay}
                  title={playing() ? t('schedule4d.pauseTitle') : t('schedule4d.playTitle')}
                >
                  <Play size={12} />
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-icon"
                  onClick={() => handleStepDelta(1)}
                  title={t('schedule4d.nextDayTitle')}
                >
                  <ChevronRight size={12} />
                </button>
                <select
                  class="select s4d-speed-select"
                  value={speedDaysPerSec()}
                  onChange={(e) => setSpeedDaysPerSec(Number(e.currentTarget.value))}
                  aria-label={t('schedule4d.playTitle')}
                >
                  <For each={PLAY_SPEEDS}>
                    {(sp) => <option value={sp}>{t('schedule4d.speedOption', { days: sp })}</option>}
                  </For>
                </select>
                <span class="s4d-day-counter tabular-nums">
                  {t('schedule4d.dayCounter', { day: currentDayIndex(), total: res().totalDays })}
                </span>
              </div>

              <input
                type="range"
                min={0}
                max={res().totalDays}
                step={1}
                class="s4d-slider"
                data-testid="s4d-timeline-slider"
                value={currentDayIndex()}
                onInput={(e) => {
                  setPlaying(false);
                  const day = Number(e.currentTarget.value);
                  schedule4dStore.setActiveDate(addDaysIso(res().minDate, day));
                }}
              />

              <div class="s4d-visual-opts">
                <label class="qto-checkbox">
                  <input
                    type="checkbox"
                    checked={s4dState().ghostPending}
                    onChange={(e) => schedule4dStore.setGhostPending(e.currentTarget.checked)}
                  />
                  <span>{t('schedule4d.ghostPendingLabel')}</span>
                </label>
                <label class="qto-checkbox">
                  <input
                    type="checkbox"
                    checked={s4dState().colorCompletedOriginal}
                    onChange={(e) =>
                      schedule4dStore.setColorCompletedOriginal(e.currentTarget.checked)
                    }
                  />
                  <span>{t('schedule4d.completedOriginalLabel')}</span>
                </label>
                <label class="qto-inline-field">
                  <span>{t('schedule4d.unscheduledLabel')}</span>
                  <select
                    class="select s4d-unsched-select"
                    value={s4dState().unscheduledMode}
                    onChange={(e) =>
                      schedule4dStore.setUnscheduledMode(e.currentTarget.value as Unscheduled4dMode)
                    }
                  >
                    <option value="show">{t('schedule4d.unscheduledShow')}</option>
                    <option value="ghost">{t('schedule4d.unscheduledGhost')}</option>
                    <option value="hide">{t('schedule4d.unscheduledHide')}</option>
                  </select>
                </label>
              </div>

              <Show when={snapshot()}>
                {(snap) => (
                  <div class="s4d-counts-row tabular-nums">
                    <span class="s4d-count-chip active">
                      {t('schedule4d.countActive', { count: snap().counts.active })}
                    </span>
                    <span class="s4d-count-chip completed">
                      {t('schedule4d.countCompleted', { count: snap().counts.completed })}
                    </span>
                    <span class="s4d-count-chip pending">
                      {t('schedule4d.countPending', { count: snap().counts.pending })}
                    </span>
                    <Show when={snap().counts.removed > 0}>
                      <span class="s4d-count-chip removed">
                        {t('schedule4d.countRemoved', { count: snap().counts.removed })}
                      </span>
                    </Show>
                  </div>
                )}
              </Show>
            </div>

            {/* Export bar */}
            <div class="qto-export-bar">
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="s4d-export-json-btn"
                onClick={() => void handleExport('json')}
                title={t('schedule4d.exportJsonTitle')}
              >
                <Download size={11} />
                <span>{t('schedule4d.exportJsonBtn')}</span>
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="s4d-export-xml-btn"
                onClick={() => void handleExport('xml')}
                title={t('schedule4d.exportXmlTitle')}
              >
                <FileCode size={11} />
                <span>{t('schedule4d.exportXmlBtn')}</span>
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-xs"
                data-testid="s4d-export-csv-btn"
                onClick={() => void handleExport('csv')}
                title={t('schedule4d.exportCsvTitle')}
              >
                <FileSpreadsheet size={11} />
                <span>{t('schedule4d.exportCsvBtn')}</span>
              </button>
            </div>

            {/* Phase-grouped Mini-Gantt list */}
            <div class="s4d-gantt-list">
              <For each={res().phaseGroups}>
                {(group) => {
                  const groupSteps = () =>
                    res().schedule.steps.filter((s) => group.step_ids.includes(s.id));
                  const cursorPct = () =>
                    Math.max(0, Math.min(100, (currentDayIndex() / Math.max(1, res().totalDays)) * 100));
                  return (
                    <div class="s4d-phase-group">
                      <div class="s4d-phase-header">
                        <span>{group.phase}</span>
                        <span class="tabular-nums">{group.start_date}</span>
                      </div>
                      <For each={groupSteps()}>
                        {(step) => {
                          const state = () => evaluateStepState(step, s4dState().activeDate);
                          const leftPct = () =>
                            (diffDaysIso(res().minDate, step.start_date) / Math.max(1, res().totalDays)) * 100;
                          const widthPct = () =>
                            Math.max(3, (step.duration_days / Math.max(1, res().totalDays)) * 100);
                          return (
                            <div
                              class={`s4d-step-card state-${state()}`}
                              data-s4d-step={step.id}
                              onClick={() => handleJumpToStep(step)}
                              title={t('schedule4d.jumpStepTitle', { name: step.name })}
                            >
                              <div class="s4d-step-top">
                                <span class={`s4d-state-dot state-${state()}`} />
                                <span class="s4d-step-name" title={step.name}>
                                  {step.name}
                                </span>
                                <span class="s4d-step-meta tabular-nums">
                                  {t('schedule4d.stepElemCount', { count: stepMatchCount(step.id) })}
                                </span>
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-icon"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    schedule4dStore.removeStep(step.id);
                                  }}
                                  title={t('schedule4d.deleteStepTitle')}
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                              <div class="s4d-gantt-track">
                                <div
                                  class={`s4d-gantt-bar state-${state()}`}
                                  style={{
                                    left: `${leftPct().toFixed(2)}%`,
                                    width: `${widthPct().toFixed(2)}%`
                                  }}
                                />
                                <div
                                  class="s4d-gantt-cursor"
                                  style={{ left: `${cursorPct().toFixed(2)}%` }}
                                />
                              </div>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  );
                }}
              </For>
            </div>
          </>
        )}
      </Show>
    </div>
  );
};
