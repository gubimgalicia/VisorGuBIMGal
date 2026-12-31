import { createEffect, createMemo, createSignal, For, on, Show, type Component } from 'solid-js';
import { AlertTriangle, BookmarkPlus, Download, Eye, FileUp, Play, RefreshCw, X } from './icons';
import {
  bindAlignmentToModel,
  type HorizontalAlignment
} from '../../domain/alignment/landXml';
import type {
  ClashDxfConflictPolicy,
  ClashDxfRoundTripResult,
  ClashReport,
  ClashRule
} from '../../domain/clash/ClashTypes';
import type { FilePort, SaveFileOptions } from '../../domain/files/FilePort';
import type { KernelPort, SpatialTree } from '../../domain/kernel/KernelPort';
import type { ModelId, ModelRecord } from '../../domain/models/ModelRecord';
import {
  exportClashAlignmentZip,
  previewSingleClashSectionSvg
} from '../viewer/clashAlignmentExport';
import {
  buildClashDisplayEntries,
  buildClashRequest,
  collectClashCatalog,
  createPresetRule,
  PIPE_CLASH_CLASSES,
  STRUCTURE_CLASH_CLASSES,
  summarizeClashes,
  type ClashDisplayEntry,
  type ClashPresetId
} from '../viewer/clashDetector';
import { formatNumber, t, type I18nKey } from '../i18n';
import {
  evaluateSelectionSet,
  selectionSetToClashSpecs
} from '../../domain/selection/selectionSets';
import {
  build4dVisualSnapshot,
  filterClashSetsBy4d,
  resolveScheduleElementMatches,
  stepMatchesAreEmpty
} from '../../domain/schedule4d/schedule';
import { skippedReasons } from '../../domain/clash/clashRoundTrip';
import { parseIgnoreBelowMm, splitByPenetrationThreshold } from '../viewer/clashThreshold';
import {
  alignmentStore,
  clashStore,
  schedule4dStore,
  selectionSetsStore,
  useStore
} from '../stores';

interface ClashPanelProps {
  models: ModelRecord[];
  spatialTrees: Record<ModelId, SpatialTree>;
  kernel: Pick<
    KernelPort,
    | 'detectClashes'
    | 'elementMesh'
    | 'findElements'
    | 'getElementDetails'
    | 'exportClashAlignmentDxf'
    | 'applyClashDxfRoundTrip'
    | 'elementSlabSpan'
  >;
  filePort?: Pick<FilePort, 'saveFile'>;
  onInspectPair: (entry: ClashDisplayEntry) => void;
  onClearClashView: () => void;
  onSaveAsBcf: (entry: ClashDisplayEntry) => Promise<void>;
  onReloadPatchedModel?: (
    modelId: ModelId,
    patchedBytes: Uint8Array
  ) => Promise<{ model: ModelRecord; tree: SpatialTree | null } | null>;
}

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

const MAX_DISPLAY_ROWS = 200;

const SKIP_REASONS = new Set([
  'guid-mismatch',
  'guid-missing',
  'not-found',
  'not-a-product',
  'unsupported-placement',
  'no-representation-context',
  'invalid-points',
  'invalid-radius',
  'duplicate-edit',
  'already-applied',
  'metadata-incomplete',
  'invalid-number',
  'unsupported-transform',
  'duplicate-insert',
  'duplicate-polyline',
  'ambiguous-element',
  'out-of-range',
  'other-model',
  'edit-conflict'
]);

interface PendingRoundTripConflict {
  dxfBytes: Uint8Array;
  elements: { key: string; label: string }[];
}

function describeSkippedReasons(edits: Parameters<typeof skippedReasons>[0]): string {
  return Object.entries(skippedReasons(edits))
    .map(([reason, count]) => {
      const code = SKIP_REASONS.has(reason) ? reason : 'unknown';
      return `${count} ${t(`clash.roundTripReasons.${code}` as I18nKey)}`;
    })
    .join(', ');
}

const PRESET_PIPES_SENTINEL = '__preset_pipes__';
const PRESET_STRUCTURE_SENTINEL = '__preset_structure__';

export const ClashPanel: Component<ClashPanelProps> = (props) => {
  const readyModels = createMemo(() => props.models.filter((m) => m.status === 'ready'));
  const catalog = createMemo(() => collectClashCatalog(readyModels(), props.spatialTrees));

  const clashPrefs = useStore(clashStore);
  const selectionSetsState = useStore(selectionSetsStore);
  const s4dState = useStore(schedule4dStore);
  const savedSelectionSets = () => selectionSetsState().sets;
  const [selectionSetA, setSelectionSetA] = createSignal<string>('');
  const [selectionSetB, setSelectionSetB] = createSignal<string>('');
  const [filterBy4dDate, setFilterBy4dDate] = createSignal<boolean>(false);
  const preset = () => clashPrefs().preset;
  const setPreset = (v: ClashPresetId) => clashStore.setRulePrefs({ preset: v });
  const [modelA, setModelA] = createSignal<ModelId | '*'>('*');
  const [modelB, setModelB] = createSignal<ModelId | '*'>('*');
  const classA = () => clashPrefs().classA;
  const setClassA = (v: string) => clashStore.setRulePrefs({ classA: v });
  const classB = () => clashPrefs().classB;
  const setClassB = (v: string) => clashStore.setRulePrefs({ classB: v });
  const storeyA = () => clashPrefs().storeyA;
  const setStoreyA = (v: string) => clashStore.setRulePrefs({ storeyA: v });
  const storeyB = () => clashPrefs().storeyB;
  const setStoreyB = (v: string) => clashStore.setRulePrefs({ storeyB: v });
  const clearanceText = () => clashPrefs().clearanceText;
  const setClearanceText = (v: string) => clashStore.setRulePrefs({ clearanceText: v });
  // K1: hard clashes below this penetration are left out of the list, the counts, the DXF/CSV
  // export and BCF. It filters the current result; it does not run the detection again.
  const ignoreBelowText = () => clashPrefs().ignoreBelowText;
  const setIgnoreBelowText = (v: string) => clashStore.setRulePrefs({ ignoreBelowText: v });
  const showIgnored = () => clashPrefs().showIgnored;
  const setShowIgnored = (v: boolean | ((prev: boolean) => boolean)) => {
    const next = typeof v === 'function' ? v(clashStore.getState().showIgnored) : v;
    clashStore.setRulePrefs({ showIgnored: next });
  };
  const ignoreBelowMm = createMemo(() => parseIgnoreBelowMm(ignoreBelowText()));

  const [report, setReport] = createSignal<ClashReport | null>(null);
  const [entries, setEntries] = createSignal<ClashDisplayEntry[]>([]);
  const [activeId, setActiveId] = createSignal<string | null>(null);
  const [kindFilter, setKindFilter] = createSignal<'all' | 'hard' | 'soft'>('all');
  const [busy, setBusy] = createSignal(false);
  const [savingBcfId, setSavingBcfId] = createSignal<string | null>(null);
  const [progressText, setProgressText] = createSignal<string>('');
  const [error, setError] = createSignal<string | null>(null);
  let latestRun = 0;
  let initializedModelsCount = 0;

  // F4 & F5: Shared LandXML alignment store (L1), batch DXF export & DXF -> STEP round-trip state
  let roundTripDxfInputRef: HTMLInputElement | undefined;
  let exportAbort: AbortController | null = null;
  const alignmentState = useStore(alignmentStore);
  const alignmentEntries = () => alignmentState().entries;
  const alignments = createMemo<HorizontalAlignment[]>(() =>
    alignmentEntries().map((e) => e.alignment)
  );
  const activeEntry = createMemo(() => {
    const st = alignmentState();
    return st.entries.find((e) => e.id === st.activeId) ?? st.entries[0] ?? null;
  });
  const selectedAlignmentIdx = createMemo(() => {
    const cur = activeEntry();
    if (!cur) return 0;
    const idx = alignmentEntries().findIndex((e) => e.id === cur.id);
    return idx >= 0 ? idx : 0;
  });
  const landXmlFileName = () => activeEntry()?.fileName ?? null;
  const mergeToleranceText = () => clashPrefs().mergeToleranceText;
  const setMergeToleranceText = (v: string) => clashStore.setRulePrefs({ mergeToleranceText: v });
  const [exportBusy, setExportBusy] = createSignal(false);
  const [roundTripBusy, setRoundTripBusy] = createSignal(false);
  const [exportProgressText, setExportProgressText] = createSignal<string>('');
  const [exportStatus, setExportStatus] = createSignal<string | null>(null);
  const [exportError, setExportError] = createSignal<string | null>(null);
  const [roundTripResult, setRoundTripResult] = createSignal<ClashDxfRoundTripResult | null>(null);
  const [pendingConflict, setPendingConflict] = createSignal<PendingRoundTripConflict | null>(null);
  const [previewBusyId, setPreviewBusyId] = createSignal<string | null>(null);
  const [svgPreview, setSvgPreview] = createSignal<{
    svg: string;
    pkLabel: string;
    depthMm: number;
    orientation: 'transverse' | 'longitudinal';
  } | null>(null);

  const selectedAlignment = createMemo(() => activeEntry()?.alignment ?? null);
  const primaryModel = createMemo(
    () => readyModels().find((m) => m.id === modelA()) ?? readyModels()[0] ?? null
  );
  const boundAlignment = createMemo(() => {
    const sel = selectedAlignment();
    if (!sel) return null;
    const pm = primaryModel();
    return bindAlignmentToModel(sel, pm?.coordinateReference, pm?.bounds);
  });

  // Sync sensible default pair when models are loaded or removed.
  createEffect(() => {
    const ready = readyModels();
    const curA = modelA();
    const curB = modelB();
    const curPreset = preset();
    const validIds = new Set(ready.map((m) => m.id));
    if (ready.length === 0) {
      setReport(null);
      setEntries([]);
      setActiveId(null);
      initializedModelsCount = 0;
      return;
    }
    if (initializedModelsCount !== ready.length && curPreset === 'all-vs-all') {
      initializedModelsCount = ready.length;
      setModelA(ready[0].id);
      setModelB(ready[1]?.id ?? ready[0].id);
      return;
    }
    if (curA !== '*' && !validIds.has(curA)) setModelA(ready[0].id);
    if (curB !== '*' && !validIds.has(curB)) setModelB(ready[1]?.id ?? ready[0].id);
  });

  // Clear selectionSetA/B if the referenced saved set was deleted.
  createEffect(() => {
    const validSetIds = new Set(savedSelectionSets().map((s) => s.id));
    if (selectionSetA() && !validSetIds.has(selectionSetA())) setSelectionSetA('');
    if (selectionSetB() && !validSetIds.has(selectionSetB())) setSelectionSetB('');
  });

  const applyPreset = (nextPreset: ClashPresetId) => {
    setPreset(nextPreset);
    if (nextPreset === 'custom') return;
    setSelectionSetA('');
    setSelectionSetB('');
    const rule = createPresetRule(nextPreset, readyModels(), catalog().classes);
    setModelA(rule.setA.modelId);
    setModelB(rule.setB.modelId);
    setStoreyA('');
    setStoreyB('');
    if (nextPreset === 'pipes-vs-structure') {
      setClassA(PRESET_PIPES_SENTINEL);
      setClassB(PRESET_STRUCTURE_SENTINEL);
    } else {
      setClassA('');
      setClassB('');
    }
  };

  const resolveClassList = (val: string): string[] => {
    if (!val) return [];
    const classes = catalog().classes;
    if (val === PRESET_PIPES_SENTINEL) {
      const present = PIPE_CLASH_CLASSES.filter((c) => classes.includes(c));
      return present.length > 0 ? present : [...PIPE_CLASH_CLASSES];
    }
    if (val === PRESET_STRUCTURE_SENTINEL) {
      const present = STRUCTURE_CLASH_CLASSES.filter((c) => classes.includes(c));
      return present.length > 0 ? present : [...STRUCTURE_CLASH_CLASSES];
    }
    return [val];
  };

  const executeClashDetection = async (
    activeReadyModels: ModelRecord[],
    activeSpatialTrees: Record<ModelId, SpatialTree>
  ): Promise<ClashDisplayEntry[] | null> => {
    if (!props.kernel.detectClashes) {
      setError(t('clash.unsupportedKernel'));
      return null;
    }
    const ticket = ++latestRun;
    setBusy(true);
    setError(null);
    setProgressText('');
    try {
      const activeCatalog = collectClashCatalog(activeReadyModels, activeSpatialTrees);
      const parsedClearance = Number(clearanceText().replace(',', '.'));
      const clearanceMm = Number.isFinite(parsedClearance) && parsedClearance > 0 ? parsedClearance : 0;
      const rule: ClashRule = {
        name: preset(),
        setA: {
          modelId: modelA(),
          ifcClasses: resolveClassList(classA()),
          storeys: storeyA() ? [storeyA()] : []
        },
        setB: {
          modelId: modelB(),
          ifcClasses: resolveClassList(classB()),
          storeys: storeyB() ? [storeyB()] : []
        },
        clearanceMm
      };
      const request = buildClashRequest(rule, activeReadyModels, activeCatalog);
      const setObjA = selectionSetA()
        ? savedSelectionSets().find((s) => s.id === selectionSetA()) ?? null
        : null;
      const setObjB = selectionSetB()
        ? savedSelectionSets().find((s) => s.id === selectionSetB()) ?? null
        : null;
      if (setObjA || setObjB) {
        const evalCtx = {
          models: activeReadyModels,
          spatialTrees: activeSpatialTrees,
          kernel: props.kernel,
          alignments: alignments(),
          activeAlignmentName: activeEntry()?.alignment.name
        };
        if (setObjA) {
          const matchesA = await evaluateSelectionSet(setObjA, evalCtx);
          request.setA = selectionSetToClashSpecs(matchesA);
        }
        if (setObjB) {
          const matchesB = await evaluateSelectionSet(setObjB, evalCtx);
          request.setB = selectionSetToClashSpecs(matchesB);
        }
      }
      // S4D: Filter clash sets to elements physically present on site at the active 4D date.
      const s4d = s4dState();
      if (filterBy4dDate() && s4d.schedule) {
        let stepMatches = s4d.stepMatches;
        if (stepMatchesAreEmpty(stepMatches)) {
          stepMatches = await resolveScheduleElementMatches(s4d.schedule, {
            models: activeReadyModels,
            spatialTrees: activeSpatialTrees,
            kernel: props.kernel,
            selectionSets: savedSelectionSets(),
            alignments: alignments(),
            activeAlignmentName: activeEntry()?.alignment.name
          });
          schedule4dStore.setStepMatches(stepMatches);
        }
        const snap4d = build4dVisualSnapshot(
          s4d.schedule,
          s4d.activeDate,
          stepMatches,
          activeReadyModels.map((m) => m.id),
          { unscheduledMode: s4d.unscheduledMode }
        );
        const allIdsByModel = new Map<ModelId, number[]>();
        for (const meta of activeCatalog.elementsByKey.values()) {
          let list = allIdsByModel.get(meta.modelId);
          if (!list) {
            list = [];
            allIdsByModel.set(meta.modelId, list);
          }
          list.push(meta.expressId);
        }
        const filterOptions = {
          keepUnscheduled: s4d.unscheduledMode === 'show',
          allElementIds: (modelId: ModelId) => allIdsByModel.get(modelId) ?? []
        };
        request.setA = filterClashSetsBy4d(request.setA, snap4d, filterOptions);
        request.setB = filterClashSetsBy4d(request.setB, snap4d, filterOptions);
      }
      const result = await props.kernel.detectClashes(request, (phase, pct) => {
        if (ticket === latestRun) {
          setProgressText(t('app.statusPhaseProgress', { phase, pct }));
        }
      });
      if (ticket !== latestRun) return null;
      const built = buildClashDisplayEntries(result, activeCatalog);
      setReport(result);
      setEntries(built);
      setActiveId(null);
      setKindFilter('all');
      return built;
    } catch (err) {
      if (ticket !== latestRun) return null;
      setError(err instanceof Error ? err.message : t('clash.errorFallback'));
      return null;
    } finally {
      if (ticket === latestRun) {
        setBusy(false);
        setProgressText('');
      }
    }
  };

  const handleRun = async (event: SubmitEvent) => {
    event.preventDefault();
    await executeClashDetection(readyModels(), props.spatialTrees);
  };

  const handleClear = () => {
    latestRun++;
    setReport(null);
    setEntries([]);
    setActiveId(null);
    setError(null);
    setShowIgnored(false);
    props.onClearClashView();
  };

  /** What the user changed of where models are placed: results found before no longer hold. */
  const placementChanges = createMemo(() =>
    JSON.stringify(
      props.models.flatMap(({ id, georeference: geo }) =>
        geo && (!geo.settings.enabled || geo.settings.crsId || geo.settings.useSiteElevation)
          ? [[id, geo.settings]]
          : []
      )
    )
  );
  createEffect(on(placementChanges, () => report() && handleClear(), { defer: true }));

  const handleSelectEntry = (entry: ClashDisplayEntry) => {
    setActiveId(entry.id);
    props.onInspectPair(entry);
  };

  const handleSaveEntryBcf = async (event: MouseEvent, entry: ClashDisplayEntry) => {
    event.stopPropagation();
    setSavingBcfId(entry.id);
    setActiveId(entry.id);
    try {
      await props.onSaveAsBcf(entry);
    } finally {
      setSavingBcfId(null);
    }
  };

  const triggerSharedLandXmlPicker = () => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="landxml-file-input"]');
    input?.click();
  };

  const thresholdSplit = createMemo(() => splitByPenetrationThreshold(entries(), ignoreBelowMm()));
  const summary = createMemo(() => summarizeClashes(thresholdSplit().kept));
  const filteredEntries = createMemo(() => {
    const kept = thresholdSplit().kept;
    if (kindFilter() === 'all') return kept;
    return kept.filter((e) => e.kind === kindFilter());
  });

  const handleExportDxfZip = async () => {
    const bound = boundAlignment();
    const list = filteredEntries();
    if (!bound || list.length === 0) return;
    const abort = new AbortController();
    exportAbort = abort;
    setExportBusy(true);
    setExportError(null);
    setExportStatus(null);
    setExportProgressText('');
    try {
      const parsedTol = Number(mergeToleranceText().replace(',', '.'));
      const mergeToleranceMm = Number.isFinite(parsedTol) && parsedTol >= 0 ? parsedTol : 20;
      const result = await exportClashAlignmentZip(
        list,
        readyModels().map((m) => m.id),
        bound,
        props.kernel,
        {
          mergeToleranceMm,
          signal: abort.signal,
          onProgress: (phase, pct) => {
            setExportProgressText(t('app.statusPhaseProgress', { phase, pct }));
          }
        }
      );
      await saveOutputWithFallback(props.filePort, {
        defaultName: result.fileName,
        content: result.zipBytes,
        mimeType: 'application/zip',
        filterName: 'ZIP',
        extensions: ['zip']
      });
      setExportStatus(t('clash.exportDoneStatus', { count: result.sections.length }));
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setExportStatus(t('clash.exportCancelledStatus'));
      } else {
        setExportError(err instanceof Error ? err.message : t('clash.exportErrorFallback'));
      }
    } finally {
      exportAbort = null;
      setExportBusy(false);
      setExportProgressText('');
    }
  };

  const handleCancelExport = () => {
    exportAbort?.abort();
  };

  const runRoundTrip = async (dxfBytes: Uint8Array, conflict: ClashDxfConflictPolicy) => {
    const pm = primaryModel();
    if (!props.kernel.applyClashDxfRoundTrip || !pm) return;
    setRoundTripBusy(true);
    setExportError(null);
    setExportStatus(t('clash.roundTripBusyStatus'));
    try {
      const rtResult = await props.kernel.applyClashDxfRoundTrip(pm.id, dxfBytes, { conflict });
      const conflicted = rtResult.edits.filter(
        (e) => e.status === 'skipped' && e.reason === 'edit-conflict'
      );
      if (conflict === 'ask' && conflicted.length > 0) {
        const elements = new Map<string, string>();
        for (const e of conflicted) {
          const key = `${e.modelId ?? ''}#${e.expressId}`;
          elements.set(key, e.globalId ? `#${e.expressId} ${e.globalId}` : `#${e.expressId}`);
        }
        setPendingConflict({
          dxfBytes,
          elements: [...elements].map(([key, label]) => ({ key, label }))
        });
        setExportStatus(null);
        return;
      }
      const reasons = describeSkippedReasons(rtResult.edits);
      if (rtResult.edits.length === 0) {
        setExportStatus(t('clash.roundTripNoEdits'));
        return;
      }
      const patchedNow =
        rtResult.patchedModels ??
        (rtResult.applied > 0
          ? [{ modelId: rtResult.modelId, patchedIfcBytes: rtResult.patchedIfcBytes, applied: rtResult.applied }]
          : []);
      setRoundTripResult((prev) => {
        const byModel = new Map((prev?.patchedModels ?? []).map((m) => [m.modelId, m]));
        for (const m of patchedNow) byModel.set(m.modelId, m);
        return { ...rtResult, patchedModels: [...byModel.values()] };
      });
      if (rtResult.applied === 0) {
        setExportStatus(null);
        setExportError(t('clash.roundTripAllSkipped', { skipped: rtResult.skipped, reasons }));
        return;
      }

      let nextModels = readyModels();
      let nextTrees = props.spatialTrees;
      if (props.onReloadPatchedModel) {
        for (const patched of patchedNow) {
          const reloaded = await props.onReloadPatchedModel(patched.modelId, patched.patchedIfcBytes);
          if (reloaded) {
            nextModels = nextModels.map((m) => (m.id === reloaded.model.id ? reloaded.model : m));
            if (reloaded.tree) {
              nextTrees = { ...nextTrees, [reloaded.model.id]: reloaded.tree };
            }
          }
        }
      }

      const newEntries = await executeClashDetection(nextModels, nextTrees);
      const remaining = splitByPenetrationThreshold(newEntries ?? entries(), ignoreBelowMm()).kept.length;
      setExportStatus(
        rtResult.skipped > 0
          ? t('clash.roundTripDoneWithSkipped', {
              applied: rtResult.applied,
              skipped: rtResult.skipped,
              reasons,
              remaining
            })
          : t('clash.roundTripDoneStatus', {
              applied: rtResult.applied,
              remaining
            })
      );
    } catch (err) {
      setExportStatus(null);
      setExportError(err instanceof Error ? err.message : t('clash.roundTripErrorFallback'));
    } finally {
      setRoundTripBusy(false);
    }
  };

  const handleReimportDxf = async (event: Event & { currentTarget: HTMLInputElement }) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file || !props.kernel.applyClashDxfRoundTrip || !primaryModel()) return;
    setPendingConflict(null);
    await runRoundTrip(new Uint8Array(await file.arrayBuffer()), 'ask');
  };

  const handleResolveConflict = (policy: Exclude<ClashDxfConflictPolicy, 'ask'> | 'cancel') => {
    const pending = pendingConflict();
    setPendingConflict(null);
    if (!pending) return;
    if (policy === 'cancel') {
      setExportStatus(t('clash.roundTripConflictCancelled'));
      return;
    }
    void runRoundTrip(pending.dxfBytes, policy);
  };

  const handleDownloadPatchedIfc = async () => {
    const rt = roundTripResult();
    if (!rt) return;
    for (const patched of rt.patchedModels ?? []) {
      const targetModel = readyModels().find((m) => m.id === patched.modelId);
      const origName = targetModel?.fileName ?? 'model.ifc';
      const patchedName = origName.replace(/\.ifc$/i, '') + '_patched.ifc';
      await saveOutputWithFallback(props.filePort, {
        defaultName: patchedName,
        content: patched.patchedIfcBytes,
        mimeType: 'application/x-step',
        filterName: 'IFC',
        extensions: ['ifc']
      });
    }
  };

  const handleDownloadRoundTripCsv = async () => {
    const rt = roundTripResult();
    if (!rt) return;
    const targetModel = readyModels().find((m) => m.id === rt.modelId) ?? primaryModel();
    const origName = (targetModel?.fileName ?? 'model').replace(/\.ifc$/i, '');
    await saveOutputWithFallback(props.filePort, {
      defaultName: `${origName}_roundtrip_changes.csv`,
      content: rt.auditCsv,
      mimeType: 'text/csv;charset=utf-8',
      filterName: 'CSV',
      extensions: ['csv']
    });
  };

  const handlePreviewSvg = async (event: MouseEvent, entry: ClashDisplayEntry) => {
    event.stopPropagation();
    const bound = boundAlignment();
    if (!bound) return;
    setPreviewBusyId(entry.id);
    setExportError(null);
    try {
      const preview = await previewSingleClashSectionSvg(
        entry,
        readyModels().map((m) => m.id),
        bound,
        props.kernel
      );
      setSvgPreview(preview);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : t('clash.exportErrorFallback'));
    } finally {
      setPreviewBusyId(null);
    }
  };

  const pipeMatchCount = createMemo(
    () => PIPE_CLASH_CLASSES.filter((c) => catalog().classes.includes(c)).length
  );
  const structMatchCount = createMemo(
    () => STRUCTURE_CLASH_CLASSES.filter((c) => catalog().classes.includes(c)).length
  );
  const visibleEntries = createMemo(() => filteredEntries().slice(0, MAX_DISPLAY_ROWS));
  const hiddenCount = createMemo(() => Math.max(0, filteredEntries().length - visibleEntries().length));
  const thresholdMmText = createMemo(() => formatNumber(ignoreBelowMm(), { maximumFractionDigits: 1 }));

  const ClashCard: Component<{ entry: ClashDisplayEntry; ignored: boolean }> = (cardProps) => {
    const isSelected = () => activeId() === cardProps.entry.id;
    const mmVal = () =>
      cardProps.entry.kind === 'hard'
        ? formatNumber(cardProps.entry.penetrationM * 1000, { maximumFractionDigits: 1 })
        : formatNumber(cardProps.entry.gapM * 1000, { maximumFractionDigits: 1 });

    return (
      <div
        class={`clash-card ${cardProps.entry.kind} ${cardProps.ignored ? 'ignored' : ''} ${isSelected() ? 'active' : ''}`}
        onClick={() => handleSelectEntry(cardProps.entry)}
        title={t('clash.inspectPairTitle')}
        data-clash-id={cardProps.entry.id}
        data-clash-kind={cardProps.entry.kind}
        data-clash-ignored={cardProps.ignored ? 'true' : undefined}
      >
        <div class="clash-card-top">
          <span class={`clash-badge ${cardProps.entry.kind}`}>
            <AlertTriangle size={11} />
            <span>
              {cardProps.entry.kind === 'hard' ? t('clash.kindHard') : t('clash.kindSoft')}
            </span>
          </span>
          <span class="clash-metric tabular-nums">
            {cardProps.entry.kind === 'hard'
              ? t('clash.penetrationLabel', { mm: mmVal() })
              : t('clash.gapLabel', { mm: mmVal() })}
          </span>
          <Show when={!cardProps.ignored && boundAlignment() && props.kernel.exportClashAlignmentDxf}>
            <button
              type="button"
              class="btn btn-secondary btn-xs"
              disabled={previewBusyId() === cardProps.entry.id}
              onClick={(e) => void handlePreviewSvg(e, cardProps.entry)}
              title={t('clash.previewSvgTitle')}
            >
              <Eye size={12} />
              <span>{t('clash.previewSvgBtn')}</span>
            </button>
          </Show>
          <Show when={!cardProps.ignored}>
            <button
              type="button"
              class="btn btn-secondary btn-xs clash-bcf-btn"
              disabled={savingBcfId() === cardProps.entry.id}
              onClick={(e) => void handleSaveEntryBcf(e, cardProps.entry)}
              title={t('clash.saveBcfTitle')}
            >
              <BookmarkPlus size={12} />
              <span>{t('clash.saveBcfBtn')}</span>
            </button>
          </Show>
        </div>

        <div class="clash-pair-body">
          <div class="clash-elem clash-elem-a">
            <div class="clash-elem-name">
              {t('clash.pairElementLine', {
                name: cardProps.entry.metaA.name,
                type: cardProps.entry.metaA.type
              })}
            </div>
            <div class="clash-elem-meta">
              {cardProps.entry.metaA.storey
                ? t('clash.pairMetaLine', {
                    model: cardProps.entry.metaA.modelName,
                    storey: cardProps.entry.metaA.storey
                  })
                : t('clash.pairMetaNoStorey', { model: cardProps.entry.metaA.modelName })}
            </div>
          </div>
          <div class="clash-elem clash-elem-b">
            <div class="clash-elem-name">
              {t('clash.pairElementLine', {
                name: cardProps.entry.metaB.name,
                type: cardProps.entry.metaB.type
              })}
            </div>
            <div class="clash-elem-meta">
              {cardProps.entry.metaB.storey
                ? t('clash.pairMetaLine', {
                    model: cardProps.entry.metaB.modelName,
                    storey: cardProps.entry.metaB.storey
                  })
                : t('clash.pairMetaNoStorey', { model: cardProps.entry.metaB.modelName })}
            </div>
          </div>
          <Show when={cardProps.entry.volumeM3 !== undefined}>
            <div class="clash-volume tabular-nums">
              {t('clash.volumeLabel', {
                cm3: formatNumber(cardProps.entry.volumeM3! * 1e6, { maximumFractionDigits: 1 })
              })}
            </div>
          </Show>
        </div>
      </div>
    );
  };

  return (
    <Show
      when={readyModels().length > 0}
      fallback={<div class="clash-empty">{t('clash.needModel')}</div>}
    >
      <div class="clash-panel">
        <Show when={clashPrefs().notSaved}>
          <p class="session-not-saved" role="status" data-testid="clash-not-saved">
            <AlertTriangle size={14} />
            <span>{t('clash.notSaved')}</span>
          </p>
        </Show>
        <form class="clash-form" onSubmit={(e) => void handleRun(e)}>
          <label class="clash-field">
            <span class="clash-label">{t('clash.presetLabel')}</span>
            <select
              class="select clash-preset-select"
              value={preset()}
              onChange={(e) => applyPreset(e.currentTarget.value as ClashPresetId)}
            >
              <option value="all-vs-all">{t('clash.presetAllVsAll')}</option>
              <option value="pipes-vs-structure">{t('clash.presetPipesVsStructure')}</option>
              <option value="custom">{t('clash.presetCustom')}</option>
            </select>
          </label>

          <div class="clash-set-box">
            <div class="clash-set-title">{t('clash.setALabel')}</div>
            <Show when={savedSelectionSets().length > 0}>
              <select
                class="select clash-selset-a"
                data-testid="clash-selset-a"
                value={selectionSetA()}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  if (val) setPreset('custom');
                  setSelectionSetA(val);
                }}
                title={t('clash.selectionSetTitle', { set: t('clash.setALabel') })}
              >
                <option value="">{t('clash.selectionSetNone')}</option>
                <For each={savedSelectionSets()}>
                  {(s) => <option value={s.id}>{s.name}</option>}
                </For>
              </select>
            </Show>
            <Show
              when={!selectionSetA()}
              fallback={
                <div class="clash-selset-hint">
                  {t('clash.selectionSetActiveHint', {
                    name: savedSelectionSets().find((s) => s.id === selectionSetA())?.name ?? ''
                  })}
                </div>
              }
            >
              <select
                class="select clash-model-a"
                value={modelA()}
                onChange={(e) => {
                  setPreset('custom');
                  setModelA(e.currentTarget.value);
                }}
                title={t('clash.modelSelectTitle', { set: t('clash.setALabel') })}
              >
                <option value="*">{t('clash.modelAll')}</option>
                <For each={readyModels()}>
                  {(m) => <option value={m.id}>{m.fileName}</option>}
                </For>
              </select>
              <select
                class="select clash-class-a"
                value={classA()}
                onChange={(e) => {
                  setPreset('custom');
                  setClassA(e.currentTarget.value);
                }}
                title={t('clash.classSelectTitle', { set: t('clash.setALabel') })}
              >
                <option value="">{t('clash.classAll')}</option>
                <option value={PRESET_PIPES_SENTINEL}>
                  {t('clash.classPresetPipes', { count: pipeMatchCount() })}
                </option>
                <option value={PRESET_STRUCTURE_SENTINEL}>
                  {t('clash.classPresetStructure', { count: structMatchCount() })}
                </option>
                <For each={catalog().classes}>
                  {(c) => <option value={c}>{c}</option>}
                </For>
              </select>
              <Show when={catalog().storeys.length > 0}>
                <select
                  class="select clash-storey-a"
                  value={storeyA()}
                  onChange={(e) => {
                    setPreset('custom');
                    setStoreyA(e.currentTarget.value);
                  }}
                  title={t('clash.storeySelectTitle', { set: t('clash.setALabel') })}
                >
                  <option value="">{t('clash.storeyAll')}</option>
                  <For each={catalog().storeys}>
                    {(s) => <option value={s}>{s}</option>}
                  </For>
                </select>
              </Show>
            </Show>
          </div>

          <div class="clash-set-box">
            <div class="clash-set-title">{t('clash.setBLabel')}</div>
            <Show when={savedSelectionSets().length > 0}>
              <select
                class="select clash-selset-b"
                data-testid="clash-selset-b"
                value={selectionSetB()}
                onChange={(e) => {
                  const val = e.currentTarget.value;
                  if (val) setPreset('custom');
                  setSelectionSetB(val);
                }}
                title={t('clash.selectionSetTitle', { set: t('clash.setBLabel') })}
              >
                <option value="">{t('clash.selectionSetNone')}</option>
                <For each={savedSelectionSets()}>
                  {(s) => <option value={s.id}>{s.name}</option>}
                </For>
              </select>
            </Show>
            <Show
              when={!selectionSetB()}
              fallback={
                <div class="clash-selset-hint">
                  {t('clash.selectionSetActiveHint', {
                    name: savedSelectionSets().find((s) => s.id === selectionSetB())?.name ?? ''
                  })}
                </div>
              }
            >
              <select
                class="select clash-model-b"
                value={modelB()}
                onChange={(e) => {
                  setPreset('custom');
                  setModelB(e.currentTarget.value);
                }}
                title={t('clash.modelSelectTitle', { set: t('clash.setBLabel') })}
              >
                <option value="*">{t('clash.modelAll')}</option>
                <For each={readyModels()}>
                  {(m) => <option value={m.id}>{m.fileName}</option>}
                </For>
              </select>
              <select
                class="select clash-class-b"
                value={classB()}
                onChange={(e) => {
                  setPreset('custom');
                  setClassB(e.currentTarget.value);
                }}
                title={t('clash.classSelectTitle', { set: t('clash.setBLabel') })}
              >
                <option value="">{t('clash.classAll')}</option>
                <option value={PRESET_PIPES_SENTINEL}>
                  {t('clash.classPresetPipes', { count: pipeMatchCount() })}
                </option>
                <option value={PRESET_STRUCTURE_SENTINEL}>
                  {t('clash.classPresetStructure', { count: structMatchCount() })}
                </option>
                <For each={catalog().classes}>
                  {(c) => <option value={c}>{c}</option>}
                </For>
              </select>
              <Show when={catalog().storeys.length > 0}>
                <select
                  class="select clash-storey-b"
                  value={storeyB()}
                  onChange={(e) => {
                    setPreset('custom');
                    setStoreyB(e.currentTarget.value);
                  }}
                  title={t('clash.storeySelectTitle', { set: t('clash.setBLabel') })}
                >
                  <option value="">{t('clash.storeyAll')}</option>
                  <For each={catalog().storeys}>
                    {(s) => <option value={s}>{s}</option>}
                  </For>
                </select>
              </Show>
            </Show>
          </div>

          <Show when={s4dState().schedule}>
            <label class="qto-checkbox" title={t('clash.filter4dDateTitle')}>
              <input
                type="checkbox"
                data-testid="clash-4d-date-filter"
                checked={filterBy4dDate()}
                onChange={(e) => setFilterBy4dDate(e.currentTarget.checked)}
              />
              <span>{t('clash.filter4dDateLabel', { date: s4dState().activeDate })}</span>
            </label>
          </Show>

          <label class="clash-field">
            <span class="clash-label">{t('clash.clearanceLabel')}</span>
            <input
              type="number"
              min={0}
              step={5}
              class="input clash-clearance-input"
              value={clearanceText()}
              onInput={(e) => setClearanceText(e.currentTarget.value)}
              onChange={(e) => setClearanceText(e.currentTarget.value)}
              title={t('clash.clearanceTitle')}
            />
          </label>

          <label class="clash-field">
            <span class="clash-label">{t('clash.ignoreBelowLabel')}</span>
            <input
              type="number"
              min={0}
              step={1}
              class="input clash-ignore-below-input"
              data-testid="clash-ignore-below"
              value={ignoreBelowText()}
              onInput={(e) => setIgnoreBelowText(e.currentTarget.value)}
              onChange={(e) => setIgnoreBelowText(e.currentTarget.value)}
              title={t('clash.ignoreBelowTitle')}
            />
          </label>

          <div class="clash-actions">
            <button
              type="submit"
              class="btn btn-primary clash-run-btn"
              style={{ flex: 1, 'justify-content': 'center' }}
              disabled={busy()}
            >
              <Play size={13} />
              <span>{busy() ? t('clash.running') : t('clash.runBtn')}</span>
            </button>
            <Show when={report()}>
              <button
                type="button"
                class="btn btn-secondary clash-clear-btn"
                onClick={handleClear}
                title={t('clash.clearTitle')}
              >
                <X size={13} />
                <span>{t('clash.clearBtn')}</span>
              </button>
            </Show>
          </div>

          <Show when={busy() && progressText()}>
            <div class="clash-progress">{progressText()}</div>
          </Show>
        </form>

        <Show when={error()}>
          <div class="clash-error">{error()}</div>
        </Show>

        <Show when={report()}>
          {(rep) => (
            <div class="clash-results">
              <div class="clash-summary">
                <div class="clash-summary-stats">
                  {t('clash.summaryStats', {
                    total: summary().total,
                    broad: rep().broadPhasePairs,
                    ms: rep().elapsedMs
                  })}
                </div>
                <div class="clash-filter-pills">
                  <button
                    type="button"
                    class={`clash-pill ${kindFilter() === 'all' ? 'active' : ''}`}
                    onClick={() => setKindFilter('all')}
                  >
                    {t('clash.filterAll', { count: summary().total })}
                  </button>
                  <button
                    type="button"
                    class={`clash-pill hard ${kindFilter() === 'hard' ? 'active' : ''}`}
                    onClick={() => setKindFilter('hard')}
                  >
                    {t('clash.filterHard', { count: summary().hard })}
                  </button>
                  <button
                    type="button"
                    class={`clash-pill soft ${kindFilter() === 'soft' ? 'active' : ''}`}
                    onClick={() => setKindFilter('soft')}
                  >
                    {t('clash.filterSoft', { count: summary().soft })}
                  </button>
                </div>
              </div>

              <Show when={rep().truncated}>
                <div class="clash-notice">
                  {t('clash.truncatedNotice', { count: entries().length })}
                </div>
              </Show>

              <Show when={thresholdSplit().ignored.length > 0}>
                <div class="clash-notice clash-threshold-notice" data-testid="clash-threshold-notice">
                  <span>
                    {thresholdSplit().ignored.length === 1
                      ? t('clash.thresholdHiddenOne', { mm: thresholdMmText() })
                      : t('clash.thresholdHiddenMany', {
                          count: thresholdSplit().ignored.length,
                          mm: thresholdMmText()
                        })}
                  </span>
                  <button
                    type="button"
                    class="btn btn-secondary btn-xs"
                    data-testid="clash-threshold-toggle"
                    onClick={() => setShowIgnored((v) => !v)}
                  >
                    <span>{showIgnored() ? t('clash.thresholdHideBtn') : t('clash.thresholdShowBtn')}</span>
                  </button>
                </div>
              </Show>

              <Show
                when={
                  (filteredEntries().length > 0 ||
                    boundAlignment() !== null ||
                    roundTripResult() !== null ||
                    pendingConflict() !== null) &&
                  (props.kernel.exportClashAlignmentDxf || props.kernel.applyClashDxfRoundTrip)
                }
              >
                <div class="clash-alignment-box" data-testid="clash-alignment-dxf">
                  <div class="clash-alignment-header">
                    <span>{t('clash.dxfTitle')}</span>
                    <div class="clash-alignment-actions">
                      <Show when={props.kernel.exportClashAlignmentDxf}>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          onClick={triggerSharedLandXmlPicker}
                          title={t('clash.loadLandXmlTitle')}
                        >
                          <FileUp size={12} />
                          <span>
                            {landXmlFileName() ? t('clash.changeLandXmlBtn') : t('clash.loadLandXmlBtn')}
                          </span>
                        </button>
                      </Show>
                      <Show when={props.kernel.applyClashDxfRoundTrip}>
                        <input
                          ref={roundTripDxfInputRef}
                          type="file"
                          accept=".dxf"
                          style={{ display: 'none' }}
                          onChange={(e) => void handleReimportDxf(e)}
                        />
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          data-testid="clash-reimport-dxf-btn"
                          disabled={roundTripBusy()}
                          onClick={() => roundTripDxfInputRef?.click()}
                          title={t('clash.reimportDxfTitle')}
                        >
                          <RefreshCw size={12} />
                          <span>{t('clash.reimportDxfBtn')}</span>
                        </button>
                      </Show>
                    </div>
                  </div>

                  <Show when={boundAlignment()}>
                    <div class="clash-alignment-controls">
                      <Show when={alignments().length > 1}>
                        <label class="clash-inline-field">
                          <span>{t('clash.alignmentSelectLabel')}</span>
                          <select
                            value={selectedAlignmentIdx()}
                            onChange={(e) => {
                              const entry = alignmentEntries()[Number(e.currentTarget.value)];
                              if (entry) alignmentStore.setActiveId(entry.id);
                            }}
                            title={t('clash.alignmentSelectTitle')}
                          >
                            <For each={alignments()}>
                              {(al, i) => <option value={i()}>{al.name}</option>}
                            </For>
                          </select>
                        </label>
                      </Show>

                      <label class="clash-inline-field">
                        <span>{t('clash.mergeTolLabel')}</span>
                        <input
                          type="number"
                          min="0"
                          step="5"
                          value={mergeToleranceText()}
                          onInput={(e) => setMergeToleranceText(e.currentTarget.value)}
                          onChange={(e) => setMergeToleranceText(e.currentTarget.value)}
                          title={t('clash.mergeTolTitle')}
                        />
                      </label>

                      <div class="clash-alignment-actions">
                        <button
                          type="button"
                          class="btn btn-primary btn-xs"
                          disabled={exportBusy()}
                          onClick={() => void handleExportDxfZip()}
                          title={t('clash.exportDxfZipTitle')}
                        >
                          <Download size={12} />
                          <span>{t('clash.exportDxfZipBtn')}</span>
                        </button>
                        <Show when={exportBusy()}>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            onClick={handleCancelExport}
                            title={t('clash.cancelExportTitle')}
                          >
                            <X size={12} />
                            <span>{t('clash.cancelExportBtn')}</span>
                          </button>
                        </Show>
                      </div>
                    </div>
                  </Show>

                  <Show when={boundAlignment()?.warnings.some((w) => w.code === 'no-map-conversion-disjoint-bounds')}>
                    <div class="clash-notice">{t('clash.landXmlDisjointWarning')}</div>
                  </Show>
                  <Show when={exportProgressText()}>
                    <div class="clash-progress">{exportProgressText()}</div>
                  </Show>
                  <Show when={exportStatus()}>
                    <div class="clash-notice">{exportStatus()}</div>
                  </Show>
                  <Show when={pendingConflict()}>
                    {(conflict) => (
                      <div class="clash-notice clash-roundtrip-conflict" data-testid="clash-roundtrip-conflict">
                        <div class="clash-roundtrip-conflict-text">
                          <AlertTriangle size={12} />
                          <span>
                            {t('clash.roundTripConflictText', { count: conflict().elements.length })}
                          </span>
                        </div>
                        <ul class="clash-roundtrip-conflict-list">
                          <For each={conflict().elements.slice(0, 8)}>
                            {(el) => <li>{el.label}</li>}
                          </For>
                          <Show when={conflict().elements.length > 8}>
                            <li>{t('clash.roundTripConflictMore', { count: conflict().elements.length - 8 })}</li>
                          </Show>
                        </ul>
                        <div class="clash-alignment-actions">
                          <button
                            type="button"
                            class="btn btn-primary btn-xs"
                            data-testid="clash-conflict-replace"
                            disabled={roundTripBusy()}
                            onClick={() => handleResolveConflict('replace')}
                            title={t('clash.roundTripConflictReplaceTitle')}
                          >
                            <span>{t('clash.roundTripConflictReplace')}</span>
                          </button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            data-testid="clash-conflict-add"
                            disabled={roundTripBusy()}
                            onClick={() => handleResolveConflict('add')}
                            title={t('clash.roundTripConflictAddTitle')}
                          >
                            <span>{t('clash.roundTripConflictAdd')}</span>
                          </button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            data-testid="clash-conflict-skip"
                            disabled={roundTripBusy()}
                            onClick={() => handleResolveConflict('skip')}
                            title={t('clash.roundTripConflictSkipTitle')}
                          >
                            <span>{t('clash.roundTripConflictSkip')}</span>
                          </button>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            data-testid="clash-conflict-cancel"
                            disabled={roundTripBusy()}
                            onClick={() => handleResolveConflict('cancel')}
                          >
                            <X size={12} />
                            <span>{t('clash.roundTripConflictCancel')}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </Show>
                  <Show when={roundTripResult()}>
                    {(rt) => (
                      <div class="clash-alignment-actions" data-testid="clash-roundtrip-downloads">
                        <Show when={(rt().patchedModels?.length ?? 0) > 0}>
                          <button
                            type="button"
                            class="btn btn-primary btn-xs"
                            onClick={() => void handleDownloadPatchedIfc()}
                            title={t('clash.downloadPatchedIfcTitle')}
                          >
                            <Download size={12} />
                            <span>{t('clash.downloadPatchedIfcBtn')}</span>
                          </button>
                        </Show>
                        <button
                          type="button"
                          class="btn btn-secondary btn-xs"
                          onClick={() => void handleDownloadRoundTripCsv()}
                          title={t('clash.downloadRoundTripCsvTitle')}
                        >
                          <Download size={12} />
                          <span>{t('clash.downloadRoundTripCsvBtn')}</span>
                        </button>
                      </div>
                    )}
                  </Show>
                  <Show when={exportError()}>
                    <div class="clash-error">{exportError()}</div>
                  </Show>

                  <Show when={svgPreview()}>
                    {(preview) => (
                      <div class="clash-svg-preview" data-testid="clash-svg-preview">
                        <div class="clash-svg-preview-bar">
                          <span>
                            {t('clash.previewHeader', {
                              pk: preview().pkLabel,
                              mode:
                                preview().orientation === 'transverse'
                                  ? t('clash.previewModeTransverse', {
                                      mm: formatNumber(preview().depthMm, { maximumFractionDigits: 1 })
                                    })
                                  : t('clash.previewModeLongitudinal')
                            })}
                          </span>
                          <button
                            type="button"
                            class="btn btn-secondary btn-xs"
                            onClick={() => setSvgPreview(null)}
                            title={t('clash.previewCloseBtn')}
                          >
                            <X size={12} />
                          </button>
                        </div>
                        <div class="clash-svg-preview-stage" innerHTML={preview().svg} />
                      </div>
                    )}
                  </Show>
                </div>
              </Show>

              <Show
                when={filteredEntries().length > 0}
                fallback={
                  <div class="clash-empty">
                    {thresholdSplit().ignored.length > 0 && kindFilter() !== 'soft'
                      ? t('clash.thresholdAllHidden')
                      : t('clash.noClashes')}
                  </div>
                }
              >
                <div class="clash-list">
                  <For each={visibleEntries()}>
                    {(entry) => <ClashCard entry={entry} ignored={false} />}
                  </For>
                  <Show when={hiddenCount() > 0}>
                    <div class="clash-more">
                      {t('common.ellipsisAndMore', { count: hiddenCount() })}
                    </div>
                  </Show>
                </div>
              </Show>

              <Show when={showIgnored() && thresholdSplit().ignored.length > 0}>
                <div class="clash-list clash-ignored-list" data-testid="clash-ignored-list">
                  <div class="clash-ignored-title">
                    {t('clash.thresholdIgnoredTitle', { mm: thresholdMmText() })}
                  </div>
                  <For each={thresholdSplit().ignored.slice(0, MAX_DISPLAY_ROWS)}>
                    {(entry) => <ClashCard entry={entry} ignored={true} />}
                  </For>
                  <Show when={thresholdSplit().ignored.length > MAX_DISPLAY_ROWS}>
                    <div class="clash-more">
                      {t('common.ellipsisAndMore', {
                        count: thresholdSplit().ignored.length - MAX_DISPLAY_ROWS
                      })}
                    </div>
                  </Show>
                </div>
              </Show>
            </div>
          )}
        </Show>
      </div>
    </Show>
  );
};
