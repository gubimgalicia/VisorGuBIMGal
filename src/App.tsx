import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show, untrack } from 'solid-js';
import { Header } from './ui/components/Header';
import { ModelsPanel } from './ui/components/ModelsPanel';
import { SpatialTreePanel } from './ui/components/SpatialTreePanel';
import { PropertiesPanel } from './ui/components/PropertiesPanel';
import { QtoPanel } from './ui/components/QtoPanel';
import { Schedule4dPanel } from './ui/components/Schedule4dPanel';
import { bindAlignmentToModel, type HorizontalAlignment } from './domain/alignment/landXml';
import { ganttToSvgPages } from './domain/schedule4d/ganttPrint';
import { stationsOfSteps, type ElementSpans } from './domain/schedule4d/stepStations';
import type { StepStations } from './domain/schedule4d/timeLocation';
import { LEFT_TABS } from './domain/session/workspaceTabs';
import { svgsToPdf } from './ui/viewer/svgToPdf';
import { applyEdit, budgetHostTransport, createBudgetHost, type BudgetHostState, type BudgetRequest } from './ui/components/cost/budgetBridge';
import { GanttDock, type DockView } from './ui/components/gantt/GanttDock';
import { loadPlace, savePlace, tooSmallToDock, type GanttPlace } from './ui/components/gantt/ganttPlace';
import { SectionDxfPanel } from './ui/components/SectionDxfPanel';
import { GisLayersPanel } from './ui/components/GisLayersPanel';
import { GisMapPanel } from './ui/components/GisMapPanel';
import { SearchPanel } from './ui/components/SearchPanel';
import { ComparePanel } from './ui/components/ComparePanel';
import { ClashPanel } from './ui/components/ClashPanel';
import { IdsPanel } from './ui/components/IdsPanel';
import { BcfPanel } from './ui/components/BcfPanel';
import { PluginPanelHost } from './ui/components/PluginPanelHost';
import { BottomDock } from './ui/components/BottomDock';
import { createScopedPluginStorage, pluginRegistry } from './ui/plugins/pluginRegistry';
import { initPlugins } from './ui/plugins/pluginLoader';
import { readZip } from './domain/archive/zipArchive';
import { parseXml } from './domain/xml/xmlTree';
import {
  excelSerialToIsoDate,
  listWorkbookSheets,
  readXlsxRowsByColumnLetters,
  readXlsxTable
} from './domain/spreadsheet/xlsxReader';
import { newGuid, type BcfTopic, type BcfViewpoint } from './ui/viewer/bcf';
import {
  buildClashBcfTopic,
  buildClashPairIsolation,
  CLASH_COLOR_A_RGBA,
  CLASH_COLOR_B_RGBA,
  type ClashDisplayEntry
} from './ui/viewer/clashDetector';
import {
  buildBcfViewpoint,
  collectDisplayExceptionRefs,
  interpretBcfViewpoint,
  rgbaU32ToBcfHex
} from './ui/viewer/bcfViewpoint';
import {
  buildColorScheme,
  buildDrawingColouring,
  collectAvailablePropertyNames,
  hexToRgbaU32,
  type ColorByMode,
  type ColorSchemeResult,
  type ColorableElement
} from './ui/viewer/colorByProperty';
import { parseModelUrlParam, type ModelUrlTarget } from './ui/viewer/urlModel';
import type { ModelFileSource } from './ui/viewer/modelRetry';
import {
  buildMedicionesCsv,
  extractSpatialElements,
  resolveElementLabel,
  resolveElementQuantities,
  type CsvExportOptions,
  type ElementQuantityRow
} from './ui/viewer/csvExport';
import {
  computeMeshQuantities,
  extractDeclaredQuantities,
  type SelectedQuantities
} from './ui/viewer/elementQuantities';
import { measureSteps } from './ui/viewer/stepQuantities';
import { applySavedView, captureSavedView, type SavedView } from './ui/viewer/savedViews';
import { MeasureOverlay } from './ui/components/MeasureOverlay';
import { AlignmentOverlay } from './ui/components/AlignmentOverlay';
import { ConstructabilityOverlay } from './ui/components/ConstructabilityOverlay';
import {
  buildConstructabilityBcfTopic,
  buildConstructabilityIssueIsolation,
  issueObstacleElements,
  issueObstacleRgba,
  issuePrimaryElements,
  formatConstructabilityIssueTitle,
  ISSUE_OBSTACLE_RGBA,
  ISSUE_PRIMARY_RGBA
} from './ui/viewer/constructabilityUi';
import type { ConstructabilityIssue } from './domain/schedule4d/constructabilityTypes';
import { Minimap } from './ui/components/Minimap';
import { walkStart, walkStoreys } from './ui/viewer/storeyWalk';
import { MeasureController } from './ui/viewer/MeasureController';
import { createNeighbourLookup, elementEntries } from './ui/viewer/elementIndex';
import { buildCoordinatesCsv, coordinateMeasurements, type CoordinateElementInfo } from './ui/viewer/coordinatesCsv';
import { accumulateElementBoxes, type ElementBoxes, type ShapeBoxes } from './domain/kernel/elementBoxes';
import { pickFace, VERTEX_RADIUS } from './domain/measure/snap';
import { sceneBounds, sectionPlanes } from './ui/viewer/section';
import { BimViewer } from './ui/viewer/BimViewer';
import { computeElementMeshBounds } from './infrastructure/renderer/Camera';
import {
  extractBatchElementMeta,
  exportVisibleSceneToGlb,
  type ElementBatchMeta,
  type ModelExportInput
} from './infrastructure/export/gltfExport';
import {
  classCounts,
  modelDisplay,
  type DisplayTarget
} from './ui/viewer/displayRule';
import {
  alignmentStore,
  displayStore,
  modelsStore,
  schedule4dStore,
  sectionStore,
  selectionSetsStore,
  selectionStore,
  useStore,
  useStoreSelector,
  viewsStore,
  workspaceStore,
  clampGisHeightToViewport,
  type ColorOverrideKind,
  type LeftTabId,
  type RightTabId
} from './ui/stores';
import {
  todayIsoUtc,
  build4dVisualSnapshot,
  findUnlinkedElements,
  generateScheduleFromModel,
  resolveSharedPlan,
  stepBindingKey
} from './domain/schedule4d/schedule';
import { chooseImportedProject, importScheduleFile, saveScheduleFile } from './ui/stores/scheduleFiles';
import {
  createGanttBridgeTransport,
  type DetachedModelSummary,
  type DetachedSelectionSummary,
  type GanttHostSnapshot,
  type GanttPrintRequest,
  type GanttPlannerToHostMsg,
  type ScheduleExportFormat
} from './domain/schedule4d/ganttBridge';
import type { MeasureState } from './domain/schedule4d/quantityDuration';
import { resolveCadShortcut } from './ui/viewer/cadShortcuts';
import { createSceneSession } from './ui/stores/sceneSession';
import { buildWindowUrl, openWindowChannelId } from './domain/windowBridge';
import { titleOf, findItem } from './domain/cost/budgetRows';
import { isExtrasFile } from './domain/cost/extrasFile';
import { codesOf, costLinks, isCodeProperty, itemsOfElement } from './domain/cost/costLinks';
import { allocateCost, proposeCostLinks, withoutStale, withShare } from './domain/cost/costTasks';
import { earnedValue, linkedCosts, type PlanCosts } from './domain/schedule4d/earnedValue';
import type { PlanMonth } from './domain/cost/cashFlow';
import { costCurve } from './domain/cost/costSchedule';
import { certificationCurveSamples } from './domain/cost/certification';
import { createBudgetTools } from './ui/components/cost/budgetTools';
import { createBudgetFiles } from './ui/components/cost/budgetFiles';
import type { BudgetPlan, BudgetStep, LinkReport } from './ui/components/cost/BudgetPlanBar';
import { createElementIndex, elementsOfItem, elementsOfSteps, itemColors, type ItemElements } from './ui/viewer/budgetElements';
import { bcfStore } from './ui/stores/bcfStore';
import { budgetStore } from './ui/stores/budgetStore';
import type { CostLinksByStep } from './ui/stores/schedule4dStore';
import { onClearSession, startSessionSync } from './ui/stores/sessionSync';
import { sessionPersistence } from './infrastructure/storage/sessionDb';
import type {
  ElementRef,
  GeoreferenceSettings,
  ModelBounds,
  ModelId,
  ModelRecord
} from './domain/models/ModelRecord';
import type { KernelDiagnostic, SpatialTree } from './domain/kernel/KernelPort';
import type { ViewPreset } from './domain/kernel/RendererPort';
import { filePort, kernel, renderer } from './infrastructure/composition';
import { leafletService } from './infrastructure/gis/LeafletService';
import { withPinAtModel } from './domain/coordinates/Coordinates';
import { describeGeoreference } from './domain/coordinates/scenePlacement';
import {
  Layers,
  Map as MapIcon,
  FolderTree,
  Sliders,
  FileSpreadsheet,
  Activity,
  Scissors,
  Search,
  GitCompareArrows,
  AlertTriangle,
  ShieldCheck,
  MessageSquareWarning,
  Box,
  PanelLeftClose,
  PanelLeftOpen
} from './ui/components/icons';
import { formatLength, formatNumber, getIntlLocale, t } from './ui/i18n';
import shellStyles from './ui/styles/WorkspaceShell.module.css';

const RIGHT_TABS: readonly RightTabId[] = ['props', 'qto', 'dxf', 'schedule4d', 'ids', 'bcf'];

/** Equality of memos that build an object: the same value in every field. */
function sameFields<T extends object>(a: T, b: T): boolean {
  const keys = Object.keys(a) as (keyof T)[];
  return keys.length === Object.keys(b).length && keys.every((key) => Object.is(a[key], b[key]));
}

export default function App() {
  const modelsState = useStore(modelsStore);
  const selectionState = useStore(selectionStore);
  const displayState = useStore(displayStore);
  const sectionState = useStore(sectionStore);
  const viewsState = useStore(viewsStore);
  const workspaceState = useStore(workspaceStore);
  const alignmentState = useStore(alignmentStore);
  const schedule4dState = useStore(schedule4dStore);
  const selectionSetsState = useStore(selectionSetsStore);
  const pluginState = useStore(pluginRegistry);

  /** What is open under the model. The planner may be in its own window meanwhile. */
  const [dockView, setDockView] = createSignal<DockView | null>(null);
  const [ganttDocked, setGanttDocked] = createSignal(false);
  const [ganttPlace, setGanttPlace] = createSignal(loadPlace());
  /** In a small window the budget is over the model, until the user says otherwise. It is no preference to keep. */
  const [isSmall, setIsSmall] = createSignal(false);
  const noRoom = () => tooSmallToDock(window.innerWidth, window.innerHeight);
  const [lacksRoom, setLacksRoom] = createSignal(noRoom());
  const measureRoom = () => setLacksRoom(noRoom());
  window.addEventListener('resize', measureRoom);
  onCleanup(() => window.removeEventListener('resize', measureRoom));
  const changeGanttPlace = (patch: Partial<GanttPlace>) => {
    if (patch.maximised !== undefined) setIsSmall(false);
    savePlace(setGanttPlace((last) => ({ ...last, ...patch })));
  };
  const dockPlace = createMemo<GanttPlace>(() => ({ ...ganttPlace(), maximised: ganttPlace().maximised || isSmall() }));
  createEffect(on([dockView, lacksRoom], ([view, lacks]) => setIsSmall(view === 'budget' && lacks)));
  const windowChannel = openWindowChannelId();
  let ganttPopupRef: Window | null = null;
  let budgetPopupRef: Window | null = null;
  const [budgetDetached, setBudgetDetached] = createSignal(false);
  const [budgetNotice, setBudgetNotice] = createSignal<string | null>(null);
  /** Under the model or in its own window. */
  const budgetOnScreen = createMemo(() => dockView() === 'budget' || budgetDetached());

  const [isExportingCsv, setIsExportingCsv] = createSignal(false);
  const [isExportingGlb, setIsExportingGlb] = createSignal(false);
  const [glbProgress, setGlbProgress] = createSignal<{ completed: number; total: number } | null>(null);
  const [pendingBcfTopic, setPendingBcfTopic] = createSignal<{ seq: number; topic: BcfTopic } | null>(null);
  const [resizingSide, setResizingSide] = createSignal<'left' | 'right' | 'gis' | null>(null);
  let viewportCenterRef: HTMLElement | undefined;

  let glbAbortController: AbortController | null = null;
  let bcfSeq = 0;
  let started = false;
  const snapshotWaiters: Array<() => void> = [];

  const models = () => modelsState().models;
  const spatialTrees = () => modelsState().spatialTrees;
  const selectedRef = () => selectionState().selectedRef;
  const selectedElement = () => selectionState().selectedElement;
  const displaySelectedElement = createMemo(() => {
    void pluginState().propertiesVersion;
    void pluginState().plugins;
    return pluginRegistry.augmentElement(selectedElement());
  });
  // Volume and area of the selected element, measured on its exact f64 mesh when it is selected.
  const [selectedQuantities, setSelectedQuantities] = createSignal<SelectedQuantities | null>(null);
  let quantitiesRequest = 0;
  createEffect(() => {
    const element = selectedElement();
    const request = ++quantitiesRequest;
    if (!element) {
      setSelectedQuantities(null);
      return;
    }
    const declared = extractDeclaredQuantities(element);
    setSelectedQuantities({ status: 'loading', declared });
    kernel
      .elementMesh(element.modelId, element.expressId)
      .then((mesh) => {
        if (request !== quantitiesRequest) return;
        const measured = computeMeshQuantities(mesh);
        setSelectedQuantities({
          status: 'ready',
          declared: extractDeclaredQuantities(element, measured.closed ? measured : undefined),
          mesh: measured
        });
      })
      .catch((err: unknown) => {
        if (request !== quantitiesRequest) return;
        setSelectedQuantities({
          status: 'error',
          declared,
          message: err instanceof Error ? err.message : String(err)
        });
      });
  });
  // Names offered for the per-element CSV label: those colour by property found, and the selection's.
  const csvLabelProperties = createMemo(() => {
    const names = new Set(displayState().availableColorProps);
    const element = selectedElement();
    for (const pset of element?.propertySets ?? []) {
      for (const prop of pset.properties) if (prop.name.trim()) names.add(prop.name.trim());
    }
    for (const key of Object.keys(element?.attributes ?? {})) names.add(key);
    return Array.from(names).sort((a, b) => a.localeCompare(b, getIntlLocale()));
  });
  const pluginTabId = (id: string): RightTabId => `plugin:${id}`;
  const panelPlugins = createMemo(() => pluginState().plugins.filter((p) => Boolean(p.panel)));
  const allRightTabs = createMemo<RightTabId[]>(() => [
    ...RIGHT_TABS,
    ...panelPlugins().map((p) => pluginTabId(p.id))
  ]);
  const displayRule = useStoreSelector(displayStore, (s) => s.displayRule);
  const compareColorScheme = useStoreSelector(displayStore, (s) => s.compareColorScheme);
  const colorByMode = useStoreSelector(displayStore, (s) => s.colorByMode);
  const colorByPropName = useStoreSelector(displayStore, (s) => s.colorByPropName);
  const section = useStoreSelector(sectionStore, (s) => s.section);
  const isPickingFace = useStoreSelector(sectionStore, (s) => s.isPickingFace);
  const heightPick = useStoreSelector(sectionStore, (s) => s.heightPick);
  const pickedHeight = useStoreSelector(sectionStore, (s) => s.pickedHeight);
  const activeBackend = useStoreSelector(workspaceStore, (s) => s.activeBackend);

  // Only what the 4D view is drawn from. The store changes for many other reasons (scrubbing a
  // maneuver, twenty times a second), and each new snapshot updates every element in the scene.
  const visual4dInputs = createMemo(
    () => {
      const s = schedule4dState();
      return {
        enabled: s.enabled,
        schedule: s.schedule,
        activeDate: s.activeDate,
        stepMatches: s.stepMatches,
        ghostPending: s.ghostPending,
        colorCompletedOriginal: s.colorCompletedOriginal,
        useTaskColors: s.useTaskColors,
        unscheduledMode: s.unscheduledMode,
        visualPreset: s.visualPreset
      };
    },
    undefined,
    { equals: sameFields }
  );
  const stepMatches4d = createMemo(() => schedule4dState().stepMatches);
  const inspecting4d = createMemo(() => schedule4dState().inspectedIssueId !== null);
  const detachedGanttOpen = createMemo(() => schedule4dState().detachedOpen);
  const uiLocale = createMemo(() => workspaceState().locale);

  const visual4dSnapshot = createMemo(() => {
    const s4d = visual4dInputs();
    if (!s4d.enabled || !s4d.schedule) return null;
    const readyIds = models()
      .filter((m) => m.status === 'ready')
      .map((m) => m.id);
    if (readyIds.length === 0) return null;
    return build4dVisualSnapshot(s4d.schedule, s4d.activeDate, s4d.stepMatches, readyIds, {
      ghostPending: s4d.ghostPending,
      colorCompletedOriginal: s4d.colorCompletedOriginal,
      useTaskColors: s4d.useTaskColors,
      unscheduledMode: s4d.unscheduledMode,
      variance: s4d.visualPreset === 'variance',
      labels: {
        active: t('schedule4d.stateActive'),
        demolishing: t('schedule4d.stateDemolishing'),
        completed: t('schedule4d.stateCompleted'),
        pending: t('schedule4d.statePending')
      }
    });
  });

  const ganttModelSummary = createMemo<DetachedModelSummary>(() => {
    const curModels = models();
    const trees = spatialTrees();
    const ready = curModels.filter((m) => m.status === 'ready');
    const unlinked = findUnlinkedElements(ready, trees, stepMatches4d());
    const storeySet = new Set<string>();
    const classSet = new Set<string>();
    const visit = (node: SpatialTree['root']) => {
      if (node.type === 'IfcBuildingStorey' && node.name?.trim()) {
        storeySet.add(node.name.trim());
      }
      for (const el of node.elements) {
        if (el.type && el.type !== 'IfcSpace') classSet.add(el.type);
      }
      for (const ch of node.children) visit(ch);
    };
    for (const m of ready) {
      const tree = trees[m.id];
      if (!tree) continue;
      visit(tree.root);
      for (const el of tree.unassigned) {
        if (el.type && el.type !== 'IfcSpace') classSet.add(el.type);
      }
    }
    return {
      readyCount: ready.length,
      totalElements: unlinked.totalElements,
      unlinkedCount: unlinked.unlinkedCount,
      storeys: [...storeySet].sort((a, b) => a.localeCompare(b)),
      classes: [...classSet].sort((a, b) => a.localeCompare(b)),
      selectionSets: selectionSetsState().sets.map((s) => ({
        id: s.id,
        name: s.name,
        colorHex: s.colorHex
      }))
    };
  });

  const ganttSelectedSummary = createMemo<DetachedSelectionSummary | null>(() => {
    const ref = selectedRef();
    if (!ref) return null;
    const det = selectedElement();
    const cachedGuid = selectionStore.getCachedGuid(ref);
    return {
      modelId: ref.modelId,
      expressId: ref.expressId,
      globalId: det?.globalId ?? ref.globalId ?? cachedGuid,
      type: det?.type,
      name: det?.name
    };
  });

  const stepMatchCounts4d = createMemo(() => {
    const counts: Record<string, number> = {};
    for (const [stepId, perModel] of Object.entries(stepMatches4d())) {
      counts[stepId] = Object.values(perModel ?? {}).reduce((sum, ids) => sum + ids.length, 0);
    }
    return counts;
  });

  const [stationsWanted, setStationsWanted] = createSignal(false);
  const ganttAlignments = createMemo(() =>
    alignmentState().entries.map((e) => ({ id: e.id, name: e.alignment.name || e.fileName }))
  );
  const ganttAlignment = createMemo(
    () => alignmentState().entries.find((e) => e.id === alignmentState().activeId) ?? alignmentState().entries[0]
  );
  /** Stations of each element, kept while its model and the alignment are the same. */
  let stationCache: { alignment: HorizontalAlignment; byModel: Map<ModelId, { boxes: unknown; spans: ElementSpans }> } | null =
    null;
  const computeStations = (): StepStations | undefined => {
    const alignment = ganttAlignment()?.alignment;
    if (!stationsWanted() || !alignment) return undefined;
    if (stationCache?.alignment !== alignment) stationCache = { alignment, byModel: new Map() };
    const { byModel } = stationCache;
    const bound = new Map(
      models()
        .filter((m) => m.status === 'ready')
        .map((m) => [m.id, bindAlignmentToModel(alignment, m.coordinateReference, m.bounds)])
    );
    return stationsOfSteps(
      stepMatches4d(),
      (id) => bound.get(id),
      (id) => modelsStore.getElementBoxes(id),
      (id) => {
        const boxes = modelsStore.getElementBoxes(id);
        let entry = byModel.get(id);
        if (entry?.boxes !== boxes) byModel.set(id, (entry = { boxes, spans: new Map() }));
        return entry!.spans;
      }
    );
  };

  const ganttStations = createMemo(computeStations);

  const [measured4d, setMeasured4d] = createSignal<MeasureState | null>(null);
  let measuring4d: AbortController | null = null;
  const cancelMeasure4d = (): void => {
    measuring4d?.abort();
    measuring4d = null;
    if (measured4d()?.status === 'measuring') setMeasured4d(null);
  };
  // Other models, other quantities.
  const matchesReset4d = createMemo(() => schedule4dState().matchesResetCount);
  createEffect(
    on(
      matchesReset4d,
      () => {
        cancelMeasure4d();
        setMeasured4d(null);
      },
      { defer: true }
    )
  );
  const handleMeasureSteps = async (requestId: string, stepIds: readonly string[]): Promise<void> => {
    cancelMeasure4d();
    const run = new AbortController();
    measuring4d = run;
    const state: MeasureState = { requestId, status: 'measuring', done: 0, total: 0, steps: {} };
    setMeasured4d(state);
    try {
      // A binding just edited is still being matched: its old elements would be measured.
      while (schedule4dStore.getState().matchesStale) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (run.signal.aborted) return;
      }
      const { schedule, stepMatches } = schedule4dStore.getState();
      const steps = (schedule?.steps ?? []).filter((s) => stepIds.includes(s.id));
      let shownAt = 0;
      const quantities = await measureSteps({
        stepIds: steps.map((s) => s.id),
        stepMatches,
        models: models(),
        spatialTrees: spatialTrees(),
        kernel,
        signal: run.signal,
        onProgress: (done, total) => {
          // Each update sends the whole plan to the planner window.
          if (run.signal.aborted || performance.now() - shownAt < 500) return;
          shownAt = performance.now();
          setMeasured4d({ ...state, done, total });
        }
      });
      if (run.signal.aborted) return;
      setMeasured4d({
        ...state,
        status: 'done',
        steps: Object.fromEntries(
          steps.map((s) => [s.id, { binding: stepBindingKey(s), quantities: quantities[s.id] }])
        )
      });
    } catch (err) {
      if (run.signal.aborted) return;
      setMeasured4d({ ...state, status: 'failed', message: err instanceof Error ? err.message : String(err) });
    }
  };

  // What each task costs. Here, as the planner snapshot below reads it at once.
  const budgetState = useStore(budgetStore);
  const budgetRead = useStoreSelector(budgetStore, (s) => s.read);
  const budgetLinks = createMemo(() => {
    const read = budgetRead();
    return read && read.budget.kind !== 'priceBank' ? costLinks(read.budget, read.amounts) : null;
  });
  const certifications = useStoreSelector(budgetStore, (s) => s.certifications);
  const planSteps = createMemo(() => schedule4dState().schedule?.steps ?? null);
  const costAllocation = createMemo(() => {
    const read = budgetRead();
    const steps = planSteps();
    return read && steps && budgetLinks() ? allocateCost(read.budget, read.amounts, steps) : null;
  });
  const planCosts = createMemo((): PlanCosts | null => {
    const read = budgetRead();
    const allocation = costAllocation();
    if (!read || !allocation) return null;
    // Links to another budget say nothing about this one, and are not a plan without costs.
    if (allocation.byStep.size === 0 && allocation.stale > 0) return null;
    return {
      currency: read.budget.currency,
      decimals: Math.abs(read.budget.decimals.amount),
      byStep: Object.fromEntries(
        [...allocation.byStep].map(([id, costs]) => [id, costs.reduce((sum, c) => sum + c.amount, 0)])
      ),
      linked: allocation.linked,
      unlinked: allocation.unlinked,
      certified: certificationCurveSamples(read.budget, read.amounts, certifications())
    };
  });
  /** Only in one currency: what was earned in another says nothing of this budget. */
  const planEarned = createMemo(() => {
    const { schedule } = schedule4dState();
    const costs = planCosts();
    return schedule && costs && (schedule.baseline?.currency ?? costs.currency) === costs.currency ? earnedValue(schedule, costs) : null;
  });
  /** For the cash flow of the budget: only while it is on screen, as it goes over every day of the plan. */
  const bcfTopics = useStoreSelector(bcfStore, (s) => s.project.topics);
  const bcfTopicNames = createMemo(() => bcfTopics().map(({ guid, title, topicStatus }) => ({ guid, title, topicStatus })));
  const planMonths = createMemo(
    (): readonly PlanMonth[] | null => {
      const { schedule } = schedule4dState();
      const costs = planCosts();
      if (!budgetOnScreen() || !schedule || !costs || costs.linked === 0) return null;
      const byStep = new Map(Object.entries(costs.byStep).map(([id, amount]) => [id, [{ amount }]]));
      const { linked, unlinked, decimals } = costs;
      const { monthly } = costCurve({ schedule: resolveSharedPlan(schedule).schedule }, { byStep, linked, unlinked, total: linked + unlinked }, { decimals });
      return monthly.map(({ month, planned }) => ({ month, amount: planned }));
    },
    null,
    { equals: (a, b) => a === b || (a !== null && b !== null && a.length === b.length && a.every((m, i) => sameFields(m, b[i]))) }
  );
  const [ganttNotice, setGanttNotice] = createSignal<GanttHostSnapshot['notice']>(null);
  const ganttHostSnapshot = createMemo((): GanttHostSnapshot => {
    const s4d = schedule4dState();
    return {
      schedule: s4d.schedule,
      activeDate: s4d.activeDate,
      playback: s4d.playback,
      enabled: s4d.enabled,
      visualPreset: s4d.visualPreset,
      ghostPending: s4d.ghostPending,
      colorCompletedOriginal: s4d.colorCompletedOriginal,
      useTaskColors: s4d.useTaskColors,
      unscheduledMode: s4d.unscheduledMode,
      showCriticalPath: s4d.showCriticalPath,
      selectedStepId: s4d.selectedStepId,
      notSaved: s4d.notSaved,
      canUndo: s4d.canUndo,
      canRedo: s4d.canRedo,
      stepMatchCounts: stepMatchCounts4d(),
      costs: planCosts(),
      issueCountsByStepId: s4d.constructabilityReport?.byStepId,
      modelSummary: ganttModelSummary(),
      selectedElement: ganttSelectedSummary(),
      alignments: ganttAlignments(),
      activeAlignmentId: ganttAlignment()?.id ?? null,
      stations: ganttStations(),
      measured: measured4d(),
      importReport: s4d.importReport,
      notice: ganttNotice(),
      locale: uiLocale()
    };
  }, undefined, { equals: sameFields });

  const handleFrameMatches = async (matches: Record<ModelId, number[]>): Promise<void> => {
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    let any = false;
    let firstRef: ElementRef | null = null;

    for (const [modelId, ids] of Object.entries(matches)) {
      if (!ids || ids.length === 0) continue;
      if (!firstRef) firstRef = { modelId, expressId: ids[0] };
      const boxes = modelsStore.getElementBoxes(modelId);
      if (!boxes) continue;
      for (const id of ids) {
        const box = boxes.get(id);
        if (!box) continue;
        any = true;
        if (box[0] < minX) minX = box[0];
        if (box[1] < minY) minY = box[1];
        if (box[2] < minZ) minZ = box[2];
        if (box[3] > maxX) maxX = box[3];
        if (box[4] > maxY) maxY = box[4];
        if (box[5] > maxZ) maxZ = box[5];
      }
    }

    if (any) {
      renderer.fitToBounds(
        { min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } },
        true
      );
      return;
    }
    if (firstRef) {
      try {
        const mesh = await kernel.elementMesh(firstRef.modelId, firstRef.expressId);
        const elemBounds = mesh ? computeElementMeshBounds(mesh.positions) : null;
        if (elemBounds) renderer.fitToBounds(elemBounds, true);
      } catch {
        // ignore framing error on unloaded element
      }
    }
  };

  const handleLinkSelectedToStep = async (stepId: string): Promise<void> => {
    const ref = selectedRef();
    if (!ref) return;
    let guid = selectedElement()?.globalId ?? ref.globalId ?? selectionStore.getCachedGuid(ref);
    if (!guid) {
      try {
        const det = await kernel.getElementDetails(ref);
        guid = det?.globalId;
        if (guid) selectionStore.cacheGuid(ref, guid);
      } catch {
        return;
      }
    }
    if (guid) {
      schedule4dStore.linkGuidsToStep(stepId, [guid]);
    }
  };

  const handleFocusStep3d = (stepId: string, isolate: boolean): void => {
    const s4d = schedule4dStore.getState();
    const matches = s4d.stepMatches[stepId];
    if (!matches || Object.keys(matches).length === 0) return;
    if (isolate) {
      const step = s4d.schedule?.steps.find((s) => s.id === stepId);
      schedule4dStore.setEnabled(false);
      handleIsolate({ by: 'search', label: step?.name ?? stepId, matches });
    }
    void handleFrameMatches(matches);
  };

  const handleHighlightUnlinked4d = (): void => {
    const ready = models().filter((m) => m.status === 'ready');
    const unlinked = findUnlinkedElements(ready, spatialTrees(), schedule4dStore.getState().stepMatches);
    if (unlinked.unlinkedCount === 0) return;
    schedule4dStore.setEnabled(false);
    handleIsolate({ by: 'search', label: t('gantt.unlinkedBtn'), matches: unlinked.unlinkedByModel });
    void handleFrameMatches(unlinked.unlinkedByModel);
  };

  /** The planner may be in another window, which does not see the status bar. */
  const tellPlanner = (text: string, failed?: boolean): void => {
    workspaceStore.setStatusText(text);
    setGanttNotice((last) => ({ id: (last?.id ?? 0) + 1, text, ...(failed ? { failed } : {}) }));
  };
  const tellSaved = async (saving: Promise<string | null>): Promise<void> => {
    try {
      const filename = await saving;
      if (filename) tellPlanner(t('schedule4d.exportedStatus', { filename }));
    } catch (err) {
      tellPlanner(t('schedule4d.saveError', { message: err instanceof Error ? err.message : t('common.unknownError') }), true);
    }
  };

  const handleExportSchedule4d = async (format: ScheduleExportFormat): Promise<string | null> => {
    const sched = schedule4dStore.getState().schedule;
    return sched ? saveScheduleFile(filePort, resolveSharedPlan(sched).schedule, format) : null;
  };

  const handlePrintGantt = async (request: GanttPrintRequest): Promise<string | null> => {
    const sched = schedule4dStore.getState().schedule;
    if (!sched) return null;
    const pages = ganttToSvgPages(sched, { ...request, title: sched.project_name, locale: getIntlLocale() });
    const filename = t('gantt.printFilename');
    const saved = await filePort.saveFile({
      defaultName: filename,
      // The pages are drawn in millimetres of paper, which at 1:100 is a tenth of a metre.
      content: svgsToPdf(pages, {
        scale: 100,
        metresPerUnit: 0.1,
        paper: request.paper,
        title: sched.project_name,
        footerLabel: `${todayIsoUtc()} - ${request.paper}`
      }),
      mimeType: 'application/pdf',
      filterName: 'PDF',
      extensions: ['pdf']
    });
    return saved ? filename : null;
  };

  const dispatchGanttCommand = (msg: GanttPlannerToHostMsg): void => {
    switch (msg.kind) {
      case 'set-active-date':
        schedule4dStore.setActiveDate(msg.date);
        break;
      case 'set-enabled':
        schedule4dStore.setEnabled(msg.enabled);
        break;
      case 'set-visual-preset':
        schedule4dStore.setVisualPreset(msg.preset);
        break;
      case 'set-visual-opts':
        if (msg.patch.ghostPending !== undefined) schedule4dStore.setGhostPending(msg.patch.ghostPending);
        if (msg.patch.colorCompletedOriginal !== undefined) {
          schedule4dStore.setColorCompletedOriginal(msg.patch.colorCompletedOriginal);
        }
        if (msg.patch.useTaskColors !== undefined) schedule4dStore.setUseTaskColors(msg.patch.useTaskColors);
        if (msg.patch.unscheduledMode !== undefined) {
          schedule4dStore.setUnscheduledMode(msg.patch.unscheduledMode);
        }
        if (msg.patch.showCriticalPath !== undefined) {
          schedule4dStore.setShowCriticalPath(msg.patch.showCriticalPath);
        }
        break;
      case 'select-step':
        schedule4dStore.setSelectedStepId(msg.stepId);
        break;
      case 'upsert-step':
        schedule4dStore.upsertStep(msg.step);
        break;
      case 'batch-update-steps':
        schedule4dStore.batchUpdateSteps(msg.steps);
        break;
      case 'remove-step':
        schedule4dStore.removeStep(msg.stepId);
        break;
      case 'add-step-link':
        schedule4dStore.addStepLink(msg.targetStepId, msg.link);
        break;
      case 'remove-step-link':
        schedule4dStore.removeStepLink(msg.targetStepId, msg.predId);
        break;
      case 'set-calendar':
        schedule4dStore.setCalendar(msg.calendar);
        break;
      case 'set-calendars':
        schedule4dStore.setCalendars(msg.calendars);
        break;
      case 'set-resources':
        schedule4dStore.setResources(msg.resources);
        break;
      case 'set-tracking':
        schedule4dStore.setTracking(msg.patch);
        break;
      case 'set-schedule':
        schedule4dStore.setSchedule(msg.schedule, { enable: msg.enable });
        break;
      case 'auto-generate': {
        const ready = models().filter((m) => m.status === 'ready');
        const generated = generateScheduleFromModel(ready, spatialTrees(), msg.strategy, {
          selectionSets: selectionSetsState().sets
        });
        schedule4dStore.setSchedule(generated, { enable: true });
        break;
      }
      case 'undo':
        schedule4dStore.undo();
        break;
      case 'redo':
        schedule4dStore.redo();
        break;
      case 'link-selected-3d':
        void handleLinkSelectedToStep(msg.stepId);
        break;
      case 'unlink-guid':
        schedule4dStore.unlinkGuidsFromStep(msg.stepId, [msg.guid]);
        break;
      case 'focus-step-3d':
        handleFocusStep3d(msg.stepId, msg.isolate);
        break;
      case 'highlight-unlinked-3d':
        handleHighlightUnlinked4d();
        break;
      case 'print-gantt':
        void tellSaved(handlePrintGantt(msg.request));
        break;
      case 'show-time-location':
        setStationsWanted(msg.open);
        break;
      case 'measure-steps':
        void handleMeasureSteps(msg.requestId, msg.stepIds);
        break;
      case 'cancel-measure':
        if (measured4d()?.requestId === msg.requestId) cancelMeasure4d();
        break;
      case 'set-active-alignment':
        alignmentStore.setActiveId(msg.alignmentId);
        break;
      case 'export-schedule':
        void tellSaved(handleExportSchedule4d(msg.format));
        break;
      case 'import-schedule':
        importScheduleFile(msg.name, msg.bytes);
        break;
      case 'choose-import-project':
        chooseImportedProject(msg.projectId);
        break;
      case 'close-import-report':
        schedule4dStore.setImportReport(null);
        break;
      case 'set-playing':
        schedule4dStore.setPlaying('planner', msg.playing);
        break;
      case 'ready':
      case 'ping':
      case 'planner-closing':
      case 'dock-planner':
        break;
    }
  };

  const ganttBridge = createGanttBridgeTransport(windowChannel.id, 'host');

  const dockGantt = (): void => {
    changeGanttPlace({ where: 'docked' });
    setGanttDocked(true);
    setDockView('plan');
  };

  const closeDock = (): void => {
    setGanttDocked(false);
    setDockView(null);
  };

  // The selected item of the budget in the 3D view, and the items of the selected element.
  const budgetSelectedId = useStoreSelector(budgetStore, (s) => s.selectedId);
  const indexElementsOf = createElementIndex(kernel);
  const [itemElements, setItemElements] = createSignal<ItemElements | null>(null);
  let itemTicket = 0;
  createEffect(() => {
    const ticket = ++itemTicket;
    const id = budgetSelectedId();
    const links = budgetLinks();
    const read = budgetRead();
    const trees = spatialTrees();
    const ready = models().filter((m) => m.status === 'ready');
    const hidden = new Set(ready.filter((m) => !m.visible).map((m) => m.id));
    const item = budgetOnScreen() && read && id !== null ? findItem(read.budget.root, id) : null;
    if (!item || !links || ready.length === 0) {
      setItemElements(null);
      return;
    }
    void indexElementsOf(ready.map((m) => ({ id: m.id, tree: trees[m.id] ?? null })))
      .then((index) => {
        if (ticket === itemTicket) setItemElements(elementsOfItem(item, links, index, hidden));
      })
      .catch((err: unknown) => {
        // A model closed meanwhile starts this again.
        if (ticket !== itemTicket) return;
        setItemElements(null);
        console.error('Budget elements:', err);
      });
  });
  const itemTitle = (id: string): string => {
    const read = budgetRead();
    const item = read && findItem(read.budget.root, id);
    return item ? `${item.code} ${titleOf(read.budget, item.concept)}`.trim() : id;
  };
  const itemColorScheme = createMemo(() => {
    const elements = itemElements();
    return elements && elements.found > 0 ? itemColors(elements, itemTitle(elements.itemId)) : null;
  });
  const elementCost = createMemo(() => {
    const element = displaySelectedElement();
    const links = budgetLinks();
    const read = budgetRead();
    if (!element || !links || !read) return null;
    const codes = element.propertySets.flatMap((set) =>
      set.properties.filter((p) => isCodeProperty(p.name)).flatMap((p) => codesOf(String(p.value ?? '')))
    );
    const shares = itemsOfElement(links, element.globalId, codes);
    return shares.length > 0 ? { budget: read.budget, shares } : null;
  });
  const NO_ITEMS: readonly string[] = [];
  /** The items of the selected element, for the table to point at them. Without an amount, the last ones. */
  const markedItems = createMemo(() => {
    const shares = elementCost()?.shares;
    if (!shares) return NO_ITEMS;
    return [...shares].sort((a, b) => (b.amount ?? -Infinity) - (a.amount ?? -Infinity)).map((s) => s.item.id);
  });
  const isolateItem = (): void => {
    const elements = itemElements();
    if (!elements) return;
    // The 4D view decides what is seen while it is on.
    schedule4dStore.setEnabled(false);
    handleIsolate({ by: 'search', label: itemTitle(elements.itemId), matches: elements.matches });
    void handleFrameMatches(elements.matches);
  };

  // How the items of the budget get their tasks.
  const [linkReport, setLinkReport] = createSignal<(LinkReport & { after: unknown }) | null>(null);
  const [linking, setLinking] = createSignal(false);
  createEffect(on(budgetRead, () => setLinkReport(null), { defer: true }));
  const autoLinkCosts = async (): Promise<void> => {
    const read = budgetRead();
    const links = budgetLinks();
    if (!read || !links || linking()) return;
    setLinking(true);
    try {
      const trees = spatialTrees();
      const ready = models().filter((m) => m.status === 'ready');
      const index = await indexElementsOf(ready.map((m) => ({ id: m.id, tree: trees[m.id] ?? null })));
      const { schedule, stepMatches } = schedule4dStore.getState();
      // The budget or the plan may have been closed meanwhile.
      if (!schedule || budgetRead() !== read) return;
      const { byStep, open } = elementsOfSteps(schedule.steps, stepMatches, index);
      const proposal = proposeCostLinks(read.budget, links, schedule.steps, byStep, open);
      schedule4dStore.setCostLinks(proposal.changes);
      setLinkReport({
        linked: proposal.linked.length,
        doubtful: proposal.doubtful.map((id) => findItem(read.budget.root, id)?.code ?? id),
        after: schedule4dStore.getState().schedule
      });
    } catch (err) {
      console.error('Budget links:', err);
      workspaceStore.setStatusText(t('cost.linkFailed'));
    } finally {
      setLinking(false);
    }
  };
  const budgetPlan = createMemo((): BudgetPlan | null => {
    const steps = planSteps();
    const allocation = costAllocation();
    if (!steps || !allocation) return null;
    const report = linkReport();
    const { matchesStale } = schedule4dState();
    return {
      steps,
      allocation,
      busy: linking() || (matchesStale && models().some((m) => m.status === 'ready')),
      report,
      onAutoLink: () => void autoLinkCosts(),
      onRemoveStale: () => {
        const read = budgetRead();
        if (read) schedule4dStore.setCostLinks(withoutStale(read.budget, steps));
      },
      onSetShare: (itemId, stepId, share) => schedule4dStore.setCostLinks(withShare(steps, itemId, stepId, share)),
      onUndo:
        report && report.after === schedule4dState().schedule
          ? () => {
              setLinkReport(null);
              schedule4dStore.undo();
            }
          : null,
      onDismiss: () => setLinkReport(null)
    };
  });

  const budgetTools = createBudgetTools({
    store: budgetStore,
    active: budgetOnScreen,
    read: budgetRead,
    links: budgetLinks,
    models,
    spatialTrees,
    indexElements: indexElementsOf,
    kernel,
    schedule: () => schedule4dState().schedule,
    allocation: costAllocation,
    earnedValue: planEarned,
    planMonths,
    topics: bcfTopicNames,
    addTopic: (topic) => bcfStore.addPendingTopic(topic),
    picked: () => displaySelectedElement()?.globalId || null,
    filePort
  });

  /** What came of the last file that the budget window asked to save. */
  const [savedFile, setSavedFile] = createSignal<BudgetHostState['savedFile']>(null);
  const budgetFiles = createBudgetFiles({
    store: budgetStore,
    filePort,
    picked: () => displaySelectedElement()?.globalId || null
  });
  // The tasks name the items of the budget: a new code is new for them too.
  budgetStore.onRename((move, token, restore) => schedule4dStore.renameCostItems(move.ids, token, restore as CostLinksByStep | undefined));
  // The user has painted the model in another way: the budget does not go on saying that it is its colours.
  createEffect(
    on(
      () => displayState().colorOverrideMode,
      (mode, before) => {
        if (before !== 'budget-item' || mode === 'budget-item' || mode === 'schedule-4d') return;
        if (untrack(budgetTools.scheme) === null) return;
        budgetStore.select(null);
        budgetTools.setColors('item');
      },
      { defer: true }
    )
  );

  const openBudgetFile = (file: File): void => {
    if (budgetDetached()) budgetPopupRef?.focus();
    else setDockView('budget');
    if (isExtrasFile(file.name)) budgetFiles.openData(file);
    else void budgetStore.open(file);
  };

  const dockBudget = (): void => {
    changeGanttPlace({ budget: 'docked' });
    setDockView('budget');
  };
  const detachBudget = (): void => {
    setBudgetNotice(null);
    if (budgetPopupRef && !budgetPopupRef.closed) {
      budgetPopupRef.focus();
    } else {
      const url = buildWindowUrl(window.location.href, 'budget', windowChannel.id);
      const popup = window.open(url, 'gubim-budget-5d', 'width=1360,height=780,resizable=yes');
      if (!popup) {
        // Not a choice of the user: the next time the window is tried again.
        setDockView('budget');
        setBudgetNotice(t('cost.popupBlocked'));
        return;
      }
      budgetPopupRef = popup;
    }
    // From now on, and not when it answers: what is painted in the model would come and go.
    setBudgetDetached(true);
    if (dockView() === 'budget') setDockView(null);
    changeGanttPlace({ budget: 'window' });
  };
  /** Where it was the last time. */
  const handleOpenBudget = (): void => {
    if (budgetDetached() || ganttPlace().budget === 'window') detachBudget();
    else dockBudget();
  };

  /** Only what the budget reads of a task: a change of dates is no news for it. */
  const budgetSteps = createMemo(
    () => planSteps()?.map(({ id, name, kind, cost_links }): BudgetStep => ({ id, name, kind, cost_links })) ?? null,
    null,
    { equals: (a, b) => a === b || (a !== null && b !== null && a.length === b.length && a.every((s, i) => sameFields(s, b[i]))) }
  );
  /** Without the plan that it goes with, which would travel whole. */
  const linkReportOnly = createMemo(() => {
    const report = linkReport();
    return report && { linked: report.linked, doubtful: report.doubtful };
  });
  const budgetKeys = new WeakMap<object, string>();
  const keyOfBudget = (read: object | null): string | null => {
    if (!read) return null;
    const key = budgetKeys.get(read) ?? crypto.getRandomValues(new Uint32Array(2)).join('-');
    budgetKeys.set(read, key);
    return key;
  };
  const collectBudget = (): BudgetHostState => {
    const state = budgetStore.getState();
    const plan = budgetPlan();
    return {
      key: keyOfBudget(state.base),
      source: state.read && state.source,
      reading: state.reading,
      error: state.error,
      selectedId: state.selectedId,
      notSaved: state.notSaved,
      certifications: state.certifications,
      certification: state.certification,
      replaced: state.replaced,
      elsewhere: state.elsewhere,
      shown: state.shown,
      canGoBack: state.undo !== null,
      certificationSteps: state.history.length,
      revision: state.revision,
      saved: state.saved,
      dataSaved: state.dataSaved,
      move: state.move,
      effect: state.effect,
      editsLost: state.editsLost,
      undoSteps: state.past.length,
      redoSteps: state.future.length,
      saving: budgetFiles.saving(),
      fileNotice: budgetFiles.notice(),
      savedFile: savedFile(),
      picked: budgetFiles.picked(),
      marked: markedItems(),
      steps: plan && budgetSteps(),
      linking: plan?.busy ?? false,
      linkReport: plan && linkReportOnly(),
      canUndoLinks: Boolean(plan?.onUndo),
      elements: itemElements(),
      hasModels: budgetTools.hasModels(),
      colors: budgetTools.colors(),
      comparison: budgetTools.comparison(),
      canPropose: budgetTools.propose() !== null,
      picking: budgetTools.picking(),
      earnedValue: budgetTools.earnedValue(),
      planMonths: budgetTools.planMonths(),
      topics: budgetTools.topics(),
      notice: budgetTools.notice(),
      locale: uiLocale()
    };
  };
  const actOnBudget = (request: BudgetRequest): void => {
    switch (request.do) {
      case 'open':
        return void budgetStore.open(request.file);
      case 'close':
        return budgetStore.close();
      case 'go-back':
        return budgetStore.undo();
      case 'dismiss-undo':
        return budgetStore.dismissUndo();
      case 'adopt':
        return budgetStore.adoptCertifications();
      case 'dismiss-error':
        return budgetStore.dismissError();
      case 'select':
        return budgetStore.select(request.id);
      case 'edit':
        // Another tab may have changed the budget meanwhile. The window will see it when it hears the answer.
        if (budgetStore.getState().revision === request.from) budgetStore.edit(request.change, request.to);
        return;
      case 'undo-edit':
        return budgetStore.undoEdit();
      case 'redo-edit':
        return budgetStore.redoEdit();
      case 'dismiss-effect':
        return budgetStore.dismissEffect();
      case 'save':
        return budgetFiles.save();
      case 'save-data':
        return budgetFiles.saveData();
      case 'open-data':
        return budgetFiles.openData(request.file);
      case 'create':
        return budgetFiles.create(request.title);
      case 'dismiss-file-notice':
        return budgetFiles.dismissNotice();
      case 'charset':
        return void budgetStore.setCharset(request.charset);
      case 'select-certification':
        return budgetStore.selectCertification(request.number);
      case 'remove-certification':
        return budgetStore.removeCertification(request.number);
      case 'undo-certification':
        return budgetStore.undoCertification();
      case 'edit-certification': {
        // Another tab may have removed it: there is nothing to change then.
        const now = budgetStore.getState().certifications.find((c) => c.number === request.edit.was);
        if (now) budgetStore.putCertification(applyEdit(now, request.edit), now.number);
        return;
      }
      case 'add-certification':
        return budgetTools.addCertification();
      case 'propose':
        return budgetTools.propose()?.();
      case 'dismiss-notice':
        return budgetTools.dismissNotice();
      case 'import-certification':
        return budgetTools.importCertification(request.file);
      case 'export-certification':
        return budgetTools.exportCertification(request);
      case 'save-file': {
        const { id } = request;
        return void budgetTools.saveFile!(request.file).then(
          (saved) => setSavedFile({ id, saved }),
          (err: unknown) => setSavedFile({ id, saved: false, error: err instanceof Error ? err.message : String(err) })
        );
      }
      case 'colors':
        return budgetTools.setColors(request.colors);
      case 'compare':
        return budgetTools.compare();
      case 'stop-comparing':
        return budgetTools.stopComparing();
      case 'show-elements':
        return budgetTools.showElements(request.guids);
      case 'add-topic':
        return budgetTools.addTopic(request.topic);
      case 'picking':
        return budgetTools.setPicking(request.guids);
      case 'frame':
        return void handleFrameMatches(itemElements()?.matches ?? {});
      case 'isolate':
        return isolateItem();
      case 'auto-link':
        return budgetPlan()?.onAutoLink();
      case 'remove-stale':
        return budgetPlan()?.onRemoveStale();
      case 'undo-links':
        return budgetPlan()?.onUndo?.();
      case 'dismiss-report':
        return budgetPlan()?.onDismiss();
      case 'set-share':
        return budgetPlan()?.onSetShare(request.itemId, request.stepId, request.share);
    }
  };
  const budgetHost = createBudgetHost({
    transport: budgetHostTransport(windowChannel.id),
    collect: () => untrack(collectBudget),
    act: (request) => untrack(() => actOnBudget(request)),
    draft: () => budgetStore.draft()?.patch ?? null,
    onDock: dockBudget,
    onOpen: (open) => {
      setBudgetDetached(open);
      if (open) return;
      budgetPopupRef = null;
      // What its comparison had painted goes with it.
      budgetTools.showElements(null);
      budgetTools.setPicking(null);
    }
  });
  createEffect(() => {
    if (!budgetDetached()) return;
    budgetState();
    collectBudget();
    budgetHost.changed();
  });

  const detachGantt = (): void => {
    if (ganttPopupRef && !ganttPopupRef.closed) {
      ganttPopupRef.focus();
    } else {
      const popupUrl = buildWindowUrl(window.location.href, 'gantt', windowChannel.id);
      const popup = window.open(popupUrl, 'gubim-gantt-4d', 'width=1360,height=780,resizable=yes');
      if (!popup) {
        // Not a choice of the user: the next time the window is tried again.
        setGanttDocked(true);
        setDockView('plan');
        tellPlanner(t('gantt.popupBlockedNotice'), true);
        return;
      }
      ganttPopupRef = popup;
    }
    setGanttDocked(false);
    if (dockView() === 'plan') setDockView(null);
    changeGanttPlace({ where: 'window' });
    schedule4dStore.setDetachedOpen(true);
    ganttBridge.send({ kind: 'snapshot', payload: ganttHostSnapshot() });
  };

  /** Where it was the last time. */
  const handleOpenGantt = (): void => {
    if (detachedGanttOpen() || ganttPlace().where === 'window') detachGantt();
    else dockGantt();
  };

  // Push live snapshots to the detached 2nd-monitor Gantt window whenever relevant state changes.
  createEffect(() => {
    const snap = ganttHostSnapshot();
    if (detachedGanttOpen()) {
      ganttBridge.send({ kind: 'snapshot', payload: snap });
    }
  });

  // Every model follows the display rule, or active 4D schedule visual states when 4D mode is enabled.
  createEffect(() => {
    const curModels = models();
    const trees = spatialTrees();
    const rule = displayRule();
    const snap4d = visual4dSnapshot();
    if (snap4d) {
      for (const model of curModels) {
        const disp = snap4d.displayByModel.get(model.id);
        if (disp) {
          renderer.setElementDisplay(model.id, disp.others, disp.entries);
        }
      }
      return;
    }
    for (const model of curModels) {
      const { others, entries } = modelDisplay(rule, model.id, trees[model.id]);
      renderer.setElementDisplay(model.id, others, entries);
    }
  });

  // Sync 4D status color overlay with displayStore (cleanly restores previous color mode when turned off).
  createEffect(() => {
    const snap4d = visual4dSnapshot();
    // An inspected issue shows its own two colours until the user leaves it.
    if (inspecting4d()) return;
    // The item that the user is looking at goes over the 4D colours, which come back after it.
    const item = budgetTools.scheme() ?? (budgetTools.colors() === 'item' ? itemColorScheme() : null);
    if (item) {
      displayStore.applyColorOverride(item, 'budget-item');
    } else if (snap4d) {
      displayStore.applyColorOverride(
        { colorsByModel: snap4d.colorsByModel, legend: snap4d.legend },
        'schedule-4d'
      );
    } else if (['schedule-4d', 'budget-item'].includes(displayStore.getState().colorOverrideMode ?? '')) {
      displayStore.clearColorOverride();
    }
  });

  const ifcClasses = createMemo(() => classCounts(Object.values(spatialTrees())));
  const measure = new MeasureController(
    renderer,
    kernel,
    createNeighbourLookup(
      (modelId) => modelsStore.getElementBoxes(modelId),
      (modelId) => modelsStore.getState().spatialTrees[modelId]
    )
  );

  // After-frame signal for the minimap
  const minimapListeners = new Set<() => void>();
  const minimapFrames = {
    subscribe: (listener: () => void) => {
      minimapListeners.add(listener);
      return () => {
        minimapListeners.delete(listener);
      };
    },
    notify: () => {
      for (const listener of minimapListeners) listener();
    }
  };

  // C24: the storeys a user can walk
  const storeys = createMemo(() => walkStoreys(models().map((model) => spatialTrees()[model.id])));
  const handleWalkStorey = (index: number | null) => {
    const storey = index === null ? undefined : storeys()[index];
    if (!storey) {
      renderer.walkAt(null);
      workspaceStore.setWalkStorey(null);
      return;
    }
    renderer.walkAt(walkStart(renderer.getCameraPose(), sceneBounds(models()), storey.level));
    workspaceStore.setWalkStorey(storey);
  };

  const walkIndex = createMemo(() => {
    const ws = workspaceState().walkStorey;
    if (!ws) return null;
    const index = storeys().findIndex((storey) => storey.name === ws.name && storey.level === ws.level);
    return index >= 0 ? index : null;
  });

  createEffect(() => {
    if (workspaceState().walkStorey && walkIndex() === null) {
      handleWalkStorey(null);
    }
  });

  const bounds = createMemo(() => sceneBounds(models()));

  createEffect(() => {
    const planes = sectionPlanes(section(), bounds());
    renderer.setSectionPlanes(planes);
    measure.setPlanes(planes);
  });

  onMount(() => {
    const stopMeasure = measure.subscribe(() => {
      // The next click belongs to the measurement, not to a pick that was waiting for it.
      if (measure.getState().kind !== null) {
        sectionStore.clearPickModes();
        schedule4dStore.setPickingEquipmentId(null);
      }
    });
    const stopBackend = renderer.onBackendChange((backend) => workspaceStore.setActiveBackend(backend));
    if (typeof window !== 'undefined') {
      (window as unknown as Record<string, unknown>).__gubim_kernel__ = kernel;
    }
    const stopCrash = kernel.onModelCrash?.((modelId, error) => {
      modelsStore.markCrashed(modelId, error.message);
      workspaceStore.setStatusText(error.message);
    });

    // A1: Global CAD keyboard shortcuts (F/Shift+F/H/I/M/Esc/1-6)
    const onGlobalKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && schedule4dStore.getState().pickingEquipmentId) {
        handleCancelPickEquipmentBase();
        return;
      }
      const target = event.target as HTMLElement | null;
      const action = resolveCadShortcut(
        {
          key: event.key,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          altKey: event.altKey,
          targetTagName: target?.tagName ?? null,
          targetContentEditable: target?.isContentEditable ?? false
        },
        {
          hasModels: modelsStore.getState().models.length > 0,
          hasSelection: selectionStore.getState().selectedRef !== null,
          hasActiveDockTool: workspaceStore.getState().activeDockTool !== null,
          isPickingFace: sectionStore.getState().isPickingFace,
          hasHeightPick: sectionStore.getState().heightPick !== null,
          hasActiveMeasure: measure.getState().kind !== null
        }
      );
      if (!action) return;

      switch (action.type) {
        case 'close-dock':
          workspaceStore.closeDockTool();
          break;
        case 'cancel-pick-face':
          handleTogglePickFace(false);
          break;
        case 'cancel-height-pick':
          handlePickHeight(null);
          break;
        case 'clear-selection':
          void handleSelectElement(null);
          break;
        case 'view-preset':
          renderer.setViewPreset(action.preset);
          break;
        case 'zoom-selection':
          void handleZoomToSelection();
          break;
        case 'fit-view':
          renderer.fitToView(true);
          break;
        case 'hide-selection': {
          const ref = selectionStore.getState().selectedRef;
          if (ref) displayStore.hide({ by: 'element', ref });
          break;
        }
        case 'isolate-selection': {
          const ref = selectionStore.getState().selectedRef;
          if (ref) displayStore.isolate({ by: 'element', ref });
          break;
        }
        case 'toggle-measure':
          workspaceStore.toggleDockTool('measure');
          break;
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    const stopSessionSync = startSessionSync();
    const stopClearHook = onClearSession(async () => {
      for (const { id } of models()) handleRemoveModel(id);
      alignmentStore.clearAll();
      sectionStore.resetSection();
      displayStore.clearAll();
      await sceneSession.forget();
    });
    const stopGanttBridge = ganttBridge.onMessage((msg) => {
      if (msg.kind === 'ready') {
        schedule4dStore.setDetachedOpen(true);
        ganttBridge.send({ kind: 'snapshot', payload: ganttHostSnapshot() });
        return;
      }
      if (msg.kind === 'ping') {
        ganttBridge.send({ kind: 'pong', ts: msg.ts });
        return;
      }
      if (msg.kind === 'planner-closing') {
        schedule4dStore.setDetachedOpen(false);
        schedule4dStore.setPlaying('planner', false);
        setStationsWanted(false);
        cancelMeasure4d();
        ganttPopupRef = null;
        return;
      }
      if (msg.kind === 'dock-planner') {
        dockGantt();
        return;
      }
      dispatchGanttCommand(msg);
    });
    const onBeforeUnloadGantt = () => {
      ganttBridge.send({ kind: 'host-closing' });
      budgetHost.closing();
    };
    window.addEventListener('beforeunload', onBeforeUnloadGantt);

    onCleanup(() => {
      stopGanttBridge();
      ganttBridge.send({ kind: 'host-closing' });
      ganttBridge.dispose();
      budgetHost.dispose();
      windowChannel.stop();
      window.removeEventListener('beforeunload', onBeforeUnloadGantt);
      stopSessionSync();
      stopClearHook();
      sceneSession.stop();
      stopMeasure();
      stopBackend();
      stopCrash?.();
      window.removeEventListener('keydown', onGlobalKeyDown);
    });
  });

  /** Picking and measuring share the pointer: back to selecting only when none is left. */
  const restorePointerMode = () => {
    const { isPickingFace: face, heightPick: height } = sectionStore.getState();
    const busy = measure.getState().kind || face || height || schedule4dStore.getState().pickingEquipmentId;
    renderer.setPointerMode(busy ? 'measure' : 'select');
  };

  const handleTogglePickFace = (active?: boolean) => {
    const next = active ?? !isPickingFace();
    if (next) {
      schedule4dStore.setPickingEquipmentId(null);
      measure.setKind(null);
      renderer.setPointerMode('measure');
      sectionStore.setPickingFace(true);
      workspaceStore.setStatusText(t('app.statusPickFace'));
    } else {
      sectionStore.setPickingFace(false);
      restorePointerMode();
    }
  };

  const handlePickHeight = (target: 'top' | 'bottom' | null) => {
    if (target) schedule4dStore.setPickingEquipmentId(null);
    sectionStore.setHeightPick(target);
    if (target) {
      measure.setKind(null);
      renderer.setPointerMode('measure');
      workspaceStore.setStatusText(
        target === 'top' ? t('app.statusPickHeightTop') : t('app.statusPickHeightBottom')
      );
    } else {
      restorePointerMode();
    }
  };

  const handleStartPickEquipmentBase = (equipmentId: string) => {
    measure.setKind(null);
    sectionStore.clearPickModes();
    schedule4dStore.setPickingEquipmentId(equipmentId);
    renderer.setPointerMode('measure');
    workspaceStore.setStatusText(t('constructability.statusPickEquipment'));
  };

  const handleCancelPickEquipmentBase = () => {
    schedule4dStore.setPickingEquipmentId(null);
    restorePointerMode();
    workspaceStore.setStatusText('');
  };

  // The store ends the picking by itself when the equipment is deleted or its creation undone.
  createEffect(
    on(
      () => schedule4dState().pickingEquipmentId,
      (id, before) => {
        if (id || !before) return;
        restorePointerMode();
        // Its prompt goes too, but not the message that says where the equipment was placed.
        if (workspaceStore.getState().statusText === t('constructability.statusPickEquipment')) {
          workspaceStore.setStatusText('');
        }
      }
    )
  );

  const handleInspectConstructabilityIssue = (issue: ConstructabilityIssue) => {
    schedule4dStore.setActiveDate(issue.date);
    schedule4dStore.setEnabled(true);
    const title = formatConstructabilityIssueTitle(issue);
    const { displayTarget, colorsByModel } = buildConstructabilityIssueIsolation(issue, title);
    displayStore.isolate(displayTarget);
    handleApplyCompareColors(
      {
        colorsByModel,
        legend: [
          {
            label: t('constructability.legendPrimary'),
            hex: '#f59e0b',
            rgba: ISSUE_PRIMARY_RGBA,
            count: issuePrimaryElements(issue).length
          },
          ...(issue.obstacleElement
            ? [
                {
                  label: t('constructability.legendObstacle'),
                  hex: `#${rgbaU32ToBcfHex(issueObstacleRgba(issue))}`,
                  rgba: issueObstacleRgba(issue),
                  count: issueObstacleElements(issue).length
                }
              ]
            : [])
        ]
      },
      'clash'
    );
    const around = (elements: readonly { box: readonly number[] }[]) =>
      [0, 1, 2, 3, 4, 5].map((i) =>
        elements.reduce((v, el) => (i < 3 ? Math.min(v, el.box[i]) : Math.max(v, el.box[i])), i < 3 ? Infinity : -Infinity)
      );
    const b = around(issuePrimaryElements(issue));
    const o = issue.obstacleElement ? around(issueObstacleElements(issue)) : undefined;
    const pad = 2.0;
    renderer.fitToBounds(
      {
        min: {
          x: Math.min(b[0], o ? o[0] : b[0], issue.point[0]) - pad,
          y: Math.min(b[1], o ? o[1] : b[1], issue.point[1]) - pad,
          z: Math.min(b[2], o ? o[2] : b[2], issue.point[2]) - pad
        },
        max: {
          x: Math.max(b[3], o ? o[3] : b[3], issue.point[0]) + pad,
          y: Math.max(b[4], o ? o[4] : b[4], issue.point[1]) + pad,
          z: Math.max(b[5], o ? o[5] : b[5], issue.point[2]) + pad
        }
      },
      true
    );
  };

  const handleClearInspectConstructabilityIssue = () => {
    displayStore.showAll();
    // With the 4D view on, its colours are already back.
    if (displayStore.getState().colorOverrideMode !== 'schedule-4d') handleClearCompareColors();
  };

  const handleSaveConstructabilityIssueAsBcf = async (issue: ConstructabilityIssue) => {
    schedule4dStore.setInspectedIssue(issue.id, issue.t ?? 0.5);
    handleInspectConstructabilityIssue(issue);
    await new Promise((resolve) => setTimeout(resolve, 90));
    const camera = renderer.getCameraPose();
    const snapshotResult = await captureCanvasSnapshot();

    const guidsOf = async (elements: readonly { ref: ElementRef }[]) =>
      (await Promise.all(elements.map((el) => resolveRefToGuid(el.ref)))).filter((g): g is string => Boolean(g));
    const guidsPrimary = await guidsOf(issuePrimaryElements(issue));
    const guidsObstacle = await guidsOf(issueObstacleElements(issue));
    const guids = [...new Set([...guidsPrimary, ...guidsObstacle])];
    const coloring: { color: string; ifcGuids: string[] }[] = [];
    if (guidsPrimary.length > 0) {
      coloring.push({ color: rgbaU32ToBcfHex(ISSUE_PRIMARY_RGBA), ifcGuids: guidsPrimary });
    }
    if (guidsObstacle.length > 0) {
      coloring.push({ color: rgbaU32ToBcfHex(issueObstacleRgba(issue)), ifcGuids: guidsObstacle });
    }

    const viewpoint = buildBcfViewpoint({
      index: 1,
      camera,
      aspectRatio: snapshotResult?.aspectRatio,
      selectedGuids: guids,
      visibility: { mode: 'isolate', exceptionGuids: guids },
      coloring,
      sectionPlanes: sectionPlanes(section(), bounds()),
      snapshot: snapshotResult
        ? { bytes: snapshotResult.bytes, format: snapshotResult.format }
        : undefined
    });

    const summary = formatConstructabilityIssueTitle(issue);
    const description = t('constructability.bcfDescription', {
      summary,
      step: issue.stepName,
      date: issue.date,
      method: issue.method,
      elem: issue.primaryElement.name,
      x: formatNumber(issue.point[0], { maximumFractionDigits: 2 }),
      y: formatNumber(issue.point[1], { maximumFractionDigits: 2 }),
      z: formatNumber(issue.point[2], { maximumFractionDigits: 2 })
    });

    bcfSeq += 1;
    const topic = buildConstructabilityBcfTopic(issue, viewpoint, newGuid(), bcfSeq, {
      title: summary,
      description
    });
    setPendingBcfTopic({ seq: bcfSeq, topic });
    workspaceStore.setRightTab('bcf');
    workspaceStore.setStatusText(t('constructability.bcfSavedStatus'));
  };

  const handleCanvasPoint = async (x: number, y: number): Promise<void> => {
    const pickingEqId = schedule4dStore.getState().pickingEquipmentId;
    if (pickingEqId) {
      const ray = renderer.rayAt(x, y);
      let pickedPt: [number, number, number] | null = null;
      const hitRef = await renderer.pick(x, y);
      if (hitRef && ray) {
        const mesh = await kernel.elementMesh(hitRef.modelId, hitRef.expressId);
        if (mesh) {
          const hit = pickFace(mesh, ray, sectionPlanes(section(), bounds())) ?? pickFace(mesh, ray, []);
          if (hit) pickedPt = [hit.point[0], hit.point[1], hit.point[2]];
        }
      }
      // Fallback: intersect camera ray with model ground plane (z = minZ) so users can place cranes on open site ground.
      if (!pickedPt && ray && Math.abs(ray.direction[2]) > 1e-6) {
        const groundZ = bounds()?.min.z ?? 0;
        const dist = (groundZ - ray.origin[2]) / ray.direction[2];
        if (dist > 0 && Number.isFinite(dist)) {
          pickedPt = [
            ray.origin[0] + ray.direction[0] * dist,
            ray.origin[1] + ray.direction[1] * dist,
            groundZ
          ];
        }
      }
      if (pickedPt) {
        const eq = schedule4dStore
          .getState()
          .schedule?.site_equipment?.find((e) => e.id === pickingEqId);
        if (eq) {
          const rounded: [number, number, number] = [
            Math.round(pickedPt[0] * 100) / 100,
            Math.round(pickedPt[1] * 100) / 100,
            Math.round(pickedPt[2] * 100) / 100
          ];
          schedule4dStore.upsertEquipment({ ...eq, base: rounded });
          workspaceStore.setStatusText(
            t('constructability.statusEquipmentPlaced', {
              name: eq.name,
              x: formatNumber(rounded[0], { maximumFractionDigits: 2 }),
              y: formatNumber(rounded[1], { maximumFractionDigits: 2 }),
              z: formatNumber(rounded[2], { maximumFractionDigits: 2 })
            })
          );
        }
        schedule4dStore.setPickingEquipmentId(null);
        restorePointerMode();
      }
      return;
    }

    const pickingFace = isPickingFace();
    const curHeightPick = heightPick();
    if (!pickingFace && !curHeightPick) {
      await measure.point(x, y);
      return;
    }
    const probes: readonly (readonly [number, number])[] = [
      [0, 0],
      [VERTEX_RADIUS / 2, 0],
      [-VERTEX_RADIUS / 2, 0],
      [0, VERTEX_RADIUS / 2],
      [0, -VERTEX_RADIUS / 2]
    ];
    let ref: ElementRef | null = null;
    let hitX = x;
    let hitY = y;
    if (renderer.pickFirst) {
      const first = await renderer.pickFirst(x, y, probes);
      if (first) {
        ref = first.ref;
        hitX = x + first.offset[0];
        hitY = y + first.offset[1];
      }
    } else {
      for (const [dx, dy] of probes) {
        ref = await renderer.pick(x + dx, y + dy);
        if (ref) {
          hitX = x + dx;
          hitY = y + dy;
          break;
        }
      }
    }
    const ray = renderer.rayAt(hitX, hitY) ?? renderer.rayAt(x, y);
    if (!ref || !ray) {
      workspaceStore.setStatusText(t('app.statusNoFaceUnderCursor'));
      return;
    }
    const mesh = await kernel.elementMesh(ref.modelId, ref.expressId);
    if (!mesh) return;
    const activePlanes = sectionPlanes(section(), bounds());
    const hit = pickFace(mesh, ray, activePlanes) ?? pickFace(mesh, ray, []);
    if (!hit) {
      workspaceStore.setStatusText(t('app.statusFaceDetermineFailed'));
      return;
    }
    if (curHeightPick) {
      sectionStore.recordPickedHeight(curHeightPick, hit.point[2]);
      restorePointerMode();
      const value = formatLength(hit.point[2], 2);
      workspaceStore.setStatusText(
        curHeightPick === 'top'
          ? t('app.statusHeightTopPicked', { value })
          : t('app.statusHeightBottomPicked', { value })
      );
      return;
    }
    sectionStore.setSection((prev) => ({
      ...prev,
      mode: 'face',
      flip: false,
      face: {
        origin: [hit.point[0], hit.point[1], hit.point[2]],
        normal: [hit.normal[0], hit.normal[1], hit.normal[2]],
        offset: 0
      }
    }));
    sectionStore.setPickingFace(false);
    restorePointerMode();
    workspaceStore.setStatusText(t('app.statusFaceCutFixed'));
  };

  // With no model left there is nothing to measure on (persisted views survive reloads via P1)
  createEffect(() => {
    if (models().length === 0) {
      sectionStore.clearPickModes();
      measure.setKind(null);
      measure.clear();
      displayStore.resetForEmptyScene();
      workspaceStore.closeDockTool();
      glbAbortController?.abort();
      glbAbortController = null;
    }
  });

  // Sync element coloring with renderer (tracks only fine-grained inputs, never legend/availableProps outputs)
  createEffect(
    on(
      [models, spatialTrees, compareColorScheme, colorByMode, colorByPropName],
      ([curModels, trees, activeCompareScheme, mode, propName]) => {
        let cancelled = false;

        if (activeCompareScheme && curModels.length > 0) {
          displayStore.setColorLegend(activeCompareScheme.legend);
          displayStore.setActiveColorsByModel(activeCompareScheme.colorsByModel);
          for (const m of curModels) {
            renderer.setElementColors(m.id, activeCompareScheme.colorsByModel.get(m.id) ?? new Map());
          }
          return;
        }
        if (mode === 'none' || curModels.length === 0) {
          displayStore.setColorLegend([]);
          const nextColors = new Map<ModelId, Map<number, number>>();
          const bcfColors = displayStore.getBcfColorsByModel();
          for (const m of curModels) {
            const bcfMap = bcfColors.get(m.id) ?? new Map<number, number>();
            if (bcfMap.size > 0) nextColors.set(m.id, bcfMap);
            renderer.setElementColors(m.id, bcfMap);
          }
          displayStore.setActiveColorsByModel(nextColors);
          return;
        }

        displayStore.clearBcfColors();
        void (async () => {
          const readyModels = curModels.filter((m) => m.status === 'ready');
          const elements: ColorableElement[] = readyModels.flatMap((m) =>
            extractSpatialElements(m.id, m.fileName, trees[m.id])
          );
          if (mode === 'material' || mode === 'property') {
            for (const el of elements) {
              if (cancelled) return;
              el.details = await kernel.getElementDetails({ modelId: el.modelId, expressId: el.expressId });
            }
            if (!cancelled) {
              displayStore.setAvailableColorProps(collectAvailablePropertyNames(elements));
            }
          }
          if (cancelled) return;
          const scheme = buildColorScheme(elements, mode, propName);
          displayStore.setColorLegend(scheme.legend);
          displayStore.setActiveColorsByModel(scheme.colorsByModel);
          for (const m of curModels) {
            renderer.setElementColors(m.id, scheme.colorsByModel.get(m.id) ?? new Map());
          }
        })();

        onCleanup(() => {
          cancelled = true;
        });
      }
    )
  );

  const handleChangeColorByMode = (nextMode: ColorByMode) => {
    displayStore.changeColorByMode(nextMode);
  };

  // Element details for drawings coloured by material or property, kept between drawings.
  // Keyed by model id and file, and pruned to the open models, so stale details never return.
  const drawingDetails = new Map<string, Map<number, ColorableElement['details']>>();
  const resolveDrawingColouring = async (
    mode: ColorByMode,
    propName: string,
    modelIds: readonly ModelId[]
  ) => {
    if (mode === 'none') return undefined;
    const trees = spatialTrees();
    const cacheKey = (m: { id: ModelId; fileName: string }) => `${m.id}\u0000${m.fileName}`;
    const open = new Set(models().map(cacheKey));
    for (const key of drawingDetails.keys()) {
      if (!open.has(key)) drawingDetails.delete(key);
    }
    const wanted = models().filter((m) => m.status === 'ready' && modelIds.includes(m.id));
    const elements: ColorableElement[] = [];
    for (const m of wanted) {
      const modelElements: ColorableElement[] = extractSpatialElements(m.id, m.fileName, trees[m.id]);
      if (mode === 'material' || mode === 'property') {
        let cache = drawingDetails.get(cacheKey(m));
        if (!cache) {
          cache = new Map();
          drawingDetails.set(cacheKey(m), cache);
        }
        for (const el of modelElements) {
          if (!cache.has(el.expressId)) {
            cache.set(el.expressId, await kernel.getElementDetails({ modelId: m.id, expressId: el.expressId }));
          }
          el.details = cache.get(el.expressId);
        }
      }
      elements.push(...modelElements);
    }
    if (mode === 'material' || mode === 'property') {
      displayStore.setAvailableColorProps(collectAvailablePropertyNames(elements));
    }
    return buildDrawingColouring(elements, mode, propName);
  };

  const handleApplyCompareColors = (
    scheme: ColorSchemeResult,
    kind: Exclude<ColorOverrideKind, null> = 'compare'
  ) => {
    displayStore.applyColorOverride(scheme, kind);
    // Open the Color dock popover automatically so the user sees the active legend.
    workspaceStore.setState({ activeDockTool: 'color' });
  };

  const handleClearCompareColors = () => {
    displayStore.clearColorOverride();
  };

  const handleIsolate = (target: DisplayTarget) => {
    displayStore.isolate(target);
  };

  const handleHide = (target: DisplayTarget) => {
    displayStore.hide(target);
  };

  // Load IFC file handler
  const [quietStatus, setQuietStatus] = createSignal('');
  /** For screen readers only: the models panel already shows it. */
  const announce = (text: string) => {
    workspaceStore.setStatusText('');
    setQuietStatus(text);
  };

  const loadIfcFile = async (
    fileInput: ModelFileSource,
    existingModelId?: ModelId
  ): Promise<{ model: ModelRecord; tree: SpatialTree | null } | null> => {
    const modelId: ModelId =
      existingModelId ?? `model-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    modelsStore.setSource(modelId, fileInput);
    const previous = modelsStore.getState().models.find((m) => m.id === modelId);
    const settings = previous?.georeference?.settings ?? { enabled: true };
    /** The user closed the model while it loaded: it must not come back when the load ends. */
    const closedMeanwhile = () =>
      previous !== undefined && !modelsStore.getState().models.some((m) => m.id === modelId);
    let opened = false;
    workspaceStore.setIsWorking(true);
    workspaceStore.setStatusText(t('app.statusLoadingFile', { fileName: fileInput.name }));

    try {
      if (existingModelId) {
        renderer.removeModel(modelId);
        try {
          await kernel.closeModel(modelId);
        } catch {
          // ignore close error
        }
      }

      const onOpenProgress = (phase: string, pct: number) => {
        workspaceStore.setStatusText(t('app.statusPhaseProgress', { phase, pct }));
      };
      const summary =
        kernel.openModelFromPath && fileInput.nativeToken
          ? await kernel.openModelFromPath(modelId, fileInput.nativeToken, onOpenProgress)
          : await kernel.openModel(modelId, await fileInput.arrayBuffer(), onOpenProgress);
      opened = true;
      const placed = modelsStore.placeModel(modelId, summary.coordinateReference, settings);
      await kernel.placeModel(modelId, placed.placement, placed.reference);

      workspaceStore.setStatusText(
        t('app.statusProcessingGeometry', {
          backend: workspaceStore.getState().activeBackend === 'webgl2' ? 'WebGL2' : 'WebGPU'
        })
      );
      renderer.addModel(modelId);

      let meshCount = 0;
      let modelBounds: ModelBounds | undefined;
      let streamDiagnostics: KernelDiagnostic[] = [];
      let completed = false;
      const batchMetaMap = new Map<number, ElementBatchMeta>();
      const elementBoxes: ElementBoxes = new Map();
      const shapeBoxes: ShapeBoxes = new Map();

      for await (const event of kernel.streamGeometry(modelId)) {
        if (event.type === 'batch') {
          extractBatchElementMeta(event.batch.meshTable, batchMetaMap, event.batch.instanceTable);
          accumulateElementBoxes(event.batch, elementBoxes, shapeBoxes);
          renderer.addBatch(event.batch);
        } else if (event.type === 'progress') {
          workspaceStore.setStatusText(t('app.statusLoadedMeshesProgress', { count: event.processedElements }));
        } else if (event.type === 'complete') {
          completed = true;
          meshCount = event.meshCount;
          modelBounds = event.bounds;
          streamDiagnostics = event.diagnostics;
        }
      }

      if (!completed) {
        renderer.removeModel(modelId);
        return null;
      }

      modelsStore.setBatchMeta(modelId, batchMetaMap);
      modelsStore.setElementBoxes(modelId, elementBoxes);
      renderer.finishModel(modelId, modelBounds);
      const tree = await kernel.getSpatialTree(modelId);
      if (closedMeanwhile()) {
        handleRemoveModel(modelId);
        return null;
      }
      const listed = modelsStore.getState().models.find((m) => m.id === modelId);
      const visible = !listed || listed.status === 'error' || listed.visible;
      if (!visible) renderer.setModelVisibility(modelId, false);
      if (tree) {
        modelsStore.setSpatialTree(modelId, tree);
      }

      const units: 'm' | 'mm' = summary.lengthUnitScale < 0.01 ? 'mm' : 'm';
      const newModel: ModelRecord = {
        id: modelId,
        fileName: fileInput.name,
        fileSize: fileInput.size,
        schema: summary.schemaIdentifier || summary.schema,
        status: 'ready',
        visible,
        units,
        elementCount: summary.elementCount,
        meshCount,
        coordinateReference: withPinAtModel(placed, modelBounds),
        georeference: describeGeoreference(summary.coordinateReference, settings, placed, modelBounds),
        bounds: modelBounds,
        diagnostics: [...summary.diagnostics, ...streamDiagnostics],
        errorMessage: undefined
      };

      modelsStore.upsertModel(newModel);
      if (summary.alignments && summary.alignments.length > 0) {
        alignmentStore.registerIfcAlignments(
          modelId,
          fileInput.name,
          summary.alignments,
          placed.ownReference
        );
      } else if (existingModelId) {
        alignmentStore.forgetModel(modelId);
      }
      selectionSetsStore.clearCachedMatches();
      schedule4dStore.clearMatches();
      announce(t('app.statusModelLoaded', { fileName: fileInput.name, count: meshCount }));
      return { model: newModel, tree };
    } catch (err) {
      if (opened) {
        renderer.removeModel(modelId);
        try {
          await kernel.closeModel(modelId);
        } catch {
          // ignore close error
        }
      }
      if (closedMeanwhile()) {
        modelsStore.removeModel(modelId);
        return null;
      }
      const message = err instanceof Error ? err.message : t('common.error');
      console.error('Error loading IFC:', err);
      modelsStore.recordLoadFailure(modelId, fileInput, message);
      workspaceStore.setStatusText(t('app.statusLoadError', { fileName: fileInput.name, message }));
      return null;
    } finally {
      workspaceStore.setIsWorking(false);
    }
  };

  const loadIfcFiles = async (files: readonly ModelFileSource[]) => {
    for (const file of files) {
      await loadIfcFile(file);
    }
    if (files.length > 1) {
      renderer.fitToView();
    }
  };

  const handleOpenLandXmlFiles = async (files: readonly File[]) => {
    for (const file of files) {
      try {
        const text = await file.text();
        const res = alignmentStore.loadLandXmlText(file.name, text);
        if (res.error) {
          workspaceStore.setStatusText(
            res.added.length === 0 && res.warnings.length === 0
              ? t('alignments.emptyError', { fileName: file.name })
              : t('alignments.loadError', { fileName: file.name, message: res.error })
          );
        } else {
          workspaceStore.setStatusText(
            t('alignments.loadedStatus', {
              name: res.added.length === 1 ? res.added[0].alignment.name : file.name,
              count: res.added.length
            })
          );
        }
      } catch (err) {
        workspaceStore.setStatusText(
          t('alignments.loadError', {
            fileName: file.name,
            message: err instanceof Error ? err.message : t('common.unknownError')
          })
        );
      }
    }
  };

  const handleRetryModel = (modelId: ModelId) => {
    const source = modelsStore.getSource(modelId);
    if (!source) return;
    void loadIfcFile(source, modelId);
  };

  /** Loads the model again where its new settings put it, and the others too if it was their reference. */
  const handleGeoreferenceChange = async (id: ModelId, settings: GeoreferenceSettings) => {
    const before = models().find((m) => m.id === id)?.georeference;
    if (!before || workspaceStore.getState().isWorking) return;
    const wasReference = before.status === 'reference';
    const others = wasReference
      ? models()
          .filter((m) => m.id !== id && m.status === 'ready' && m.georeference && m.georeference.status !== 'none')
          .map((m) => m.id)
      : [];
    if (wasReference) modelsStore.forgetScene();
    modelsStore.setGeoreferenceSettings(id, settings);
    // Taken where the models were before.
    measure.clear();
    // Switched off, a model takes the scene of the others, so they go first.
    for (const modelId of settings.enabled ? [id, ...others] : [...others, id]) {
      measure.forgetModel(modelId);
      const source = modelsStore.getSource(modelId);
      if (source) await loadIfcFile(source, modelId);
    }
    const bounds = models().find((m) => m.id === id)?.bounds;
    if (bounds) renderer.fitToBounds(bounds, true);
  };

  const loadModelLink = async (target: ModelUrlTarget) => {
    try {
      workspaceStore.setIsWorking(true);
      workspaceStore.setStatusText(t('app.statusDownloadingFile', { fileName: target.fileName }));
      const resp = await fetch(target.url);
      if (!resp.ok) throw new Error(t('app.httpStatusError', { status: resp.status }));
      const blob = await resp.blob();
      const file = new File([blob], target.fileName, { type: 'application/octet-stream' });
      await loadIfcFile(file);
    } catch (err) {
      console.error(err);
      workspaceStore.setStatusText(
        t('app.statusDownloadFileError', {
          fileName: target.fileName,
          message: err instanceof Error ? err.message : t('common.error')
        })
      );
      workspaceStore.setIsWorking(false);
    }
  };

  /** Opens what the page starts with: files from the OS, a ?model= or ?ifc= link, or the saved session. */
  const openInitialModels = async () => {
    const files = await filePort.consumeInitialFiles();
    const link = parseModelUrlParam(window.location.search, window.location.href);
    const restored = await sceneSession.start(link?.url ?? null, files.length > 0);
    if (link && !restored) await loadModelLink(link);
    for (const file of files) await loadIfcFile(file);
  };

  // Initialize external / local plugin registry with viewer context
  onMount(() => {
    pluginRegistry.setContextFactory((pluginId) => ({
      pluginId,
      getModels: () => modelsStore.getState().models,
      getSpatialTrees: () => modelsStore.getState().spatialTrees,
      subscribeModels: (listener) =>
        modelsStore.subscribe(() => {
          const s = modelsStore.getState();
          listener(s.models, s.spatialTrees);
        }),
      getSelectedElement: () => selectionStore.getState().selectedElement,
      subscribeSelection: (listener) =>
        selectionStore.subscribe(() => {
          listener(selectionStore.getState().selectedElement);
        }),
      getElementDetails: (ref) => kernel.getElementDetails(ref),
      selectElement: (ref, zoom) => handleSelectElement(ref, zoom),
      applyColorScheme: (scheme) => handleApplyCompareColors(scheme, 'plugin'),
      clearColorScheme: () => handleClearCompareColors(),
      isolate: (target) => handleIsolate(target),
      hide: (target) => handleHide(target),
      setStatusMessage: (text) => workspaceStore.setStatusText(text),
      notifyPropertiesChanged: () => pluginRegistry.notifyPropertiesChanged(),
      canFetchExternalFile: () => typeof filePort.fetchExternalFile === 'function',
      pickFile: (options) =>
        filePort.pickFile ? filePort.pickFile(options) : Promise.resolve(null),
      fetchExternalFile: (source, options) =>
        filePort.fetchExternalFile
          ? filePort.fetchExternalFile(source, options)
          : Promise.resolve(null),
      saveFile: (options) => filePort.saveFile(options),
      storage: createScopedPluginStorage(pluginId),
      utils: {
        readZip,
        parseXml,
        listWorkbookSheets,
        readXlsxRowsByColumnLetters,
        readXlsxTable,
        excelSerialToIsoDate,
        hexToRgbaU32,
        extractSpatialElements
      }
    }));
    initPlugins(pluginRegistry);
  });

  // Subscribe to OS external file opens via FilePort
  createEffect(() => {
    if (!activeBackend()) return;
    const stop = filePort.onExternalOpen((source) => {
      void loadIfcFile(source);
    });
    if (!started) {
      started = true;
      void openInitialModels();
    }
    onCleanup(stop);
  });

  const sceneSession = createSceneSession({
    persistence: sessionPersistence,
    models: modelsStore,
    display: displayStore,
    section: sectionStore,
    selection: selectionStore,
    alignments: alignmentStore,
    schedule4d: schedule4dStore,
    measure,
    getCamera: () => renderer.getCameraPose(),
    setCamera: (pose) => renderer.setCameraPose(pose),
    load: loadIfcFile,
    select: (ref) => handleSelectElement(ref, true),
    keepFile: filePort.keepFile && ((source) => filePort.keepFile!(source)),
    openKept:
      filePort.fetchExternalFile &&
      ((grantId) => filePort.fetchExternalFile!(grantId, { allowedExtensions: ['ifc'] })),
    onNotKept: (fileName) => workspaceStore.setStatusText(t('session.notKept', { fileName }))
  });

  // Selection handler keyed by ElementRef
  const handleSelectElement = async (ref: ElementRef | null, keepRightTab = false) => {
    selectionStore.setSelectedRef(ref);
    renderer.setSelection(ref);

    if (!ref) return;

    const curModels = modelsStore.getState().models;
    const model = curModels.find((m) => m.id === ref.modelId) || curModels[0];
    if (!model) return;

    const resolvedRef: ElementRef = { modelId: model.id, expressId: ref.expressId, globalId: ref.globalId };
    const tabAtStart = workspaceState().rightTab;
    const details = await kernel.getElementDetails(resolvedRef);
    if (details?.globalId) {
      selectionStore.cacheGuid({ modelId: model.id, expressId: ref.expressId }, details.globalId);
    }

    selectionStore.setSelectedElement(details ? { ...details, modelName: model.fileName } : null);
    // Leave the tab alone if the user opened another one while the details loaded.
    if (!keepRightTab && workspaceState().rightTab === tabAtStart) {
      workspaceStore.setRightTab('props');
    }
  };

  const handleToggleVisibility = (id: ModelId) => {
    const next = modelsStore.toggleModelVisibility(id);
    if (next !== null) {
      renderer.setModelVisibility(id, next);
    }
  };

  const handleRemoveModel = (id: ModelId) => {
    const fileName = models().find((m) => m.id === id)?.fileName ?? '';
    renderer.removeModel(id);
    void kernel.closeModel(id);
    modelsStore.removeModel(id);
    announce(t('app.statusModelRemoved', { fileName }));
    if (modelsStore.getState().models.length === 0) workspaceStore.setStatusText(t('app.statusReady'));
    alignmentStore.forgetModel(id);
    if (selectionStore.forgetModel(id)) {
      renderer.setSelection(null);
    }
    displayStore.forgetModel(id);
    viewsStore.forgetModel(id);
    selectionSetsStore.clearCachedMatches();
    schedule4dStore.clearMatches();
    measure.forgetModel(id);
  };

  const handleSaveView = (name: string) => {
    const camera = renderer.getCameraPose();
    if (!camera) return;
    const view = captureSavedView({
      id: `view-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      index: viewsStore.getState().nextIndex,
      camera,
      models: models(),
      displayRule: displayRule(),
      section: section(),
      selectedRef: selectedRef()
    });
    viewsStore.addView(view);
  };

  const handleApplySavedView = (view: SavedView) => {
    const curModels = models();
    const applied = applySavedView(view, curModels);
    renderer.setCameraPose(applied.camera);
    for (const model of curModels) {
      const nextVisible = applied.modelVisibilities.get(model.id) ?? model.visible;
      if (nextVisible !== model.visible) {
        renderer.setModelVisibility(model.id, nextVisible);
      }
    }
    modelsStore.applyVisibilities(applied.modelVisibilities);
    displayStore.setDisplayRule(applied.displayRule);
    sectionStore.setSection(applied.section);
    void handleSelectElement(applied.selectedRef);
  };

  const handleDeleteSavedView = (id: string) => {
    viewsStore.deleteView(id);
  };

  /** The marked coordinates and edge lines, one row per point, with the element of each. */
  const handleExportCoordinates = async () => {
    const marked = coordinateMeasurements(measure.getState().measurements);
    if (marked.length === 0) return;
    try {
      const info = new Map<string, CoordinateElementInfo>();
      for (const measurement of marked) {
        for (const source of measurement.sources ?? []) {
          const ref = source.ref;
          const key = ref && `${ref.modelId}#${ref.expressId}`;
          if (!ref || !key || info.has(key)) continue;
          const entry = elementEntries(spatialTrees()[ref.modelId]).get(ref.expressId);
          const details = await kernel.getElementDetails(ref).catch(() => null);
          info.set(key, {
            fileName: models().find((m) => m.id === ref.modelId)?.fileName,
            ifcType: details?.type ?? entry?.type,
            name: details?.name ?? entry?.name,
            globalId: details?.globalId
          });
        }
      }
      const csv = buildCoordinatesCsv(marked, (ref) => info.get(`${ref.modelId}#${ref.expressId}`));
      const filename = t('app.coordinatesCsvFilename');
      const count = marked.reduce((sum, m) => sum + m.points.length, 0);
      if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_last_coordinates_csv__ = { filename, content: csv, count };
      }
      await filePort.saveFile({
        defaultName: filename,
        content: csv,
        mimeType: 'text/csv;charset=utf-8',
        filterName: 'CSV',
        extensions: ['csv']
      });
      workspaceStore.setStatusText(t('app.statusCoordinatesCsvExported', { filename, count }));
    } catch (err) {
      console.error('Error exporting coordinates:', err);
      workspaceStore.setStatusText(
        t('app.statusCsvError', { message: err instanceof Error ? err.message : t('common.error') })
      );
    }
  };

  const handleExportCsv = async (options: CsvExportOptions) => {
    const { groupBy, label } = options;
    const curModels = models();
    const trees = spatialTrees();
    const visibleModels = curModels.filter((m) => m.visible);
    const targetModels = visibleModels.length > 0 ? visibleModels : curModels;
    if (targetModels.length === 0) return;

    setIsExportingCsv(true);
    workspaceStore.setStatusText(t('app.statusCalculatingCsv'));
    try {
      const entries = targetModels.flatMap((model) =>
        extractSpatialElements(model.id, model.fileName, trees[model.id])
      );
      const rows: ElementQuantityRow[] = [];
      for (const entry of entries) {
        const ref: ElementRef = { modelId: entry.modelId, expressId: entry.expressId };
        const [details, mesh] = await Promise.all([
          kernel.getElementDetails(ref),
          kernel.elementMesh(entry.modelId, entry.expressId)
        ]);
        const q = resolveElementQuantities(details, mesh);
        rows.push({
          ...entry,
          ...q,
          globalId: details?.globalId,
          label: groupBy === 'element' ? resolveElementLabel(entry, details, label) : undefined
        });
      }

      const csv = buildMedicionesCsv(rows, groupBy, label);
      const filename =
        groupBy === 'class'
          ? t('app.csvFilenameClass')
          : groupBy === 'storey'
            ? t('app.csvFilenameStorey')
            : t('app.csvFilenameElement');
      if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_last_csv__ = {
          filename,
          content: csv,
          groupBy,
          rowCount: rows.length
        };
      }
      await filePort.saveFile({
        defaultName: filename,
        content: csv,
        mimeType: 'text/csv;charset=utf-8',
        filterName: 'CSV',
        extensions: ['csv']
      });
      workspaceStore.setStatusText(t('app.statusCsvExported', { filename, count: rows.length }));
    } catch (err) {
      console.error('Error exporting CSV:', err);
      workspaceStore.setStatusText(
        t('app.statusCsvError', {
          message: err instanceof Error ? err.message : t('common.error')
        })
      );
    } finally {
      setIsExportingCsv(false);
    }
  };

  const handleZoomToSelection = async () => {
    const ref = selectedRef();
    if (!ref) return;
    try {
      const mesh = await kernel.elementMesh(ref.modelId, ref.expressId);
      const elemBounds = mesh ? computeElementMeshBounds(mesh.positions) : null;
      if (elemBounds) {
        renderer.fitToBounds(elemBounds, true);
      }
    } catch (err) {
      console.error('Error al encuadrar elemento seleccionado:', err);
    }
  };

  const handleSelectAndFrame = async (ref: ElementRef) => {
    await handleSelectElement(ref);
    try {
      const mesh = await kernel.elementMesh(ref.modelId, ref.expressId);
      const elemBounds = mesh ? computeElementMeshBounds(mesh.positions) : null;
      if (elemBounds) {
        renderer.fitToBounds(elemBounds, true);
      }
    } catch (err) {
      console.error('Error al encuadrar elemento seleccionado:', err);
    }
  };

  const handleViewportFrame = () => {
    measure.frame();
    minimapFrames.notify();
    sceneSession.changed();
    if (snapshotWaiters.length > 0) {
      const waiters = snapshotWaiters.splice(0);
      for (const w of waiters) w();
    }
  };

  const resolveRefToGuid = async (ref: ElementRef): Promise<string | null> => {
    if (ref.globalId) {
      selectionStore.cacheGuid(ref, ref.globalId);
      return ref.globalId;
    }
    const cached = selectionStore.getCachedGuid(ref);
    if (cached) return cached;
    try {
      const details = await kernel.getElementDetails(ref);
      const guid = details?.globalId?.trim();
      if (guid) {
        selectionStore.cacheGuid(ref, guid);
        return guid;
      }
    } catch {
      // ignore missing element details
    }
    return null;
  };

  const handleCancelGlb = () => {
    glbAbortController?.abort();
    glbAbortController = null;
  };

  const handleExportGlb = async () => {
    const curModels = models();
    const trees = spatialTrees();
    const rule = displayRule();
    const visibleModels = curModels.filter((m) => m.status === 'ready' && m.visible);
    if (visibleModels.length === 0) {
      workspaceStore.setStatusText(t('app.statusNoVisibleModelsGlb'));
      return;
    }

    glbAbortController?.abort();
    const controller = new AbortController();
    glbAbortController = controller;

    setIsExportingGlb(true);
    setGlbProgress({ completed: 0, total: 0 });
    workspaceStore.setStatusText(t('app.statusPreparingGlb'));

    try {
      const activeColors = displayStore.getActiveColorsByModel();
      const exportInputs: ModelExportInput[] = visibleModels.map((model) => {
        const { others, entries } = modelDisplay(rule, model.id, trees[model.id]);
        return {
          id: model.id,
          visible: model.visible,
          status: model.status,
          displayOthers: others,
          displayEntries: entries,
          colorOverrides: activeColors.get(model.id),
          batchMeta: modelsStore.getBatchMeta(model.id),
          spatialTree: trees[model.id]
        };
      });

      const { glb, elementCount } = await exportVisibleSceneToGlb({
        models: exportInputs,
        getElementMesh: (modelId, expressId) => kernel.elementMesh(modelId, expressId),
        getGlobalId: (modelId, expressId) => resolveRefToGuid({ modelId, expressId }),
        onProgress: ({ completed, total }) => {
          setGlbProgress({ completed, total });
          workspaceStore.setStatusText(t('app.statusExportingGlb', { completed, total }));
        },
        signal: controller.signal,
        yieldEvery: 1
      });

      const filename = t('app.glbFilename');
      if (typeof window !== 'undefined') {
        (window as unknown as Record<string, unknown>).__gubim_last_glb__ = {
          filename,
          bytes: glb,
          byteLength: glb.byteLength,
          elementCount
        };
      }
      await filePort.saveFile({
        defaultName: filename,
        content: glb,
        mimeType: 'model/gltf-binary',
        filterName: 'glTF Binary',
        extensions: ['glb']
      });
      workspaceStore.setStatusText(t('app.statusGlbExported', { filename, count: elementCount }));
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        workspaceStore.setStatusText(t('app.statusGlbCancelled'));
      } else {
        console.error('Error exporting GLB:', err);
        workspaceStore.setStatusText(
          t('app.statusGlbError', {
            message: err instanceof Error ? err.message : t('common.error')
          })
        );
      }
    } finally {
      if (glbAbortController === controller) {
        glbAbortController = null;
      }
      setIsExportingGlb(false);
      setGlbProgress(null);
    }
  };

  const resolveGuidToRef = async (ifcGuid: string): Promise<ElementRef | null> => {
    const trimmed = ifcGuid.trim();
    if (!trimmed) return null;
    const readyModels = models().filter((m) => m.status === 'ready');
    const cached = selectionStore.getCachedRef(trimmed);
    if (cached && readyModels.some((m) => m.id === cached.modelId)) {
      return cached;
    }
    for (const model of readyModels) {
      try {
        const ids = await kernel.findElements(model.id, { field: 'globalId', text: trimmed });
        for (const expressId of ids) {
          const details = await kernel.getElementDetails({ modelId: model.id, expressId });
          if (details?.globalId === trimmed) {
            const found: ElementRef = { modelId: model.id, expressId, globalId: trimmed };
            selectionStore.cacheGuid(found, trimmed);
            return found;
          }
        }
      } catch {
        // ignore search failure on model
      }
    }
    return null;
  };

  const captureCanvasSnapshot = (): Promise<
    { bytes: Uint8Array; format: 'png'; aspectRatio: number } | undefined
  > => {
    if (typeof document === 'undefined') return Promise.resolve(undefined);
    return new Promise((resolve) => {
      let settled = false;
      const grab = () => {
        if (settled) return;
        settled = true;
        try {
          const canvas = document.querySelector<HTMLCanvasElement>('.bim-viewport');
          if (!canvas || canvas.width <= 0 || canvas.height <= 0) {
            resolve(undefined);
            return;
          }
          const aspectRatio = canvas.width / canvas.height;
          const maxDim = Math.max(canvas.width, canvas.height);
          const scale = maxDim > 1500 ? 1500 / maxDim : 1;
          const targetW = Math.max(1, Math.round(canvas.width * scale));
          const targetH = Math.max(1, Math.round(canvas.height * scale));
          const offscreen = document.createElement('canvas');
          offscreen.width = targetW;
          offscreen.height = targetH;
          const ctx = offscreen.getContext('2d');
          if (!ctx) {
            resolve(undefined);
            return;
          }
          ctx.drawImage(canvas, 0, 0, targetW, targetH);
          const dataUrl = offscreen.toDataURL('image/png');
          const commaIdx = dataUrl.indexOf(',');
          if (commaIdx < 0) {
            resolve(undefined);
            return;
          }
          const bin = atob(dataUrl.slice(commaIdx + 1));
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) {
            bytes[i] = bin.charCodeAt(i);
          }
          resolve({ bytes, format: 'png', aspectRatio });
        } catch {
          resolve(undefined);
        }
      };

      snapshotWaiters.push(grab);
      const pose = renderer.getCameraPose();
      if (pose) {
        renderer.setCameraPose(pose);
      }
      setTimeout(grab, 180);
    });
  };

  const handleCaptureBcfViewpoint = async (index: number): Promise<BcfViewpoint | null> => {
    const camera = renderer.getCameraPose();
    const snapshotResult = await captureCanvasSnapshot();

    const selectedGuids: string[] = [];
    const curSel = selectedRef();
    if (curSel) {
      const g = await resolveRefToGuid(curSel);
      if (g) selectedGuids.push(g);
    }

    const { mode: visMode, refs: exceptionRefs } = collectDisplayExceptionRefs(
      displayRule(),
      models(),
      spatialTrees()
    );
    const exceptionGuids: string[] = [];
    for (const ref of exceptionRefs) {
      const g = await resolveRefToGuid(ref);
      if (g && !exceptionGuids.includes(g)) exceptionGuids.push(g);
    }

    const colorGroupMap = new Map<string, string[]>();
    for (const [modelId, modelColorMap] of displayStore.getActiveColorsByModel().entries()) {
      for (const [expressId, rgba] of modelColorMap.entries()) {
        const g = await resolveRefToGuid({ modelId, expressId });
        if (!g) continue;
        const hex = rgbaU32ToBcfHex(rgba);
        let list = colorGroupMap.get(hex);
        if (!list) {
          list = [];
          colorGroupMap.set(hex, list);
        }
        if (!list.includes(g)) list.push(g);
      }
    }
    const coloring = [...colorGroupMap.entries()].map(([color, ifcGuids]) => ({ color, ifcGuids }));
    const activePlanes = sectionPlanes(section(), bounds());

    return buildBcfViewpoint({
      index,
      camera,
      aspectRatio: snapshotResult?.aspectRatio,
      selectedGuids,
      visibility: { mode: visMode, exceptionGuids },
      coloring,
      sectionPlanes: activePlanes,
      snapshot: snapshotResult
        ? { bytes: snapshotResult.bytes, format: snapshotResult.format }
        : undefined
    });
  };

  const handleApplyBcfViewpoint = async (viewpoint: BcfViewpoint): Promise<void> => {
    const candidateGuids = new Set<string>();
    for (const c of viewpoint.selection) {
      if (c.ifcGuid) candidateGuids.add(c.ifcGuid);
    }
    for (const c of viewpoint.visibility?.exceptions ?? []) {
      if (c.ifcGuid) candidateGuids.add(c.ifcGuid);
    }
    for (const group of viewpoint.coloring) {
      for (const c of group.components) {
        if (c.ifcGuid) candidateGuids.add(c.ifcGuid);
      }
    }

    const resolvedMap = new Map<string, ElementRef>();
    for (const guid of candidateGuids) {
      const resolved = await resolveGuidToRef(guid);
      if (resolved) resolvedMap.set(guid, resolved);
    }

    const currentPose = renderer.getCameraPose();
    const interpreted = interpretBcfViewpoint(viewpoint, (guid) => resolvedMap.get(guid) ?? null, {
      fallbackDistance: currentPose?.distance ?? 12,
      referenceTarget: currentPose?.target,
      ghost: displayRule().ghost
    });

    if (interpreted.camera) {
      renderer.setCameraPose(interpreted.camera);
    }
    displayStore.setDisplayRule(interpreted.displayRule);
    sectionStore.setSection(interpreted.sectionState);
    renderer.setSectionPlanes(interpreted.sectionPlanes);
    measure.setPlanes(interpreted.sectionPlanes);

    displayStore.applyBcfColors(interpreted.colorsByModel);
    for (const m of models()) {
      renderer.setElementColors(m.id, interpreted.colorsByModel.get(m.id) ?? new Map());
    }

    await handleSelectElement(interpreted.selectedRef, true);
  };

  const handleLocateOnGis = (model: ModelRecord) => {
    workspaceStore.setGisExpanded(true);
    if (model.coordinateReference?.latLng) {
      const [lat, lng] = model.coordinateReference.latLng;
      setTimeout(() => {
        leafletService.setCenter(lat, lng, 16);
      }, 100);
    }
  };

  const handleInspectClashPair = (entry: ClashDisplayEntry) => {
    const label = t('clash.isolateLabel', { a: entry.metaA.name, b: entry.metaB.name });
    const { displayTarget, colorsByModel } = buildClashPairIsolation(entry, label);
    displayStore.isolate(displayTarget);
    handleApplyCompareColors(
      {
        colorsByModel,
        legend: [
          { label: t('clash.legendA'), hex: '#ef4444', rgba: CLASH_COLOR_A_RGBA, count: 1 },
          { label: t('clash.legendB'), hex: '#f97316', rgba: CLASH_COLOR_B_RGBA, count: 1 }
        ]
      },
      'clash'
    );
    renderer.fitToBounds(entry.bounds, true);
  };

  const handleClearClashView = () => {
    displayStore.showAll();
    handleClearCompareColors();
  };

  const handleReloadPatchedModel = async (modelId: ModelId, patchedBytes: Uint8Array) => {
    const existing = models().find((m) => m.id === modelId);
    const baseName = existing?.fileName ?? `${modelId}.ifc`;
    const file = new File([patchedBytes as Uint8Array<ArrayBuffer>], baseName, {
      type: 'application/octet-stream'
    });
    return await loadIfcFile(file, modelId);
  };

  const handleSaveClashAsBcf = async (entry: ClashDisplayEntry) => {
    handleInspectClashPair(entry);
    await new Promise((resolve) => setTimeout(resolve, 90));
    const camera = renderer.getCameraPose();
    const snapshotResult = await captureCanvasSnapshot();

    const [guidA, guidB] = await Promise.all([
      resolveRefToGuid(entry.elementA),
      resolveRefToGuid(entry.elementB)
    ]);
    const pairGuids = [guidA, guidB].filter((g): g is string => Boolean(g));
    const coloring: { color: string; ifcGuids: string[] }[] = [];
    if (guidA) coloring.push({ color: rgbaU32ToBcfHex(CLASH_COLOR_A_RGBA), ifcGuids: [guidA] });
    if (guidB) coloring.push({ color: rgbaU32ToBcfHex(CLASH_COLOR_B_RGBA), ifcGuids: [guidB] });

    const viewpoint = buildBcfViewpoint({
      index: 1,
      camera,
      aspectRatio: snapshotResult?.aspectRatio,
      selectedGuids: pairGuids,
      visibility: { mode: 'isolate', exceptionGuids: pairGuids },
      coloring,
      sectionPlanes: sectionPlanes(section(), bounds()),
      snapshot: snapshotResult
        ? { bytes: snapshotResult.bytes, format: snapshotResult.format }
        : undefined
    });

    const mm =
      entry.kind === 'hard'
        ? formatNumber(entry.penetrationM * 1000, { maximumFractionDigits: 1 })
        : formatNumber(entry.gapM * 1000, { maximumFractionDigits: 1 });
    const title =
      entry.kind === 'hard'
        ? t('clash.bcfTitleHard', { a: entry.metaA.name, b: entry.metaB.name })
        : t('clash.bcfTitleSoft', { a: entry.metaA.name, b: entry.metaB.name });
    const descParams = {
      a: entry.metaA.name,
      typeA: entry.metaA.type,
      modelA: entry.metaA.modelName,
      b: entry.metaB.name,
      typeB: entry.metaB.type,
      modelB: entry.metaB.modelName,
      mm,
      x: formatNumber(entry.point[0], { maximumFractionDigits: 3 }),
      y: formatNumber(entry.point[1], { maximumFractionDigits: 3 }),
      z: formatNumber(entry.point[2], { maximumFractionDigits: 3 })
    };
    const description =
      entry.kind === 'hard'
        ? t('clash.bcfDescriptionHard', descParams)
        : t('clash.bcfDescriptionSoft', descParams);

    bcfSeq += 1;
    const topic = buildClashBcfTopic(entry, viewpoint, newGuid(), bcfSeq, {
      title,
      description
    });
    setPendingBcfTopic({ seq: bcfSeq, topic });
    workspaceStore.setRightTab('bcf');
    workspaceStore.setStatusText(t('clash.bcfSavedStatus'));
  };

  // Resizable drawer pointer drag
  const startDrawerResize = (side: 'left' | 'right', startEvent: MouseEvent) => {
    startEvent.preventDefault();
    const startX = startEvent.clientX;
    const initialWidth =
      side === 'left'
        ? workspaceStore.getState().leftDrawerWidth
        : workspaceStore.getState().rightDrawerWidth;
    setResizingSide(side);

    const onMove = (moveEvent: MouseEvent) => {
      const dx = moveEvent.clientX - startX;
      if (side === 'left') {
        workspaceStore.setLeftDrawerWidth(initialWidth + dx);
      } else {
        workspaceStore.setRightDrawerWidth(initialWidth - dx);
      }
    };
    const onUp = () => {
      setResizingSide(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const fitGisHeight = (height: number) =>
    clampGisHeightToViewport(height, viewportCenterRef?.clientHeight ?? 0);

  // The map height is limited while dragging, but the window can shrink afterwards, and a height
  // saved in a tall window can be too much when the map opens: limit it again then.
  const refitGisHeight = () => {
    const { isGisExpanded, gisHeight } = workspaceStore.getState();
    if (!isGisExpanded) return;
    const fitted = fitGisHeight(gisHeight);
    if (fitted !== gisHeight) workspaceStore.setGisHeight(fitted);
  };
  onMount(() => {
    if (!viewportCenterRef || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => refitGisHeight());
    observer.observe(viewportCenterRef);
    onCleanup(() => observer.disconnect());
  });
  createEffect(
    on(
      () => workspaceState().isGisExpanded,
      (open) => {
        if (open) refitGisHeight();
      }
    )
  );

  const startGisResize = (startEvent: MouseEvent) => {
    startEvent.preventDefault();
    const startY = startEvent.clientY;
    const initialHeight = workspaceStore.getState().gisHeight;
    setResizingSide('gis');

    const onMove = (moveEvent: MouseEvent) => {
      const dy = startY - moveEvent.clientY;
      workspaceStore.setGisHeight(fitGisHeight(initialHeight + dy));
    };
    const onUp = () => {
      setResizingSide(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const toggleGisSplitPreset = () => {
    const cur = workspaceStore.getState().gisHeight;
    const mainHeight = viewportCenterRef?.clientHeight ?? 700;
    const expanded = fitGisHeight(mainHeight * 0.62);
    workspaceStore.setGisHeight(cur > 320 ? 260 : expanded);
  };

  const leftTabTitle = () => {
    const tab = workspaceState().leftTab;
    switch (tab) {
      case 'models':
        return t('app.tabs.models');
      case 'tree':
        return t('app.tabs.tree');
      case 'search':
        return t('app.tabs.search');
      case 'compare':
        return t('app.tabs.compare');
      case 'clash':
        return t('app.tabs.clash');
      case 'gis':
        return t('app.tabs.gis');
    }
  };

  const leftTabClick = (tab: LeftTabId) => {
    workspaceStore.toggleLeftRailTab(tab);
  };

  /** Turning it on opens its layers: what goes wrong and the IGN's credit show there. */
  const handleToggleTerrain = () => {
    const on = !workspaceState().terrain;
    workspaceStore.setTerrain(on);
    if (on) workspaceStore.setLeftTab('gis');
  };

  const handleLeftRailKeyDown = (event: KeyboardEvent) => {
    const idx = LEFT_TABS.indexOf(workspaceState().leftTab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowDown') nextIdx = (idx + 1) % LEFT_TABS.length;
    else if (event.key === 'ArrowUp') nextIdx = (idx - 1 + LEFT_TABS.length) % LEFT_TABS.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = LEFT_TABS.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = LEFT_TABS[nextIdx];
      workspaceStore.setLeftTab(nextTab);
      const btn = document.querySelector<HTMLButtonElement>(`[data-testid="tab-${nextTab}"]`);
      btn?.focus();
    }
  };

  const handleRightTabsKeyDown = (event: KeyboardEvent) => {
    const tabs = allRightTabs();
    const idx = tabs.indexOf(workspaceState().rightTab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (event.key === 'ArrowRight') nextIdx = (idx + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') nextIdx = (idx - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') nextIdx = 0;
    else if (event.key === 'End') nextIdx = tabs.length - 1;
    if (nextIdx >= 0) {
      event.preventDefault();
      const nextTab = tabs[nextIdx];
      workspaceStore.setRightTab(nextTab);
      const btn = document.querySelector<HTMLButtonElement>(`[data-testid="tab-${nextTab}"]`);
      btn?.focus();
    }
  };

  // The header's IFC and LandXML pickers, also offered by the viewport while it is empty.
  let openers: { ifc: () => void; landXml: () => void; budget: () => void } | undefined;

  return (
    <div class="app-container" data-testid="app-shell">
      <Header
        filePort={filePort}
        kernel={kernel}
        onOpenFile={(file) => void loadIfcFile(file)}
        onOpenFiles={(files) => void loadIfcFiles(files)}
        onOpenLandXmlFiles={(files) => void handleOpenLandXmlFiles(files)}
        isGisExpanded={workspaceState().isGisExpanded}
        onToggleGis={workspaceStore.toggleGis}
        isTerrainOn={workspaceState().terrain}
        onToggleTerrain={handleToggleTerrain}
        isWorking={workspaceState().isWorking}
        activeBackend={workspaceState().activeBackend}
        isWebGpuAvailable={workspaceState().activeBackend === 'webgpu'}
        modelCount={models().length}
        rightDrawerOpen={workspaceState().rightDrawerOpen}
        onToggleRightDrawer={() => workspaceStore.toggleRightDrawer()}
        locale={workspaceState().locale}
        onChangeLocale={(loc) => workspaceStore.setLocale(loc)}
        onOpenBudgetFile={openBudgetFile}
        registerOpeners={(next) => (openers = next)}
        onOpenPlanner={handleOpenGantt}
        onOpenBudget={handleOpenBudget}
        isPlannerOpen={dockView() === 'plan' || detachedGanttOpen()}
        isBudgetOpen={dockView() === 'budget' || budgetDetached()}
      />

      <div
        class={`workspace ${shellStyles.workspace}`}
        data-testid="workspace"
        inert={dockView() !== null && dockPlace().maximised}
      >
        {/* Left rail */}
        <nav
          class={shellStyles.leftRail}
          data-testid="left-rail"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t('app.tabs.models')}
          onKeyDown={handleLeftRailKeyDown}
        >
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'models' && workspaceState().leftDrawerOpen}
            class={`tab-btn ${shellStyles.railBtn} ${workspaceState().leftTab === 'models' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-models"
            onClick={() => leftTabClick('models')}
            title={t('app.tabs.models')}
          >
            <Layers size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.models')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'tree' && workspaceState().leftDrawerOpen}
            class={`tab-btn ${shellStyles.railBtn} ${workspaceState().leftTab === 'tree' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-tree"
            onClick={() => leftTabClick('tree')}
            title={t('app.tabs.tree')}
          >
            <FolderTree size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.tree')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'search' && workspaceState().leftDrawerOpen}
            class={`tab-btn tab-search ${shellStyles.railBtn} ${workspaceState().leftTab === 'search' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-search"
            onClick={() => leftTabClick('search')}
            title={t('app.tabs.search')}
          >
            <Search size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.search')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'compare' && workspaceState().leftDrawerOpen}
            class={`tab-btn tab-compare ${shellStyles.railBtn} ${workspaceState().leftTab === 'compare' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-compare"
            onClick={() => leftTabClick('compare')}
            title={t('app.tabs.compare')}
          >
            <GitCompareArrows size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.compare')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'clash' && workspaceState().leftDrawerOpen}
            class={`tab-btn tab-clash ${shellStyles.railBtn} ${workspaceState().leftTab === 'clash' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-clash"
            onClick={() => leftTabClick('clash')}
            title={t('app.tabs.clash')}
          >
            <AlertTriangle size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.clash')}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={workspaceState().leftTab === 'gis' && workspaceState().leftDrawerOpen}
            class={`tab-btn ${shellStyles.railBtn} ${workspaceState().leftTab === 'gis' && workspaceState().leftDrawerOpen ? `active ${shellStyles.railBtnActive}` : ''}`}
            data-testid="tab-gis"
            onClick={() => leftTabClick('gis')}
            title={t('app.tabs.gis')}
          >
            <MapIcon size={16} />
            <span class={shellStyles.railLabel}>{t('app.tabs.gis')}</span>
          </button>
          <div class={shellStyles.railSpacer} />
          <button
            type="button"
            class={shellStyles.railBtn}
            data-testid="toggle-left-drawer"
            aria-pressed={workspaceState().leftDrawerOpen}
            aria-label={leftTabTitle()}
            onClick={() => workspaceStore.setLeftDrawerOpen(!workspaceState().leftDrawerOpen)}
            title={leftTabTitle()}
          >
            <Show when={workspaceState().leftDrawerOpen} fallback={<PanelLeftOpen size={15} />}>
              <PanelLeftClose size={15} />
            </Show>
          </button>
        </nav>

        {/* Collapsible & Resizable Left Drawer */}
        <aside
          class={`panel sidebar-left ${workspaceState().leftDrawerOpen ? '' : shellStyles.drawerCollapsed}`}
          data-testid="sidebar-left"
          style={{ width: `${workspaceState().leftDrawerWidth}px` }}
        >
          <div class={shellStyles.drawerHeader}>
            <span>{leftTabTitle()}</span>
          </div>

          <div class="panel-body">
            <Show when={workspaceState().leftTab === 'models'}>
              <ModelsPanel
                models={models()}
                onCenterModel={(model) => model.bounds && renderer.fitToBounds(model.bounds, true)}
                onToggleVisibility={handleToggleVisibility}
                onRemoveModel={handleRemoveModel}
                onLocateOnGis={handleLocateOnGis}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                onRetryModel={handleRetryModel}
                onGeoreferenceChange={(id, settings) => void handleGeoreferenceChange(id, settings)}
                isWorking={workspaceState().isWorking}
                alignments={alignmentState().entries}
                activeAlignmentId={alignmentState().activeId}
                onSelectAlignment={alignmentStore.setActiveId}
                onToggleAlignmentVisibility={alignmentStore.toggleVisibility}
                onRemoveAlignment={alignmentStore.removeAlignment}
              />
            </Show>
            <Show when={workspaceState().leftTab === 'tree'}>
              <SpatialTreePanel
                models={models()}
                spatialTrees={spatialTrees()}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                selectedRef={selectedRef()}
                onIsolate={handleIsolate}
                onHide={handleHide}
              />
            </Show>
            {/* Kept mounted so search/compare/clash results survive switching tabs */}
            <div style={{ display: workspaceState().leftTab === 'search' ? 'block' : 'none' }}>
              <SearchPanel
                models={models()}
                spatialTrees={spatialTrees()}
                kernel={kernel}
                selectedRef={selectedRef()}
                onSelectElement={(ref) => void handleSelectElement(ref)}
                onIsolate={handleIsolate}
                onHide={handleHide}
                onApplyColorScheme={(scheme) => handleApplyCompareColors(scheme, 'selection-set')}
                onClearColorScheme={handleClearCompareColors}
                colorOverrideActive={displayState().colorOverrideMode === 'selection-set'}
              />
            </div>
            <div style={{ display: workspaceState().leftTab === 'compare' ? 'block' : 'none' }}>
              <ComparePanel
                models={models()}
                kernel={kernel}
                selectedRef={selectedRef()}
                onSelectAndFrame={(ref) => void handleSelectAndFrame(ref)}
                onApplyCompareColors={handleApplyCompareColors}
                onClearCompareColors={handleClearCompareColors}
              />
            </div>
            <div style={{ display: workspaceState().leftTab === 'clash' ? 'block' : 'none' }}>
              <ClashPanel
                models={models()}
                spatialTrees={spatialTrees()}
                kernel={kernel}
                filePort={filePort}
                onInspectPair={handleInspectClashPair}
                onClearClashView={handleClearClashView}
                onSaveAsBcf={handleSaveClashAsBcf}
                onReloadPatchedModel={handleReloadPatchedModel}
              />
            </div>
            <div style={{ display: workspaceState().leftTab === 'gis' ? 'block' : 'none' }}>
              <GisLayersPanel
                models={models()}
                renderer={renderer}
                subscribeFrame={minimapFrames.subscribe}
              />
            </div>
          </div>
        </aside>

        <Show when={workspaceState().leftDrawerOpen}>
          <div
            class={`${shellStyles.resizeHandle} ${resizingSide() === 'left' ? shellStyles.resizeHandleActive : ''}`}
            data-testid="resize-left-drawer"
            onMouseDown={(e) => startDrawerResize('left', e)}
          />
        </Show>

        {/* Center 3D Viewport */}
        <main ref={viewportCenterRef} class="viewport-center" data-testid="viewport-center">
          <BimViewer
            renderer={renderer}
            onOpenFile={(file) => void loadIfcFile(file)}
            onOpenFiles={(files) => void loadIfcFiles(files)}
            onOpenLandXmlFiles={(files) => void handleOpenLandXmlFiles(files)}
            onOpenBudgetFile={openBudgetFile}
            onSelectElement={(ref) => void handleSelectElement(ref)}
            onHoverElement={selectionStore.setHoveredRef}
            onInitError={workspaceStore.setRendererError}
            hasSelection={selectedRef() !== null}
            onZoomToSelection={() => void handleZoomToSelection()}
            onPoint={handleCanvasPoint}
            onPointerMove={measure.hover}
            onFrame={handleViewportFrame}
            statusText={workspaceState().statusText}
            isWorking={workspaceState().isWorking}
            storeys={storeys()}
            walkStorey={walkIndex()}
            onWalkStorey={handleWalkStorey}
            edges={workspaceState().edges}
            antialias={workspaceState().antialias}
            onChangeEdges={workspaceStore.setEdges}
            onChangeAntialias={workspaceStore.setAntialias}
            isEmpty={models().length === 0 && alignmentState().entries.length === 0}
            onRequestOpenIfc={() => openers?.ifc()}
            onRequestOpenLandXml={() => openers?.landXml()}
            onRequestOpenBudget={() => openers?.budget()}
          >
            <MeasureOverlay controller={measure} renderer={renderer} />
            <div role="status" class={shellStyles.srOnly} data-testid="quiet-status">{quietStatus()}</div>
            <AlignmentOverlay
              entries={alignmentState().entries}
              activeId={alignmentState().activeId}
              models={models()}
              renderer={renderer}
              subscribeFrame={minimapFrames.subscribe}
            />
            <ConstructabilityOverlay
              equipment={schedule4dState().schedule?.site_equipment ?? []}
              activeDate={schedule4dState().activeDate}
              showEquipment={schedule4dState().showEquipmentOverlay}
              inspectedIssue={
                schedule4dState().constructabilityReport?.issues.find(
                  (i) => i.id === schedule4dState().inspectedIssueId
                ) ?? null
              }
              maneuverScrubT={schedule4dState().maneuverScrubT}
              renderer={renderer}
              subscribeFrame={minimapFrames.subscribe}
            />
            <Show when={workspaceState().showMinimap}>
              <Minimap
                kernel={kernel}
                renderer={renderer}
                models={models()}
                spatialTrees={spatialTrees()}
                frames={minimapFrames}
                storey={workspaceState().walkStorey}
              />
            </Show>
            {/* Single Floating Bottom Dock (stays inside 3D viewport above GIS split) */}
            <Show when={models().length > 0}>
              <BottomDock
                activeTool={workspaceState().activeDockTool}
                onToggleTool={workspaceStore.toggleDockTool}
                onCloseTool={workspaceStore.closeDockTool}
                classes={ifcClasses()}
                displayRule={displayRule()}
                selectedRef={selectedRef()}
                onIsolate={handleIsolate}
                onHide={handleHide}
                onToggleGhost={displayStore.toggleGhost}
                onShowAll={displayStore.showAll}
                onExportGlb={() => void handleExportGlb()}
                onCancelGlb={handleCancelGlb}
                isExportingGlb={isExportingGlb()}
                glbProgress={glbProgress()}
                showMinimap={workspaceState().showMinimap}
                onToggleMinimap={workspaceStore.toggleMinimap}
                section={section()}
                bounds={bounds()}
                onChangeSection={sectionStore.setSection}
                isPickingFace={isPickingFace()}
                onTogglePickFace={handleTogglePickFace}
                measure={measure}
                onExportCsv={(options) => void handleExportCsv(options)}
                onExportCoordinates={() => void handleExportCoordinates()}
                isExportingCsv={isExportingCsv()}
                csvLabelProperties={csvLabelProperties()}
                colorByMode={displayState().colorByMode}
                colorByPropName={displayState().colorByPropName}
                availableColorProps={displayState().availableColorProps}
                colorLegend={displayState().colorLegend}
                colorOverrideMode={displayState().colorOverrideMode}
                onChangeColorByMode={handleChangeColorByMode}
                onChangeColorPropName={displayStore.setColorByPropName}
                savedViews={viewsState().savedViews}
                savedViewsNotSaved={viewsState().notSaved}
                nextSavedViewIndex={viewsState().nextIndex}
                onSaveView={handleSaveView}
                onApplyView={handleApplySavedView}
                onDeleteView={handleDeleteSavedView}
              />
            </Show>
          </BimViewer>

          {/* GIS Split Panel (Bottom, mounted only when opened, vertically resizable) */}
          <Show when={workspaceState().isGisExpanded}>
            <div
              role="separator"
              aria-orientation="horizontal"
              aria-label={t('gis.resizeHandleTitle')}
              tabIndex={0}
              title={t('gis.resizeHandleTitle')}
              class={`${shellStyles.resizeHandleHorizontal} ${resizingSide() === 'gis' ? shellStyles.resizeHandleHorizontalActive : ''}`}
              data-testid="resize-gis-drawer"
              onMouseDown={startGisResize}
              onDblClick={toggleGisSplitPreset}
              onKeyDown={(e) => {
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  workspaceStore.setGisHeight(
                    fitGisHeight(workspaceStore.getState().gisHeight + 24)
                  );
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  workspaceStore.setGisHeight(
                    fitGisHeight(workspaceStore.getState().gisHeight - 24)
                  );
                }
              }}
            />
            <GisMapPanel
              models={models()}
              alignments={alignmentState().entries}
              activeAlignmentId={alignmentState().activeId}
              kernel={kernel}
              renderer={renderer}
              height={workspaceState().gisHeight}
              onClose={() => workspaceStore.setGisExpanded(false)}
            />
          </Show>
        </main>

        <Show when={workspaceState().rightDrawerOpen}>
          <div
            class={`${shellStyles.resizeHandle} ${resizingSide() === 'right' ? shellStyles.resizeHandleActive : ''}`}
            data-testid="resize-right-drawer"
            onMouseDown={(e) => startDrawerResize('right', e)}
          />
        </Show>

        {/* Collapsible & Resizable Right Inspector */}
        <aside
          class={`panel sidebar-right ${workspaceState().rightDrawerOpen ? '' : shellStyles.drawerCollapsed}`}
          data-testid="sidebar-right"
          style={{ width: `${workspaceState().rightDrawerWidth}px` }}
        >
          <div
            class="panel-tabs"
            role="tablist"
            aria-label={t('app.tabs.properties')}
            onKeyDown={handleRightTabsKeyDown}
          >
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'props'}
              class={`tab-btn ${workspaceState().rightTab === 'props' ? 'active' : ''}`}
              data-testid="tab-props"
              onClick={() => workspaceStore.setRightTab('props')}
            >
              <Sliders size={13} />
              <span>{t('app.tabs.properties')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'qto'}
              class={`tab-btn tab-qto ${workspaceState().rightTab === 'qto' ? 'active' : ''}`}
              data-testid="tab-qto"
              onClick={() => workspaceStore.setRightTab('qto')}
            >
              <FileSpreadsheet size={13} />
              <span>{t('app.tabs.qto')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'dxf'}
              class={`tab-btn ${workspaceState().rightTab === 'dxf' ? 'active' : ''}`}
              data-testid="tab-dxf"
              onClick={() => workspaceStore.setRightTab('dxf')}
            >
              <Scissors size={13} />
              <span>{t('app.tabs.dxf')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'schedule4d'}
              class={`tab-btn tab-s4d ${workspaceState().rightTab === 'schedule4d' ? 'active' : ''}`}
              data-testid="tab-schedule4d"
              onClick={() => workspaceStore.setRightTab('schedule4d')}
            >
              <Activity size={13} />
              <span>{t('app.tabs.schedule4d')}</span>
            </button>
            <span class="tab-group-break" role="presentation" />
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'ids'}
              class={`tab-btn tab-ids ${workspaceState().rightTab === 'ids' ? 'active' : ''}`}
              data-testid="tab-ids"
              onClick={() => workspaceStore.setRightTab('ids')}
            >
              <ShieldCheck size={13} />
              <span>{t('app.tabs.ids')}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={workspaceState().rightTab === 'bcf'}
              class={`tab-btn tab-bcf ${workspaceState().rightTab === 'bcf' ? 'active' : ''}`}
              data-testid="tab-bcf"
              onClick={() => workspaceStore.setRightTab('bcf')}
            >
              <MessageSquareWarning size={13} />
              <span>{t('app.tabs.bcf')}</span>
            </button>
            <For each={panelPlugins()}>
              {(plugin) => {
                const tabId = pluginTabId(plugin.id);
                return (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={workspaceState().rightTab === tabId}
                    class={`tab-btn ${workspaceState().rightTab === tabId ? 'active' : ''}`}
                    data-testid={`tab-${tabId}`}
                    onClick={() => workspaceStore.setRightTab(tabId)}
                    title={plugin.description ?? plugin.name}
                  >
                    <Box size={13} />
                    <span>{plugin.panel!.tabLabel}</span>
                  </button>
                );
              }}
            </For>
          </div>

          <div class="panel-body">
            <Show when={workspaceState().rightTab === 'props'}>
              <PropertiesPanel
                element={displaySelectedElement()}
                quantities={selectedQuantities()}
                cost={elementCost()}
                onOpenBudgetItem={(id) => {
                  handleOpenBudget();
                  budgetStore.show(id);
                }}
              />
            </Show>
            <div style={{ display: workspaceState().rightTab === 'qto' ? 'block' : 'none' }}>
              <QtoPanel
                models={models()}
                spatialTrees={spatialTrees()}
                kernel={kernel}
                filePort={filePort}
                selectedRef={selectedRef()}
                onSelectAndFrame={(ref) => void handleSelectAndFrame(ref)}
                onIsolate={handleIsolate}
                onHide={handleHide}
                onApplyColorScheme={(scheme) => handleApplyCompareColors(scheme, 'qto-qa')}
                onClearColorScheme={handleClearCompareColors}
                colorOverrideActive={displayState().colorOverrideMode === 'qto-qa'}
              />
            </div>
            <div style={{ display: workspaceState().rightTab === 'schedule4d' ? 'block' : 'none' }}>
              <Schedule4dPanel
                models={models()}
                spatialTrees={spatialTrees()}
                getElementBoxes={(mid) => modelsStore.getElementBoxes(mid)}
                kernel={kernel}
                filePort={filePort}
                onIsolate={handleIsolate}
                modelSummary={ganttModelSummary()}
                selectedElement={ganttSelectedSummary()}
                onOpenGantt={handleOpenGantt}
                costs={linkedCosts(planCosts())}
                onFocusStep3d={handleFocusStep3d}
                onLinkSelectedToStep={(stepId) => void handleLinkSelectedToStep(stepId)}
                measured={measured4d()}
                onMeasureStep={(requestId, stepId) => void handleMeasureSteps(requestId, [stepId])}
                onCancelMeasure={(requestId) => {
                  if (measured4d()?.requestId === requestId) cancelMeasure4d();
                }}
                onHighlightUnlinked={handleHighlightUnlinked4d}
                onStartPickEquipmentBase={handleStartPickEquipmentBase}
                onCancelPickEquipmentBase={handleCancelPickEquipmentBase}
                onInspectIssue={handleInspectConstructabilityIssue}
                onClearInspectIssue={handleClearInspectConstructabilityIssue}
                onSaveIssueAsBcf={handleSaveConstructabilityIssueAsBcf}
              />
            </div>
            <Show when={workspaceState().rightTab === 'dxf'}>
              <SectionDxfPanel
                models={models()}
                kernel={kernel}
                filePort={filePort}
                section={section()}
                onChangeSection={sectionStore.setSection}
                isPickingFace={isPickingFace()}
                onTogglePickFace={handleTogglePickFace}
                spatialTrees={spatialTrees()}
                pickingHeight={heightPick()}
                onPickHeight={handlePickHeight}
                pickedHeight={pickedHeight()}
                colorByMode={displayState().colorByMode}
                colorByPropName={displayState().colorByPropName}
                availableColorProps={displayState().availableColorProps}
                resolveDrawingColouring={resolveDrawingColouring}
              />
            </Show>
            <div style={{ display: workspaceState().rightTab === 'ids' ? 'block' : 'none' }}>
              <IdsPanel
                models={models()}
                spatialTrees={spatialTrees()}
                kernel={kernel}
                selectedRef={selectedRef()}
                onSelectElement={(ref) => void handleSelectElement(ref, true)}
                onIsolate={handleIsolate}
              />
            </div>
            <div style={{ display: workspaceState().rightTab === 'bcf' ? 'block' : 'none' }}>
              <BcfPanel
                filePort={filePort}
                onCaptureViewpoint={handleCaptureBcfViewpoint}
                onApplyViewpoint={handleApplyBcfViewpoint}
                pendingTopic={pendingBcfTopic()}
              />
            </div>
            <For each={panelPlugins()}>
              {(plugin) => {
                const tabId = pluginTabId(plugin.id);
                const ctx = pluginRegistry.getContext(plugin.id);
                return (
                  <Show when={ctx}>
                    <div style={{ display: workspaceState().rightTab === tabId ? 'block' : 'none' }}>
                      <PluginPanelHost plugin={plugin} context={ctx!} />
                    </div>
                  </Show>
                );
              }}
            </For>
          </div>
        </aside>
      </div>

      <Show when={dockView() !== null}>
        <GanttDock
          view={dockView() ?? 'budget'}
          onView={(view) => (view === 'plan' ? handleOpenGantt() : handleOpenBudget())}
          hasPlan={ganttDocked()}
          itemElements={itemElements()}
          budgetStore={budgetStore}
          markedItems={markedItems()}
          budgetNotice={budgetNotice()}
          onDismissBudgetNotice={() => setBudgetNotice(null)}
          onDetachBudget={detachBudget}
          budgetPlan={budgetPlan()}
          budgetTools={budgetTools}
          budgetFiles={budgetFiles}
          onFrameItem={() => void handleFrameMatches(itemElements()?.matches ?? {})}
          onIsolateItem={isolateItem}
          snapshot={ganttHostSnapshot()}
          onCommand={dispatchGanttCommand}
          place={dockPlace()}
          onPlace={changeGanttPlace}
          onDetach={detachGantt}
          onClose={closeDock}
        />
      </Show>
    </div>
  );
}
