import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, type Component } from 'solid-js';
import { decodeXer, parseXer, type XerImport } from '../../domain/schedule4d/exchangeXer';
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FileCode,
  FileSpreadsheet,
  FileUp,
  Focus,
  GitBranch,
  Link2,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  ShieldCheck,
  Trash2,
  Undo2,
  Unlink2
} from './icons';
import type { ElementBoxes } from '../../domain/kernel/elementBoxes';
import type { FilePort, SaveFileOptions } from '../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import type { ConstructabilityIssue } from '../../domain/schedule4d/constructabilityTypes';
import {
  exportMsProjectXml,
  exportScheduleCsv,
  parseMsProjectXmlDetailed,
  parseScheduleCsv,
  parseScheduleJson,
  serializeScheduleJson
} from '../../domain/schedule4d/exchange';
import type {
  DetachedModelSummary,
  DetachedSelectionSummary
} from '../../domain/schedule4d/ganttBridge';
import {
  addDaysIso,
  build4dVisualSnapshot,
  diffDaysIso,
  evaluateStepState,
  generateScheduleFromModel,
  resolveScheduleDates,
  resolveScheduleElementMatches,
  stepBindingKey,
  type GuidIndexCache,
  type AutoScheduleStrategy
} from '../../domain/schedule4d/schedule';
import type { MeasureState } from '../../domain/schedule4d/quantityDuration';
import { everyBaselineStep } from '../../domain/schedule4d/tracking';
import type { ScheduleStep, Visual4dPreset } from '../../domain/schedule4d/types';
import type { DisplayTarget } from '../viewer/displayRule';
import {
  alignmentStore,
  schedule4dStore,
  selectionSetsStore,
  useStore,
  type Unscheduled4dMode
} from '../stores';
import { t } from '../i18n';
import { ConstructabilitySection } from './ConstructabilitySection';
import { isPlausibleDate } from './gantt/ganttLayout';
import { GanttTaskEditor } from './gantt/GanttTaskEditor';

interface Schedule4dPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  getElementBoxes?: (modelId: ModelId) => ElementBoxes | undefined;
  kernel: Pick<KernelPort, 'findElements' | 'getElementDetails' | 'elementMesh' | 'detectSweptCollisions'>;
  filePort?: Pick<FilePort, 'saveFile'>;
  onIsolate: (target: DisplayTarget) => void;
  modelSummary?: DetachedModelSummary;
  selectedElement?: DetachedSelectionSummary | null;
  onOpenDetachedGantt?: () => void;
  onFocusStep3d?: (stepId: string, isolate: boolean) => void;
  onLinkSelectedToStep?: (stepId: string) => void;
  measured: MeasureState | null;
  onMeasureStep: (requestId: string, stepId: string) => void;
  onCancelMeasure: (requestId: string) => void;
  onHighlightUnlinked?: () => void;
  onStartPickEquipmentBase?: (equipmentId: string) => void;
  onCancelPickEquipmentBase?: () => void;
  onInspectIssue?: (issue: ConstructabilityIssue) => void;
  onClearInspectIssue?: () => void;
  onSaveIssueAsBcf?: (issue: ConstructabilityIssue) => Promise<void>;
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
  const savedSets = createMemo(() => setsState().sets);
  const activeSchedule = createMemo(() => s4dState().schedule);

  const [autoStrategy, setAutoStrategy] = createSignal<AutoScheduleStrategy>('storey');
  const [playing, setPlaying] = createSignal(false);
  const [speedDaysPerSec, setSpeedDaysPerSec] = createSignal<number>(5);
  const [resolving, setResolving] = createSignal(false);
  const [statusMsg, setStatusMsg] = createSignal<string | null>(null);
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);
  const [subTab, setSubTab] = createSignal<'timeline' | 'checks'>('timeline');

  // Create or edit task target: `{ stepId: null }` for new task, `{ stepId: id }` for editing.
  const [editorTarget, setEditorTarget] = createSignal<{ stepId: string | null } | null>(null);

  const resolved = createMemo(() => {
    const sched = activeSchedule();
    return sched ? resolveScheduleDates(sched) : null;
  });

  const currentDayIndex = createMemo(() => {
    const r = resolved();
    if (!r) return 0;
    const d = diffDaysIso(r.minDate, s4dState().activeDate);
    return Math.max(0, Math.min(r.totalDays, d));
  });

  const fallbackModelSummary = createMemo<DetachedModelSummary>(() => ({
    readyCount: readyModels().length,
    totalElements: 0,
    unlinkedCount: 0,
    storeys: [],
    classes: [],
    selectionSets: savedSets().map((s) => ({ id: s.id, name: s.name, colorHex: s.colorHex }))
  }));
  const activeModelSummary = () => props.modelSummary ?? fallbackModelSummary();

  // Close editor if the edited step was removed (e.g. from the detached 2nd-monitor window).
  createEffect(() => {
    const target = editorTarget();
    if (target?.stepId && !resolved()?.schedule.steps.some((s) => s.id === target.stepId)) {
      setEditorTarget(null);
    }
  });

  // Resolve the IFC elements of each task when a binding, the models or the F6 sets change. Dates,
  // names and colours do not decide what a task matches, so dragging a bar resolves nothing.
  const bindingSig = createMemo(() =>
    (activeSchedule()?.steps ?? []).map((s) => `${s.id}:${stepBindingKey(s)}`).join('\n')
  );
  const matchesResetCount = createMemo(() => s4dState().matchesResetCount);
  let resolveTicket = 0;
  let guidCache: GuidIndexCache = new Map();
  createEffect(
    on([modelSig, matchesResetCount], () => {
      guidCache = new Map();
    })
  );
  createEffect(
    on(
      [bindingSig, modelSig, savedSets, matchesResetCount],
      () => {
        const sched = activeSchedule();
        const ticket = ++resolveTicket;
        if (!sched || readyModels().length === 0) {
          setResolving(false);
          return;
        }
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
          )?.alignment.name,
          guidCache
        })
          .then((matches) => {
            if (ticket === resolveTicket) {
              schedule4dStore.setStepMatches(matches);
            }
          })
          .catch((err: unknown) => {
            // A model closed meanwhile starts a new resolution, which replaces this one.
            if (ticket !== resolveTicket) return;
            setErrorMsg(
              t('schedule4d.resolveError', {
                message: err instanceof Error ? err.message : t('common.unknownError')
              })
            );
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
        useTaskColors: st.useTaskColors,
        unscheduledMode: st.unscheduledMode,
        variance: st.visualPreset === 'variance'
      }
    );
  });

  const stepMatchCount = (stepId: string): number => {
    const byModel = s4dState().stepMatches[stepId];
    if (!byModel) return 0;
    return Object.values(byModel).reduce((sum, ids) => sum + ids.length, 0);
  };

  /** The P6 file just imported, when it has more projects to choose from. */
  const [xerSource, setXerSource] = createSignal<{ text: string; projects: XerImport['projects']; projectId: string } | null>(
    null
  );
  const importXer = (text: string, projectId?: string) => {
    const { schedule, warnings, projects } = parseXer(text, projectId);
    if (schedule.steps.length === 0) throw new Error(t('schedule4d.xerNoTasks'));
    const notices: string[] = [];
    const note = (count: number, message: (vars: { count: number }) => string) => {
      if (count > 0) notices.push(message({ count }));
    };
    note(warnings.skippedActivities, (v) => t('schedule4d.xerSkipped', v));
    note(warnings.externalLinks, (v) => t('schedule4d.xerExternalLinks', v));
    note(warnings.otherCalendars, (v) => t('schedule4d.xerCalendars', v));
    note(warnings.unsupportedConstraints, (v) => t('schedule4d.importConstraints', v));
    note(warnings.shiftedTasks, (v) => t('schedule4d.importShifted', v));
    note(warnings.droppedResources, (v) => t('schedule4d.importResources', v));
    note(warnings.droppedAssignments, (v) => t('schedule4d.importAssignments', v));
    note(warnings.calendarExceptions, (v) => t('schedule4d.importExceptions', v));
    note(warnings.droppedCosts, (v) => t('schedule4d.importCosts', v));
    setStatusMsg(notices.length > 0 ? notices.join(' ') : null);
    const current = projectId ?? projects.find((p) => p.name === schedule.project_name)?.id ?? projects[0]?.id ?? '';
    setXerSource(projects.length > 1 ? { text, projects, projectId: current } : null);
    schedule4dStore.setSchedule(schedule, { enable: true });
  };
  const showImportError = (err: unknown) =>
    setErrorMsg(
      t('schedule4d.importError', { message: err instanceof Error ? err.message : t('common.unknownError') })
    );

  const handleImportFile = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const lower = file.name.toLowerCase();
      setXerSource(null);
      if (lower.endsWith('.xer')) {
        importXer(decodeXer(new Uint8Array(await file.arrayBuffer())));
        return;
      }
      const text = await file.text();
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
        if (imported.warnings.summaryLinks > 0) {
          notices.push(t('schedule4d.importSummaryLinks', { count: imported.warnings.summaryLinks }));
        }
        if (imported.warnings.unsupportedConstraints > 0) {
          notices.push(
            t('schedule4d.importConstraints', { count: imported.warnings.unsupportedConstraints })
          );
        }
        if (imported.warnings.inactiveTasks > 0) {
          notices.push(t('schedule4d.importInactive', { count: imported.warnings.inactiveTasks }));
        }
        if (imported.warnings.droppedResources > 0) {
          notices.push(t('schedule4d.importResources', { count: imported.warnings.droppedResources }));
        }
        if (imported.warnings.droppedAssignments > 0) {
          notices.push(t('schedule4d.importAssignments', { count: imported.warnings.droppedAssignments }));
        }
        if (imported.warnings.calendarExceptions > 0) {
          notices.push(t('schedule4d.importExceptions', { count: imported.warnings.calendarExceptions }));
        }
        if (imported.warnings.droppedCosts > 0) {
          notices.push(t('schedule4d.importCosts', { count: imported.warnings.droppedCosts }));
        }
        const moved = imported.warnings.movedTasks;
        if (moved.length > 0) {
          const names = moved.slice(0, 3).join(', ') + (moved.length > 3 ? '…' : '');
          notices.push(t('schedule4d.importMovedTasks', { count: moved.length, names }));
        }
        if (notices.length > 0) setStatusMsg(notices.join(' '));
      } else if (lower.endsWith('.csv')) {
        parsed = parseScheduleCsv(text, file.name.replace(/\.csv$/i, ''));
      } else {
        parsed = parseScheduleJson(text);
      }
      schedule4dStore.setSchedule(parsed, { enable: true });
    } catch (err) {
      showImportError(err);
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
    schedule4dStore.setSelectedStepId(step.id);
    schedule4dStore.setActiveDate(step.start_date);
    if (!s4dState().enabled) {
      const matches = s4dState().stepMatches[step.id];
      if (matches && Object.keys(matches).length > 0) {
        props.onIsolate({ by: 'search', label: step.name, matches });
      }
    }
  };

  const handleSaveStep = (step: ScheduleStep) => {
    schedule4dStore.upsertStep(step);
    schedule4dStore.setSelectedStepId(step.id);
    setEditorTarget(null);
  };

  return (
    <div class="s4d-panel" data-testid="schedule4d-panel">
      <input
        ref={fileInputRef}
        type="file"
        accept=".json,.xml,.csv,.xer"
        style={{ display: 'none' }}
        onChange={(e) => void handleImportFile(e)}
      />

      {/* Detachable 2-Monitor Gantt Planner Launcher */}
      <Show when={props.onOpenDetachedGantt}>
        <div class="s4d-detach-box">
          <button
            type="button"
            class={`btn btn-xs s4d-detach-btn ${s4dState().detachedOpen ? 'btn-secondary' : 'btn-primary'}`}
            data-testid="s4d-detach-gantt-btn"
            onClick={() => props.onOpenDetachedGantt?.()}
            title={t('gantt.detachTitle')}
          >
            <ExternalLink size={12} />
            <span>
              {s4dState().detachedOpen ? t('gantt.focusDetachedBtn') : t('gantt.detachBtn')}
            </span>
          </button>
          <Show when={s4dState().detachedOpen}>
            <span class="s4d-detached-badge">{t('gantt.detachedBadge')}</span>
          </Show>
        </div>
      </Show>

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
            onClick={() => setEditorTarget({ stepId: null })}
          >
            <Plus size={12} />
            <span>{t('schedule4d.newStepBtn')}</span>
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            disabled={!s4dState().canUndo}
            onClick={() => schedule4dStore.undo()}
            title={t('gantt.undoTitle')}
            aria-label={t('gantt.undoTitle')}
          >
            <Undo2 size={12} />
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-icon"
            disabled={!s4dState().canRedo}
            onClick={() => schedule4dStore.redo()}
            title={t('gantt.redoTitle')}
            aria-label={t('gantt.redoTitle')}
          >
            <Redo2 size={12} />
          </button>
          <Show when={resolved()}>
            <button
              type="button"
              class="btn btn-ghost btn-xs"
              onClick={() => {
                setPlaying(false);
                schedule4dStore.setSchedule(null);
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
      <Show when={xerSource()}>
        {(source) => (
          <label class="qto-status">
            {t('schedule4d.xerProject')}{' '}
            <select
              class="select"
              value={source().projectId}
              data-testid="s4d-xer-project"
              onChange={(e) => {
                setErrorMsg(null);
                const { value } = e.currentTarget;
                try {
                  importXer(source().text, value);
                } catch (err) {
                  e.currentTarget.value = source().projectId;
                  showImportError(err);
                }
              }}
            >
              <For each={source().projects}>{(p) => <option value={p.id}>{p.name}</option>}</For>
            </select>
          </label>
        )}
      </Show>
      <Show when={resolving()}>
        <div class="search-busy">{t('schedule4d.resolvingMatches')}</div>
      </Show>

      {/* Reusable Task Editor (create or edit existing tasks, links & 3D bindings) */}
      <Show when={editorTarget()} keyed>
        {(target) => (
          <div class="s4d-editor-wrap" data-testid="s4d-step-form">
            <GanttTaskEditor
              step={
                target.stepId
                  ? (resolved()?.schedule.steps.find((s) => s.id === target.stepId) ?? null)
                  : null
              }
              steps={resolved()?.schedule.steps ?? []}
              plan={resolved()?.schedule ?? {}}
              statusDate={resolved()?.schedule.status_date}
              baseline={everyBaselineStep(resolved()?.schedule ?? {})}
              equipment={resolved()?.schedule.site_equipment ?? []}
              modelSummary={activeModelSummary()}
              selectedElement={props.selectedElement ?? null}
              onSave={handleSaveStep}
              onCancel={() => setEditorTarget(null)}
              onDelete={(stepId) => {
                setEditorTarget(null);
                schedule4dStore.removeStep(stepId);
              }}
              onLinkSelected={props.onLinkSelectedToStep}
              onUnlinkGuid={(stepId, guid) => schedule4dStore.unlinkGuidsFromStep(stepId, [guid])}
              matchCount={target.stepId ? stepMatchCount(target.stepId) : 0}
              measured={props.measured}
              onMeasure={props.onMeasureStep}
              onCancelMeasure={props.onCancelMeasure}
            />
          </div>
        )}
      </Show>

      <Show
        when={resolved()}
        fallback={
          <Show when={!editorTarget()}>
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

            {/* Sub-tab switcher: Timeline vs Site & Constructability Checks */}
            <div class="s4d-subtabs" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={subTab() === 'timeline'}
                class={`btn btn-xs s4d-subtab-btn ${subTab() === 'timeline' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="s4d-subtab-timeline"
                onClick={() => setSubTab('timeline')}
              >
                <Activity size={11} />
                <span>{t('constructability.tabTimeline')}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={subTab() === 'checks'}
                class={`btn btn-xs s4d-subtab-btn ${subTab() === 'checks' ? 'btn-primary' : 'btn-secondary'}`}
                data-testid="s4d-subtab-checks"
                onClick={() => setSubTab('checks')}
              >
                <ShieldCheck size={11} />
                <span>{t('constructability.tabChecks')}</span>
                <Show when={(s4dState().constructabilityReport?.counts.total ?? 0) > 0}>
                  <span class="c4d-tab-badge tabular-nums">
                    {s4dState().constructabilityReport!.counts.total}
                  </span>
                </Show>
              </button>
            </div>

            <Show when={subTab() === 'checks'}>
              <ConstructabilitySection
                models={props.models}
                spatialTrees={props.spatialTrees}
                getElementBoxes={(mid) => props.getElementBoxes?.(mid)}
                kernel={props.kernel}
                onStartPickEquipmentBase={props.onStartPickEquipmentBase}
                onCancelPickEquipmentBase={props.onCancelPickEquipmentBase}
                onInspectIssue={props.onInspectIssue}
                onClearInspectIssue={props.onClearInspectIssue}
                onSaveIssueAsBcf={props.onSaveIssueAsBcf}
              />
            </Show>

            <Show when={subTab() === 'timeline'}>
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

              {/* Exact date inspection picker */}
              <div class="s4d-date-row">
                <label class="s4d-date-picker-label">
                  <span>{t('gantt.datePickerLabel')}</span>
                  <input
                    type="date"
                    class="input s4d-date-input tabular-nums"
                    data-testid="s4d-date-input"
                    min="1900-01-01"
                    max="2200-12-31"
                    value={s4dState().activeDate}
                    onInput={(e) => {
                      const val = e.currentTarget.value;
                      // While a year is being typed the field reports 0002, 0020, 0202…
                      if (isPlausibleDate(val)) {
                        setPlaying(false);
                        schedule4dStore.setActiveDate(val);
                      }
                    }}
                  />
                </label>
              </div>

              <div class="s4d-playback-row">
                <button
                  type="button"
                  class="btn btn-secondary btn-icon"
                  onClick={() => handleStepDelta(-1)}
                  title={t('schedule4d.prevDayTitle')}
                  aria-label={t('schedule4d.prevDayTitle')}
                >
                  <ChevronLeft size={12} />
                </button>
                <button
                  type="button"
                  class={`btn btn-icon ${playing() ? 'btn-primary' : 'btn-secondary'}`}
                  data-testid="s4d-play-btn"
                  onClick={handleTogglePlay}
                  title={playing() ? t('schedule4d.pauseTitle') : t('schedule4d.playTitle')}
                  aria-label={playing() ? t('schedule4d.pauseTitle') : t('schedule4d.playTitle')}
                >
                  <Show when={playing()} fallback={<Play size={12} />}>
                    <Pause size={12} />
                  </Show>
                </button>
                <button
                  type="button"
                  class="btn btn-secondary btn-icon"
                  onClick={() => handleStepDelta(1)}
                  title={t('schedule4d.nextDayTitle')}
                  aria-label={t('schedule4d.nextDayTitle')}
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
                aria-label={t('gantt.datePickerLabel')}
                aria-valuetext={s4dState().activeDate}
                value={currentDayIndex()}
                onInput={(e) => {
                  setPlaying(false);
                  const day = Number(e.currentTarget.value);
                  schedule4dStore.setActiveDate(addDaysIso(res().minDate, day));
                }}
              />

              {/* Visual preset + fine-grained 4D appearance options */}
              <div class="s4d-visual-opts">
                <label class="qto-inline-field">
                  <span>{t('gantt.presetLabel')}</span>
                  <select
                    class="select s4d-unsched-select"
                    data-testid="s4d-visual-preset"
                    value={s4dState().visualPreset}
                    onChange={(e) =>
                      schedule4dStore.setVisualPreset(e.currentTarget.value as Visual4dPreset)
                    }
                  >
                    <option value="status">{t('gantt.presetStatus')}</option>
                    <option value="variance" disabled={!res().schedule.baseline}>
                      {t('gantt.presetVariance')}
                    </option>
                    <option value="as-built">{t('gantt.presetAsBuilt')}</option>
                    <option value="task-colors">{t('gantt.presetTaskColors')}</option>
                  </select>
                </label>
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

              <div class="s4d-quick-tools">
                <button
                  type="button"
                  class={`btn btn-xs ${s4dState().showCriticalPath ? 'btn-primary' : 'btn-secondary'}`}
                  onClick={() => schedule4dStore.setShowCriticalPath(!s4dState().showCriticalPath)}
                  title={t('gantt.criticalPathTitle')}
                >
                  <GitBranch size={11} />
                  <span>{t('gantt.criticalPathLabel')}</span>
                </button>
                <Show when={props.onHighlightUnlinked && activeModelSummary().unlinkedCount > 0}>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    onClick={() => props.onHighlightUnlinked?.()}
                    title={t('gantt.unlinkedTitle')}
                  >
                    <Unlink2 size={11} />
                    <span>
                      {t('gantt.unlinkedCountBadge', { count: activeModelSummary().unlinkedCount })}
                    </span>
                  </button>
                </Show>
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
                  const groupSteps = () => {
                    const ids = new Set(group.step_ids);
                    return res().schedule.steps.filter((s) => ids.has(s.id));
                  };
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
                          const isCritical = () =>
                            s4dState().showCriticalPath &&
                            Boolean(res().cpmByStepId?.[step.id]?.isCritical);
                          const leftPct = () =>
                            (diffDaysIso(res().minDate, step.start_date) / Math.max(1, res().totalDays)) * 100;
                          // From the dates: a duration may count working days only.
                          const widthPct = () => {
                            const days = diffDaysIso(step.start_date, step.end_date);
                            return Math.min(
                              100 - leftPct(),
                              Math.max(1.5, (days / Math.max(1, res().totalDays)) * 100)
                            );
                          };
                          return (
                            <div
                              class={`s4d-step-card state-${state()} ${isCritical() ? 'is-critical' : ''} ${s4dState().selectedStepId === step.id ? 'is-selected' : ''}`}
                              data-s4d-step={step.id}
                              onClick={() => handleJumpToStep(step)}
                              title={t('schedule4d.jumpStepTitle', { name: step.name })}
                            >
                              <div class="s4d-step-top">
                                <span class={`s4d-state-dot state-${state()}`} />
                                <button
                                  type="button"
                                  class="s4d-step-name"
                                  aria-pressed={s4dState().selectedStepId === step.id}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleJumpToStep(step);
                                  }}
                                >
                                  {step.name}
                                </button>
                                <span class="s4d-step-meta tabular-nums">
                                  {t('schedule4d.stepElemCount', { count: stepMatchCount(step.id) })}
                                </span>
                                <Show when={props.selectedElement && props.onLinkSelectedToStep}>
                                  <button
                                    type="button"
                                    class="btn btn-ghost btn-icon"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      props.onLinkSelectedToStep?.(step.id);
                                    }}
                                    title={t('gantt.linkSelectedTitle')}
                                    aria-label={t('gantt.linkSelectedTitle')}
                                  >
                                    <Link2 size={11} />
                                  </button>
                                </Show>
                                <Show when={props.onFocusStep3d && stepMatchCount(step.id) > 0}>
                                  <button
                                    type="button"
                                    class="btn btn-ghost btn-icon"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      props.onFocusStep3d?.(step.id, false);
                                    }}
                                    title={t('gantt.focusStepTitle')}
                                    aria-label={t('gantt.focusStepTitle')}
                                  >
                                    <Focus size={11} />
                                  </button>
                                </Show>
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-icon"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditorTarget({ stepId: step.id });
                                  }}
                                  title={t('gantt.editStepTitle')}
                                  aria-label={t('gantt.editStepTitle')}
                                >
                                  <Pencil size={11} />
                                </button>
                                <button
                                  type="button"
                                  class="btn btn-ghost btn-icon"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    schedule4dStore.removeStep(step.id);
                                  }}
                                  title={t('schedule4d.deleteStepTitle')}
                                  aria-label={`${t('schedule4d.deleteStepTitle')}: ${step.name}`}
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                              <div class="s4d-gantt-track">
                                <div
                                  class={`s4d-gantt-bar state-${state()}`}
                                  style={{
                                    left: `${leftPct().toFixed(2)}%`,
                                    width: `${widthPct().toFixed(2)}%`,
                                    ...(s4dState().useTaskColors && step.color
                                      ? { background: step.color }
                                      : {})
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
            </Show>
          </>
        )}
      </Show>
    </div>
  );
};
